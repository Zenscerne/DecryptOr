package words

import (
	"cmp"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

// AnagramOptions are the choices on the anagram page.
type AnagramOptions struct {
	Limits
	Language   string   // an ID from Languages; English if empty
	MaxWords   int      // 0 for any
	Include    []string // words every anagram must have
	Exclude    []string
	MinLetters int // shortest and longest word allowed; 0 for any
	MaxLetters int
	Repeat     bool // the same word may appear twice
	Alphabet   bool // sort A to Z instead of most common first
}

// Anagrams is the result. Lines holds one anagram each, fewest words first.
type Anagrams struct {
	Lines []string      `json:"lines"`
	Count int           `json:"count"` // how many there are, or 0 if not all were looked at
	More  bool          `json:"more"`
	Cut   bool          `json:"cut"`
	Took  time.Duration `json:"-"`
}

const (
	maxLetters = 100
	maxLines   = 250_000
)

type counts [26]uint8

func (c *counts) has(d *counts) bool {
	for i, n := range d {
		if n > c[i] {
			return false
		}
	}
	return true
}

func (c counts) minus(d *counts) counts {
	for i, n := range d {
		c[i] -= n
	}
	return c
}

func (c *counts) total() (n int) {
	for _, x := range c {
		n += int(x)
	}
	return
}

// lettersOf counts letters, reading accented ones as plain ones.
func lettersOf(s string) (c counts, err error) {
	n := 0
	for _, r := range Fold(s) {
		if r >= 'a' && r <= 'z' {
			if n++; n > maxLetters {
				return c, fmt.Errorf("that's too long: %d letters is the most", maxLetters)
			}
			c[r-'a']++
		} else if unicode.IsLetter(r) {
			return c, fmt.Errorf("%q isn't in the Latin alphabet", r)
		}
	}
	return c, nil
}

// A group is every word made of the same letters.
type group struct {
	letters counts
	size    int
	words   []word
}

type word struct {
	text  string
	score float32
}

type anagrammer struct {
	opt      AnagramOptions
	groups   []group
	with     [26][]int32 // groups that use each letter
	order    []int       // letters, the hardest to use first
	longest  int
	shortest int
	can      map[left]bool
	until    time.Time
	ticks    int
	cut      bool

	picked []int32
	lines  []line
	floor  float32 // worst score worth keeping, once there are plenty
	count  int
	pruned bool
	top    float32 // the best score any one word has
	prefix string
	known  *index
}

type left struct {
	letters counts
	words   int8
}

type line struct {
	text  string
	score float32
}

// candidates finds the words that fit inside the letters, as groups.
func candidates(have counts, opt *AnagramOptions) ([]group, error) {
	list, err := wordList(opt.Language)
	if err != nil {
		return nil, err
	}
	not := map[string]bool{}
	for _, w := range opt.Exclude {
		not[strings.ToLower(w)], not[Fold(w)] = true, true
	}
	var out []group
	at := map[counts]int{}
	for _, w := range list {
		if len(w.text) > 2*maxLetters {
			continue
		}
		var c counts
		n, fits := 0, true
		for _, r := range w.text {
			f := foldRune(r)
			for i := range len(f) {
				x := f[i] - 'a'
				if x > 25 {
					continue
				}
				if c[x]++; c[x] > have[x] {
					fits = false
					break
				}
				n++
			}
			if !fits {
				break
			}
		}
		if !fits || n == 0 || opt.MinLetters > 0 && n < opt.MinLetters || opt.MaxLetters > 0 && n > opt.MaxLetters {
			continue
		}
		if len(not) > 0 && (not[strings.ToLower(w.text)] || not[Fold(w.text)]) {
			continue
		}
		i, ok := at[c]
		if !ok {
			i = len(out)
			at[c] = i
			out = append(out, group{letters: c, size: n})
		}
		out[i].words = append(out[i].words, w)
	}
	return out, nil
}

func (opt *AnagramOptions) prepare(text string) (counts, error) {
	have, err := lettersOf(text)
	if err != nil {
		return have, err
	}
	if have.total() == 0 {
		return have, errors.New("type a word or phrase first")
	}
	for _, w := range opt.Include {
		c, err := lettersOf(w)
		if err != nil {
			return have, err
		}
		if !have.has(&c) {
			return have, fmt.Errorf("%q can't be made from those letters", w)
		}
		have = have.minus(&c)
	}
	opt.fill()
	return have, nil
}

// Candidates lists the words that could be used, longest first.
func Candidates(text string, opt AnagramOptions) ([]string, error) {
	have, err := opt.prepare(text)
	if err != nil {
		return nil, err
	}
	groups, err := candidates(have, &opt)
	if err != nil {
		return nil, err
	}
	type sized struct {
		text string
		n    int
	}
	var all []sized
	for _, g := range groups {
		for _, w := range g.words {
			all = append(all, sized{w.text, g.size})
		}
	}
	slices.SortFunc(all, func(a, b sized) int {
		return cmp.Or(b.n-a.n, strings.Compare(Fold(a.text), Fold(b.text)), strings.Compare(a.text, b.text))
	})
	out := make([]string, len(all))
	for i, w := range all {
		out[i] = w.text
	}
	return slices.Compact(out), nil
}

// Anagram rearranges a text into other words.
func Anagram(text string, opt AnagramOptions) (Anagrams, error) {
	start := time.Now()
	have, err := opt.prepare(text)
	if err != nil {
		return Anagrams{}, err
	}
	opt.Max = min(opt.Max, maxLines)
	groups, err := candidates(have, &opt)
	if err != nil {
		return Anagrams{}, err
	}
	a := &anagrammer{opt: opt, groups: groups, can: map[left]bool{}, until: start.Add(opt.Time), shortest: maxLetters, top: -100}
	a.prefix = strings.Join(opt.Include, " ")
	if l := opt.Language; l == "" || l == "english" || l == "obscure" {
		a.known, _ = phrases()
	}
	n := have.total()
	if n == 0 {
		return Anagrams{Lines: []string{a.prefix}, Count: 1}, nil
	}
	slices.SortFunc(a.groups, func(x, y group) int { return cmp.Or(y.size-x.size, slices.Compare(y.letters[:], x.letters[:])) })
	for i := range a.groups {
		g := &a.groups[i]
		a.longest, a.shortest = max(a.longest, g.size), min(a.shortest, g.size)
		for l, c := range g.letters {
			if c > 0 {
				a.with[l] = append(a.with[l], int32(i))
			}
		}
		for _, w := range g.words {
			a.top = max(a.top, w.score)
		}
	}
	for l := range 26 {
		if have[l] > 0 {
			a.order = append(a.order, l)
		}
	}
	slices.SortStableFunc(a.order, func(x, y int) int { return len(a.with[x]) - len(a.with[y]) })

	most := n
	if opt.MaxWords > 0 {
		most = min(most, opt.MaxWords-len(opt.Include))
	}
	out := Anagrams{Lines: []string{}}
	total := 0
	for k := 1; k <= most && !a.cut; k++ {
		a.lines, a.floor, a.count, a.pruned = a.lines[:0], -1e9, 0, false
		a.pick(have, k, -1, 0, 0)
		room := opt.Max - len(out.Lines)
		a.settle(room)
		for _, l := range a.lines {
			out.Lines = append(out.Lines, l.text)
		}
		total += a.count
		if a.count > room || a.pruned {
			out.More = true
		}
		if len(out.Lines) >= opt.Max {
			for j := k + 1; j <= most && !out.More && !a.cut; j++ {
				out.More = a.possible(have, j)
			}
			break
		}
	}
	if a.known != nil && len(out.Lines) <= 10_000 {
		for i, l := range out.Lines {
			out.Lines[i] = a.flow(l)
		}
	}
	if out.Cut = a.cut; !out.More && !out.Cut {
		out.Count = total
	}
	out.Took = time.Since(start)
	return out, nil
}

func (a *anagrammer) late() bool {
	if a.ticks++; a.ticks&1023 == 0 && (time.Now().After(a.until) || a.opt.Stop()) {
		a.cut = true
	}
	return a.cut
}

// possible tells whether letters can be used up by exactly k words. Repeats are
// allowed here, so it can say yes too often but never no.
func (a *anagrammer) possible(have counts, k int) bool {
	n := have.total()
	if n == 0 {
		return k == 0
	}
	if k == 0 || n > k*a.longest || n < k*a.shortest {
		return false
	}
	key := left{have, int8(k)}
	if v, ok := a.can[key]; ok {
		return v
	}
	if a.late() || len(a.can) > 6_000_000 {
		return true
	}
	ok := false
	for _, i := range a.with[a.next(&have)] {
		if g := &a.groups[i]; have.has(&g.letters) && a.possible(have.minus(&g.letters), k-1) {
			ok = true
			break
		}
	}
	if !a.cut {
		a.can[key] = ok
	}
	return ok
}

func (a *anagrammer) next(have *counts) int {
	for _, l := range a.order {
		if have[l] > 0 {
			return l
		}
	}
	return a.order[0]
}

// pick chooses k more groups. Each word taken must use the hardest letter left;
// among words that share that letter, later ones may not go back in the list.
// That way every combination comes up exactly once.
func (a *anagrammer) pick(have counts, k, letter int, from int32, score float32) {
	if have.total() == 0 {
		if k == 0 {
			a.spell(0, make([]string, 0, len(a.picked)), 0)
		}
		return
	}
	if k == 0 || a.late() || !a.possible(have, k) {
		return
	}
	if !a.opt.Alphabet && score+float32(k)*a.top < a.floor {
		a.pruned = true
		return
	}
	l := a.next(&have)
	if l != letter {
		from = 0
	}
	list := a.with[l]
	at, _ := slices.BinarySearch(list, from)
	for _, i := range list[at:] {
		g := &a.groups[i]
		if !have.has(&g.letters) {
			continue
		}
		if !a.opt.Repeat && from == i && len(a.picked) > 0 && a.picked[len(a.picked)-1] == i && !a.spare(i) {
			continue
		}
		best := g.words[0].score
		a.picked = append(a.picked, i)
		a.pick(have.minus(&g.letters), k-1, l, i, score+best)
		a.picked = a.picked[:len(a.picked)-1]
		if a.cut {
			return
		}
	}
}

// spare tells whether a group has a word that hasn't been used yet.
func (a *anagrammer) spare(i int32) bool {
	used := 0
	for _, p := range a.picked {
		if p == i {
			used++
		}
	}
	return used < len(a.groups[i].words)
}

// spell turns the picked groups into words, every way there is.
func (a *anagrammer) spell(n int, words []string, score float32) {
	if a.cut {
		return
	}
	if n == len(a.picked) {
		a.keep(words, score)
		return
	}
	g := &a.groups[a.picked[n]]
	start := 0
	if n > 0 && a.picked[n-1] == a.picked[n] { // same letters again: don't go back
		for g.words[start].text != words[n-1] {
			start++
		}
		if !a.opt.Repeat {
			start++
		}
	}
	for _, w := range g.words[start:] {
		if !a.opt.Alphabet && score+w.score+float32(len(a.picked)-n-1)*a.top < a.floor {
			a.pruned = true
			break // the words of a group are in order, the best first
		}
		a.spell(n+1, append(words, w.text), score+w.score)
	}
}

func (a *anagrammer) keep(words []string, score float32) {
	a.count++
	a.late()
	text, known := a.arrange(words)
	if known < 0 {
		score = max(score, known)
	}
	if a.prefix != "" {
		text = a.prefix + " " + text
	}
	a.lines = append(a.lines, line{text, score})
	if len(a.lines) >= max(20_000, 4*a.opt.Max) {
		a.settle(max(5_000, a.opt.Max))
	}
}

// settle keeps the best n lines, in order.
func (a *anagrammer) settle(n int) {
	slices.SortFunc(a.lines, func(x, y line) int {
		if a.opt.Alphabet {
			return strings.Compare(x.text, y.text)
		}
		return cmp.Or(cmp.Compare(y.score, x.score), strings.Compare(x.text, y.text))
	})
	if len(a.lines) > n {
		a.lines = a.lines[:n]
		if n > 0 {
			a.floor = a.lines[n-1].score
		}
	}
}

// arrange puts two or three words in the order people use, if they are ever
// used together, and gives the score of that phrase.
func (a *anagrammer) arrange(words []string) (string, float32) {
	words = slices.Clone(words)
	slices.SortStableFunc(words, func(x, y string) int { return len(y) - len(x) }) // a long word first reads best
	text := strings.Join(words, " ")
	if a.known == nil || len(words) < 2 || len(words) > 3 {
		return text, 0
	}
	best, w := text, uint8(0)
	try := func(list ...string) {
		t := strings.Join(list, " ")
		if x := a.known.weight(strings.ToLower(t)); x > w {
			best, w = t, x
		}
	}
	switch x := words; len(x) {
	case 2:
		try(x[0], x[1])
		try(x[1], x[0])
	case 3:
		for _, o := range [6][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}} {
			try(x[o[0]], x[o[1]], x[o[2]])
		}
	}
	if w == 0 {
		return text, 0
	}
	return best, a.known.logP(w)
}

