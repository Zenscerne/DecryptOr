package words

import (
	"cmp"
	"errors"
	"fmt"
	"regexp/syntax"
	"runtime"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"
	"unicode"

	"github.com/dlclark/regexp2"
)

// RegexOptions narrows a regular expression search.
type RegexOptions struct {
	Limits
	WordsOnly    bool // no phrases
	IgnoreSpaces bool // match as if phrases were written without spaces
}

// Regex finds the known words and phrases that match a regular expression, most
// common first. Backreferences and lookarounds work.
func Regex(pattern string, opt RegexOptions) (Found, error) {
	if _, err := compile(pattern); err != nil {
		return Found{}, err
	}
	x, err := phrases()
	if err != nil {
		return Found{}, err
	}
	return regexOn(&searcher{x: x, m: newMachine(), regex: true}, pattern, opt)
}

func regexOn(s *searcher, pattern string, opt RegexOptions) (Found, error) {
	full, err := compile(pattern)
	if err != nil {
		return Found{}, err
	}
	opt.fill()
	s.skip = opt.IgnoreSpaces

	// The machine can follow nearly every expression by itself. For the rest it
	// follows a looser one, and each candidate is checked in full.
	easy := simplify(pattern)
	build := func(m *machine) (id int32, exact bool) {
		id, exact = m.regex(easy)
		if opt.WordsOnly && !opt.IgnoreSpaces {
			id = m.and(id, m.star(m.oneOf(letterSet|digitSet|1<<begin|1<<end)))
		}
		return id, exact
	}
	id, exact := build(s.m)
	if s.m.full {
		return Found{}, errComplex
	}
	oneWord := func(t string) bool { return !opt.WordsOnly || !strings.Contains(t, " ") }
	if !exact {
		return s.sweep(build, func(t string) bool {
			if !oneWord(t) {
				return false
			}
			if opt.IgnoreSpaces {
				t = strings.ReplaceAll(t, " ", "")
			}
			ok, err := full.MatchString(t)
			return ok && err == nil
		}, opt.Limits), nil
	}
	// Best first is quick when matches are common. When they are rare, a look at
	// everything is quicker.
	s.accept, s.most = oneWord, 400_000
	if f := s.run(id, opt.Limits); !f.Cut || opt.Stop() {
		return f, nil
	}
	return s.sweep(build, oneWord, opt.Limits), nil
}

// sweep looks at every phrase the machine allows, on all processors, and sorts
// what passes the check. That beats going best first when most of what the
// machine allows will fail.
func (s *searcher) sweep(build func(*machine) (int32, bool), check func(string) bool, lim Limits) Found {
	start := time.Now()
	x := s.x
	type hit struct {
		text string
		w    uint8
	}
	// The work is split by the first two letters.
	type part struct{ a, b uint32 }
	var parts []part
	for a := x.root; ; a++ {
		if next := x.edges[a].target; next != noTarget {
			for b := next; ; b++ {
				parts = append(parts, part{a, b})
				if x.edges[b].sym&lastEdge != 0 {
					break
				}
			}
		}
		parts = append(parts, part{a, noTarget}) // just the one letter
		if x.edges[a].sym&lastEdge != 0 {
			break
		}
	}
	var next atomic.Int64
	var cut atomic.Bool
	var mu sync.Mutex
	var hits []hit
	var wg sync.WaitGroup
	for range min(8, max(1, runtime.NumCPU())) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			m := newMachine()
			first, _ := build(m)
			first = m.after(first, begin)
			var mine []hit
			var buf [256]byte
			ticks := 0
			read := func(state int32, e uint32, n int) int32 { // follow one edge
				c := int(x.edges[e].sym &^ lastEdge)
				buf[n] = symbolText[c]
				if c != space || !s.skip {
					state = m.after(state, c)
				}
				return state
			}
			stop := func(state int32, e uint32, n int) { // does a phrase stop here?
				if w := x.edges[e].term; w > 0 && m.nodes[m.after(state, end)].null {
					if t := string(buf[:n+1]); check(t) {
						mine = append(mine, hit{t, w})
					}
				}
			}
			var walk func(state int32, at uint32, n int)
			walk = func(state int32, at uint32, n int) {
				if m.nodes[state].must&^x.ahead[at] != 0 || m.nodes[state].lo > int32(x.far(at)) || n > 250 {
					return
				}
				for e := at; ; e++ {
					if ticks++; ticks&4095 == 0 && (time.Since(start) > lim.Time || lim.Stop() || m.full) {
						cut.Store(true)
					}
					if cut.Load() {
						return
					}
					if after := read(state, e, n); after != never {
						stop(after, e, n)
						if t := x.edges[e].target; t != noTarget {
							walk(after, t, n+1)
						}
					}
					if x.edges[e].sym&lastEdge != 0 {
						return
					}
				}
			}
			for !cut.Load() {
				i := int(next.Add(1)) - 1
				if i >= len(parts) {
					break
				}
				state := read(first, parts[i].a, 0)
				if state == never {
					continue
				}
				if parts[i].b == noTarget {
					stop(state, parts[i].a, 0)
					continue
				}
				if state = read(state, parts[i].b, 1); state == never {
					continue
				}
				stop(state, parts[i].b, 1)
				if t := x.edges[parts[i].b].target; t != noTarget {
					walk(state, t, 2)
				}
			}
			mu.Lock()
			hits = append(hits, mine...)
			mu.Unlock()
		}()
	}
	wg.Wait()
	slices.SortFunc(hits, func(a, b hit) int { return cmp.Or(int(b.w)-int(a.w), strings.Compare(a.text, b.text)) })
	out := Found{Matches: []Match{}, More: len(hits) > lim.Max, Cut: cut.Load(), Took: time.Since(start)}
	for _, h := range hits[:min(len(hits), lim.Max)] {
		out.Matches = append(out.Matches, Match{h.text, float64(x.logP(h.w)), 1})
	}
	return out
}

