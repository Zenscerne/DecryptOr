package crack

import (
	"math"
	"strconv"
	"strings"
	"sync"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// ---- the fast lane ----
//
// Most of what people paste is a common encoding with plain English inside. The
// fast lane tries readings one at a time and stops at the first that is beyond
// doubt, without looking for alternatives. It never guesses: anything less
// certain goes to the full search, which starts again from the beginning.

// form is the evidence in how these look: hardly anything else uses only their
// few symbols.
var form = map[string]float64{"dna": 3, "polybius": 2, "trilateral": 2, "baudot": 2, "braille": 3, "multitap": 2}

type lane struct {
	bytes   []byte
	letters []uint8
	tries   int
}

var lanes = sync.Pool{New: func() any { return &lane{bytes: make([]byte, 0, 4096), letters: make([]uint8, 0, 4096)} }}

// sureProof and sureScore together put a wrong answer at about one in a
// billion.
const (
	sureScore = 3
	sureTotal = 9
)

// fastSolve returns the answer if there is one that can't be doubted.
func fastSolve(text string, maxDepth int) (Result, bool) {
	if len(text) > 100_000 {
		return Result{}, false
	}
	l := lanes.Get().(*lane)
	defer lanes.Put(l)
	l.tries = 0
	return l.follow(node{text: text}, maxDepth)
}

func (l *lane) follow(n node, depth int) (Result, bool) {
	text := strings.TrimSpace(n.text)
	if len(text) < 6 || depth == 0 || l.tries > 40 {
		return Result{}, false
	}
	l.tries++
	shape := cipher.ShapeOf(text)
	var next [4]node // decodings that aren't English but look right
	waiting := 0

	for i := range cipher.QuickCodes {
		q := &cipher.QuickCodes[i]
		if !q.Fits(shape) {
			continue
		}
		b, ok := q.Decode(l.bytes[:0], text)
		l.bytes = b[:0]
		if !ok || len(b) < 4 {
			continue
		}
		e := q.Encoding()
		proof := 0.43 * float64(len(b))
		if e.Raw == nil {
			proof = 0.25 * float64(len(b))
		}
		english := l.reads(b)
		if !english && (proof < 4 || waiting == len(next)) {
			continue
		}
		m := n.then(e.Name, string(b), e.Cost-0.2, math.Min(proof, information(text)))
		if english {
			extra := 0.0
			if q.Plainly {
				extra = 3
			}
			if r, ok := sure(m, extra); ok {
				return r, true
			}
		}
		if waiting < len(next) {
			next[waiting] = m
			waiting++
		}
	}

	// The rest of the encodings, by way of their full decoders.
	for i := range cipher.Encodings {
		e := &cipher.Encodings[i]
		if e.Slow || !e.Fits(shape) || e.Name == "bacon" && shape.Kinds() > 4 {
			continue
		}
		// An encoding with several readings is only settled by its best one.
		var best Result
		found := false
		for alt, d := range e.Decode(text) {
			if len(d) < 4 || d == n.text {
				continue
			}
			l.bytes = append(l.bytes[:0], d...)
			if !l.reads(l.bytes) && !isLink(d) && !isFlag(d) {
				continue
			}
			op := e.Name
			if alt > 0 {
				op += " #" + strconv.Itoa(alt+1)
			}
			r, ok := sure(n.then(op, d, e.Cost-0.2-0.4*float64(alt), math.Min(information(text), proofOf(e, text, d))), form[e.Name])
			if ok && (!found || r.Score > best.Score) {
				best, found = r, true
			}
		}
		if found {
			return best, true
		}
	}
	if r, ok := l.shifts(n, text); ok {
		return r, true
	}
	for _, m := range next[:waiting] {
		if r, ok := l.follow(m, depth-1); ok {
			return r, true
		}
	}
	return Result{}, false
}

// shifts tries Caesar, Atbash and plain reversal, which are quick to rule out.
func (l *lane) shifts(n node, text string) (Result, bool) {
	p := l.letters[:0]
	other := 0
	for i := range len(text) {
		if x := text[i] | 0x20; x >= 'a' && x <= 'z' {
			p = append(p, x-'a')
		} else if text[i] != ' ' && text[i] != '\n' {
			other++
		}
	}
	defer func() { l.letters = p[:0] }()
	if len(p) < 8 || len(p) > 5000 || 10*len(p) < 8*(len(p)+other) || other > 0 && (clumps(text) > 0 || oddities(text) > 0) {
		return Result{}, false
	}
	m := min(len(p), 200)
	limit := -1.2 * float64(m-3)
	if lang.Quick(p[:m]) > limit {
		return Result{}, false // it may be English already
	}
	best, at := math.Inf(-1), 0
	var buf [200]uint8
	try := func(k int) {
		if v := lang.Quick(buf[:m]); v > best {
			best, at = v, k
		}
	}
	for k := 1; k < 26; k++ {
		for i, c := range p[:m] {
			c += uint8(26 - k)
			if c >= 26 {
				c -= 26
			}
			buf[i] = c
		}
		try(k)
	}
	for i, c := range p[:m] {
		buf[i] = 25 - c
	}
	try(26)
	for i := range m {
		buf[i] = p[len(p)-1-i]
	}
	try(27)
	if best < limit {
		return Result{}, false
	}
	var v node
	switch {
	case at == 26:
		v = n.then("atbash", apply(cipher.AtbashMap(), text), -1, 0)
	case at == 27:
		v = n.then("reverse", cipher.ReverseText(n.text), -1.2, 0)
	default:
		cost := -0.7 - math.Log10(25)
		if at == 13 {
			cost = -0.8
		}
		v = n.then("caesar "+strconv.Itoa(at), apply(cipher.CaesarMap(at), text), cost, 0)
	}
	r, ok := sure(v, sureTotal)
	return r, ok && r.Score >= stopAt+1
}

// reads is a quick look at whether bytes could be English, a link or a flag.
func (l *lane) reads(b []byte) bool {
	p := l.letters[:0]
	spaces := 0
	for _, c := range b {
		if x := c | 0x20; x >= 'a' && x <= 'z' {
			p = append(p, x-'a')
		} else if c == ' ' || c == '\n' {
			spaces++
		}
	}
	l.letters = p[:0]
	if len(p) < 6 || 10*len(p) < 6*(len(b)-spaces) {
		return false
	}
	return lang.Quick(p) > -1.25*float64(len(p)-3) || strings.Contains(string(b[:min(12, len(b))]), "://") || b[len(b)-1] == '}'
}

// sure scores an answer the way the full search does, and accepts it only when
// there is no room for doubt. extra is evidence the encoding's own form gives.
func sure(n node, extra float64) (Result, bool) {
	s := searcher{}
	s.judge(n)
	if len(s.results) == 0 {
		return Result{}, false
	}
	r := s.results[0]
	if r.Kind == "code" || r.Score < sureScore || r.Score+n.proof+extra < sureTotal || scrambled(r.letters) {
		return Result{}, false
	}
	return r, true
}

func apply(m cipher.Map, text string) string {
	return cipher.Overlay(text, m.Apply(cipher.Letters(text)))
}
