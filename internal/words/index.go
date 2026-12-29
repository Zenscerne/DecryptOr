// Package words finds words and phrases: by pattern, by regular expression, or
// by rearranging letters.
package words

import (
	"bytes"
	"math"
	"slices"
)

// Symbols are 0-25 for letters, 26-35 for digits and 36 for a space. A regular
// expression also sees where the text starts and ends.
const (
	space   = 36
	begin   = 37
	end     = 38
	symbols = 39
)

func symbolOf(c byte) int {
	switch {
	case c >= 'a' && c <= 'z':
		return int(c - 'a')
	case c >= '0' && c <= '9':
		return int(c-'0') + 26
	case c == ' ':
		return space
	}
	return -1
}

const symbolText = "abcdefghijklmnopqrstuvwxyz0123456789 "

// An index holds phrases and how common each is. Phrases that begin alike share
// their beginnings and phrases that end alike share their endings, so it is a
// graph: a position in it is where a run of edges starts, and each edge is one
// more letter.
type index struct {
	edges []edge
	ahead []uint32 // by run: what can still come (see bitOf and farther)
	root  uint32
	size  int
	total float64 // the words of text it was counted from, as a log
	top   uint8   // the greatest weight of all
}

const (
	lastEdge = 0x80
	noTarget = math.MaxUint32
	perTen   = 10 // steps of weight for each tenfold change in frequency
)

// An edge is one more letter. Everything about it sits together, because
// fetching it from memory takes most of the time a search needs.
type edge struct {
	target uint32 // where the run after this letter starts, or noTarget
	sym    uint8  // the letter, plus lastEdge on the last edge of a run
	term   uint8  // weight of the phrase that ends here, 0 if none does
	best   uint8  // the greatest weight anywhere past here
}

// The top four bits of ahead say how many letters and digits can still come at
// most, rounded up to one of these.
var farther = [16]uint8{0, 1, 2, 3, 4, 5, 6, 7, 8, 10, 12, 15, 19, 25, 35, 255}

const aheadSet = 1<<28 - 1

func farBits(n uint8) uint32 {
	k := uint32(0)
	for farther[k] < n {
		k++
	}
	return k << 28
}

func (x *index) far(at uint32) uint8 { return farther[x.ahead[at]>>28] }

// bitOf packs a set of symbols into 32 bits, with all the digits as one.
func bitOf(set uint64) uint32 {
	b := uint32(set & letterSet)
	if set&digitSet != 0 {
		b |= 1 << 26
	}
	if set&(1<<space) != 0 {
		b |= 1 << 27
	}
	return b
}

// Weigh turns a count into the weight stored for it.
func Weigh(count float64) uint8 {
	return uint8(max(1, min(250, 1+math.Round(perTen*math.Log10(max(1, count))))))
}

func (x *index) logP(w uint8) float32 { return float32(float64(w-1)/perTen - x.total) }

// Entry is a phrase in lower case, and how often it was seen.
type Entry struct {
	Text   string
	Weight uint8
}

// A Builder makes an index out of phrases that are given in order.
type Builder struct {
	x    *index
	runs [][]edge // runs[i] is what follows the first i letters
	prev string
	seen []uint32 // hash table of runs, by where they start plus one
	many int
}

func NewBuilder() *Builder {
	return &Builder{x: &index{}, runs: make([][]edge, 1, 64), seen: make([]uint32, 1<<16)}
}

func (b *Builder) hash(at int, run []edge) uint32 {
	h := uint64(14695981039346656037)
	mix := func(v uint64) {
		h = (h ^ v) * 1099511628211
		h ^= h >> 29
	}
	if run != nil {
		for _, e := range run {
			mix(uint64(e.sym)<<40 | uint64(e.term)<<32 | uint64(e.target))
		}
	} else {
		for ; ; at++ {
			mix(uint64(b.x.edges[at].sym&^lastEdge)<<40 | uint64(b.x.edges[at].term)<<32 | uint64(b.x.edges[at].target))
			if b.x.edges[at].sym&lastEdge != 0 {
				break
			}
		}
	}
	return uint32(h ^ h>>32)
}

