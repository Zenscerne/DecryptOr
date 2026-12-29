package crack

import (
	"fmt"
	"math/rand"
	"os"
	"strings"
	"testing"
	"time"

	"decryptor/internal/lang"
)

// TestWhole pastes one of everything into the tool with no hints, the way a
// person would.
func TestWhole(t *testing.T) {
	if os.Getenv("DECRYPTOR_BENCH") == "" {
		t.Skip("set DECRYPTOR_BENCH=1 to run")
	}
	lang.Load()
	wrong := 0
	for _, c := range []struct {
		name string
		word bool
	}{{"caesar", true}, {"substitution", true}, {"substitution", false}, {"vigenere", true}, {"vigenere", false}, {"beaufort", true}, {"autokey", true}, {"porta", true}, {"gronsfeld", true},
		{"trithemius", true}, {"columnar", true}, {"columnar", false}, {"railfence", true}, {"myszkowski", true}, {"amsco", true}, {"redefence", true}, {"route", true}, {"skip", true}, {"double-columnar", true},
		{"grille", true}, {"playfair", true}, {"playfair", false}, {"bifid", true}, {"bifid", false}, {"four-square", true}, {"four-square", false}, {"two-square", false}, {"trifid", true}, {"hill", false},
		{"phillips", true}, {"ragbaby", true}, {"enigma", false}, {"fractionated-morse", true}, {"fractionated-morse", false}, {"adfgx", false}, {"adfgvx", false}, {"nihilist", false}, {"symbols", false},
		{"pollux", false}, {"morbit", false}, {"checkerboard", false}} {
		if o := os.Getenv("ONLY"); o != "" && !strings.Contains(","+o+",", ","+c.name+",") {
			continue
		}
		line := fmt.Sprintf("%-20s %-6s", c.name, map[bool]string{true: "word", false: "random"}[c.word])
		for _, n := range []int{40, 80, 160, 320} {
			r := rand.New(rand.NewSource(int64(n) + 5))
			right := 0
			var took []time.Duration
			const trials = 4
			for range trials {
				pt := passage(r, c.name, n)
				key := randomKey(r, c.name, c.word)
				if c.name == "caesar" || c.name == "railfence" {
					key = fmt.Sprint(3 + r.Intn(5))
				}
				ct := bake(t, "to "+c.name+" "+key, pt)
				start := time.Now()
				res := Solve(ct, Options{}).Results
				took = append(took, time.Since(start))
				if len(res) > 0 && alike(res[0].Plain, pt) {
					right++
				} else if v, _ := Judge(res); v == Solved {
					wrong++
					fmt.Printf("  called solved, but only %d%% right: %s %s %.60q\n", 100*matching(res[0].Plain, pt)/n, c.name, key, res[0].Plain)
				}
			}
			mid := took[0]
			for _, d := range took {
				mid = max(mid, d)
			}
			sum := time.Duration(0)
			for _, d := range took {
				sum += d
			}
			line += fmt.Sprintf(" | %3d: %d/%d %5d ms", n, right, trials, sum.Milliseconds()/trials)
		}
		fmt.Println(line)
	}
	fmt.Println("wrong but called solved:", wrong)
}

func matching(a, b string) (n int) {
	for i := range min(len(a), len(b)) {
		if a[i] == b[i] {
			n++
		}
	}
	return
}
