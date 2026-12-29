package words

import (
	"fmt"
	"maps"
	"math"
	"math/rand"
	"regexp"
	"slices"
	"sort"
	"strings"
	"testing"
	"time"
)

var sample = strings.Fields("a ab aba abba abc ac at bat bath cab cabal cat cater crate react trace tab table tea ate eat eta team meat mate tame east seat teas sea see set tee test 7 70 77 x")

// small makes an index of every sample word and some phrases of two or three.
func small(t *testing.T, r *rand.Rand) (*index, map[string]float64) {
	have := map[string]uint8{}
	for _, w := range sample {
		have[w] = uint8(1 + r.Intn(60))
	}
	for range 200 {
		p := sample[r.Intn(len(sample))] + " " + sample[r.Intn(len(sample))]
		if r.Intn(3) == 0 {
			p += " " + sample[r.Intn(len(sample))]
		}
		have[p] = uint8(1 + r.Intn(40))
	}
	var list []Entry
	for p, w := range have {
		list = append(list, Entry{p, w})
	}
	sortEntries(list)
	x, err := unpack(Pack(list, 8))
	if err != nil {
		t.Fatal(err)
	}
	n := 0
	scores := map[string]float64{}
	x.each(func(s []byte, w uint8) bool {
		n++
		if have[string(s)] != w {
			t.Fatalf("%q has weight %d, not %d", s, w, have[string(s)])
		}
		scores[string(s)] = float64(x.logP(w))
		return true
	})
	if n != len(have) || x.size != n {
		t.Fatalf("%d phrases went in and %d came out", len(have), n)
	}
	return x, scores
}

func TestIndex(t *testing.T) {
	x, scores := small(t, rand.New(rand.NewSource(1)))
	for p := range scores {
		if x.weight(p) == 0 {
			t.Errorf("%q is missing", p)
		}
	}
	for _, p := range []string{"", "abb", "zzz", "cat ", "cat dog", "Cat", "é"} {
		if x.weight(p) != 0 {
			t.Errorf("%q shouldn't be there", p)
		}
	}
	if _, err := unpack([]byte("nonsense that is long enough to have a head and more")); err == nil {
		t.Error("a damaged index was accepted")
	}
}

// randomPattern gives a pattern in Nutrimatic's language along with an ordinary
// regular expression, over text without its spaces, that means the same.
func randomPattern(r *rand.Rand, depth int) (string, string) {
	letters := "abcestm7"
	one := func() (string, string) {
		c := string(letters[r.Intn(len(letters))])
		return c, c
	}
	switch k := r.Intn(12); {
	case k < 4 || depth == 0:
		return one()
	case k == 4:
		return "A", "[a-z]"
	case k == 5:
		return [][2]string{{"C", "[^aeiou0-9]"}, {"V", "[aeiou]"}, {"#", "[0-9]"}, {"_", "[a-z0-9]"}, {"[^abc ]", "[^abc ]"}, {"[a-c7]", "[a-c7]"}}[r.Intn(6)][0], ""
	case k < 8:
		a, x := randomPattern(r, depth-1)
		b, y := randomPattern(r, depth-1)
		return a + b, x + y
	case k == 8:
		a, x := randomPattern(r, depth-1)
		b, y := randomPattern(r, depth-1)
		return "(" + a + "|" + b + ")", "(?:" + x + "|" + y + ")"
	default:
		a, x := randomPattern(r, depth-1)
		m := []string{"*", "+", "?", "{2}", "{1,3}", "{2,}"}[r.Intn(6)]
		return "(" + a + ")" + m, "(?:" + x + ")" + m
	}
}

var classes = map[string]string{"C": "[^aeiou0-9]", "V": "[aeiou]", "#": "[0-9]", "_": "[a-z0-9]"}

func meaning(p string) *regexp.Regexp {
	var b strings.Builder
	for i := 0; i < len(p); i++ {
		if c := classes[p[i:i+1]]; c != "" {
			b.WriteString(c)
		} else if p[i] == 'A' {
			b.WriteString("[a-z]")
		} else {
			b.WriteByte(p[i])
		}
	}
	return regexp.MustCompile("^(?:" + b.String() + ")$")
}

