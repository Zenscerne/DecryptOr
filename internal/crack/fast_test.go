package crack

import (
	"math/rand"
	"strings"
	"testing"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// TestFastLane checks that whatever the fast lane answers is what the full
// search would have said, and that it leaves nonsense alone.
func TestFastLane(t *testing.T) {
	lang.Load()
	r := rand.New(rand.NewSource(11))
	words := strings.Fields(prose)
	encodings := []string{"base64", "hex", "binary", "ascii", "octal", "base32", "base45", "base58", "base62", "base85", "morse", "a1z26", "uuencode", "bacon", "dna",
		"polybius", "tapcode", "trilateral", "baudot", "braille", "url", "brainfuck", "caesar 7", "caesar 13", "atbash", "reverse", "rot47", "vigenere LANTERN", "columnar ORCHARD", "xor 0x21"}
	used, same := 0, 0
	for i := range 700 {
		at := r.Intn(len(words) - 14)
		text := strings.Join(words[at:at+2+r.Intn(12)], " ")
		ops := []string{encodings[i%len(encodings)]}
		for range r.Intn(3) {
			ops = append(ops, encodings[r.Intn(len(encodings))])
		}
		chain := "to " + strings.Join(ops, " > to ")
		steps, err := cipher.ParseChain(chain)
		if err != nil {
			t.Fatal(err)
		}
		ct := text
		for _, s := range steps {
			if ct, err = s.Run(ct); err != nil {
				break
			}
		}
		if err != nil || len(ct) < 6 || len(ct) > 20_000 {
			continue
		}
		fast, ok := fastSolve(ct, 30)
		if !ok {
			continue
		}
		used++
		full := Solve(ct, Options{full: true, DecodeOnly: true}).Results
		if len(full) > 0 && letters(full[0].Plain) == letters(fast.Plain) {
			same++
			if d := full[0].Score - fast.Score; full[0].Chain() == fast.Chain() && (d > 0.01 || d < -0.01) {
				t.Errorf("%s: scored %.2f, but the full search says %.2f", chain, fast.Score, full[0].Score)
			}
		} else if letters(strings.ToUpper(text)) != letters(strings.ToUpper(fast.Plain)) {
			t.Errorf("%s of %q: got %q by %s", chain, text, fast.Plain, fast.Chain())
		}
	}
	t.Logf("answered %d of 700, %d the same as the full search", used, same)
	if used < 300 {
		t.Errorf("the fast lane only answered %d", used)
	}

	sets := []string{"ABCDEFGHIJKLMNOPQRSTUVWXYZ", "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789+/", "0123456789abcdef", "0123456789", "01", ".- ", "abcdefghijklmnopqrstuvwxyz     ", "12345", "ACGT", "AB"}
	for i := range 60_000 {
		b := make([]byte, 8+r.Intn(90))
		for j := range b {
			b[j] = sets[i%len(sets)][r.Intn(len(sets[i%len(sets)]))]
		}
		if res, ok := fastSolve(string(b), 30); ok {
			// Now and then random Morse does spell something.
			if full := Solve(string(b), Options{full: true, DecodeOnly: true}).Results; len(full) > 0 && full[0].Plain == res.Plain {
				continue
			}
			t.Errorf("nonsense %q was read as %q by %s, %.1f", b, res.Plain, res.Chain(), res.Score)
		}
	}
}

func BenchmarkFastLane(b *testing.B) {
	lang.Load()
	for _, op := range []string{"base64", "hex", "binary", "morse", "ascii", "caesar 7", "base64 > to base64 > to base64"} {
		steps, _ := cipher.ParseChain("to " + op)
		ct := "The code is orange fox seven"
		for _, s := range steps {
			ct, _ = s.Run(ct)
		}
		b.Run(op, func(b *testing.B) {
			b.ReportAllocs()
			for range b.N {
				if len(Solve(ct, Options{}).Results) == 0 {
					b.Fatal("not solved")
				}
			}
		})
	}
}

// Mistakes that a comparison with another tool brought to light.
func TestOldMistakes(t *testing.T) {
	for ct, want := range map[string]string{
		"100 67 111 100 101 32 65 83 67 73 73": "dCode ASCII",
		"Oggv\"cv\"pkpg":                       "Meet at nine",
		bake(t, "to rot47", "Congratulations! This was the last puzzle of the whole hunt."): "Congratulations! This was the last puzzle of the whole hunt.",
	} {
		s := Solve(ct, Options{}).Summary()
		if len(s.Results) == 0 || s.Results[0].Plain != want {
			t.Errorf("%q: %s, %q by %s", ct, s.Title, s.Results[0].Plain, s.Results[0].Chain())
		}
	}
	s := Solve(bake(t, "to columnar CASTLE", "DONOTTRUSTTHEGARDENER"), Options{}).Summary()
	if s.Title == "solved" && s.Results[0].Plain != "DONOTTRUSTTHEGARDENER" {
		t.Errorf("a wrong order was called solved: %s", s.Results[0].Plain)
	}
}
