package cipher

import (
	"slices"
	"strings"
	"testing"
)

func plain(s string) string {
	return strings.Map(func(r rune) rune {
		if r == ' ' || r == '/' {
			return -1
		}
		return r
	}, strings.ToUpper(s))
}

func TestPublishedEncodings(t *testing.T) {
	for _, c := range published {
		if !EncodingNamed(c.name).Fits(ShapeOf(c.coded)) {
			t.Errorf("%s: its own output doesn't fit it: %.60q", c.name, c.coded)
		}
		got := EncodingNamed(c.name).Decode(c.coded)
		if len(got) == 0 && EncodingNamed(c.name).Raw != nil {
			for _, b := range EncodingNamed(c.name).Raw(c.coded) {
				got = append(got, string(b))
			}
		}
		if !slices.ContainsFunc(got, func(g string) bool { p := plain(c.plain); return strings.HasPrefix(plain(g), p[:min(10, len(p))]) }) {
			t.Errorf("%s: %.60q gives %q, want %q", c.name, c.coded, got, c.plain)
		}
	}
}

func TestEveryEncodingRoundTrips(t *testing.T) {
	for _, e := range Encodings {
		if e.Encode == nil {
			continue
		}
		for _, pt := range []string{"HELLO WORLD THIS IS A TEST", "MEETMEATNOON", "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG"} {
			if e.Name == "dtmf" {
				pt = "911420"
			}
			ct := e.Encode(pt)
			if ct == pt {
				continue // nothing needed escaping
			}
			if !e.Fits(ShapeOf(ct)) {
				t.Errorf("%s: its own output doesn't fit it: %.60q", e.Name, ct)
			}
			got := e.Decode(ct)
			if len(got) == 0 && e.Raw != nil {
				for _, b := range e.Raw(ct) {
					got = append(got, string(b))
				}
			}
			want := strings.NewReplacer("J", "I", "V", "U", "Q", "K", "Z", "S").Replace(plain(pt))
			if !slices.ContainsFunc(got, func(g string) bool {
				return strings.NewReplacer("J", "I", "V", "U", "Q", "K", "Z", "S", "C", "K").Replace(plain(g)) == strings.ReplaceAll(want, "C", "K")
			}) {
				t.Errorf("%s: %q -> %.80q -> %.200q", e.Name, pt, ct, got)
			}
		}
	}
}

// Loops that are turned into multiplications must act like the real thing.
func TestBrainfuckLoops(t *testing.T) {
	for src, want := range map[string]string{
		"++++++++[>++++[>++>+++>+++>+<<<<-]>+>+>->>+[<]<-]>>.>---.+++++++..+++.>>.<-.<.+++.------.--------.>>+.": "Hello World!",
		"++++++++[>++++++++<-]>+.>++++++++[<+>-]<.+++.":                                                          "AIL",
		"++++++++++[>+++++++>++++++++++<<-]>++.>+.+++++++..+++.":                                                 "Hello",
	} {
		if got := decodeBrainfuck(src); len(got) != 1 || got[0] != want {
			t.Errorf("got %q, want %q", got, want)
		}
	}
}
