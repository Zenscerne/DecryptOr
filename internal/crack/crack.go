// Package crack turns ciphertext into plaintext when nobody says how it was made.
//
// Solve peels off encodings and simple ciphers, layer after layer, until the
// text reads as English (search.go). If that leads nowhere it brute-forces the
// Vigenere family, which is the one group of keyed ciphers it can break without
// the key (vigenere.go).
//
// Every candidate gets one number, in powers of ten:
//
//	score = log10 P(plaintext is English) + log10 P(this cipher and this key)
//	        - log10 P(ciphertext is random letters)
//
// A score of 4 means the solution explains the ciphertext 10,000 times better
// than chance does. Bigger keys cost more, so different ciphers can be compared
// directly, and a message that is too short to solve shows up as a low score
// instead of a confident wrong answer.
package crack

import (
	"math"
	"runtime"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// Long texts are scored on their opening letters; that is already far more
// evidence than any key needs, and the whole text is still decrypted.
const maxScored = 2500

type Options struct {
	Ciphers    []string // names from cipher.Groups; empty means work it out
	Keys       []string // keys to try in every cipher that takes one
	Alphabet   *cipher.Alphabet
	MaxKey     int           // longest key length to brute-force
	KeyLen     int           // 0 = unknown
	KeyPattern string        // e.g. "RANDOM?????"; also fixes the length
	Crib       string        // letters known to be in the plaintext
	Deep       bool          // search wider, and don't stop at the first good answer
	DecodeOnly bool          // skip the brute force
	MaxDepth   int           // most layers to remove
	Timeout    time.Duration // for decoding
	CrackTime  time.Duration // for finding keys
	Progress   func(stage string)
	Stop       func() bool // checked often; true abandons the search

	full   bool // skip the fast lane
	longer int  // only keys longer than this, for a second look
	quick  bool // leave out the slowest attempts
}

// Step is one layer that was removed. Op can be pasted into a chain.
type Step struct {
	Op   string `json:"op"`
	Text string `json:"text"` // after this step
}

type Result struct {
	Steps    []Step // everything before the last cipher
	Cipher   string // last cipher, or "" when Steps already end in plaintext
	Key      string
	Alphabet string // when it isn't A to Z
	Kind     string // "", or what was found instead of English: "link", "flag", "PNG image"
	Plain    string // full text, with the original layout where the cipher keeps it
	Words    string // plaintext split into words (opening part only for long texts)
	Score    float64

	letters []uint8
	finish  func() string
	key     []uint8 // Vigenere family only
	mode    cipher.Mode
}

// Chain is the whole route in a form that "decryptor chain" accepts.
func (r Result) Chain() string {
	var s []string
	for _, x := range r.Steps {
		s = append(s, x.Op)
	}
	if r.Cipher != "" {
		s = append(s, r.LastOp())
	}
	return strings.Join(s, " > ")
}

// LastOp is the final cipher written as a chain step.
func (r Result) LastOp() string {
	op := strings.TrimSpace(r.Cipher + " " + r.Key)
	if r.Alphabet != "" {
		op += " alphabet " + r.Alphabet
	}
	return op
}

// share is how often each cipher turns up, as a prior. It adds up to about 1.
var share = map[string]float64{
	"vigenere": 0.3, "beaufort": 0.05, "variant": 0.03, "autokey": 0.05, "gronsfeld": 0.03, "porta": 0.03, "porta-reverse": 0.005,
	"substitution": 0.2, "columnar": 0.07, "playfair": 0.05, "bifid": 0.02, "hill": 0.02, "four-square": 0.015, "two-square": 0.01, "two-square-h": 0.01,
	"trifid": 0.01, "phillips": 0.003, "myszkowski": 0.005, "amsco": 0.005, "redefence": 0.005, "route": 0.015, "skip": 0.008, "double-columnar": 0.01,
	"grille": 0.005, "trithemius": 0.02, "enigma": 0.01, "adfgx": 0.01, "adfgvx": 0.015, "nihilist": 0.01, "fractionated-morse": 0.005, "morbit": 0.003,
	"pollux": 0.004, "checkerboard": 0.008, "ragbaby": 0.002, "symbols": 0.05, "xor": 0.05,
}

func log10share(name string) float64 { return math.Log10(share[name]) }

// board collects candidates for one ciphertext and scores them all alike.
type board struct {
	text   string
	ct     []uint8 // letters
	breaks []int   // word starts, nil when unknown
	crib   []uint8
	credit float64 // score for facts the user supplied, so they don't count against us
	base   float64 // -log10 P(ciphertext) under chance
	norm   float64 // total share of the ciphers being considered
	stop   func() bool

	mu   sync.Mutex
	best map[string]Result
	high atomic.Uint64 // the best score so far, as float bits
}

func newBoard(text string, opt Options) *board {
	lang.Load()
	b := &board{text: text, crib: cipher.Letters(opt.Crib), best: map[string]Result{}, norm: 1, stop: opt.stopped}
	b.ct = cipher.Letters(text)
	b.breaks = WordStarts(text)
	if len(b.ct) > maxScored {
		b.ct = b.ct[:maxScored]
	}
	if len(opt.Ciphers) > 0 {
		b.norm = 0
		for _, c := range opt.Ciphers {
			b.norm += share[c]
		}
		if b.norm == 0 {
			b.norm = 1
		}
	}
	b.base = chance(b.ct)
	b.credit = b.cribCredit()
	b.high.Store(math.Float64bits(math.Inf(-1)))
	return b
}

// chance is what the ciphertext costs to describe as random letters: evenly
// spread, or by its own lopsided letter counts if that is cheaper. The second
// cost covers which letters occur, how often each does, and their order.
// factTable and logTable10 hold log10 of the small factorials and numbers.
var factTable, logTable10 = func() (f, l [4096]float64) {
	for i := 1; i < len(f); i++ {
		l[i] = math.Log10(float64(i))
		f[i] = f[i-1] + l[i]
	}
	return
}()

func factLog(k int) float64 {
	if k < len(factTable) {
		return factTable[k]
	}
	v, _ := math.Lgamma(float64(k + 1))
	return v / math.Ln10
}

func log10Of(k int) float64 {
	if k < len(logTable10) {
		return logTable10[k]
	}
	return math.Log10(float64(k))
}

func chance(ct []uint8) float64 {
	n := len(ct)
	if n == 0 {
		return 0
	}
	var c [26]int
	for _, x := range ct {
		c[x]++
	}
	fact := factLog
	choose := func(n, k int) float64 { return fact(n) - fact(k) - fact(n-k) }
	used, order := 0, fact(n)
	for _, v := range c {
		if v > 0 {
			used++
			order -= fact(v)
		}
	}
	return math.Min(float64(n)*math.Log10(26), choose(26, used)+choose(n-1, used-1)+order)
}

// offer scores a candidate fully and keeps it if it is the best for its
// plaintext. keyLogP is the log10 chance of someone choosing this key.
func (b *board) offer(r Result, keyLogP float64) {
	if len(b.crib) > 0 && !contains(r.letters, b.crib) {
		return
	}
	r.Score = b.plain(r.letters) + keyLogP + b.credit + b.base
	if r.key != nil { // the others have it in their key's score already
		r.Score += log10share(r.Cipher)
	}
	r.Score -= math.Log10(b.norm)
	b.record(string(r.letters), r)
}

// record keeps a scored result if it is the best for its plaintext.
func (b *board) record(id string, r Result) {
	b.mu.Lock()
	high := r.Score
	if high >= stopAt && scrambled(r.letters) {
		high = stopAt - 1 // good, but not good enough to stop looking
	}
	if high > b.top() {
		b.high.Store(math.Float64bits(high))
	}
	if old, ok := b.best[id]; !ok || r.Score > old.Score {
		b.best[id] = r
	}
	b.mu.Unlock()
}

// monotonous is true for a row of the same few letters, which some wrong keys
// give and which can look good to the letter model.
func monotonous(p []uint8) bool {
	if len(p) < 12 {
		return false
	}
	return lang.IC(p) > 0.15+0.6/float64(len(p)) // English is near 0.07
}

// top is the best score so far. It costs nothing to ask.
func (b *board) top() float64 { return math.Float64frombits(b.high.Load()) }

// ranked returns the current candidates, best first.
func (b *board) ranked() []Result {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]Result, 0, len(b.best))
	for _, r := range b.best {
		out = append(out, r)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Score != out[j].Score {
			return out[i].Score > out[j].Score
		}
		return out[i].Cipher+out[i].Key < out[j].Cipher+out[j].Key
	})
	return out
}

