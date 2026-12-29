package words

import (
	"encoding/binary"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
)

// A machine holds expressions, each stored once. What is left of an expression
// after reading one symbol is another expression, so the machine doubles as a
// state machine that is only built where the search goes.
type machine struct {
	nodes []node
	ids   map[string]int32
	key   []byte
	full  bool
}

type kind uint8

const (
	kNever kind = iota // matches nothing at all
	kEmpty             // matches the empty text
	kSet               // one symbol out of a set
	kCat
	kAlt
	kAnd
	kStar
	kMix // its parts, in any order
	kNot // anything its part doesn't match
)

type node struct {
	kind   kind
	null   bool // matches the empty text
	lo, hi int32
	set    uint64
	must   uint32 // symbols it can't do without
	kids   []int32
	next   *[symbols]int32
}

const (
	never, empty int32 = 0, 1
	endless            = 1 << 20
	maxNodes           = 3_000_000
)

var errComplex = errors.New("that pattern is too complicated: try a shorter anagram or fewer parts joined by &")

func newMachine() *machine {
	m := &machine{ids: map[string]int32{}}
	m.add(node{kind: kNever, lo: endless, hi: -1})
	m.add(node{kind: kEmpty, null: true})
	return m
}

func (m *machine) add(n node) int32 {
	b := append(m.key[:0], byte(n.kind))
	b = binary.LittleEndian.AppendUint64(b, n.set)
	for _, k := range n.kids {
		b = binary.LittleEndian.AppendUint32(b, uint32(k))
	}
	m.key = b
	if id, ok := m.ids[string(b)]; ok {
		return id
	}
	if len(m.nodes) >= maxNodes {
		m.full = true
		return never
	}
	id := int32(len(m.nodes))
	n.kids = slices.Clone(n.kids)
	m.nodes = append(m.nodes, n)
	m.ids[string(b)] = id
	return id
}

func (m *machine) oneOf(set uint64) int32 {
	if set == 0 {
		return never
	}
	n := node{kind: kSet, set: set, lo: 1, hi: 1}
	if b := bitOf(set); b&(b-1) == 0 && set&(1<<begin|1<<end) == 0 {
		n.must = b
	}
	if set&^(1<<space|1<<begin|1<<end) == 0 {
		n.hi = 0
	}
	if set&(1<<space|1<<begin|1<<end) != 0 {
		n.lo = 0
	}
	return m.add(n)
}

func (m *machine) cat(a, b int32) int32 {
	switch {
	case a == never || b == never:
		return never
	case a == empty:
		return b
	case b == empty:
		return a
	}
	if x := m.nodes[a]; x.kind == kCat {
		return m.cat(x.kids[0], m.cat(x.kids[1], b))
	}
	x, y := &m.nodes[a], &m.nodes[b]
	return m.add(node{kind: kCat, kids: []int32{a, b}, null: x.null && y.null, lo: min(endless, x.lo+y.lo), hi: min(endless, x.hi+y.hi), must: x.must | y.must})
}

func (m *machine) alt(list ...int32) int32 {
	var kids []int32
	set := uint64(0)
	var take func(id int32)
	take = func(id int32) {
		switch n := m.nodes[id]; n.kind {
		case kNever:
		case kSet:
			set |= n.set
		case kAlt:
			for _, k := range n.kids {
				take(k)
			}
		default:
			kids = append(kids, id)
		}
	}
	for _, id := range list {
		take(id)
	}
	if set != 0 {
		kids = append(kids, m.oneOf(set))
	}
	slices.Sort(kids)
	kids = slices.Compact(kids)
	switch len(kids) {
	case 0:
		return never
	case 1:
		return kids[0]
	}
	n := node{kind: kAlt, kids: kids, lo: endless, hi: -1, must: ^uint32(0)}
	for _, k := range kids {
		x := &m.nodes[k]
		n.null, n.lo, n.hi = n.null || x.null, min(n.lo, x.lo), max(n.hi, x.hi)
		n.must &= x.must
	}
	return m.add(n)
}