func compile(pattern string) (*regexp2.Regexp, error) {
	if pattern == "" {
		return nil, errors.New("type a regular expression first")
	}
	re, err := regexp2.Compile(pattern, regexp2.IgnoreCase)
	if err != nil {
		msg := err.Error()
		if i := strings.LastIndex(msg, "`: "); i >= 0 {
			msg = msg[i+3:]
		}
		return nil, errors.New("that isn't a valid regular expression: " + msg)
	}
	re.MatchTimeout = 200 * time.Millisecond
	return re, nil
}

// An easy expression is one the standard library can read. Backreferences and
// lookarounds are swapped for characters that stand for them.
type easy struct {
	re    *syntax.Regexp // nil if even that failed
	looks []look
	free  bool // not everything could be written down
}

type look struct {
	easy        *easy
	behind, not bool
}

const (
	refRune  = 0xE000 // plus the number of the group
	lookRune = 0xE100 // plus an index into looks
	padRune  = 0xE0FF // follows both: on its own, one could be merged into a set
)

func simplify(p string) *easy {
	group := 0
	return simplifyFrom(p, &group)
}

func simplifyFrom(p string, group *int) *easy {
	e := &easy{}
	var b strings.Builder
	b.WriteString(strings.Repeat("()", *group)) // so that groups keep their numbers
	inClass := false
	for i := 0; i < len(p); i++ {
		c := p[i]
		switch {
		case c == '\\' && i+1 < len(p):
			i++
			d := p[i]
			switch {
			case !inClass && d >= '1' && d <= '9' && (i+1 >= len(p) || p[i+1] < '0' || p[i+1] > '9'):
				b.WriteString(standIn(refRune + rune(d-'0')))
			case d >= '1' && d <= '9' || strings.IndexByte("kGZcue", d) >= 0:
				return &easy{free: true}
			default:
				b.WriteByte(c)
				b.WriteByte(d)
			}
			continue
		case inClass:
			inClass = c != ']'
		case c == '[':
			inClass = true
			if i+1 < len(p) && (p[i+1] == '^' || p[i+1] == ']') {
				b.WriteByte(c)
				i++
				c = p[i]
				if c == '^' && i+1 < len(p) && p[i+1] == ']' {
					b.WriteByte(c)
					i++
					c = p[i]
				}
			}
		case c == '(':
			rest := p[i+1:]
			l := look{}
			skip := 0
			switch {
			case strings.HasPrefix(rest, "?="):
				skip = 2
			case strings.HasPrefix(rest, "?!"):
				skip, l.not = 2, true
			case strings.HasPrefix(rest, "?<="):
				skip, l.behind = 3, true
			case strings.HasPrefix(rest, "?<!"):
				skip, l.behind, l.not = 3, true, true
			case strings.HasPrefix(rest, "?:"):
			case strings.HasPrefix(rest, "?"):
				return &easy{free: true} // names, flags and rarer things
			default:
				*group++
			}
			if skip > 0 {
				stop := closing(p, i)
				if stop < 0 {
					return &easy{free: true}
				}
				before := *group
				l.easy = simplifyFrom(p[i+1+skip:stop], group)
				b.WriteString(standIn(lookRune + rune(len(e.looks))))
				b.WriteString(strings.Repeat("()", *group-before))
				e.looks = append(e.looks, l)
				i = stop
				continue
			}
		}
		b.WriteByte(c)
	}
	re, err := syntax.Parse(b.String(), syntax.Perl|syntax.FoldCase)
	if err != nil {
		return &easy{free: true}
	}
	e.re = re
	return e
}

