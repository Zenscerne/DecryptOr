package crack

import (
	"strings"
	"testing"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// TestVariants covers the less usual ways of writing a cipher: Trilateral in
// any three symbols, with the space first or last, and every pair of layouts.
func TestVariants(t *testing.T) {
	lang.Load()
	const text = "BRING THE LANTERNS AND STAY BY THE GATE"
	check := func(name, ct, want string) {
		r := Solve(ct, Options{})
		if len(r.Results) == 0 || letters(strings.ToUpper(r.Results[0].Plain)) != letters(want) {
			t.Errorf("%s: %q gave %+v", name, ct, r.Results)
		} else if v := r.Summary().Verdict; v != Solved {
			t.Errorf("%s: right, but the verdict was %v", name, v)
		}
	}
	for _, order := range []string{"ABCDEFGHIJKLMNOPQRSTUVWXYZ ", " ABCDEFGHIJKLMNOPQRSTUVWXYZ"} {
		for _, sym := range []string{"ABC", "123", "012", "XYZ", "zqm", "RGB", ".-/", "!?*"} {
			for _, sep := range []string{"", " "} {
				var ct []string
				for _, c := range text {
					i := strings.IndexRune(order, c)
					ct = append(ct, string([]byte{sym[i/9], sym[i/3%3], sym[i%3]}))
				}
				check("trilateral "+sym+order[:1], strings.Join(ct, sep), text)
			}
		}
	}
	for _, k := range cipher.KeyboardKeys {
		if strings.Contains(k, "-") {
			ct, _ := cipher.Keyboard("Bring the lanterns and wait by the gate", k, true)
			check("keyboard "+k, ct, "BRING THE LANTERNS AND WAIT BY THE GATE")
		}
	}

	// Taps in any symbol, and any mark between groups.
	flat := func(chain string) string {
		st, err := cipher.ParseChain("to " + chain)
		if err != nil {
			t.Fatal(err)
		}
		ct, err := st[0].Run(text)
		if err != nil {
			t.Fatal(err)
		}
		return ct
	}
	taps := strings.Join(strings.Fields(strings.ReplaceAll(flat("tapcode"), "/", "")), " ")
	for _, m := range []string{"..", "**", "xx", "##", "//", "XX", "••"} {
		m = m[:len(m)/2]
		check("taps "+m, strings.ReplaceAll(taps, ".", m), text)
		check("taps "+m+" in words", strings.ReplaceAll(strings.ReplaceAll(flat("tapcode"), "/", "|"), ".", m), text)
	}
	check("taps with dashes", strings.ReplaceAll(taps, " ", "-"), text)
	check("taps with commas", strings.NewReplacer(".", "#", " ", ",").Replace(taps), text)
	cut := func(s string, n int, mark string) string {
		s = strings.ReplaceAll(s, " ", "")
		var out []string
		for i := 0; i < len(s); i += n {
			out = append(out, s[i:min(i+n, len(s))])
		}
		return strings.Join(out, mark)
	}
	for _, m := range []string{"-", "|", "_", "."} {
		check("hex "+m, cut(flat("hex"), 2, m), text)
		check("dna "+m, cut(flat("dna"), 3, m), text)
		check("binary "+m, cut(flat("binary"), 8, m), text)
		check("bacon "+m, cut(flat("bacon"), 5, m), text)
	}

	// Grids of the user's own, with and without J or K.
	for _, name := range []string{"polybius", "tapcode"} {
		for _, key := range []string{"LANTERN", "KINGFISHER", "JACKDAWS", "ZYXWVUTSRQPONMLKIHGFEDCBA", "QWERTYUIOPASDFGHJKLZXCVBN"} {
			ct := flat(name + " " + key)
			r := Solve(ct, Options{Keys: []string{key}})
			if len(r.Results) == 0 || letters(strings.ToUpper(r.Results[0].Plain)) != letters(text) || !strings.HasPrefix(r.Results[0].Chain(), name) {
				t.Errorf("%s with %s: got %+v", name, key, r.Results)
			}
		}
	}
}
