package sound

import (
	"math"
	"math/rand"
)

type quiet struct {
	name string
	x    []float32
}

// quietSounds have nothing in them, in several ways.
func quietSounds(seed int64) (out []quiet) {
	r := rand.New(rand.NewSource(seed))
	n := rate * 12
	add := func(name string, f func(i int) float64) {
		x := make([]float32, n)
		for i := range x {
			x[i] = float32(f(i))
		}
		out = append(out, quiet{name, x})
	}
	add("white noise", func(int) float64 { return r.NormFloat64() * .2 })
	v, w := 0.0, 0.0
	add("wind", func(i int) float64 {
		v = v*.98 + r.NormFloat64()*.05
		return v + .2*math.Sin(float64(i)*.1)*math.Sin(float64(i)*.0007)
	})
	loud := 0.0
	add("talking", func(i int) float64 { // hiss and a wandering voice in syllables
		if i%1500 == 0 {
			loud = math.Max(0, r.NormFloat64()*.5+.3)
			w = 100 + r.Float64()*120
		}
		v = v*.7 + r.NormFloat64()*.3
		p := math.Mod(float64(i)*w/rate, 1)
		return loud * (v*.2 + math.Exp(-6*p)*math.Sin(p*40))
	})
	notes := [3]float64{220, 330, 440}
	from := 0
	add("a tune", func(i int) float64 {
		if i-from > 1200+r.Intn(4000) && i%600 == 0 {
			from = i
			for k := range notes {
				notes[k] = 220 * math.Pow(2, float64([]int{0, 2, 3, 5, 7, 8, 10, 12, 14, 15}[r.Intn(10)])/12*float64(k%2+1))
			}
		}
		s := 0.0
		for _, f := range notes {
			a := 2 * math.Pi * f * float64(i) / rate
			s += math.Sin(a) + .4*math.Sin(2*a)
		}
		return s * .15 * math.Exp(-float64(i-from)/2500)
	})
	return
}
