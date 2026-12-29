// Package lang holds the English model. Every score is a log10 probability, so
// plaintext scores and key scores can be added together and compared.
package lang

import (
	_ "embed"
	"encoding/binary"
	"math"
	"sort"
	"sync"
	"unsafe"

	"decryptor/internal/squash"
)

// tools/build_data.py explains the format of both files.
//
//go:embed data/letters.bin
var lettersBin string

//go:embed data/words.lzma
var wordsPacked []byte

const (
	A2 = 26 * 26
	A3 = A2 * 26
	A4 = A3 * 26

	maxWord = 24
	// Cost of leaving the dictionary for one stretch of letters.
	oovOpen = -2.2

	tableSize = 1 << 19
)

// P(letter), P(letter|1 before), P(letter|2 before), P(letter|3 before).
var (
	P1 [26]float32
	P2 [A2]float32
	P3 [A3]float32
	P4 []float32

	// The same as stored: -log10 times PerUnit in one byte, which stays in cache.
	q1, q2, q3, q4 []uint8
)

// PerUnit is how many cost units make one power of ten.
const PerUnit = 40

// Cost gives the stored table for a letter after n others, as costs to add up.
func Cost(n int) []uint8 { return [...][]uint8{q1, q2, q3, q4}[n] }

type Word struct {
	Letters []uint8
	LogP    float64
}

// Words is ordered from most to least common.
var Words []Word

var (
	table   []uint32 // hash table of word numbers, plus one
	lenLogP [maxWord + 1]float64
	once    sync.Once
)

// Load prepares the model. It is safe to call more than once.
func Load() {
	once.Do(func() {
		raw := unsafe.Slice(unsafe.StringData(lettersBin), len(lettersBin))
		take := func(dst []float32) {
			for i := range dst {
				dst[i] = -float32(raw[i]) / 40
			}
			raw = raw[len(dst):]
		}
		q1, q2, q3, q4 = raw[:26], raw[26:26+A2], raw[26+A2:26+A2+A3], raw[26+A2+A3:]
		P4 = make([]float32, A4)
		take(P1[:])
		take(P2[:])
		take(P3[:])
		take(P4)

		b, err := squash.Open(wordsPacked)
		if err != nil {
			panic(err) // the program itself is damaged
		}
		n, chars := int(binary.LittleEndian.Uint32(b)), int(binary.LittleEndian.Uint32(b[4:]))
		letters, lens := b[8:8+chars], b[8+chars:8+chars+n]
		scores := b[8+chars+n:]
		Words = make([]Word, n)
		var byLen [maxWord + 1]float64
		for i := range Words {
			l := int(lens[i])
			p := float64(math.Float32frombits(binary.LittleEndian.Uint32(scores[4*i:])))
			Words[i] = Word{letters[:l:l], p}
			letters = letters[l:]
			if i < 30_000 { // the rest adds up to almost nothing
				byLen[l] += math.Pow(10, p)
			}
		}
		table = make([]uint32, tableSize)
		for i, w := range Words {
			h := uint32(hashStart)
			for _, c := range w.Letters {
				h = (h ^ uint32(c)) * hashStep
			}
			k := (h ^ h>>15) & (tableSize - 1)
			for table[k] != 0 {
				k = (k + 1) & (tableSize - 1)
			}
			table[k] = uint32(i + 1)
		}
		for i := range byLen {
			lenLogP[i] = math.Log10(byLen[i] + 1e-7)
		}
	})
}

const hashStart, hashStep = 2166136261, 16777619

func find(h uint32, l []uint8) int {
	for k := (h ^ h>>15) & (tableSize - 1); table[k] != 0; k = (k + 1) & (tableSize - 1) {
		if i := int(table[k]) - 1; string(Words[i].Letters) == string(l) {
			return i
		}
	}
	return -1
}

// LetterLogP is how common one letter is.
func LetterLogP(c uint8) float32 { return P1[c] }

// Rank returns a word's position in Words, or -1.
func Rank(l []uint8) int {
	h := uint32(hashStart)
	for _, c := range l {
		h = (h ^ uint32(c)) * hashStep
	}
	return find(h, l)
}

// Chars scores a run of letters with no knowledge of words.
func Chars(p []uint8) float64 {
	switch len(p) {
	case 0:
		return 0
	case 1:
		return float64(P1[p[0]])
	}
	x := int(p[0])*26 + int(p[1])
	s := float64(P1[p[0]] + P2[x])
	if len(p) == 2 {
		return s
	}
	x = x*26 + int(p[2])
	return s + float64(P3[x]) + Quick(p)
}

