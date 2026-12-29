package crack

import (
	"encoding/hex"
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

type Verdict int

const (
	Unsolved Verdict = iota
	Possible
	Likely
	Solved
)

func (v Verdict) String() string {
	return [...]string{"not solved", "possible", "likely", "solved"}[v]
}

// Judge says how far to trust the best result. The thresholds sit above what
// random letters ever reached in testing, which was below 0.
func Judge(res []Result) (Verdict, string) {
	if len(res) == 0 {
		return Unsolved, ""
	}
	best := res[0]
	v, note := Unsolved, "nothing here beats random chance; treat these as guesses"
	switch {
	case best.Score >= 3:
		v, note = Solved, fmt.Sprintf("about 10^%.0f times better than chance", best.Score)
	case best.Score >= 1:
		v, note = Likely, "good fit, but the message is short enough to double-check"
	case best.Score >= 0 || best.Score >= -1 && best.Kind == "":
		v, note = Possible, "a weak fit; see if it makes sense for the puzzle"
	}
	// A close rival with a different reading means the text can't decide.
	if v > Possible {
		for _, r := range res[1:] {
			if best.Score-r.Score > 1 {
				break
			}
			if differs(best.letters, r.letters) {
				return Possible, "another answer fits almost as well; compare the candidates"
			}
		}
	}
	// A long answer can beat chance easily while still being partly scrambled.
	if v == Solved && (best.Cipher == "symbols" || senseless(best.Key)) && (best.Score < 7 || len(best.letters) < 200 && lang.Segment(best.letters) < -0.81*float64(len(best.letters))) {
		return Likely, "a good fit, but with a random key a few letters may still be wrong"
	}
	if v == Solved && best.Score < 6 && shuffles[best.Cipher] && len(cipher.Letters(best.Key)) == 0 {
		return Likely, "a good fit, but a few letters may be in the wrong order"
	}
	if v == Solved && best.Kind == "" && scrambled(best.letters) {
		return Likely, "mostly right, but parts of it may still be scrambled"
	}
	return v, note
}

// Summary is a report boiled down to what a person should be told.
type Summary struct {
	Title   string // solved, likely, possible, decoded, not solved, readable, unknown
	Note    string
	Verdict Verdict
	Results []Result      // best first
	Short   bool          // several keys give real words, so the list is worth reading
	Guesses []Guess       // what it could be, when it isn't solved
	Known   *cipher.Known // set when it was recognised
}

// shuffles are the ciphers whose keys, when they aren't words, can be nearly
// right.
var shuffles = map[string]bool{"columnar": true, "amsco": true, "redefence": true, "grille": true}

// settled is true when decoding alone gave something about as readable as the
// best a search for keys could do. Names and abbreviations often look unlikely,
// and a found key always looks a little too good.
func settled(p *Result, res []Result) bool {
	if res[0].Cipher == "" || !mostlyLetters(p.Plain) {
		return false
	}
	for _, r := range res {
		if r.Chain() == p.Chain() {
			return r.Score > -2.5 && res[0].Score-r.Score < 3
		}
	}
	return false
}

const manyKeys = "with so few letters, many keys give real words. The likeliest are first. A known word or a guess at the key settles it"

func (rep Report) Summary() Summary {
	res := rep.Results
	v, note := Judge(res)
	s := Summary{Title: v.String(), Note: note, Verdict: v, Results: res, Guesses: rep.Guesses}
	if rep.Known != nil && v <= Possible {
		return Summary{Title: "recognised", Note: "this is " + rep.Known.Name + ". " + rep.Known.Note, Verdict: Unsolved, Known: rep.Known}
	}
	if len(rep.Readings) > 0 && v <= Possible {
		all := tidy(slices.DeleteFunc(append(slices.Clone(rep.Readings), res...), func(r Result) bool { return r.Chain() == "" }))
		if v == Possible && res[0].Chain() != "" { // a cipher without a key is the simpler answer
			first := res[0]
			all = append([]Result{first}, slices.DeleteFunc(all, func(r Result) bool { return string(r.letters) == string(first.letters) })...)
		}
		return Summary{Title: Possible.String(), Note: manyKeys, Verdict: Possible, Results: all, Short: true, Guesses: rep.Guesses}
	}
	// Decoding can succeed without anything that looks like English coming out.
	if p := rep.Peeled; p != nil && v <= Possible {
		same := len(res) > 0 && res[0].Chain() == p.Chain()
		if len(res) == 0 || v == Unsolved || same || settled(p, res) {
			if !same {
				s.Results = append([]Result{*p}, res...)
			}
			s.Title, s.Note = "decoded", "but this may not be the final answer"
		}
	}
	if len(s.Results) > 0 && s.Results[0].Chain() == "" {
		if v >= Likely {
			s.Title, s.Note = "readable", "this is already plain English"
			return s
		}
	}
	kept := make([]Result, 0, len(s.Results)) // the untouched text isn't an answer
	for _, r := range s.Results {
		if r.Chain() != "" {
			kept = append(kept, r)
		}
	}
	s.Results = kept
	if len(s.Results) == 0 {
		s.Title, s.Note, s.Verdict = "unknown", "nothing I know fits this", Unsolved
		return s
	}
	if k := s.Results[0].Kind; k != "" && k != "code" && s.Title != "not solved" {
		s.Note = "found a " + k
		if strings.ContainsRune("AEIO", rune(k[0]&^0x20)) {
			s.Note = "found an " + k
		}
	}
	if s.Title == "not solved" {
		s.Note = "nothing here beats random chance"
	}
	if best := s.Results[0]; best.key != nil && v <= Likely && len(best.letters) <= shortText {
		s.Short = true
		s.Note = manyKeys
	}
	return s
}

// Trail lists every step, including the last cipher.
func (r Result) Trail() []Step {
	t := append([]Step{}, r.Steps...)
	if r.Cipher != "" {
		t = append(t, Step{Op: r.LastOp(), Text: r.Plain})
	}
	return t
}

// Printable describes binary data instead of returning it raw.
func Printable(s string) string {
	if s == "" || cipher.Readable([]byte(s)) {
		return s
	}
	h := hex.EncodeToString([]byte(s[:min(len(s), 48)]))
	if len(s) > 48 {
		h += "..."
	}
	return fmt.Sprintf("[%d bytes that aren't text: %s]", len(s), h)
}

// fluency is the average score per letter: about -0.8 for ordinary English.
func fluency(p []uint8) float64 {
	seg := lang.Segment(p)
	return math.Max(seg, lang.Chars(p)) / float64(len(p))
}

// senseless is true for a long key that doesn't spell anything.
func senseless(key string) bool {
	k := cipher.Letters(strings.Fields(key + " ?")[0])
	return len(k) >= 8 && lang.Key(k) < -1.2*float64(len(k))
}

// scrambled is true for letters that beat chance but don't read as well as
// English does.
func scrambled(l []uint8) bool {
	if len(l) < 40 || lang.Chars(l) >= -1.02*float64(len(l)) {
		return false
	}
	return fluency(l) < -1.02 // slower, as it looks for words
}

func differs(a, b []uint8) bool {
	if len(a) != len(b) {
		return true
	}
	d := 0
	for i := range a {
		if a[i] != b[i] {
			d++
		}
	}
	return d*10 > len(a)
}

type Fragment struct {
	At     int     `json:"position"` // letters before the crib
	Cipher string  `json:"cipher"`
	Key    string  `json:"key"`
	Score  float64 `json:"-"`
}

// Drag gives the key letters needed to put crib at every position.
func Drag(text, crib string, modes []cipher.Mode, abc *cipher.Alphabet) []Fragment {
	s := newSolver(newBoard(text, Options{}), Options{Alphabet: abc})
	w := cipher.Letters(crib)
	var out []Fragment
	for _, m := range modes {
		if m == cipher.Autokey {
			continue
		}
		for at := 0; at+len(w) <= len(s.ct); at++ {
			k := make([]uint8, len(w))
			possible := true
			for i, p := range w {
				l, ok := s.keyLetter(m, at+i, p)
				k[i] = l
				possible = possible && ok
			}
			if !possible {
				continue
			}
			seg := lang.Segment(k)
			// A short key wraps inside the crib, so score its repeat unit.
			for d := 2; d < len(k); d++ {
				if periodic(k, d) {
					one := lang.Segment(k[:d])
					seg = math.Max(seg, one)
					break
				}
			}
			out = append(out, Fragment{at, m.String(), cipher.ShowKey(k, m), seg})
		}
	}
	lang.SortedByScore(out, func(f Fragment) float64 { return f.Score })
	return out
}

func periodic(k []uint8, d int) bool {
	for i := d; i < len(k); i++ {
		if k[i] != k[i-d] {
			return false
		}
	}
	return true
}

type Stats struct {
	Letters int      `json:"letters"`
	IC      float64  `json:"ic"`
	Reading string   `json:"reading"`
	Lengths []Length `json:"lengths"`
	Repeats []Repeat `json:"repeats"`
}

type Length struct {
	Length int     `json:"length"`
	IC     float64 `json:"ic"`
}

type Repeat struct {
	Text string `json:"text"`
	Gap  int    `json:"gap"`
}

// Analyse gives the classic pen-and-paper measurements.
func Analyse(text string) Stats {
	p := cipher.Letters(text)
	s := Stats{Letters: len(p), IC: lang.IC(p)}
	switch {
	case len(p) < 40:
		s.Reading = "too short for letter statistics to mean much"
	case s.IC > 0.058:
		s.Reading = "uneven like plain English: probably a transposition, Caesar or simple substitution"
	case s.IC > 0.048:
		s.Reading = "in between: could be a short key, or a different cipher"
	default:
		s.Reading = "flat, as expected from Vigenere with a longer key"
	}
	for L := 1; L <= 26 && L*3 <= len(p); L++ {
		var t float64
		for j := range L {
			var col []uint8
			for i := j; i < len(p); i += L {
				col = append(col, p[i])
			}
			t += lang.IC(col)
		}
		s.Lengths = append(s.Lengths, Length{L, t / float64(L)})
	}
	sort.SliceStable(s.Lengths, func(i, j int) bool { return s.Lengths[i].IC > s.Lengths[j].IC })
	s.Lengths = s.Lengths[:min(6, len(s.Lengths))]

	used := map[int]bool{}
	for n := 8; n >= 3 && len(s.Repeats) < 8; n-- {
		last := map[string]int{}
		for i := 0; i+n <= len(p); i++ {
			g := string(p[i : i+n])
			if at, ok := last[g]; ok && !used[i] && len(s.Repeats) < 8 {
				s.Repeats = append(s.Repeats, Repeat{cipher.Text(p[i : i+n]), i - at})
				for x := i; x < i+n; x++ {
					used[x] = true
				}
			}
			last[g] = i
		}
	}
	return s
}
