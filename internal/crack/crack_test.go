package crack

import (
	"fmt"
	"math/rand"
	"os"
	"reflect"
	"strings"
	"testing"
	"time"

	"decryptor/internal/cipher"
)

const line = "Meet me behind the old mill at noon and bring the map"

func alphabet(s string) *cipher.Alphabet {
	a, err := cipher.NewAlphabet(s)
	if err != nil {
		panic(err)
	}
	return a
}

// bake runs a chain, and fails the test if it can't.
func bake(t *testing.T, chain, text string) string {
	t.Helper()
	steps, err := cipher.ParseChain(chain)
	if err != nil {
		t.Fatal(err)
	}
	for _, s := range steps {
		if text, err = s.Run(text); err != nil {
			t.Fatalf("%s: %v", s, err)
		}
	}
	return text
}

func letters(s string) string { return cipher.Text(cipher.Letters(s)) }

// same compares texts by letters and digits only.
func same(a, b string) bool {
	f := func(s string) string {
		return strings.Map(func(r rune) rune {
			if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
				return r
			}
			return -1
		}, strings.ToLower(s))
	}
	return f(a) == f(b)
}

func TestEverySingleLayer(t *testing.T) {
	keys := map[string]string{"caesar": " 3", "ascii-shift": " 9", "affine": " 5x+8", "keyboard": " dvorak-qwerty", "xor": " 0x2A", "railfence": " 4", "scytale": " 7"}
	names := append([]string(nil), cipher.Groups[0].Names...)
	for _, e := range cipher.Encodings {
		names = append(names, e.Name)
	}
	for _, n := range names {
		if e := cipher.EncodingNamed(n); e != nil && e.Encode == nil || n == "dtmf" || n == "reverse-words" {
			continue // decode only; digits only; and the same words either way round
		}
		start := time.Now()
		r := Solve(bake(t, "to "+n+keys[n], line), Options{DecodeOnly: true}).Results
		if len(r) == 0 || !same(r[0].Plain, line) {
			t.Errorf("%s: got %+v", n, r[:min(1, len(r))])
			continue
		}
		if v, _ := Judge(r); v != Solved {
			t.Errorf("%s: judged %v", n, v)
		}
		if d := time.Since(start); d > 20*time.Millisecond {
			t.Logf("%s took %v", n, d)
		}
	}
}

func TestLayers(t *testing.T) {
	for encode, want := range map[string]string{
		"to caesar 13 > to hex > to reverse > to base64":                     "base64 > reverse > hex > caesar 13",
		"to base64 > to caesar 13":                                           "caesar 13 > base64",
		"to base64 > to swapcase > to reverse":                               "reverse > swapcase > base64",
		"to base64 > to railfence 3":                                         "railfence 3 > base64",
		"to caesar 5 > to morse":                                             "morse > caesar 5",
		"to railfence 3 > to caesar 7":                                       "railfence 3 > caesar 7",
		"to gzip > to base64":                                                "base64 > gzip",
		"to utf16 > to base64":                                               "base64 > utf16",
		"to xor 0xAB > to hex":                                               "hex > xor 0xAB",
		"to rot47 > to base58 > to binary > to base32":                       "base32 > binary > base58 > rot47",
		"to vigenere LANTERN > to base64":                                    "base64 > vigenere LANTERN",
		"to base64 > to base64 > to base64 > to base64 > to base64 > to hex": "hex > base64 > base64 > base64 > base64 > base64",
	} {
		r := Solve(bake(t, encode, line), Options{}).Results
		if len(r) == 0 || r[0].Chain() != want || !same(r[0].Plain, line) {
			t.Errorf("want %s, got %+v", want, r[:min(1, len(r))])
			continue
		}
		// The chain it reports must really work.
		if got := bake(t, r[0].Chain(), bake(t, encode, line)); !same(got, line) {
			t.Errorf("chain %s gives %q", r[0].Chain(), got)
		}
	}
}