func TestPatternsAgainstRegexp(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	x, scores := small(t, r)
	// Everything short that can be made from up to four phrases, with its best score.
	all := map[string]float64{}
	put := func(s string, v float64) {
		if old, ok := all[s]; !ok || v > old {
			all[s] = v
		}
	}
	for a, p := range scores {
		put(a, p)
	}
	for range 3 {
		for a, p := range maps.Clone(all) {
			for b, q := range scores {
				if len(a)+len(b) < 8 {
					put(a+" "+b, p+q+splice)
				}
			}
		}
	}
	tried := 0
	for range 1500 {
		p, _ := randomPattern(r, 4)
		re := meaning(p)
		m := newMachine()
		id, err := parsePattern(m, p)
		if err != nil {
			t.Fatalf("%s: %v", p, err)
		}
		s := &searcher{x: x, m: m, join: true}
		got := s.run(id, Limits{Max: 60})
		found := map[string]float64{}
		last := math.Inf(1)
		for _, g := range got.Matches {
			if g.Score > last+0.002 {
				t.Errorf("%s: %q is out of order", p, g.Text)
			}
			last = g.Score
			found[g.Text] = g.Score
			if !re.MatchString(strings.ReplaceAll(g.Text, " ", "")) {
				t.Errorf("%s: %q doesn't fit", p, g.Text)
			}
			if want, ok := all[g.Text]; ok && math.Abs(want-g.Score) > 0.002 {
				t.Errorf("%s: %q scored %.3f, not %.3f", p, g.Text, g.Score, want)
			}
		}
		if !got.More {
			last = math.Inf(-1)
		}
		for w, v := range all {
			if v > last+0.002 && re.MatchString(strings.ReplaceAll(w, " ", "")) {
				if _, ok := found[w]; !ok {
					t.Errorf("%s: missed %q at %.2f (cut %v)", p, w, v, got.Cut)
				}
			}
		}
		if len(found) > 0 {
			tried++
		}
		if t.Failed() {
			return
		}
	}
	if tried < 500 {
		t.Errorf("only %d patterns matched anything", tried)
	}
}

func searchFor(t *testing.T, x *index, p string) []string {
	t.Helper()
	m := newMachine()
	id, err := parsePattern(m, p)
	if err != nil {
		t.Fatalf("%s: %v", p, err)
	}
	s := &searcher{x: x, m: m, join: true}
	var out []string
	for _, g := range s.run(id, Limits{Max: 500}).Matches {
		out = append(out, g.Text)
	}
	return out
}