func (m *machine) and(list ...int32) int32 {
	var kids []int32
	n := node{kind: kAnd, null: true, hi: endless}
	for _, id := range list {
		if m.nodes[id].kind == kAnd {
			kids = append(kids, m.nodes[id].kids...)
		} else {
			kids = append(kids, id)
		}
	}
	slices.Sort(kids)
	kids = slices.Compact(kids)
	for _, k := range kids {
		x := &m.nodes[k]
		if x.kind == kNever {
			return never
		}
		if x.kind == kNot && x.kids[0] == never && len(kids) > 1 {
			return m.and(slices.DeleteFunc(kids, func(i int32) bool { return i == k })...) // it allows everything
		}
		n.null, n.lo, n.hi = n.null && x.null, max(n.lo, x.lo), min(n.hi, x.hi)
		n.must |= x.must
	}
	if n.lo > n.hi { // no length suits both
		return never
	}
	if len(kids) == 1 {
		return kids[0]
	}
	n.kids = kids
	return m.add(n)
}

func (m *machine) not(a int32) int32 {
	if m.nodes[a].kind == kNot {
		return m.nodes[a].kids[0]
	}
	return m.add(node{kind: kNot, kids: []int32{a}, null: !m.nodes[a].null, hi: endless})
}

func (m *machine) star(a int32) int32 {
	if a == never || a == empty || m.nodes[a].kind == kStar {
		return max(a, empty)
	}
	n := node{kind: kStar, kids: []int32{a}, null: true, hi: endless}
	if m.nodes[a].hi == 0 {
		n.hi = 0
	}
	return m.add(n)
}

func (m *machine) mix(parts []int32) int32 {
	parts = slices.DeleteFunc(slices.Clone(parts), func(p int32) bool { return p == empty })
	switch len(parts) {
	case 0:
		return empty
	case 1:
		return parts[0]
	}
	slices.Sort(parts)
	n := node{kind: kMix, kids: parts, null: true}
	for _, p := range parts {
		x := &m.nodes[p]
		if x.kind == kNever {
			return never
		}
		n.null, n.lo, n.hi = n.null && x.null, min(endless, n.lo+x.lo), min(endless, n.hi+x.hi)
		n.must |= x.must
	}
	return m.add(n)
}

func (m *machine) times(a int32, least, most int) int32 {
	out := empty
	if most < 0 {
		out = m.star(a)
	}
	for i := least; i < most; i++ {
		out = m.alt(empty, m.cat(a, out))
	}
	for range least {
		out = m.cat(a, out)
	}
	return out
}

// after is what remains of an expression once it has read c.
func (m *machine) after(id int32, c int) int32 {
	n := &m.nodes[id]
	if n.next == nil {
		if n.kind <= kEmpty {
			return never
		}
		n.next = new([symbols]int32)
		for i := range n.next {
			n.next[i] = -1
		}
	}
	if r := n.next[c]; r >= 0 {
		return r
	}
	next, kids := n.next, n.kids // m.nodes may move while we work
	out := never
	switch n.kind {
	case kSet:
		if n.set>>c&1 == 1 {
			out = empty
		}
	case kCat:
		both := m.nodes[kids[0]].null
		out = m.cat(m.after(kids[0], c), kids[1])
		if both {
			out = m.alt(out, m.after(kids[1], c))
		}
	case kAlt:
		list := make([]int32, 0, len(kids))
		for _, k := range kids {
			if a := m.after(k, c); a != never {
				list = append(list, a)
			}
		}
		out = m.alt(list...)
	case kAnd:
		list := make([]int32, 0, len(kids))
		for _, k := range kids {
			a := m.after(k, c)
			if a == never {
				list = nil
				break
			}
			list = append(list, a)
		}
		if list != nil {
			out = m.and(list...)
		}
	case kStar:
		out = m.cat(m.after(kids[0], c), id)
	case kNot:
		out = m.not(m.after(kids[0], c))
	case kMix:
		var list []int32
		for i, k := range kids {
			if i > 0 && k == kids[i-1] {
				continue
			}
			rest := int32(-1)
			without := func() int32 {
				if rest < 0 {
					rest = m.mix(slices.Concat(kids[:i], kids[i+1:]))
				}
				return rest
			}
			if a := m.after(k, c); a != never {
				list = append(list, m.cat(a, without()))
			}
			if m.nodes[k].null { // or leave this part out
				list = append(list, m.after(without(), c))
			}
		}
		out = m.alt(list...)
	}
	next[c] = out
	return out
}

