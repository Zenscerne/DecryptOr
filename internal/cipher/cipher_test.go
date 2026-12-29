package cipher

import (
	"strings"
	"testing"
)

func alpha(t *testing.T, s string) *Alphabet {
	a, err := NewAlphabet(s)
	if err != nil {
		t.Fatal(err)
	}
	return a
}

func TestKnownAnswers(t *testing.T) {
	kryptos := Params{Alphabet: alpha(t, "KRYPTOS")}
	for _, c := range []struct {
		name             string
		p                Params
		key, plain, want string
	}{
		{"vigenere", Params{}, "LEMON", "attack at dawn", "lxfopv ef rnhr"},
		{"vigenere", kryptos, "PALIMPSEST", "BETWEENSUBTLESHADING", "EMUFPHZLRFAXYUSDJKZL"},
		{"beaufort", Params{}, "FORTIFICATION", "DEFENDTHEEASTWALLOFTHECASTLE", "CKMPVCPVWPIWUJOGIUAPVWRIWUUK"},
		{"autokey", Params{}, "QUEENLY", "ATTACK AT DAWN", "QNXEPV YT WTWP"},
		{"gronsfeld", Params{}, "31415", "WIKIPEDIA", "ZJOJUHEMB"},
		{"porta", Params{}, "FORTIFICATION", "DEFENDTHEEASTWALLOFTHECASTLE", "SYNNJSCVRNRLAHUTUKUCVRYRLANY"},
		{"caesar", Params{}, "3", "Hello, World", "Khoor, Zruog"},
		{"atbash", Params{}, "", "wizard", "draziw"},
		{"affine", Params{}, "5x+8", "AFFINE CIPHER", "IHHWVC SWFRCP"},
		{"railfence", Params{}, "3", "WEAREDISCOVEREDFLEEATONCE", "WECRLTEERDSOEEFEAOCAIVDEN"},
		{"columnar", Params{}, "ZEBRAS", "WEAREDISCOVEREDFLEEATONCEQKJEU", "EVLNEACDTKESEAQROFOJDEECUWIREE"},
		{"playfair", Params{}, "playfair example", "HIDETHEGOLDINTHETREESTUMP", "BMODZBXDNABEKUDMUIXMMOUVIF"},
		{"bifid", Params{}, "BGWKZQPNDSIOAXEFCLUMTHYVR", "FLEEATONCE", "UAEOLWRINS"},
		{"substitution", Params{}, "ZEBRAS", "flee at once. we are discovered!", "siaa zq lkba. va zoa rfpbluaoar!"},
		{"morse", Params{}, "", "SOS NOW", "... --- ... / -. --- .--"},
		{"a1z26", Params{}, "", "HI ZOE", "8 9 / 26 15 5"},
		{"polybius", Params{}, "", "BAT", "12 11 44"},
		{"base64", Params{}, "", "Hello", "SGVsbG8="},
		{"rot47", Params{}, "", "Hello", "w6==@"},
		{"base58", Params{}, "", "Hello World!", "2NEpo7TZRRrLZSi2U"},
		{"base45", Params{}, "", "Hello!!", "%69 VD92EX0"},
		{"base62", Params{}, "", "Hello World!", "T8dgcjRGkZ3aysdN"},
		{"base85", Params{}, "", "Hello world!", "87cURD]j7BEbo80"},
		{"base91", Params{}, "", "test", "fPNKd"},
		{"uuencode", Params{}, "", "Cat", "#0V%T"},
		{"baudot", Params{}, "", "HI 5", "10100 00110 00100 11011 10000"},
		{"nato", Params{}, "", "ZEN", "ZULU ECHO NOVEMBER"},
		{"multitap", Params{}, "", "HI", "44 444"},
		{"braille", Params{}, "", "ABC", "⠁⠃⠉"},
		{"xor", Params{}, "0x20", "Zen", "zEN"},
		{"keyboard", Params{}, "right", "hello", "jr;;p"},
	} {
		got, err := Convert(c.name, c.plain, c.key, c.p, true)
		if err != nil || got != c.want {
			t.Errorf("%s encode = %q (%v), want %q", c.name, got, err, c.want)
		}
	}
}