func TestKeysReachEveryCipher(t *testing.T) {
	for _, c := range []struct{ encode, keys string }{
		{"to playfair MONARCHY > to base64", "tide,monarchy"}, {"to columnar ZEBRA", "zebra"}, {"to substitution MIRROR", "mirror"},
		{"to bifid LANTERN period 7", "lantern"}, {"to bifid LANTERN", "lantern"},
		{"to vigenere MOON alphabet KRYPTOS > to hex", "kryptos,moon"}, {"to beaufort TIDE > to reverse > to base64", "tide"},
		{"to xor secret > to hex", "secret"}, {"to autokey MOON", "moon"},
	} {
		r := Solve(bake(t, c.encode, line), Options{Keys: strings.Split(c.keys, ","), DecodeOnly: true}).Results
		if len(r) == 0 || !strings.HasPrefix(cleaned(r[0].Plain), "MEETMEBEHINDTHEOLDMIL") {
			t.Errorf("%s: got %+v", c.encode, r[:min(1, len(r))])
		}
	}
}

func cleaned(s string) string { return cipher.Text(cipher.StripFillers(cipher.Letters(s))) }

func TestAnswersThatArentEnglish(t *testing.T) {
	for _, c := range []struct{ text, kind string }{
		{"https://www.example.com/rooms/920587237", "link"}, {"flag{n0t_4_r34l_fl4g}", "flag"}, {"picoCTF{b4s3s}", "flag"},
		{"someone@example.com", "email address"}, {"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR", "PNG image"},
	} {
		r := Solve(bake(t, "to base64", c.text), Options{}).Results
		if len(r) == 0 || r[0].Kind != c.kind || r[0].Plain != c.text {
			t.Errorf("%q: got %+v", c.text, r[:min(1, len(r))])
		}
	}
	rep := Solve(bake(t, "to base64", "739182"), Options{})
	if rep.Peeled == nil || rep.Peeled.Plain != "739182" {
		t.Errorf("a short number should be reported as decoded, got %+v", rep.Peeled)
	}
	if v, _ := Judge(rep.Results); v == Solved {
		t.Error("a short number is not proof of anything")
	}
}

// Random stacks of up to five layers. A few are truly ambiguous, so it only has
// to get nearly all of them.
func TestRandomStacks(t *testing.T) {
	rng := rand.New(rand.NewSource(2))
	messages := []string{"Meet me behind the old mill at noon", "look under the third chair in the library",
		"https://www.example.com/rooms/920587237", "You found the hidden room, well done!"}
	simple := []string{"caesar 5", "caesar 13", "atbash", "reverse", "rot47", "railfence 3", "swapcase", "affine 5x+8", "xor 0x07"}
	bases := []string{"base64", "hex", "binary", "ascii", "octal", "base32", "base85", "base58", "base45", "base62", "base91", "uuencode"}
	right, total := 0, 100
	for i := range total {
		text := messages[rng.Intn(len(messages))]
		var chain []string
		for d, wasBase := 0, true; d <= i%5; d++ {
			if wasBase && rng.Intn(3) == 0 {
				chain, wasBase = append(chain, "to "+simple[rng.Intn(len(simple))]), false
			} else {
				chain, wasBase = append(chain, "to "+bases[rng.Intn(len(bases))]), true
			}
		}
		r := Solve(bake(t, strings.Join(chain, " > "), text), Options{DecodeOnly: true}).Results
		if len(r) > 0 && same(r[0].Plain, text) {
			right++
		} else {
			t.Logf("missed %s", strings.Join(chain, " > "))
		}
	}
	if right < 90 {
		t.Errorf("only %d of %d", right, total)
	}
}

func TestNoiseIsNotSolved(t *testing.T) {
	rng := rand.New(rand.NewSource(1))
	const ascii = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/!\"#$%&'()*,-.:;<=>?@[]^_`{|}~ "
	for i := range 160 {
		set := []string{ascii[:26], ascii[:52], ascii[:64], ascii, "0123456789", "01", "0123456789abcdef", ".- "}[i%8]
		b := make([]byte, 6+rng.Intn(60))
		for j := range b {
			b[j] = set[rng.Intn(len(set))]
		}
		r := Solve(string(b), Options{DecodeOnly: i >= 16}).Results
		if v, _ := Judge(r); v >= Likely {
			t.Errorf("%q was judged %v: %s %q %.1f", b, v, r[0].Chain(), r[0].Plain, r[0].Score)
		}
	}
}