// ---- reading a pattern ----

const (
	letterSet    = 1<<26 - 1
	digitSet     = (1<<10 - 1) << 26
	vowelSet     = 1<<0 | 1<<4 | 1<<8 | 1<<14 | 1<<20
	consonantSet = letterSet &^ vowelSet
	everySet     = letterSet | digitSet | 1<<space
)

type patternError struct {
	at  int
	msg string
}

func (e patternError) Error() string { return e.msg }

type parser struct {
	m      *machine
	src    string
	at     int
	quoted bool
	depth  int
}

// parsePattern reads Nutrimatic's language.
func parsePattern(m *machine, src string) (id int32, err error) {
	defer func() {
		switch x := recover().(type) {
		case nil:
		case patternError:
			err = x
		default:
			panic(x)
		}
	}()
	src = strings.NewReplacer("“", `"`, "”", `"`, "‹", "<", "›", ">", "–", "-", "…", "...").Replace(strings.TrimSpace(src))
	if src == "" {
		return never, errors.New("type a pattern first")
	}
	p := &parser{m: m, src: src}
	id = p.either()
	if p.at < len(p.src) {
		p.fail("there is a %q with nothing to close", p.src[p.at])
	}
	if m.full {
		return never, errComplex
	}
	return id, nil
}

func (p *parser) fail(format string, args ...any) {
	panic(patternError{p.at, fmt.Sprintf(format, args...)})
}

func (p *parser) peek() byte {
	if p.at < len(p.src) {
		return p.src[p.at]
	}
	return 0
}

func (p *parser) either() int32 {
	if p.depth++; p.depth > 200 {
		p.fail("there are too many brackets inside each other")
	}
	list := []int32{p.both()}
	for p.peek() == '|' {
		p.at++
		list = append(list, p.both())
	}
	p.depth--
	return p.m.alt(list...)
}

func (p *parser) both() int32 {
	list := []int32{p.run()}
	for p.peek() == '&' {
		p.at++
		list = append(list, p.run())
	}
	if len(list) == 1 {
		return list[0]
	}
	return p.m.and(list...)
}

func (p *parser) run() int32 {
	var list []int32
	for p.at < len(p.src) {
		if strings.IndexByte("|&)>", p.peek()) >= 0 || p.peek() == '"' && p.quoted {
			break
		}
		list = append(list, p.piece())
	}
	out := empty
	for i := len(list) - 1; i >= 0; i-- {
		out = p.m.cat(list[i], out)
	}
	return out
}

func (p *parser) piece() int32 {
	a := p.atom()
	for {
		switch p.peek() {
		case '*':
			a = p.m.star(a)
		case '+':
			a = p.m.cat(a, p.m.star(a))
		case '?':
			a = p.m.alt(a, empty)
		case '{':
			stop := strings.IndexByte(p.src[p.at:], '}')
			if stop < 0 {
				p.fail("a { needs a }")
			}
			lo, hi, two := strings.Cut(p.src[p.at+1:p.at+stop], ",")
			least, err := strconv.Atoi(strings.TrimSpace(lo))
			if strings.TrimSpace(lo) == "" && two {
				least, err = 0, nil
			}
			most := least
			if hi = strings.TrimSpace(hi); two && hi == "" {
				most = -1
			} else if two && err == nil {
				most, err = strconv.Atoi(hi)
			}
			if err != nil || least < 0 || least > 100 || most > 100 || most >= 0 && most < least {
				p.fail("{%s} should be a count such as {3}, {2,5} or {4,}, up to 100", p.src[p.at+1:p.at+stop])
			}
			a = p.m.times(a, least, most)
			p.at += stop
		default:
			return a
		}
		p.at++
	}
}