// Quick is a faster Chars for the inner loop of a search. It leaves out the
// first three letters.
func Quick(p []uint8) float64 {
	if len(p) < 4 {
		return 0
	}
	q := q4[:A4]
	x := (int(p[0])*26+int(p[1]))*26 + int(p[2])
	sum := 0
	for i := 3; i < len(p); i++ {
		x = x*26 + int(p[i])
		sum += int(q[x])
		x -= int(p[i-3]) * A3
	}
	return float64(sum) / -40
}

// Segment scores letters as the most probable run of words.
func Segment(p []uint8) float64 {
	s, _ := segment(p, 0)
	return s
}

// Split is for display. It leans towards longer words (NOON, not NO ON).
func Split(p []uint8) [][]uint8 {
	_, w := segment(p, 0.8)
	return w
}

func segment(p []uint8, perWord float64) (float64, [][]uint8) {
	n := len(p)
	var space [3 * 129]float64
	var fromSpace [129]int32
	unknown := 0.05
	if perWord != 0 {
		unknown = 0.4 // for reading, known words matter more
	}
	buf, from := space[:], fromSpace[:]
	if n > 128 {
		buf, from = make([]float64, 3*(n+1)), make([]int32, n+1)
	}
	cum, best := buf[:n+1], buf[n+1:2*(n+1)] // cum: running Chars score, for unknown stretches
	for i := range p {
		cum[i+1] = cum[i]
		switch i {
		case 0:
			cum[1] = float64(P1[p[0]])
		case 1:
			cum[2] += float64(P2[int(p[0])*26+int(p[1])])
		case 2:
			cum[3] += float64(P3[(int(p[0])*26+int(p[1]))*26+int(p[2])])
		default:
			cum[i+1] += float64(P4[((int(p[i-3])*26+int(p[i-2]))*26+int(p[i-1]))*26+int(p[i])])
		}
	}
	for j := 1; j <= n; j++ {
		best[j] = math.Inf(-1)
	}
	for i := range n {
		h := uint32(hashStart)
		base := best[i] - perWord
		for j := i + 1; j <= min(n, i+maxWord); j++ {
			h = (h ^ uint32(p[j-1])) * hashStep
			// Unknown stretch: slightly dearer per letter than the letter model.
			s := base + oovOpen + cum[j] - cum[i] - unknown*float64(j-i)
			if r := find(h, p[i:j]); r >= 0 {
				s = math.Max(s, base+Words[r].LogP)
			}
			if s > best[j] {
				best[j], from[j] = s, int32(i)
			}
		}
	}
	if perWord == 0 {
		return best[n], nil
	}
	var out [][]uint8
	for j := int32(n); j > 0; j = from[j] {
		out = append(out, p[from[j]:j])
	}
	for i, j := 0, len(out)-1; i < j; i, j = i+1, j-1 {
		out[i], out[j] = out[j], out[i]
	}
	return best[n], out
}

// WordGiven scores a word whose length is already known.
func WordGiven(w []uint8) float64 {
	s := oovOpen + Chars(w)
	if r := Rank(w); r >= 0 && len(w) <= maxWord {
		s = math.Max(s, Words[r].LogP-lenLogP[len(w)])
	}
	return s
}

// ByLength groups the most common words by length.
func ByLength(limit int) [maxWord + 1][]Word {
	var out [maxWord + 1][]Word
	for _, w := range Words[:min(limit, len(Words))] {
		out[len(w.Letters)] = append(out[len(w.Letters)], w)
	}
	return out
}

// Key scores how likely a key is. Setters pick dictionary words most often,
// then phrases, then random letters, and the weights reflect that.
func Key(k []uint8) float64 {
	s := math.Log10(0.15) - float64(len(k))*math.Log10(26) - math.Log10(30)
	s = math.Max(s, math.Log10(0.25)+Segment(k))
	if r := Rank(k); r >= 0 {
		// Flatter than real word frequency: puzzle keys tend to be unusual words.
		s = math.Max(s, math.Log10(0.6)-math.Log10(float64(r)+1500)-math.Log10(4.6))
	}
	return s
}

// IC is the index of coincidence: about 0.066 for English, 0.038 for noise.
func IC(p []uint8) float64 {
	if len(p) < 2 {
		return 0
	}
	var c [26]int
	for _, x := range p {
		c[x]++
	}
	s := 0
	for _, v := range c {
		s += v * (v - 1)
	}
	return float64(s) / float64(len(p)*(len(p)-1))
}

// SortedByScore is a helper for ranked lists.
func SortedByScore[T any](xs []T, score func(T) float64) {
	sort.SliceStable(xs, func(i, j int) bool { return score(xs[i]) > score(xs[j]) })
}