func (b *board) results() []Result {
	out := b.ranked()
	out = out[:min(100, len(out))]
	for i := range out {
		out[i].Plain = out[i].finish()
		out[i].Words = b.spaced(out[i].letters)
	}
	return out
}

func (b *board) cribCredit() float64 {
	if len(b.crib) == 0 {
		return 0
	}
	seg := lang.Segment(b.crib)
	return math.Max(0, -math.Max(seg, lang.Chars(b.crib))-math.Log10(float64(len(b.ct)+1)))
}

// plain scores plaintext as letters, as words, and (if word breaks are visible)
// as words of exactly those lengths, and takes whichever fits best.
// allWords is true when every word the spaces mark out is in the dictionary.
func (b *board) allWords(p []uint8) bool {
	ok := true
	b.eachWord(func(x, y int) { ok = ok && lang.Rank(p[x:y]) >= 0 })
	return ok
}

const log3 = 0.47712125471966244

func (b *board) plain(p []uint8) float64 {
	if monotonous(p) {
		return -3 * float64(len(p))
	}
	best := lang.Chars(p)
	if b.breaks != nil && len(p) == len(b.ct) {
		// Real words where the spaces say they are can't be beaten by looking
		// for words without the spaces, which is much slower.
		if v := b.byBreaks(p); v > best && b.allWords(p) {
			return v - log3
		} else if v > best {
			best = v
		}
	}
	return math.Max(best, lang.Segment(p)) - log3
}