func standIn(r rune) string { return "(?:" + string([]rune{r, padRune}) + ")" }

// closing finds the bracket that ends the group starting at i.
func closing(p string, i int) int {
	depth, inClass := 0, false
	for ; i < len(p); i++ {
		switch {
		case p[i] == '\\':
			i++
		case inClass:
			inClass = p[i] != ']'
		case p[i] == '[':
			inClass = true
			if i+1 < len(p) && p[i+1] == ']' {
				i++
			}
		case p[i] == '(':
			depth++
		case p[i] == ')':
			if depth--; depth == 0 {
				return i
			}
		}
	}
	return -1
}

// regex turns an expression into one for the machine, over text wrapped in its
// begin and end symbols. exact is false if the result allows too much.
func (m *machine) regex(e *easy) (id int32, exact bool) {
	c := &converter{m: m, exact: true, bound: map[int][]int{}, memo: map[string]int32{}}
	c.any = m.star(m.oneOf(everySet | 1<<begin | 1<<end))
	return c.whole(e), c.exact
}

type converter struct {
	m     *machine
	any   int32
	exact bool
	looks []look
	bound map[int][]int // symbols each group is taken to have matched
	memo  map[string]int32
	depth int
	twice bool // see anchors
}

func (c *converter) loose(id int32) int32 {
	c.exact = false
	return id
}

// parts splits an expression into what follows what.
func parts(re *syntax.Regexp) []*syntax.Regexp {
	if re.Op != syntax.OpConcat {
		if re.Op == syntax.OpLiteral && len(re.Rune) > 1 {
			var out []*syntax.Regexp
			for i := range re.Rune {
				out = append(out, &syntax.Regexp{Op: syntax.OpLiteral, Flags: re.Flags, Rune: re.Rune[i : i+1]})
			}
			return out
		}
		return []*syntax.Regexp{re}
	}
	var out []*syntax.Regexp
	for _, s := range re.Sub {
		out = append(out, parts(s)...)
	}
	return out
}

func isLook(re *syntax.Regexp) bool {
	return re.Op == syntax.OpLiteral && re.Rune[0] >= lookRune && re.Rune[0] < lookRune+0x100
}

// whole converts an expression that may match anywhere in the text.
func (c *converter) whole(e *easy) int32 {
	if e.re == nil {
		return c.loose(c.any)
	}
	defer func(old []look) { c.looks = old }(c.looks)
	c.looks = e.looks
	// The match lies between the two end marks, unless ^ or $ takes one in.
	some := c.m.star(c.m.oneOf(everySet))
	before := c.m.alt(empty, c.m.cat(c.m.oneOf(1<<begin), some))
	after := c.m.alt(empty, c.m.cat(some, c.m.oneOf(1<<end)))
	list := tidy(parts(e.re))
	defer c.anchors(list)()
	return c.around(before, list, after)
}

func isStart(re *syntax.Regexp) bool {
	return re.Op == syntax.OpBeginText || re.Op == syntax.OpBeginLine
}
func isStop(re *syntax.Regexp) bool { return re.Op == syntax.OpEndText || re.Op == syntax.OpEndLine }

