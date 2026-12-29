package cipher

import "testing"

func TestBooks(t *testing.T) {
	for in, want := range map[string]string{
		"9780306406157": "978-0-306-40615-7", "ISBN 978-0-306-40615-7": "978-0-306-40615-7", "0-306-40615-2": "978-0-306-40615-7",
		"80306406157": "978-0-306-40615-7", "0306406157": "978-0-306-40615-7", "306406152": "978-0-306-40615-7", "306406157": "978-0-306-40615-7",
		"030640615": "978-0-306-40615-7", "080442957X": "978-0-8044-2957-3", "9791034602001": "979-10-346-0200-1",
	} {
		b := Books(in)
		if len(b) == 0 || b[0].Split != want {
			t.Errorf("%s: %+v, want %s", in, b, want)
		}
	}
	for _, in := range []string{"9780306406158", "12345", "hello world"} {
		if b := Books(in); len(b) > 0 && b[0].Good {
			t.Errorf("%s was taken for %+v", in, b[0])
		}
	}
}

func TestLetterNumbers(t *testing.T) {
	for _, c := range []struct{ op, in, want string }{
		{"a1z26", "8 5 12 12 15", "HELLO"}, {"a0z25", "7 4 11 11 14", "HELLO"}, {"a0z25", "0-1-25", "ABZ"},
		{"a1z26-joined", "20851392071925112225", ""}, {"a1z26-joined", "8512121523151812420855", "HELLOWORLDTHEE"},
		{"a1z26-joined", "0805121215", "HELLO"}, {"a0z25-joined", "74111114221417113", "HELLOWORLD"},
	} {
		got := EncodingNamed(c.op).Decode(c.in)
		if c.want == "" {
			continue // only that it doesn't fail
		}
		if len(got) != 1 || got[0] != c.want {
			t.Errorf("%s %s: %q", c.op, c.in, got)
		}
	}
}

func TestDotsAndLines(t *testing.T) {
	for _, c := range []struct{ name, code, plain string }{
		{"braille-numbers", "136 1 1345", "UAN"}, {"braille-numbers-rows", "156 1 1245", "UAN"},
		{"braille-numbers", "3456 1 12 / 6 125 15 123 123 135", "12 HELLO"}, {"braille-numbers", "3456 14 12 0 125,15,123,123,135", "32 HELLO"},
		{"braille-numbers", "125-15-123-123-135 2456-135-1235-123-145", "HELLO WORLD"},
		{"braille-numbers", "125 15 123 123 135  2456 135 1235 123 145", "HELLO WORLD"},
		{"braille-numbers-rows", "134 14 135 135 145\n2346 145 1345 135 124", "HELLO WORLD"},
		{"quadoo", "12346 234 25 235 1234 1234", "QUADOO"}, {"quadoo", "61 432 52 / 156 123", "GUA 42"},
		{"braille-numbers", "17 1 12 15", ""}, {"quadoo", "11 22 33", ""},
	} {
		got, err := Convert(c.name, c.code, "", Params{}, false)
		if got != c.plain || c.plain == "" && err == nil {
			t.Errorf("%s %q: %q %v", c.name, c.code, got, err)
		}
	}
	const all = "THE QUICK BROWN FOX JUMPS OVER THE LAZY DOG 1234567890"
	for _, name := range []string{"braille-numbers", "braille-numbers-rows", "quadoo"} {
		code, _ := Convert(name, all, "", Params{}, true)
		if got, _ := Convert(name, code, "", Params{}, false); got != all {
			t.Errorf("%s: %q became %q", name, code, got)
		}
	}
}