func TestOddInput(t *testing.T) {
	for _, s := range []string{"", " ", "A", "ab", "12", "...", "!!!", "\x00\xff", "日本語", "ééé ààà", strings.Repeat("A", 60), "1 2 3 4 5", "[]", "+[]."} {
		Solve(s, Options{Timeout: time.Second, Keys: []string{"key", "é", "3"}}) // must not crash
		for _, g := range cipher.Groups {
			for _, n := range g.Names {
				Solve(s, Options{Ciphers: []string{n}, KeyLen: 1})
			}
		}
	}
}

// ---- the Vigenere family, without the key ----

func TestCrack(t *testing.T) {
	vig := []string{"vigenere"}
	for _, c := range []struct {
		name, ct, key string
		opt           Options
	}{
		{"short, word key", "XFUJFWQRPXWP", "ORWELL", Options{}},
		{"two-word key", "ZXURCANHVXZRXXRLBUTUTVMFSZNWYXKKZQSQVSQHDCTCCISJ", "ZEBRAQUARTZ", Options{}},
		{"key a third of the message", "ISMAPPRZWZAOWVINTBBMHFXXJHUAQDRIMPQINSWIXPORYWAYO", "BOOTLEGLOGICSWEAR", Options{}},
		{"known alphabet", "EMUFPHZLRFAXYUSDJKZLDKRNSHGNFIVJYQTQUXQBQVYUVLLTREVJYQTMKYRDMFD", "PALIMPSEST",
			Options{Ciphers: vig, Alphabet: alphabet("KRYPTOS")}},
		{"known word", "ISMAPPRZWZAOWVINTBBMHFXXJHUAQDRIMPQINSWIXPORYWAYO", "BOOTLEGLOGICSWEAR",
			Options{Ciphers: vig, Crib: "zen", KeyLen: 17}},
		{"known part of the key", "ISMAPPRZWZAOWVINTBBMHFXXJHUAQDRIMPQINSWIXPORYWAYO", "BOOTLEGLOGICSWEAR",
			Options{Ciphers: vig, KeyPattern: "BOOTLEG??????????"}},
	} {
		r := Solve(c.ct, c.opt).Results
		if len(r) == 0 || r[0].Key != c.key {
			t.Errorf("%s: want key %s, got %+v", c.name, c.key, r[:min(1, len(r))])
		}
	}
}

func TestCrackEveryMember(t *testing.T) {
	for _, op := range []string{"vigenere LANTERN", "beaufort LANTERN", "variant LANTERN", "autokey LANTERN", "gronsfeld 31415", "porta LANTERN"} {
		r := Solve(bake(t, "to "+op, line), Options{}).Results
		if r[0].Plain != line || r[0].Chain() != op {
			t.Errorf("want %s, got %s %q", op, r[0].Chain(), r[0].Plain)
		}
		if v, _ := Judge(r); v != Solved {
			t.Errorf("%s: judged %v", op, v)
		}
	}
}

// A keyed alphabet has to survive into the chain, or it can't be run again.
func TestKeyedAlphabetInRecipe(t *testing.T) {
	const ct = "EMUFPHZLRFAXYUSDJKZLDKRNSHGNFIVJYQTQUXQBQVYUVLLTREVJYQTMKYRDMFD"
	r := Solve(ct, Options{Ciphers: []string{"vigenere"}, Alphabet: alphabet("KRYPTOS")}).Results
	if got := bake(t, r[0].Chain(), ct); got != r[0].Plain {
		t.Errorf("%s gives %q, not %q", r[0].Chain(), got, r[0].Plain)
	}
}