// one matches a symbol. Outside quotes a new word may begin before any symbol.
func (p *parser) one(set uint64) int32 {
	x := p.m.oneOf(set)
	if p.quoted || set == 1<<space {
		return x
	}
	return p.m.cat(p.m.alt(p.m.oneOf(1<<space), empty), x)
}

func (p *parser) atom() int32 {
	c := p.peek()
	p.at++
	switch c {
	case '"':
		p.quoted = true
		x := p.either()
		if p.peek() != '"' {
			p.fail(`a " needs another " to close it`)
		}
		p.at++
		p.quoted = false
		return x
	case '(':
		x := p.either()
		if p.peek() != ')' {
			p.fail("a ( needs a )")
		}
		p.at++
		return x
	case '<':
		var parts []int32
		for p.peek() != '>' {
			if p.at >= len(p.src) {
				p.fail("a < needs a >")
			}
			if strings.IndexByte("|&)", p.peek()) >= 0 {
				p.fail("inside < > put %q in brackets, as in <(ab|c)d>", p.peek())
			}
			parts = append(parts, p.piece())
		}
		p.at++
		if len(parts) > 60 {
			p.fail("an anagram can have at most 60 parts")
		}
		return p.m.mix(parts)
	case '[':
		return p.one(p.class())
	case '.':
		return p.one(everySet)
	case '_':
		return p.one(letterSet | digitSet)
	case '#':
		return p.one(digitSet)
	case '-':
		return p.m.alt(p.m.oneOf(1<<space), empty)
	case 'A':
		return p.one(letterSet)
	case 'C':
		return p.one(consonantSet)
	case 'V':
		return p.one(vowelSet)
	case '*', '+', '?', '{':
		p.at--
		p.fail("%q has nothing before it to repeat", c)
	case '\\':
		p.fail(`\ isn't used in these patterns; try Regex for that`)
	}
	if s := symbolOf(c); s >= 0 {
		return p.one(1 << s)
	}
	p.at--
	if c >= 'A' && c <= 'Z' {
		p.fail("%c has no meaning here: use small letters, or A for any letter, C for a consonant, V for a vowel", c)
	}
	r := []rune(p.src[p.at:])[0]
	p.fail("%q can't be used in a pattern", r)
	return never
}

func (p *parser) class() uint64 {
	not := p.peek() == '^'
	if not {
		p.at++
	}
	set := uint64(0)
	for first := true; ; first = false {
		c := p.peek()
		if p.at >= len(p.src) {
			p.fail("a [ needs a ]")
		}
		p.at++
		if c == ']' && !first {
			break
		}
		switch c {
		case 'A':
			set |= letterSet
			continue
		case 'C':
			set |= consonantSet
			continue
		case 'V':
			set |= vowelSet
			continue
		case '#':
			set |= digitSet
			continue
		case '_':
			set |= letterSet | digitSet
			continue
		}
		s := symbolOf(c)
		if s < 0 {
			p.fail("%q can't be used inside [ ]", c)
		}
		if p.peek() == '-' && p.at+1 < len(p.src) && p.src[p.at+1] != ']' {
			t := symbolOf(p.src[p.at+1])
			if t < s || t == space || s < 26 && t >= 26 {
				p.fail("%q is not a range", p.src[p.at-1:p.at+2])
			}
			for ; s <= t; s++ {
				set |= 1 << s
			}
			p.at += 2
			continue
		}
		set |= 1 << s
	}
	if not {
		set = everySet &^ set
	}
	return set
}
