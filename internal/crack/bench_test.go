package crack

import (
	"fmt"
	"math/rand"
	"os"
	"strings"
	"testing"
	"time"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// randomKey makes a key of the kind each cipher takes: a word, or letters at
// random.
func randomKey(r *rand.Rand, name string, word bool) string {
	w := func(lo, hi int) string {
		for {
			if x := lang.Words[r.Intn(12000)].Letters; len(x) >= lo && len(x) <= hi {
				return cipher.Text(x)
			}
		}
	}
	mix := func(n int) string {
		p := r.Perm(26)
		b := make([]uint8, n)
		for i := range b {
			b[i] = uint8(p[i])
		}
		return cipher.Text(b)
	}
	order := func(n int) string { return showOrder(r.Perm(n)) }
	switch name {
	case "columnar", "amsco", "redefence":
		if name == "columnar" {
			if word {
				return w(5, 10)
			}
			return order(5 + r.Intn(8))
		}
		return order(3 + r.Intn(4))
	case "route":
		return fmt.Sprintf("%d %s-%s", 4+r.Intn(8), cipher.Routes[r.Intn(4)], cipher.Turns[1+r.Intn(15)])
	case "skip":
		return "7"
	case "grille":
		s := ""
		for range 9 {
			s += fmt.Sprint(r.Intn(4))
		}
		return s
	case "hill":
		for {
			k := mix(4)
			if _, err := cipher.Convert("hill", "ABCD", k, cipher.Params{}, true); err == nil {
				return k
			}
		}
	case "trithemius":
		return fmt.Sprint(r.Intn(26))
	case "double-columnar":
		x := w(5, 9)
		return x + " " + x
	case "enigma":
		return "B III-I-II " + mix(3)
	case "morbit":
		p, s := r.Perm(9), ""
		for _, x := range p {
			s += fmt.Sprint(x + 1)
		}
		return s
	case "pollux":
		b := []byte(".-x.-x.-x.")
		r.Shuffle(10, func(i, j int) { b[i], b[j] = b[j], b[i] })
		return string(b)
	case "checkerboard":
		return mix(26) + fmt.Sprintf(" %d%d", r.Intn(5), 5+r.Intn(5))
	case "four-square", "two-square", "two-square-h", "adfgx", "adfgvx", "nihilist":
		if word {
			return w(5, 9) + " " + w(4, 7)
		}
		return mix(26) + " " + mix(6)
	case "trifid":
		return w(5, 9) + " period 5"
	case "bifid":
		if word {
			return w(5, 9) + " period 7"
		}
		return mix(26) + " period 7"
	case "myszkowski":
		return []string{"TOMATO", "BANANA", "COMMITTEE", "SUCCESS"}[r.Intn(4)]
	case "gronsfeld":
		return fmt.Sprint(10000 + r.Intn(90000))
	case "symbols":
		return cipher.SampleKeys["symbols"]
	case "phillips", "ragbaby":
		return w(5, 9)
	}
	if word {
		return w(5, 10)
	}
	return mix(26)
}

// letters27 of plaintext, long enough for any cipher's block size.
func passage(r *rand.Rand, name string, n int) string {
	if name == "grille" {
		n = max(36, n/36*36)
	}
	if name == "hill" || strings.Contains(name, "square") {
		n = n / 2 * 2
	}
	words := strings.Fields(prose)
	at := r.Intn(len(words) / 2)
	var b strings.Builder
	for c := 0; c < n; at++ {
		w := cipher.Text(cipher.Letters(words[at%len(words)]))
		if c+len(w) > n {
			w = w[:n-c]
		}
		if c > 0 {
			b.WriteByte(' ')
		}
		b.WriteString(w)
		c += len(w)
	}
	if name != "ragbaby" && !strings.Contains(name, "morse") && name != "morbit" && name != "pollux" {
		return strings.ReplaceAll(b.String(), " ", "")
	}
	return b.String()
}

func alike(a, b string) bool {
	f := func(s string) string {
		s = cipher.Text(cipher.StripFillers(cipher.Letters(strings.NewReplacer("J", "I", "j", "I").Replace(s))))
		return strings.ReplaceAll(s, "X", "")
	}
	x, y := f(a), f(b)
	if len(x) == 0 || len(y) == 0 {
		return false
	}
	same := 0
	for i := range min(len(x), len(y)) {
		if x[i] == y[i] {
			same++
		}
	}
	return float64(same) >= 0.9*float64(max(len(x), len(y))-3)
}

// TestAttacks runs each solver on its own cipher.
func TestAttacks(t *testing.T) {
	if os.Getenv("DECRYPTOR_BENCH") == "" {
		t.Skip("set DECRYPTOR_BENCH=1 to run")
	}
	lang.Load()
	only := os.Getenv("ONLY")
	for _, c := range []struct {
		name, attack string
		word         bool
	}{
		{"trithemius", "trithemius", true}, {"substitution", "substitution", true}, {"substitution", "substitution", false},
		{"columnar", "transposition", true}, {"columnar", "transposition", false}, {"amsco", "transposition", false}, {"redefence", "transposition", false},
		{"route", "transposition", false}, {"skip", "transposition", false}, {"myszkowski", "transposition", false}, {"double-columnar", "transposition", false},
		{"grille", "grille", false}, {"hill", "hill", false},
		{"playfair", "playfair", true}, {"playfair", "playfair", false}, {"bifid", "bifid", true}, {"bifid", "bifid", false},
		{"four-square", "four-square", true}, {"four-square", "four-square", false}, {"two-square", "two-square", false}, {"two-square-h", "two-square", false},
		{"trifid", "trifid", true}, {"phillips", "phillips", true}, {"fractionated-morse", "fractionated-morse", true}, {"fractionated-morse", "fractionated-morse", false},
		{"ragbaby", "ragbaby", true}, {"enigma", "enigma", false},
		{"adfgx", "adfgx", false}, {"adfgvx", "adfgx", false}, {"nihilist", "nihilist", false}, {"symbols", "symbols", false}, {"pollux", "pollux", false},
		{"checkerboard", "checkerboard", false}, {"morbit", "morbit", false},
	} {
		if only != "" && !strings.Contains(","+only+",", ","+c.attack+",") {
			continue
		}
		var a attack
		for _, x := range append(append([]attack(nil), attacks...), codeAttacks...) {
			if x.name == c.attack {
				a = x
			}
		}
		line := fmt.Sprintf("%-20s word=%-5v", c.name, c.word)
		for _, n := range []int{40, 80, 160, 320} {
			r := rand.New(rand.NewSource(int64(n)))
			var right [3]int
			var took [3]time.Duration
			const trials = 5
			for range trials {
				pt := passage(r, c.name, n)
				ct := bake(t, "to "+c.name+" "+randomKey(r, c.name, c.word), pt)
				b := newBoard(ct, Options{})
				for l, run := range a.runs {
					start := time.Now()
					if run != nil && !b.done() {
						run(b)
					}
					took[l] += time.Since(start)
					if res := b.ranked(); len(res) > 0 && alike(cipher.Text(res[0].letters), pt) {
						right[l]++
					}
				}
			}
			line += fmt.Sprintf(" | %d:", n)
			for l := range right {
				line += fmt.Sprintf(" %d/%d %dms", right[l], trials, took[l].Milliseconds()/trials)
			}
		}
		fmt.Println(line)
	}
}