// tidy moves ^ in front of any lookarounds at the same place and $ behind them,
// because here those two take up room. A second one in a row does nothing.
func tidy(list []*syntax.Regexp) []*syntax.Regexp {
	list = slices.DeleteFunc(slices.Clone(list), func(x *syntax.Regexp) bool {
		return x.Op == syntax.OpLiteral && x.Rune[0] == padRune || x.Op == syntax.OpEmptyMatch
	})
	for i := 1; i < len(list); i++ {
		for j := i; j > 0; j-- {
			a, b := list[j-1], list[j]
			if !(isStart(b) && isLook(a) || isStop(a) && isLook(b)) {
				break
			}
			list[j-1], list[j] = b, a
		}
	}
	return slices.CompactFunc(list, func(a, b *syntax.Regexp) bool { return isStart(a) && isStart(b) || isStop(a) && isStop(b) })
}

// around converts a run of parts with something before and after it. Lookarounds
// at this level can be exact: a lookahead limits everything after it, and a
// lookbehind everything before it.
func (c *converter) around(before int32, list []*syntax.Regexp, after int32) int32 {
	m := c.m
	for i := len(list) - 1; i >= 0; i-- {
		if !isLook(list[i]) {
			continue
		}
		l := c.looks[list[i].Rune[0]-lookRune]
		if l.easy.re == nil || c.crosses(list, i) || c.misplaced(l) {
			c.exact = false
			continue
		}
		so := c.exact
		c.exact = true
		if l.behind {
			see := c.inner(l.easy, true)
			if l.not && !c.exact {
				continue // "not something looser" would be too strict
			}
			if l.not {
				see = m.not(see)
			}
			c.exact = c.exact && so
			for _, x := range list[:i] {
				if isLook(x) && !c.looks[x.Rune[0]-lookRune].behind {
					// That one looks past this one, so it has to be left out.
					c.exact = false
					list = slices.DeleteFunc(slices.Clone(list), func(y *syntax.Regexp) bool { return isLook(y) && !c.looks[y.Rune[0]-lookRune].behind })
					return c.around(before, list, after)
				}
			}
			return m.cat(m.and(c.around(before, list[:i], empty), see), c.around(empty, list[i+1:], after))
		}
		see := c.inner(l.easy, false)
		if l.not && !c.exact {
			continue
		}
		c.exact = c.exact && so
		if l.not {
			see = m.not(see)
		}
		return c.around(before, list[:i], m.and(c.around(empty, list[i+1:], after), see))
	}
	return m.cat(before, m.cat(c.run(list), after))
}

// inner converts the inside of a lookaround, with anything on its far side.
func (c *converter) inner(e *easy, behind bool) int32 {
	defer func(old []look) { c.looks = old }(c.looks)
	c.looks = e.looks
	// One facing the other way would see past the edge, so it is left out.
	list := slices.DeleteFunc(tidy(parts(e.re)), func(x *syntax.Regexp) bool {
		if isLook(x) && e.looks[x.Rune[0]-lookRune].behind != behind {
			c.exact = false
			return true
		}
		return false
	})
	defer c.anchors(list)()
	if behind {
		// ^ and $ may have been passed already at the same place.
		return c.around(c.any, list, c.m.alt(empty, c.m.oneOf(1<<end)))
	}
	return c.around(c.m.alt(empty, c.m.oneOf(1<<begin)), list, c.any)
}

// inRow counts how many times ^ or $ could come up in a single match.
func inRow(re *syntax.Regexp, is func(*syntax.Regexp) bool) (n int) {
	if is(re) {
		return 1
	}
	for _, s := range re.Sub {
		if re.Op == syntax.OpAlternate {
			n = max(n, inRow(s, is))
		} else {
			n += inRow(s, is)
		}
	}
	if re.Op == syntax.OpStar || re.Op == syntax.OpPlus || re.Op == syntax.OpRepeat {
		n *= 2
	}
	return n
}