func (b *board) byBreaks(p []uint8) float64 {
	var t float64
	b.eachWord(func(x, y int) { t += lang.WordGiven(p[x:y]) })
	return t
}

func (b *board) eachWord(f func(from, to int)) {
	for i, x := range b.breaks {
		y := len(b.ct)
		if i+1 < len(b.breaks) {
			y = min(y, b.breaks[i+1])
		}
		if x < y {
			f(x, y)
		}
	}
}

func (b *board) spaced(p []uint8) string {
	var words [][]uint8
	if b.breaks != nil && len(p) == len(b.ct) && b.byBreaks(p) > lang.Segment(p) {
		b.eachWord(func(x, y int) { words = append(words, p[x:y]) })
	} else {
		words = lang.Split(p)
	}
	out := make([]byte, 0, 2*len(p))
	for i, w := range words {
		if i > 0 {
			out = append(out, ' ')
		}
		out = append(out, cipher.Text(w)...)
	}
	return string(out)
}

func (o Options) stopped() bool { return o.Stop != nil && o.Stop() }

// parallel runs jobs on every core, skipping the rest once stop says so.
func parallel(jobs []func(), stop func() bool) {
	ch := make(chan func())
	var wg sync.WaitGroup
	for range runtime.NumCPU() {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := range ch {
				j()
			}
		}()
	}
	for _, j := range jobs {
		if stop() {
			break
		}
		ch <- j
	}
	close(ch)
	wg.Wait()
}

func contains(p, sub []uint8) bool {
	for i := 0; i+len(sub) <= len(p); i++ {
		if string(p[i:i+len(sub)]) == string(sub) {
			return true
		}
	}
	return false
}

// WordStarts finds where plaintext words begin when the ciphertext gives it
// away, through CamelCase or spacing. It returns nil if there is no such sign,
// or if the spacing is just even blocks like "ABCDE FGHIJ".
func WordStarts(text string) []int {
	var starts, caps []int
	n, lower := 0, false
	gap := true
	for i := 0; i < len(text); i++ {
		c := text[i]
		l := c | 0x20
		if l < 'a' || l > 'z' {
			if c != '\'' {
				gap = true
			}
			continue
		}
		if gap {
			starts = append(starts, n)
			gap = false
		}
		if c < 'a' {
			caps = append(caps, n)
		} else {
			lower = true
		}
		n++
	}
	usable := func(s []int) bool {
		if len(s) < 2 || s[0] != 0 {
			return false
		}
		even := true
		for i := 1; i < len(s); i++ {
			d := s[i] - s[i-1]
			if d > 24 {
				return false
			}
			even = even && d == s[1]-s[0]
		}
		return n-s[len(s)-1] <= 24 && !(even && len(s) > 2 && n-s[len(s)-1] <= s[1]-s[0])
	}
	if usable(starts) {
		return starts
	}
	if len(starts) == 1 && lower && usable(caps) {
		return caps
	}
	return nil
}
