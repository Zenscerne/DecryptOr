package crack

import (
	"encoding/binary"
	"fmt"
	"math"
	"math/rand"
	"os"
	"strings"
	"testing"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// english writes n letters that follow the statistics of English, so training
// never sees the same passage twice.
func english(r *rand.Rand, n int) []uint8 {
	pick := func(p []float32) uint8 {
		sum := 0.0
		for _, x := range p {
			sum += math.Pow(10, float64(x))
		}
		t := r.Float64() * sum
		for i, x := range p {
			if t -= math.Pow(10, float64(x)); t <= 0 {
				return uint8(i)
			}
		}
		return 4
	}
	l := []uint8{pick(lang.P1[:])}
	l = append(l, pick(lang.P2[int(l[0])*26:][:26]))
	l = append(l, pick(lang.P3[(int(l[0])*26+int(l[1]))*26:][:26]))
	for len(l) < n {
		k := len(l)
		l = append(l, pick(lang.P4[((int(l[k-3])*26+int(l[k-2]))*26+int(l[k-1]))*26:][:26]))
	}
	return l[:n]
}

// sample enciphers English with a random member of a family.
func sample(t *testing.T, r *rand.Rand, family string) []uint8 {
	n := int(math.Pow(10, 1.35+1.45*r.Float64()))
	name := family
	word := r.Intn(2) == 0
	one := func(s ...string) string { return s[r.Intn(len(s))] }
	switch family {
	case "plain":
		return english(r, n)
	case "substitution":
		name = one("substitution", "substitution", "caesar", "affine", "atbash")
	case "transposition":
		name = one("columnar", "columnar", "railfence", "route", "myszkowski", "amsco", "redefence", "double-columnar", "scytale", "reverse")
	case "vigenere":
		name = one("vigenere", "vigenere", "beaufort", "variant", "gronsfeld", "porta")
	case "two-square":
		name = one("two-square", "two-square-h")
	}
	pt := cipher.Text(english(r, n))
	key := ""
	switch name {
	case "caesar", "railfence", "scytale":
		key = fmt.Sprint(2 + r.Intn(9))
	case "affine":
		key = fmt.Sprintf("%dx+%d", []int{3, 5, 7, 9, 11, 15, 17}[r.Intn(7)], r.Intn(26))
	case "vigenere", "beaufort", "variant", "autokey", "porta":
		key = randomKey(r, "", true)
		if !word {
			key = randomKey(r, "", false)[:2+r.Intn(12)]
		}
	case "enigma":
		if r.Intn(2) == 0 {
			l := make([]uint8, n)
			for i := range l {
				l[i] = uint8(r.Intn(26))
			}
			return l
		}
		key = randomKey(r, name, word)
	case "ragbaby":
		b := []byte(pt)
		for i := 4; i < len(b); i += 3 + r.Intn(5) {
			b[i] = ' '
		}
		pt = string(b)
		key = randomKey(r, name, word)
	case "bifid":
		key = randomKey(r, "", word) + fmt.Sprintf(" period %d", []int{0, 5, 7, 7, 8, 9, 10}[r.Intn(7)])
	case "trifid":
		key = randomKey(r, "", word) + fmt.Sprintf(" period %d", []int{0, 5, 5, 7, 10}[r.Intn(5)])
	case "hill":
		key = randomKey(r, name, word)
		if r.Intn(3) == 0 {
			key = "GYBNQKURP"
		}
	default:
		key = randomKey(r, name, word)
	}
	steps, err := cipher.ParseChain("to " + name + " " + key)
	if err != nil {
		t.Fatal(name, key, err)
	}
	ct, err := steps[0].Run(pt)
	if err != nil {
		return sample(t, r, family)
	}
	return cipher.Letters(ct)
}

// TestTrain fits the identifier's network and writes its weights. Run it with
// DECRYPTOR_TRAIN=1 after changing the features or the families.
func TestTrain(t *testing.T) {
	if os.Getenv("DECRYPTOR_TRAIN") == "" {
		t.Skip("set DECRYPTOR_TRAIN=1 to train the identifier")
	}
	lang.Load()
	type row struct {
		f [nFeatures]float32
		y int
	}
	r := rand.New(rand.NewSource(7))
	const each = 9000
	var data []row
	for y, f := range families {
		for range each {
			if l := sample(t, r, f.id); len(l) >= 12 {
				data = append(data, row{features(l), y})
			}
		}
	}
	r.Shuffle(len(data), func(i, j int) { data[i], data[j] = data[j], data[i] })
	test, train := data[:len(data)/12], data[len(data)/12:]
	n := &network{}
	for i := range n.in {
		for j := range n.in[i] {
			n.in[i][j] = float32(r.NormFloat64()) * 0.25
		}
	}
	for i := range families {
		for j := range n.out[i] {
			n.out[i][j] = float32(r.NormFloat64()) * 0.15
		}
	}
	// Adam, in small batches.
	type moments struct{ m, v network }
	var mo moments
	var g network
	step := 0
	update := func(w, d, m, v *float32, lr float64) {
		*m = 0.9**m + 0.1**d
		*v = 0.999**v + 0.001**d**d
		mh := float64(*m) / (1 - math.Pow(0.9, float64(step)))
		vh := float64(*v) / (1 - math.Pow(0.999, float64(step)))
		*w -= float32(lr * mh / (math.Sqrt(vh) + 1e-8))
		*d = 0
	}
	const epochs, batch = 40, 64
	for e := range epochs {
		lr := 0.003 * (1 - float64(e)/epochs)
		loss := 0.0
		for i, d := range train {
			h, p := n.run(&d.f)
			loss -= math.Log(float64(p[d.y]) + 1e-9)
			var back [nHidden]float32
			for k := range families {
				e := p[k]
				if k == d.y {
					e--
				}
				for j, x := range h {
					g.out[k][j] += e * x / batch
					back[j] += e * n.out[k][j]
				}
				g.out[k][nHidden] += e / batch
			}
			for j, b := range back {
				if h[j] < 0 {
					b *= 0.05
				}
				for q, x := range d.f {
					g.in[j][q] += b * x / batch
				}
				g.in[j][nFeatures] += b / batch
			}
			if i%batch == batch-1 {
				step++
				for a := range n.in {
					for b := range n.in[a] {
						update(&n.in[a][b], &g.in[a][b], &mo.m.in[a][b], &mo.v.in[a][b], lr)
					}
				}
				for a := range families {
					for b := range n.out[a] {
						update(&n.out[a][b], &g.out[a][b], &mo.m.out[a][b], &mo.v.out[a][b], lr)
					}
				}
			}
		}
		if e%8 == 7 {
			top1, top3 := 0, 0
			for _, d := range test {
				_, p := n.run(&d.f)
				better := 0
				for k := range families {
					if p[k] > p[d.y] {
						better++
					}
				}
				if better == 0 {
					top1++
				}
				if better < 3 {
					top3++
				}
			}
			fmt.Printf("epoch %d: loss %.3f, first guess %.1f%%, in the first three %.1f%%\n", e+1, loss/float64(len(train)), 100*float64(top1)/float64(len(test)), 100*float64(top3)/float64(len(test)))
		}
	}
	var out []byte
	for i := range n.in {
		for j := range n.in[i] {
			out = binary.LittleEndian.AppendUint32(out, math.Float32bits(n.in[i][j]))
		}
	}
	for i := range families {
		for j := range n.out[i] {
			out = binary.LittleEndian.AppendUint32(out, math.Float32bits(n.out[i][j]))
		}
	}
	if err := os.WriteFile("data/identify.bin", out, 0o644); err != nil {
		t.Fatal(err)
	}
}

// TestIdentify checks how often the network names the family, on text it has
// never seen.
func TestIdentify(t *testing.T) {
	lang.Load()
	r := rand.New(rand.NewSource(99))
	var report strings.Builder
	first, third, total := 0, 0, 0
	for _, f := range families {
		a, b := 0, 0
		const n = 150
		for range n {
			odds := familyOdds(sample(t, r, f.id))
			better := 0
			for _, v := range odds {
				if v > odds[f.id] {
					better++
				}
			}
			if better == 0 {
				a++
			}
			if better < 3 {
				b++
			}
		}
		fmt.Fprintf(&report, "\n  %-20s first %3d%%  first three %3d%%", f.id, a*100/n, b*100/n)
		first, third, total = first+a, third+b, total+n
	}
	t.Log(report.String())
	if float64(third) < 0.8*float64(total) {
		t.Errorf("the right family is in the first three only %d times in %d", third, total)
	}
}
