package stego

import (
	"strings"
	"testing"
)

func TestReadSymbols(t *testing.T) {
	const text = "THETREASUREISHIDDENBENEATHTHEOLDSTONEBRIDGENEARTHERIVER"
	for name, c := range map[string][2]string{
		"flags": {"Signal flags", "MEETATTHEOLDBRIDGE"}, "morse": {"Morse code", "--..-/.--/-...../---.-..-../-....-...-..--.."}, "braille": {"Braille", "MEETMEATTHEOLDSTONEBRIDGE"},
		"braille-rings": {"Braille", "MEETMEATTHEOLDSTONEBRIDGE"}, "pigpen-hand": {"Pigpen (grid, dotted grid, X, dotted X)", text}, "pigpen2-small": {"Pigpen (grid, X, dotted grid, dotted X)", text},
		"pigpen-pairs": {"Pigpen (two letters in each space)", text}, "runes": {"Runes (Elder Futhark)", strings.Replace(text, "RIVER", "RIWER", 1)}, "semaphore": {"Semaphore", text},
		"quadoo": {"Quadoo", "THEKEYISHIDDENBEHINDTHEWATER"},
	} {
		p, err := Open(file(t, "symbols-"+name+".png"))
		if err != nil {
			t.Fatal(err)
		}
		s := p.ReadSymbols(SymbolOptions{})
		if len(s.Readings) == 0 || s.Readings[0].Name != c[0] || strings.Join(strings.Fields(s.Readings[0].Text), "") != c[1] {
			t.Errorf("%s: %+v", name, s.Readings)
		}
	}
	// Symbols of no known alphabet still come out as one letter each.
	p, _ := Open(file(t, "symbols-unknown.png"))
	s := p.ReadSymbols(SymbolOptions{})
	want := "THE TREASURE IS HIDDEN BENEATH THE OLD STONE BRIDGE NEAR THE RIVER WHERE THE WATER TURNS AND THE STONES ARE GREEN LOOK FOR THE MARK OF THE RAVEN AND DIG THERE"
	got := strings.Join(strings.Fields(s.Text), " ")
	to, from := map[byte]byte{}, map[byte]byte{}
	for i := range min(len(want), len(got)) {
		a, b := got[i], want[i]
		if x, ok := to[a]; ok && x != b {
			t.Fatalf("%q isn't a substitution", got)
		}
		if x, ok := from[b]; ok && x != a {
			t.Fatalf("%q isn't a substitution", got)
		}
		to[a], from[b] = b, a
	}
	if len(got) != len(want) {
		t.Errorf("%q", got)
	}
}

func TestWhatIsWorthTelling(t *testing.T) {
	first := func(name string) Reading {
		p, err := Open(file(t, name))
		if err != nil {
			t.Fatal(err)
		}
		if s := p.ReadSymbols(SymbolOptions{}); len(s.Readings) > 0 {
			return s.Readings[0]
		}
		return Reading{}
	}
	for file, name := range map[string]string{"galactic": "Standard Galactic Alphabet", "unicode": "Standard Galactic Alphabet (Unicode)", "templar": "Templar", "dancing": "Dancing Men",
		"bill": "Gravity Falls (Bill Cipher)", "author": "Gravity Falls (The Author)", "aurebesh": "Aurebesh", "zodiac": "Zodiac (Z408)"} {
		want := "THE HIDDEN DOOR IS BEHIND THE WATER"
		if file == "zodiac" {
			want = "ILIKEKILLINGPEOPL"
		}
		if r := first("symbols-" + file + ".png"); !r.Sure || r.Name != name || !strings.HasPrefix(r.Text, want) {
			t.Errorf("%s: %+v", file, r)
		}
	}
	for _, n := range []string{"writing.png", "symbols-unknown.png"} {
		if r := first(n); r.Sure {
			t.Errorf("%s was read as %+v", n, r)
		}
	}
}
