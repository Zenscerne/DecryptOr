package words

import (
	"math"
	"slices"
	"time"
)

// Match is one result. Score is the log of how often it turns up: a phrase at
// -6 is one in a million.
type Match struct {
	Text  string  `json:"text"`
	Score float64 `json:"score"`
	Parts int     `json:"parts"` // phrases joined to make it; 1 if it is a known phrase
}

// Found is what a search came back with.
type Found struct {
	Matches []Match       `json:"matches"`
	More    bool          `json:"more"` // there are others past the limit
	Cut     bool          `json:"cut"`  // it ran out of time or room
	Took    time.Duration `json:"-"`
}

// Limits says when to give up.
type Limits struct {
	Max   int
	Time  time.Duration
	Stop  func() bool
	Known bool // only phrases that are known, and none that are joined
}

func (l *Limits) fill() {
	if l.Max <= 0 {
		l.Max = 100
	}
	if l.Time <= 0 {
		l.Time = 20 * time.Second
	}
	if l.Stop == nil {
		l.Stop = func() bool { return false }
	}
}

// step is one letter along the way to a match.
type step struct {
	bound float32 // the best score anything from here can reach
	at    uint32  // the run of edges to look at next, or which ending to take
	state int32   // what is left of the pattern
	from  int32   // the step before, or -1
	sym   uint8
	kind  uint8
	depth uint8
	base  float32 // joining: the score of the phrase before
}

const (
	reading  = iota
	finished // a whole match
	joining  // a phrase, to be followed by the endings of another stream
)

const (
	maxSteps = 24_000_000
	hopeless = -200 // nothing worth showing scores this low
	splice   = -5   // for joining two phrases that were never seen together
)

type searcher struct {
	x       *index
	m       *machine
	join    bool // phrases may be joined together
	skip    bool // spaces are invisible to the pattern
	regex   bool
	accept  func(string) bool
	streams map[int32]*stream
	count   int // steps taken by all streams
	until   time.Time
	stop    func() bool
	most    int // steps allowed, if not the usual limit
	cut     bool
}

// A stream gives everything that matches one state, best first, only as far as
// it is asked. When phrases are joined, what can follow depends on the state
// and not on what came before, so every opening shares the same stream.
type stream struct {
	s     *searcher
	steps steps
	heap  []turn
	items []Match
	seen  map[string]bool
	begun marks
	bound float32 // nothing still to come is better than this
	busy  bool
}

// Steps are kept in blocks, because a long search makes millions of them and
// copying them to a larger slice would need twice the memory.
type steps struct {
	blocks []*[1 << blockBits]step
	n      int32
}

const blockBits = 10

func (l *steps) at(i int32) *step { return &l.blocks[i>>blockBits][i&(1<<blockBits-1)] }

func (l *steps) add(x step) int32 {
	i := l.n
	if int(i>>blockBits) == len(l.blocks) {
		l.blocks = append(l.blocks, new([1 << blockBits]step))
	}
	*l.at(i) = x
	l.n++
	return i
}

// A turn is a step in the heap and when it is due, in one number. From the top:
// the best bound comes first, and among equals whole matches and then the
// longest, which finishes matches sooner and keeps the heap small. The rest is
// the number of the step.
type turn uint64

const (
	stepBits  = 25
	depthBits = 7
	stepLimit = 1 << stepBits
)

func (x *step) turn(i int32) turn {
	b := math.Float32bits(x.bound)
	if b>>31 == 1 {
		b = ^b
	} else {
		b |= 1 << 31
	}
	kind := [...]turn{reading: 1, finished: 2, joining: 0}[x.kind&3]
	return (turn(b>>2)<<2|kind)<<(depthBits+stepBits) | turn(min(x.depth, 1<<depthBits-1))<<stepBits | turn(i)
}

func (w turn) step() int32 { return int32(w & (stepLimit - 1)) }