// flow orders three to five words so that neighbours go together, judging by how
// often each pair is seen. Included words stay in front.
func (a *anagrammer) flow(l string) string {
	fixed := len(a.opt.Include)
	all := strings.Fields(l)
	w := slices.Clone(all[fixed:])
	slices.SortStableFunc(w, func(x, y string) int { return len(x) - len(y) }) // settles ties
	n := len(w)
	if n < 3 && (n < 2 || fixed == 0) || n > 5 || a.known.weight(strings.ToLower(l)) > 0 {
		return l
	}
	var pair [6][6]int // pair[i][j]: how well w[j] follows w[i]; row n is the word before
	at := func(i int) string {
		if i < n {
			return w[i]
		}
		return all[fixed-1]
	}
	for i := range n + 1 {
		for j := range n {
			if i != j && (i < n || fixed > 0) {
				pair[i][j] = int(a.known.weight(strings.ToLower(at(i) + " " + w[j])))
			}
		}
	}
	best, order := 0, []int(nil)
	var try func(so []int, used, score int)
	try = func(so []int, used, score int) {
		if len(so) == n {
			if score > best {
				best, order = score, slices.Clone(so)
			}
			return
		}
		last := n
		if len(so) > 0 {
			last = so[len(so)-1]
		}
		for j := range n {
			if used>>j&1 == 0 {
				try(append(so, j), used|1<<j, score+pair[last][j])
			}
		}
	}
	try(make([]int, 0, n), 0, 0)
	if order == nil {
		return l
	}
	for i, j := range order {
		all[fixed+i] = w[j]
	}
	return strings.Join(all, " ")
}

// Style is how anagrams are capitalised.
func Style(s, how string) string {
	switch how {
	case "lower":
		return strings.ToLower(s)
	case "upper":
		return strings.ToUpper(s)
	}
	b := []byte{}
	start := true
	for _, r := range s {
		if start {
			r = unicode.ToUpper(r)
		}
		b = utf8.AppendRune(b, r)
		start = r == ' ' || r == '-'
	}
	return string(b)
}