func TestStop(t *testing.T) {
	start := time.Now()
	Solve("XQZJVKWPFHGTRMLLQWOZXQZJVKWPFHGTRMLLQWOZ", Options{Deep: true, Stop: func() bool { return time.Since(start) > 200*time.Millisecond }})
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("took %v to stop", d)
	}
}

// Capitals give the word lengths away. Two words of this message have the same
// length and can trade places with the key, so both readings must be offered.
func TestWordShapes(t *testing.T) {
	r := Solve("YeyocUKvdscgbwkPvzvNigkJummofvv", Options{Ciphers: []string{"vigenere"}, KeyLen: 19}).Results
	found := false
	for _, x := range r[:min(3, len(r))] {
		found = found || x.Key == "RANDOMGIBBERISHWORD" && x.Plain == "HelloIEncryptedThisWithVigenere"
	}
	if !found {
		t.Errorf("missing the real answer in %+v", r[:min(3, len(r))])
	}
	if v, _ := Judge(r); v != Possible {
		t.Errorf("a tie must not be called %v", v)
	}
}

func TestWordStarts(t *testing.T) {
	for text, want := range map[string][]int{
		"HiFateItsMe":       {0, 2, 6, 9},
		"attack at dawn":    {0, 6, 8},
		"ABCDE FGHIJ KLMNO": nil,
		"ABCDEFGHIJ":        nil,
	} {
		if got := WordStarts(text); !reflect.DeepEqual(got, want) {
			t.Errorf("%q: got %v, want %v", text, got, want)
		}
	}
}

const prose = `The lighthouse keeper wrote one line in his notebook every evening before he climbed the stairs. Most nights it was about the weather or the ships that had passed. On the last page he left something different. Look behind the clock when the tide is lowest and you will find the first of four keys. The second is buried under the garden wall beside the old well. Nobody in the village believed him and the notebook sat in a drawer for thirty years until his granddaughter opened it. She noticed that every seventh word had a small dot above it and that the dots spelled out a street in the harbour town. When she arrived the house was empty but the clock was still ticking. Inside she found a brass key and a folded map with three red circles. Follow the river north past the broken bridge and wait for the bell to ring twice. If the door is locked try the password again but read it backwards this time. There is a hidden room beneath the library and the code on the wall is not a number. Remember that the map only makes sense in a mirror. Good luck and do not trust the painter because he has lied to everyone who came before you.`

// TestAccuracy produces the brute-force table in the README. It takes a few
// minutes, so it only runs when asked for:
// DECRYPTOR_BENCH=1 go test ./internal/crack -run Accuracy -v -timeout 1h
func TestAccuracy(t *testing.T) {
	if os.Getenv("DECRYPTOR_BENCH") == "" {
		t.Skip("set DECRYPTOR_BENCH=1 to run")
	}
	rng := rand.New(rand.NewSource(11))
	text := letters(prose)
	family := []string{"vigenere", "beaufort", "variant", "autokey", "porta"}
	pick := func(words ...string) func(int) string { return func(i int) string { return words[i%len(words)] } }
	wrong := 0
	for _, c := range []struct {
		label   string
		ciphers []string
		key     func(int) string
	}{
		{"word", family, pick("LANTERN", "ECLIPSE", "HARBOUR", "MIRROR", "KEYSTONE")},
		{"phrase", family, pick("TRUSTNOONE", "OPENTHEDOOR", "BLUEHERRING", "LOOKBEHINDYOU", "SECRETCLUB")},
		{"random letters", family[:4], pick("XQJRTZW", "QZKVWBP", "PGXTLMC", "WJQZDKR", "BVXKQHF")},
		{"digits", []string{"gronsfeld"}, func(int) string { return fmt.Sprint(100000 + rng.Intn(900000)) }},
	} {
		fmt.Printf("%-16s", c.label)
		for _, n := range []int{12, 20, 30, 50, 100} {
			right := 0
			for i := range 10 {
				at := rng.Intn(len(text) - n)
				plain := text[at : at+n]
				r := Solve(bake(t, "to "+c.ciphers[i%len(c.ciphers)]+" "+c.key(i), plain), Options{}).Results
				if r[0].Plain == plain {
					right++
				} else if v, _ := Judge(r); v == Solved {
					wrong++
					fmt.Printf("\n  %s %s was called solved: %s %s %.1f\n", c.ciphers[i%len(c.ciphers)], plain, r[0].Chain(), r[0].Plain, r[0].Score)
				}
			}
			fmt.Printf("  %d: %d/10", n, right)
		}
		fmt.Println()
	}
	fmt.Println("wrong but called solved:", wrong)
}