// anchors sets how ^ and $ are read. An end mark can only be passed once, so if
// one might come up twice they have to be optional.
func (c *converter) anchors(list []*syntax.Regexp) (restore func()) {
	all := &syntax.Regexp{Op: syntax.OpConcat, Sub: list}
	old := c.twice
	c.twice = inRow(all, isStart) > 1 || inRow(all, isStop) > 1
	return func() { c.twice = old }
}

// misplaced is true for a lookahead with ^ inside or a lookbehind with $, which
// would look for an end mark that has already been passed.
func (c *converter) misplaced(l look) bool {
	bad := isStart
	if l.behind {
		bad = isStop
	}
	var has func(re *syntax.Regexp) bool
	has = func(re *syntax.Regexp) bool { return bad(re) || slices.ContainsFunc(re.Sub, has) }
	return has(l.easy.re)
}

// crosses is true when a group on one side of a lookaround is used on the other.
func (c *converter) crosses(list []*syntax.Regexp, i int) bool {
	left, right, in := map[int]bool{}, map[int]bool{}, map[int]bool{}
	for _, x := range list[:i] {
		refs(x, left)
	}
	for _, x := range list[i+1:] {
		refs(x, right)
	}
	refs(c.looks[list[i].Rune[0]-lookRune].easy.re, in)
	for g := range in {
		if left[g] || right[g] {
			return true
		}
	}
	for g := range left {
		if right[g] {
			return true
		}
	}
	return false
}

// refs collects the groups an expression makes or refers to that are referred
// to anywhere: a group nobody refers to is just brackets.
func refs(re *syntax.Regexp, out map[int]bool) {
	if re.Op == syntax.OpLiteral {
		for _, r := range re.Rune {
			if r > refRune && r < refRune+10 {
				out[int(r-refRune)] = true
			}
		}
	}
	for _, s := range re.Sub {
		refs(s, out)
	}
}

// makes finds the group g in something that always matches it exactly once.
func makes(re *syntax.Regexp, g int) *syntax.Regexp {
	if re.Op == syntax.OpCapture && re.Cap == g {
		return re.Sub[0]
	}
	if re.Op == syntax.OpCapture || re.Op == syntax.OpConcat {
		for _, s := range re.Sub {
			if x := makes(s, g); x != nil {
				return x
			}
		}
	}
	return nil
}

// run converts parts that follow each other. A group that is referred to later
// is tried with each letter it could be.
func (c *converter) run(list []*syntax.Regexp) int32 {
	m := c.m
	for i, x := range list {
		for g := 1; g < 10; g++ {
			inside := makes(x, g)
			if inside == nil || c.bound[g] != nil {
				continue
			}
			last := -1
			for j := i; j < len(list); j++ {
				used := map[int]bool{}
				if refs(list[j], used); used[g] {
					last = j
				}
			}
			if last < 0 {
				continue
			}
			var sets []uint64
			for _, p := range parts(inside) {
				if set, ok := oneSymbol(p); ok {
					sets = append(sets, set)
				} else {
					sets = nil
					break
				}
			}
			if len(sets) == 0 || len(sets) > 2 {
				continue // left to be checked afterwards
			}
			key := fmt.Sprintf("%p %d %d", x, i, last)
			used := map[int]bool{}
			for _, p := range list[i : last+1] {
				refs(p, used)
			}
			for g := range 10 {
				if used[g] && c.bound[g] != nil {
					key += fmt.Sprint(g, c.bound[g])
				}
			}
			mid, ok := c.memo[key]
			if !ok {
				var all []int32
				var try func(so []int)
				try = func(so []int) {
					if len(so) == len(sets) {
						c.bound[g] = so
						all = append(all, c.run(list[i:last+1]))
						return
					}
					for v := range symbols {
						if sets[len(so)]>>v&1 == 1 {
							try(append(slices.Clone(so), v))
						}
					}
				}
				try(nil)
				delete(c.bound, g)
				mid = m.alt(all...)
				c.memo[key] = mid
			}
			return m.cat(c.run(list[:i]), m.cat(mid, c.run(list[last+1:])))
		}
	}
	out := empty
	for i := len(list) - 1; i >= 0; i-- {
		out = m.cat(c.conv(list[i]), out)
	}
	return out
}