func TestPatternLanguage(t *testing.T) {
	x, _ := small(t, rand.New(rand.NewSource(3)))
	whole := func(list []string, words ...string) bool { // only the single words
		var one []string
		for _, w := range list {
			if !strings.Contains(w, " ") {
				one = append(one, w)
			}
		}
		sort.Strings(one)
		sort.Strings(words)
		return slices.Equal(one, words)
	}
	for _, c := range []struct {
		pattern string
		words   []string
	}{
		{`"<tea>"`, []string{"ate", "eat", "eta", "tea"}}, {`"<etam>"`, []string{"mate", "meat", "tame", "team"}}, {`"<(at)c(er)>"`, []string{"cater"}},
		{`"<react>"`, []string{"cater", "crate", "react", "trace"}}, {`"c<tea>r"`, []string{"cater"}}, {`"_{4}&t*[^t]*"`, []string{"abba", "team", "tame", "teas"}},
		{`"C*VC*"&"_{4}"`, []string{"bath", "test"}}, {`"#+"`, []string{"7", "70", "77"}}, {`"(ab|ba)*"`, []string{"ab", "abba"}}, {`"t<ea>"|"x"`, []string{"tea", "x"}},
		{`"A{3}"&"s?e+.*"`, []string{"eat", "eta", "sea", "see", "set"}}, {`"a.a"`, []string{"aba"}}, {`"<a?b?c?>"`, []string{"a", "ab", "abc", "ac", "cab"}},
	} {
		if got := searchFor(t, x, c.pattern); !whole(got, c.words...) {
			t.Errorf("%s gave %v, not %v", c.pattern, got, c.words)
		}
	}
	// Quotes decide where spaces may go.
	for _, p := range searchFor(t, x, `"cat eat"`) {
		if p != "cat eat" {
			t.Errorf("a quoted phrase gave %q", p)
		}
	}
	if got := searchFor(t, x, "cateat"); !slices.Contains(got, "cat eat") {
		t.Errorf("without quotes, cateat gave %v", got)
	}
	if got := searchFor(t, x, `"cateat"`); len(got) > 0 {
		t.Errorf("with quotes, cateat gave %v", got)
	}
	if got := searchFor(t, x, `"cat-eat"`); !slices.Equal(got, []string{"cat eat"}) {
		t.Errorf(`"cat-eat" gave %v`, got)
	}
	for _, bad := range []string{"", "(", ")", "<ab", "ab>", "[ab", `"ab`, "a{2", "a{x}", "a{3,1}", "*a", "Q", "é", "a\\b", "<a|b>", "[b-a]", strings.Repeat("(", 500)} {
		if _, err := parsePattern(newMachine(), bad); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestRegexAgainstRegexp(t *testing.T) {
	x, scores := small(t, rand.New(rand.NewSource(4)))
	for _, p := range []string{"^a", "t$", "^.a.$", "a.*a", "^(ab|ba)+", "e{2}", "^[^a]+$", "^t|x$", "a t", "^c.*e", `\bta`, `[[:digit:]]`, "TEA", "(?-i)TEA", "^$", "a(b|c)?a", "^(at|ate|eat)( .*)?$", `^\w+$`, `\W`, "(a)(b)"} {
		for _, skip := range []bool{false, true} {
			re := regexp.MustCompile("(?i)" + p)
			m := newMachine()
			s := &searcher{x: x, m: m, regex: true, skip: skip}
			got, err := regexOn(s, p, RegexOptions{Limits: Limits{Max: 10000}, IgnoreSpaces: skip})
			if err != nil {
				t.Fatal(p, err)
			}
			n := 0
			for w := range scores {
				if skip && strings.Contains(p, "W") {
					continue
				}
				v := w
				if skip {
					v = strings.ReplaceAll(w, " ", "")
				}
				if re.MatchString(v) {
					n++
				}
			}
			if skip && strings.Contains(p, "W") || strings.Contains(p, "?-i") {
				continue
			}
			if len(got.Matches) != n {
				t.Errorf("%s (ignoring spaces: %v) found %d, not %d", p, skip, len(got.Matches), n)
			}
		}
	}
	// Backreferences and lookarounds, checked by hand.
	for p, want := range map[string]string{
		`^(.)(.)\2\1$`: "abba", `^(.)(.)\1$`: "aba ata", `^(?=.*b)(?!.*t).{3}$`: "aba abc cab", `^(.)\1$`: "77", `(?<=c)a(?=b)[a-z]*$`: "cab cabal", `^(?!.*(.).*\1)[a-z]{5}$`: "cater crate react table trace",
	} {
		s := &searcher{x: x, m: newMachine(), regex: true}
		got, err := regexOn(s, p, RegexOptions{Limits: Limits{Max: 1000}, WordsOnly: true})
		if err != nil {
			t.Fatal(p, err)
		}
		var list []string
		for _, g := range got.Matches {
			list = append(list, g.Text)
		}
		sort.Strings(list)
		var expect []string
		for _, w := range strings.Fields(want) {
			if scores[w] != 0 {
				expect = append(expect, w)
			}
		}
		if !slices.Equal(list, expect) {
			t.Errorf("%s gave %v, not %v", p, list, expect)
		}
	}
	for _, bad := range []string{"", "(", "[a", "a**b{", `(?<n`, "+"} {
		if _, err := Regex(bad, RegexOptions{}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
}

func TestRegexIn(t *testing.T) {
	spans, more, err := RegexIn(`(\w)(\d+)`, "a1 b22 é9 c333", Limits{Max: 3})
	if err != nil || !more || len(spans) != 3 || spans[1].Text != "b22" || spans[1].Start != 3 || spans[1].Groups[1] != "22" || spans[2].Text != "é9" {
		t.Errorf("got %+v %v %v", spans, more, err)
	}
	if spans, _, err := RegexIn("x*", "axb", Limits{}); err != nil || len(spans) < 2 {
		t.Errorf("an empty match stopped it: %+v %v", spans, err)
	}
	start := time.Now()
	RegexIn(`(a+)+$`, strings.Repeat("a", 60)+"b", Limits{Time: time.Second})
	if time.Since(start) > 5*time.Second {
		t.Error("a runaway expression wasn't stopped")
	}
}

// slowAnagrams finds every set of words that uses the letters exactly.
func slowAnagrams(list []word, have counts, from, words int, repeat bool, keep func([]string), so []string) {
	if have.total() == 0 {
		keep(so)
		return
	}
	if words == 0 {
		return
	}
	for i := from; i < len(list); i++ {
		c, _ := lettersOf(list[i].text)
		if have.has(&c) {
			next := i + 1
			if repeat {
				next = i
			}
			slowAnagrams(list, have.minus(&c), next, words-1, repeat, keep, append(so, list[i].text))
		}
	}
}

func canon(s string) string {
	f := strings.Fields(strings.ToLower(s))
	sort.Strings(f)
	return strings.Join(f, " ")
}

func TestAnagramsAgainstSlow(t *testing.T) {
	for _, c := range []struct {
		text string
		opt  AnagramOptions
	}{
		{"dormitory", AnagramOptions{MaxWords: 3}}, {"listen", AnagramOptions{}}, {"teatea", AnagramOptions{Repeat: true}}, {"teatea", AnagramOptions{}}, {"notnot", AnagramOptions{Repeat: true, MaxWords: 2}},
		{"astronomer", AnagramOptions{MaxWords: 2}}, {"dormitory", AnagramOptions{MinLetters: 2, MaxLetters: 5, Alphabet: true}}, {"stop post", AnagramOptions{MaxWords: 2}}, {"dirty room", AnagramOptions{Exclude: []string{"Dirty", "room"}, MaxWords: 3}},
		{"schön rot", AnagramOptions{Language: "german", MaxWords: 3}},
	} {
		c.opt.Limits = Limits{Max: 200_000, Time: time.Minute}
		got, err := Anagram(c.text, c.opt)
		if err != nil {
			t.Fatal(err)
		}
		have, _ := lettersOf(c.text)
		opt := c.opt
		groups, _ := candidates(have, &opt)
		var list []word
		for _, g := range groups {
			list = append(list, g.words...)
		}
		most := c.opt.MaxWords
		if most == 0 {
			most = 20
		}
		want := map[string]bool{}
		slowAnagrams(list, have, 0, most, c.opt.Repeat, func(w []string) { want[canon(strings.Join(w, " "))] = true }, nil)
		seen := map[string]bool{}
		size := 0
		for _, l := range got.Lines {
			k := canon(l)
			if seen[k] || !want[k] {
				t.Errorf("%s: %q is wrong or repeated", c.text, l)
			}
			seen[k] = true
			if n := len(strings.Fields(l)); n < size {
				t.Errorf("%s: %q comes after longer ones", c.text, l)
			} else {
				size = n
			}
		}
		if len(seen) != len(want) || got.Count != len(want) || got.More || got.Cut {
			t.Errorf("%s: found %d (count %d) of %d", c.text, len(seen), got.Count, len(want))
		}
	}
}

func TestAnagramOptions(t *testing.T) {
	run := func(text string, opt AnagramOptions) []string {
		a, err := Anagram(text, opt)
		if err != nil {
			t.Fatal(text, err)
		}
		return a.Lines
	}
	if l := run("dormitory", AnagramOptions{Limits: Limits{Max: 3}}); len(l) != 3 || l[0] != "dormitory" || l[1] != "dirty room" {
		t.Errorf("dormitory gave %v", l)
	}
	for _, l := range run("public relations", AnagramOptions{Include: []string{"Crab"}, Limits: Limits{Max: 50}, MaxWords: 3}) {
		if !strings.HasPrefix(l, "Crab ") || len(strings.Fields(l)) > 3 {
			t.Errorf("%q should have started with Crab", l)
		}
	}
	if _, err := Anagram("cat", AnagramOptions{Include: []string{"dog"}}); err == nil {
		t.Error("cat can't include dog")
	}
	for _, bad := range []string{"", "123 !", strings.Repeat("a", 101), "привет"} {
		if _, err := Anagram(bad, AnagramOptions{}); err == nil {
			t.Errorf("%q was accepted", bad)
		}
	}
	if _, err := Anagram("cat", AnagramOptions{Language: "klingon"}); err == nil {
		t.Error("there is no Klingon list")
	}
	c, err := Candidates("dormitory", AnagramOptions{MinLetters: 5})
	if err != nil || c[0] != "dormitory" || !slices.Contains(c, "dirty") || slices.Contains(c, "room") {
		t.Errorf("candidates gave %v %v", c, err)
	}
	for _, l := range Languages {
		if n := run("orientation sale", AnagramOptions{Language: l.ID, Limits: Limits{Max: 5}}); len(n) == 0 {
			t.Errorf("%s gave nothing", l.Name)
		}
	}
	// The best few must be the same however many are asked for.
	for text, want := range map[string]string{"clint eastwood": "old west action", "eleven plus two": "twelve plus one", "a gentleman": "elegant man", "slot machines": "machines lost"} {
		if l := run(text, AnagramOptions{Limits: Limits{Max: 10000}, MaxWords: 3}); !slices.ContainsFunc(l, func(s string) bool { return canon(s) == canon(want) }) {
			t.Errorf("%s: %s is missing", text, want)
		}
	}
	many, few := run("clint eastwood", AnagramOptions{Limits: Limits{Max: 5000}}), run("clint eastwood", AnagramOptions{Limits: Limits{Max: 20}})
	if !slices.Equal(many[:20], few) {
		t.Errorf("asking for fewer changed the answer:\n%v\n%v", many[:20], few)
	}
	if s := Style("schön dr. o'neil-smith", "first"); s != "Schön Dr. O'neil-Smith" {
		t.Errorf("styled as %q", s)
	}
}

// randomRegex makes expressions full of backreferences and lookarounds.
func randomRegex(r *rand.Rand, depth int, groups *int) string {
	switch k := r.Intn(20); {
	case k < 6 || depth == 0:
		return []string{"a", "t", "e", ".", "[a-e]", "[^at]", `\w`, "s", " ", "^", "$"}[r.Intn(9)+r.Intn(5)/4*r.Intn(3)]
	case k < 10:
		return randomRegex(r, depth-1, groups) + randomRegex(r, depth-1, groups)
	case k < 13:
		*groups++
		return "(" + randomRegex(r, r.Intn(2), groups) + ")"
	case k < 16 && *groups > 0:
		return fmt.Sprintf(`\%d`, 1+r.Intn(min(9, *groups)))
	case k == 16:
		return "(?:" + randomRegex(r, depth-1, groups) + "|" + randomRegex(r, depth-1, groups) + ")"
	case k == 17:
		return "(?:" + randomRegex(r, depth-1, groups) + ")" + []string{"*", "+", "?"}[r.Intn(3)]
	case k == 18:
		return []string{"(?=", "(?!"}[r.Intn(2)] + randomRegex(r, depth-1, groups) + ")"
	case k == 19:
		return []string{"(?<=", "(?<!"}[r.Intn(2)] + randomRegex(r, 1, groups) + ")"
	}
	return "a"
}

func TestRegexMachine(t *testing.T) {
	r := rand.New(rand.NewSource(7))
	x, scores := small(t, r)
	exact, total := 0, 0
	for range 8000 {
		groups := 0
		p := ""
		for range 1 + r.Intn(4) {
			p += randomRegex(r, 3, &groups)
		}
		if r.Intn(2) == 0 {
			p = "^" + p + "$"
		}
		full, err := compile(p)
		if err != nil {
			continue
		}
		total++
		m := newMachine()
		id, sure := m.regex(simplify(p))
		if m.full {
			continue
		}
		s := &searcher{x: x, m: m, regex: true}
		got := map[string]bool{}
		for _, g := range s.run(id, Limits{Max: 10000}).Matches {
			got[g.Text] = true
		}
		if sure {
			exact++
		}
		for w := range scores {
			want, err := full.MatchString(w)
			if err != nil {
				continue
			}
			if want && !got[w] {
				t.Fatalf("%s missed %q (exact: %v)", p, w, sure)
			}
			if sure && got[w] && !want {
				t.Fatalf("%s matched %q by mistake", p, w)
			}
		}
	}
	t.Logf("%d of %d expressions were exact", exact, total)
	if exact < total/2 {
		t.Error("too few were exact")
	}
}

func TestDamagedIndex(t *testing.T) {
	var list []Entry
	for _, w := range []string{"cat", "cats", "dog", "dogs", "hot dog", "hot dogs", "running", "sitting", "standing"} {
		list = append(list, Entry{w, uint8(20 + len(w))})
	}
	b := Pack(list, 3)
	x, err := unpack(b)
	if err != nil {
		t.Fatal(err)
	}
	i := 0
	x.each(func(text []byte, w uint8) bool {
		if string(text) != list[i].Text || w != list[i].Weight {
			t.Errorf("%s %d, want %v", text, w, list[i])
		}
		i++
		return true
	})
	if i != len(list) {
		t.Errorf("%d phrases", i)
	}
	for at := range b {
		for _, v := range []byte{0, 1, 0x7f, 0xff} {
			c := append([]byte{}, b...)
			if c[at] = v; at < 40 && at%8 > 1 {
				continue // only says that it is enormous
			}
			unpack(c)
		}
		unpack(b[:at])
	}
}

func TestForget(t *testing.T) {
	Load()
	forget()
	if f, err := Find(`"t__ great g____*"`, Limits{Max: 20, Time: time.Minute}); err != nil || !slices.ContainsFunc(f.Matches, func(m Match) bool { return m.Text == "the great gatsby" }) {
		t.Errorf("after the index was let go: %v %v", f.Matches, err)
	}
}