func (s *searcher) from(state int32) *stream {
	if t := s.streams[state]; t != nil {
		return t
	}
	t := &stream{s: s, seen: map[string]bool{}, bound: s.x.logP(s.x.top)}
	if s.streams == nil {
		s.streams = map[int32]*stream{}
	}
	s.streams[state] = t
	t.push(step{at: s.x.root, state: state, from: -1, sym: begin, bound: t.bound})
	return t
}

func (t *stream) push(x step) {
	t.s.count++
	t.sift(t.steps.add(x))
}

func (t *stream) sift(at int32) {
	w := t.steps.at(at).turn(at)
	h := append(t.heap, w)
	i := len(h) - 1
	for i > 0 {
		up := (i - 1) / 4
		if w <= h[up] {
			break
		}
		h[i] = h[up]
		i = up
	}
	h[i] = w
	t.heap = h
}

func (t *stream) pop() int32 {
	h := t.heap
	top := h[0].step()
	n := len(h) - 1
	w := h[n]
	h = h[:n]
	for i := 0; n > 0; {
		c := 4*i + 1
		if c >= n {
			h[i] = w
			break
		}
		best, most := c, h[c]
		for k, o := range h[c+1 : min(c+4, n)] {
			if o > most {
				best, most = c+1+k, o
			}
		}
		if most <= w {
			h[i] = w
			break
		}
		h[i] = h[best]
		i = best
	}
	t.heap = h
	return top
}

// marks is a set of the numbers that mark makes, which are well mixed already.
type marks struct {
	slots []uint64
	n     int
}

// add says whether k is new.
func (m *marks) add(k uint64) bool {
	if k == 0 {
		k = 1 // 0 is an empty slot
	}
	if 2*m.n >= len(m.slots) {
		old := m.slots
		m.slots, m.n = make([]uint64, max(64, 4*len(old))), 0
		for _, o := range old {
			if o != 0 {
				m.add(o)
			}
		}
	}
	for i := k; ; i++ {
		switch at := &m.slots[i&uint64(len(m.slots)-1)]; *at {
		case k:
			return false
		case 0:
			*at = k
			m.n++
			return true
		}
	}
}

// mark is a number for the text of a step and a state of the pattern.
func (t *stream) mark(i, state int32) uint64 {
	h := uint64(state) * 0x9e3779b97f4a7c15
	for ; i >= 0; i = t.steps.at(i).from {
		h = (h ^ uint64(t.steps.at(i).sym)) * 0xff51afd7ed558ccd
		h ^= h >> 32
	}
	return h
}

func (t *stream) text(i int32) string {
	var b []byte
	for ; i >= 0; i = t.steps.at(i).from {
		if t.steps.at(i).sym < begin {
			b = append(b, symbolText[t.steps.at(i).sym])
		}
	}
	slices.Reverse(b)
	return string(b)
}

func (t *stream) add(m Match) bool {
	if t.seen[m.Text] || t.s.accept != nil && !t.s.accept(m.Text) {
		return false
	}
	t.seen[m.Text] = true
	t.items = append(t.items, m)
	return true
}

func (t *stream) over() bool { return len(t.heap) == 0 }