// save stores a run, or finds the same one from before.
func (b *Builder) save(run []edge) uint32 {
	x := b.x
	if len(run) == 0 {
		return noTarget
	}
	if b.many*3 > len(b.seen)*2 {
		old := b.seen
		b.seen = make([]uint32, 2*len(old))
		for _, at := range old {
			if at == 0 {
				continue
			}
			k := b.hash(int(at-1), nil) & uint32(len(b.seen)-1)
			for b.seen[k] != 0 {
				k = (k + 1) & uint32(len(b.seen)-1)
			}
			b.seen[k] = at
		}
	}
	k := b.hash(0, run) & uint32(len(b.seen)-1)
	for ; b.seen[k] != 0; k = (k + 1) & uint32(len(b.seen)-1) {
		at := int(b.seen[k] - 1)
		same := at+len(run) <= len(x.edges)
		for i := 0; same && i < len(run); i++ {
			e, j := run[i], at+i
			same = x.edges[j].sym&^lastEdge == e.sym && x.edges[j].term == e.term && x.edges[j].target == e.target && (x.edges[j].sym&lastEdge != 0) == (i == len(run)-1)
		}
		if same {
			return uint32(at)
		}
	}
	at := uint32(len(x.edges))
	for i, e := range run {
		s := e.sym
		if i == len(run)-1 {
			s |= lastEdge
		}
		x.edges = append(x.edges, edge{target: e.target, sym: s, term: e.term})
	}
	b.seen[k] = at + 1
	b.many++
	return at
}

func (b *Builder) shut(depth int) {
	for len(b.runs)-1 > depth {
		at := b.save(b.runs[len(b.runs)-1])
		b.runs = b.runs[:len(b.runs)-1]
		up := b.runs[len(b.runs)-1]
		up[len(up)-1].target = at
	}
}

// Add takes the next phrase, which must come after the one before.
func (b *Builder) Add(text string, weight uint8) {
	n := 0
	for n < len(b.prev) && n < len(text) && b.prev[n] == text[n] {
		n++
	}
	b.shut(n)
	for i := n; i < len(text); i++ {
		e := edge{sym: uint8(symbolOf(text[i])), target: noTarget}
		if i == len(text)-1 {
			e.term = weight
		}
		b.runs[i] = append(b.runs[i], e)
		if len(b.runs) < cap(b.runs) {
			b.runs = b.runs[:len(b.runs)+1]
			b.runs[i+1] = b.runs[i+1][:0]
		} else {
			b.runs = append(b.runs, nil)
		}
	}
	b.prev = text
	b.x.size++
}

// Pack gives the stored form of one part (see Join). total is the log of how many words of text the
// weights come from.
func (b *Builder) Pack(total float64) []byte {
	b.shut(0)
	b.x.root, b.x.total = b.save(b.runs[0]), total
	b.seen = nil
	return b.x.store()
}

// Pack builds the stored form of an index. Entries must be sorted, without
// repeats.
func Pack(entries []Entry, total float64) []byte {
	b := NewBuilder()
	for _, e := range entries {
		b.Add(e.Text, e.Weight)
	}
	return Join(b.Pack(total))
}

// finish works out what can be known about each run from the ones after it.
func (x *index) finish() {
	n := len(x.edges)
	top, reach := make([]uint8, n), make([]uint8, n) // of the run starting here: greatest weight, most letters
	start, most := 0, uint8(0)
	ahead, far := uint32(0), uint8(0)
	for i := range x.edges {
		b := x.edges[i].term
		if t := x.edges[i].target; t != noTarget {
			b = max(b, top[t])
			ahead |= x.ahead[t] & aheadSet
		}
		c := x.edges[i].sym &^ lastEdge
		ahead |= bitOf(1 << c)
		long := uint8(0)
		if x.edges[i].target != noTarget {
			long = reach[x.edges[i].target]
		}
		if c != space {
			long++
		}
		far = max(far, long)
		x.edges[i].best = b
		most = max(most, b)
		if x.edges[i].sym&lastEdge != 0 {
			top[start] = most
			x.top = max(x.top, most)
			x.ahead[start], reach[start] = ahead|farBits(far), far
			start, most, ahead, far = i+1, 0, 0, 0
		}
	}
}

// each calls fn with every phrase, until it returns false.
func (x *index) each(fn func(text []byte, w uint8) bool) {
	var buf [256]byte
	var walk func(at uint32, n int) bool
	walk = func(at uint32, n int) bool {
		for i := at; ; i++ {
			buf[n] = symbolText[x.edges[i].sym&^lastEdge]
			if x.edges[i].term > 0 && !fn(buf[:n+1], x.edges[i].term) {
				return false
			}
			if x.edges[i].target != noTarget && !walk(x.edges[i].target, n+1) {
				return false
			}
			if x.edges[i].sym&lastEdge != 0 {
				return true
			}
		}
	}
	walk(x.root, 0)
}

// weight is how common a phrase is, or 0 if it isn't there.
func (x *index) weight(s string) uint8 {
	at := x.root
	for i := range len(s) {
		c := symbolOf(s[i])
		if at == noTarget || c < 0 {
			return 0
		}
		for ; int(x.edges[at].sym&^lastEdge) != c; at++ {
			if x.edges[at].sym&lastEdge != 0 {
				return 0
			}
		}
		if i == len(s)-1 {
			return x.edges[at].term
		}
		at = x.edges[at].target
	}
	return 0
}

func sortEntries(e []Entry) {
	slices.SortFunc(e, func(a, b Entry) int { return bytes.Compare([]byte(a.Text), []byte(b.Text)) })
}