// Short ones that could also be Quadoo, Braille the other way or a book number.
func TestDotNumbers(t *testing.T) {
	for in, want := range map[string]string{"156 1 1245": "UAN", "136 1 1345": "UAN", "125 15 123 123 135": "HELLO", "156 1245 135 145 12 15": "UNLOCK",
		"12346 234 25 235 1234 1234": "QUADOO", "24 134 34 34 1234": "HELLO"} {
		if r := Solve(in, Options{}).Results; len(r) == 0 || r[0].Plain != want {
			t.Errorf("%q: got %+v, want %q", in, r[:min(1, len(r))], want)
		}
	}
}

func TestLongKeys(t *testing.T) {
	text := "When the harbour master finally opened the rusted cabinet he found three letters tied with blue string and a small brass key"
	r := Solve(bake(t, "to vigenere THEANSWERLIESBEHINDTHEMIRROR", text), Options{}).Results
	if len(r) == 0 || r[0].Key != "THEANSWERLIESBEHINDTHEMIRROR" || r[0].Plain != text {
		t.Errorf("got %+v", r[:min(1, len(r))])
	}
}

// Seven or eight letters can't be settled, but the answer should be on the list.
func TestShortVigenere(t *testing.T) {
	r := Solve(bake(t, "to vigenere MOON", "treasure"), Options{}).Summary()
	for i, x := range r.Results {
		if x.Key == "MOON" {
			t.Logf("number %d of %d, %s: %s", i+1, len(r.Results), r.Title, r.Note)
			return
		}
	}
	t.Error("MOON isn't on the list")
}

func TestLongKeyBruteForce(t *testing.T) {
	text := "When the harbour master finally opened the rusted cabinet he found three letters tied with blue string and a small brass key"
	r := Solve(bake(t, "to vigenere THEANSWERLIESBEHINDTHEMIRROR", text), Options{Ciphers: []string{"vigenere"}}).Results
	if len(r) == 0 || r[0].Plain != text {
		t.Errorf("got %+v", r[:min(1, len(r))])
	}
}

func TestSpammimic(t *testing.T) {
	spam := `Dear Friend ; Especially for you - this red-hot intelligence . We will comply with all removal requests . This mail is being sent in compliance with Senate bill 1621 ; Title 5 ; Section 303 . This is NOT unsolicited bulk mail ! Why work for somebody else when you can become rich inside 57 weeks . Have you ever noticed most everyone has a cellphone & people love convenience . Well, now is your chance to capitalize on this .`
	if s := Solve(spam, Options{}).Summary(); s.Known == nil || s.Known.Name != "Spammimic" {
		t.Errorf("got %+v", s)
	}
	letter := "Dear Sam, have you ever noticed how quiet the harbour is in winter? We will help you move the boat on Sunday. Love, Ada"
	if s := Solve(letter, Options{}).Summary(); s.Known != nil {
		t.Errorf("a letter was taken for spam: %+v", s)
	}
}

func TestPlainFlag(t *testing.T) {
	for text, want := range map[string]string{"PUZZLE{A_SHADOW_IN_BRASS}": "readable", "flag{look behind the clock}": "readable", "SXCCOH{D_VKDGRZ_LQ_EUDVV}": ""} {
		if s := Solve(text, Options{}).Summary(); (s.Title == "readable") != (want != "") {
			t.Errorf("%s: %s", text, s.Title)
		}
	}
}