// advance works until there is one more item, or until nothing to come could
// score above floor.
func (t *stream) advance(floor float32) {
	s, x, m := t.s, t.s.x, t.s.m
	t.busy = true
	defer func() { t.busy = false }()
	for !t.over() && !s.cut {
		i := t.pop()
		p := *t.steps.at(i)
		t.bound = p.bound
		if p.bound < floor {
			t.sift(i)
			return
		}
		if s.count&1023 == 0 && (time.Now().After(s.until) || s.stop()) || s.count > maxSteps || t.steps.n > stepLimit-1<<12 || s.most > 0 && s.count > s.most || m.full {
			s.cut = true
			return
		}
		s.count++
		switch p.kind {
		case finished:
			if t.add(Match{t.text(p.from), float64(p.bound), 1}) {
				return
			}
			continue
		case joining:
			rest := s.from(p.state)
			n := int(p.at)
			fresh := false
			switch {
			case n < len(rest.items):
				r := rest.items[n]
				if b := p.base + float32(r.Score); b < p.bound-0.0005 { // not its turn yet
					break
				}
				fresh = t.add(Match{t.text(p.from) + r.Text, float64(p.base) + r.Score, r.Parts + 1})
				p.at++
				n++
			case rest.busy:
				// It is waiting for a stream that is waiting for this one. That one
				// has to get further first.
				if b := p.base + rest.bound; b >= p.bound-0.001 {
					p.bound = b
					*t.steps.at(i) = p
					t.sift(i)
					t.bound = min(t.bound, b)
					return
				}
			case rest.over():
				continue
			default:
				below := float32(hopeless)
				if len(t.heap) > 0 {
					below = t.steps.at(t.heap[0].step()).bound
				}
				rest.advance(below - p.base - 0.001) // past any rounding
			}
			p.bound = p.base + rest.bound
			if n < len(rest.items) {
				p.bound = p.base + float32(rest.items[n].Score)
			}
			if p.bound > hopeless && (n < len(rest.items) || rest.busy || !rest.over()) {
				*t.steps.at(i) = p
				t.sift(i)
			}
			if fresh {
				return
			}
			continue
		}
		for run := x.edges[p.at:]; ; run = run[1:] {
			e := &run[0]
			c := int(e.sym &^ lastEdge)
			state := p.state
			if c != space || !s.skip {
				state = m.after(state, c)
			}
			if state != never && p.depth < 250 {
				t.read(i, e, state, p.depth+1)
			}
			if e.sym&lastEdge != 0 {
				break
			}
		}
	}
	if t.over() {
		t.bound = hopeless
	}
}

// read follows one edge, which leaves the pattern in the given state.
func (t *stream) read(from int32, e *edge, state int32, depth uint8) {
	s, x, m := t.s, t.s.x, t.s.m
	c := e.sym &^ lastEdge
	if next := e.target; next != noTarget {
		// Can this phrase still supply what the pattern needs? If not, only
		// joining on another phrase can.
		bound := x.logP(e.best)
		n := &m.nodes[state]
		enough := n.must&^x.ahead[next] == 0 && n.lo <= int32(x.far(next))
		if !enough {
			bound += x.logP(x.top) + splice
		}
		if enough || s.join {
			t.push(step{bound: bound, at: next, state: state, from: from, sym: c, depth: depth})
		}
	}
	w := e.term
	if w == 0 {
		return
	}
	score := x.logP(w)
	here := int32(-1)
	mark := func(sym uint8, from int32) int32 {
		return t.steps.add(step{from: from, sym: sym})
	}
	last := state
	if s.regex {
		last = m.after(state, end)
	}
	if m.nodes[last].null {
		here = mark(c, from)
		t.push(step{kind: finished, bound: score, from: here})
	}
	if !s.join {
		return
	}
	next := m.after(state, space)
	if next == never || m.nodes[next].lo >= endless {
		return
	}
	if here < 0 {
		here = mark(c, from)
	}
	k := t.mark(here, next)
	if !t.begun.add(k) {
		return
	}
	rest := s.from(next)
	b := rest.bound
	if len(rest.items) > 0 {
		b = float32(rest.items[0].Score)
	} else if rest.over() && !rest.busy {
		return
	}
	t.push(step{kind: joining, bound: score + splice + b, base: score + splice, state: next, from: mark(space, here), depth: depth})
}

func (s *searcher) run(start int32, lim Limits) Found {
	lim.fill()
	t0 := time.Now()
	s.until, s.stop = t0.Add(lim.Time), lim.Stop
	out := Found{Matches: []Match{}}
	if s.regex {
		start = s.m.after(start, begin)
	}
	if start == never {
		return out
	}
	t := s.from(start)
	for len(t.items) <= lim.Max && !t.over() && !s.cut {
		t.advance(hopeless)
	}
	out.Matches = append(out.Matches, t.items[:min(len(t.items), lim.Max)]...)
	out.More = len(t.items) > lim.Max
	out.Cut = s.cut && !out.More
	out.Took = time.Since(t0)
	return out
}