// oneSymbol gives the set of a part that matches exactly one symbol.
func oneSymbol(re *syntax.Regexp) (uint64, bool) {
	switch re.Op {
	case syntax.OpLiteral:
		if len(re.Rune) == 1 && re.Rune[0] < refRune {
			return setOfRunes(re.Rune[0], re.Rune[0]), true
		}
	case syntax.OpCharClass:
		set := uint64(0)
		for i := 0; i+1 < len(re.Rune); i += 2 {
			set |= setOfRunes(re.Rune[i], re.Rune[i+1])
		}
		return set, true
	case syntax.OpAnyChar, syntax.OpAnyCharNotNL:
		return everySet, true
	}
	return 0, false
}

func (c *converter) conv(re *syntax.Regexp) int32 {
	m := c.m
	if c.depth++; c.depth > 2_000_000 || m.full {
		return c.loose(c.any)
	}
	if set, ok := oneSymbol(re); ok {
		return m.oneOf(set)
	}
	switch re.Op {
	case syntax.OpNoMatch:
		return never
	case syntax.OpEmptyMatch:
		return empty
	case syntax.OpLiteral:
		if len(re.Rune) > 1 {
			return c.run(parts(re))
		}
		if re.Rune[0] == padRune {
			return empty
		}
		if isLook(re) {
			return c.loose(empty) // one that around couldn't place
		}
		so := c.bound[int(re.Rune[0]-refRune)]
		if so == nil {
			return c.loose(c.any)
		}
		out := empty
		for i := len(so) - 1; i >= 0; i-- {
			out = m.cat(m.oneOf(1<<so[i]), out)
		}
		return out
	case syntax.OpBeginText, syntax.OpBeginLine, syntax.OpEndText, syntax.OpEndLine:
		mark := m.oneOf(1 << end)
		if isStart(re) {
			mark = m.oneOf(1 << begin)
		}
		if c.twice {
			return c.loose(m.alt(mark, empty))
		}
		return mark
	case syntax.OpCapture:
		if so := c.bound[re.Cap]; so != nil {
			out := empty
			for i := len(so) - 1; i >= 0; i-- {
				out = m.cat(m.oneOf(1<<so[i]), out)
			}
			return out
		}
		return c.conv(re.Sub[0])
	case syntax.OpStar:
		return m.star(c.conv(re.Sub[0]))
	case syntax.OpPlus:
		x := c.conv(re.Sub[0])
		return m.cat(x, m.star(x))
	case syntax.OpQuest:
		return m.alt(c.conv(re.Sub[0]), empty)
	case syntax.OpRepeat:
		return m.times(c.conv(re.Sub[0]), re.Min, re.Max)
	case syntax.OpConcat:
		return c.run(parts(re))
	case syntax.OpAlternate:
		var list []int32
		for _, s := range re.Sub {
			list = append(list, c.conv(s))
		}
		return m.alt(list...)
	}
	return c.loose(empty) // a word boundary, checked afterwards
}

func setOfRunes(lo, hi rune) (set uint64) {
	for i := range len(symbolText) {
		if c := rune(symbolText[i]); c >= lo && c <= hi || unicode.ToUpper(c) >= lo && unicode.ToUpper(c) <= hi {
			set |= 1 << i
		}
	}
	return
}

// A Span is one match inside the user's own text.
type Span struct {
	Text   string   `json:"text"`
	Start  int      `json:"start"` // in characters
	Groups []string `json:"groups,omitempty"`
}

// RegexIn finds every match of an expression in a text.
func RegexIn(pattern, text string, lim Limits) (spans []Span, more bool, err error) {
	re, err := compile(pattern)
	if err != nil {
		return nil, false, err
	}
	lim.fill()
	re.MatchTimeout = lim.Time
	spans = []Span{}
	for m, err := re.FindStringMatch(text); m != nil || err != nil; m, err = re.FindNextMatch(m) {
		if err != nil {
			return spans, true, errors.New("that expression takes too long on this text")
		}
		if len(spans) == lim.Max {
			return spans, true, nil
		}
		s := Span{Text: m.String(), Start: m.Index}
		for _, g := range m.Groups()[1:] {
			s.Groups = append(s.Groups, g.String())
		}
		spans = append(spans, s)
		if lim.Stop() {
			break
		}
	}
	return spans, false, nil
}