func TestRoundTrip(t *testing.T) {
	p := Params{Alphabet: alpha(t, "SPRINGFEVER"), Period: 7}
	const text = "BRINGTHELAMPTOTHECELLARDOORATNOONWED"
	for _, g := range Groups {
		for _, n := range g.Names {
			k := SampleKeys[n]
			if k == "" {
				k = "LANTERN"
			}
			if e := EncodingNamed(n); e != nil && e.Encode == nil || n == "dtmf" {
				continue // decode only
			}
			enc, err := Convert(n, text, k, p, true)
			if err != nil {
				t.Errorf("%s encode: %v", n, err)
				continue
			}
			if n == "url" || n == "quoted-printable" {
				continue // nothing in this text needs escaping
			}
			if strings.HasSuffix(n, "-joined") {
				continue // there is more than one way to split the digits
			}
			dec, err := Convert(n, enc, k, p, false)
			switch n {
			case "leet", "upside-down":
				dec = strings.ToUpper(dec)
			case "number-words":
				dec, _ = Convert(n, enc, k, Params{Reading: 1}, false)
			}
			if n == "playfair" {
				dec = Text(StripFillers(Letters(dec)))
			}
			if err != nil || dec != text {
				t.Errorf("%s: %q -> %q -> %q (%v)", n, text, enc, dec, err)
			}
		}
	}
}

func TestLayoutIsKept(t *testing.T) {
	const text = "Meet me at Dawn, 7pm!\nBring [ropes] @ the café."
	for _, m := range AllModes {
		enc, _ := Encrypt(text, "Lemon Tree", m, Standard)
		if got, _ := Decrypt(enc, "LEMONTREE", m, Standard); got != text {
			t.Errorf("%v: got %q", m, got)
		}
	}
}

func TestLooseNotation(t *testing.T) {
	enc := map[string]Encoding{}
	for _, e := range Encodings {
		enc[e.Name] = e
	}
	for _, c := range []struct{ name, in, want string }{
		{"hex", "0x48 0x69 0x21", "Hi!"},
		{"hex", "48:69:21", "Hi!"},
		{"binary", "0100100001101001", "Hi"},
		{"morse", "•••/−−−/•••", "SOS"},
		{"morse", ".... ..\n- --- --", "HI TOM"},
		{"a1z26", "8-5-12-12-15", "HELLO"},
		{"polybius", "2315313134", "HELLO"},
		{"base32", "JBSWY3DPEE======", "Hello!"},
		{"url", "Hi%20there%21", "Hi there!"},
		{"tapcode", ".. ...  . .....  ... .  ... .  ... ....", "HELLO"},
		{"html", "&#72;&#x69;&excl;", "Hi!"},
		{"unicode", `\u0048\x69U+0021`, "Hi!"},
		{"quoted-printable", "caf=C3=A9", "café"},
		{"nato", "alpha bravo / charlie", "AB C"},
		{"integer", "310939249775", "Hello"},
		{"brainfuck", "++++++++[>++++++++<-]>+.+.", "AB"},
		{"utf16", "H\x00e\x00y\x00!\x00", "Hey!"},
		// Examples from Cryptographer's own tests, to stay compatible with it.
		{"a1z26", "20-5-19-20-0-20-8-9-19", "TEST THIS"},
		{"bacon", "00001 00000 00010 01101 01100 01000 01100 00000 10000 10110 00011 00100 00010 01101 00011 00100", "BACONINARYDECODE"},
		{"base32", "KBWGKYLTMUQG43ZAOBQWIZDJNZTSAORJL4XC4LRO", "Please no padding :)_...."},
		{"base45", "HUCV3EDZCSH8LQE0R6", "dCode Base45"},
		{"base58", "9MNGGQDgFQDgCJ9aRu", "dCode Base 58"},
		{"base62", "TQqvWT4SNrv3jKyt", "I Don't know"},
		{"base64", "Tm8gcGFkZGluZyBwbHo", "No padding plz"},
		{"base85", "A4(9GAKYMp@rGmhF!*bI6V0j/2'?gX+@9LXAN2O", "dCode decodes ASCII85 or Base85"},
	} {
		got := strings.Join(enc[c.name].Decode(c.in), "|")
		if !strings.Contains("|"+got+"|", "|"+c.want+"|") {
			t.Errorf("%s %q = %q, want %q", c.name, c.in, got, c.want)
		}
	}
	for _, e := range Encodings {
		if got := e.Decode("The quick brown fox"); len(got) > 0 && e.Name != "bacon" {
			t.Errorf("%s accepted plain text: %q", e.Name, got)
		}
	}
}

func TestBadInput(t *testing.T) {
	for _, c := range [][3]string{
		{"vigenere", "ABC", "123"}, {"gronsfeld", "ABC", "KEY"}, {"affine", "ABC", "4x+1"}, {"columnar", "ABCDEF", "1-1-2"},
		{"playfair", "ABC", "KEY"}, {"hex", "XYZ", ""}, {"railfence", "ABC", "1"},
	} {
		if got, err := Convert(c[0], c[1], c[2], Params{}, false); err == nil {
			t.Errorf("%v should be refused, got %q", c, got)
		}
	}
	for _, n := range []string{"rot99", "base", ""} {
		if _, err := Find(n); err == nil {
			t.Errorf("Find(%q) should fail", n)
		}
	}
}
