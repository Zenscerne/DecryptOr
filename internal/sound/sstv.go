package sound

import (
	"bytes"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"math/cmplx"
)

// Slow-scan television sends a picture as a changing tone: 1500 Hz is black and
// 2300 Hz is white, with a short 1200 Hz pulse for each line.

type part struct {
	what byte    // R, G, B, Y, U (red minus Y), V (blue minus Y), y (Y of the second line), C (one or the other)
	at   float64 // milliseconds after the pulse starts
	long float64
}

type tvMode struct {
	name  string
	vis   int
	w, h  int
	line  float64 // milliseconds
	pulse float64
	parts []part
	two   bool // two lines of the picture at once
}

var tvModes = func() (out []tvMode) {
	martin := func(name string, vis int, c float64) {
		a := 4.862 + .572
		out = append(out, tvMode{name, vis, 320, 256, a + 3*(c+.572), 4.862, []part{{'G', a, c}, {'B', a + c + .572, c}, {'R', a + 2*(c+.572), c}}, false})
	}
	martin("Martin 1", 44, 146.432)
	martin("Martin 2", 40, 73.216)
	scottie := func(name string, vis int, c float64) { // the pulse is in the middle of the line
		l := 9 + 1.5 + c + 2*(c+1.5)
		out = append(out, tvMode{name, vis, 320, 256, l, 9, []part{{'R', 10.5, c}, {'G', -2*c - 1.5, c}, {'B', -c, c}}, false})
	}
	scottie("Scottie 1", 60, 138.24)
	scottie("Scottie 2", 56, 88.064)
	scottie("Scottie DX", 76, 345.6)
	out = append(out, tvMode{"Robot 36", 8, 320, 240, 150, 9, []part{{'Y', 12, 88}, {'C', 106, 44}}, false},
		tvMode{"Robot 72", 12, 320, 240, 300, 9, []part{{'Y', 12, 138}, {'U', 156, 69}, {'V', 231, 69}}, false},
		tvMode{"Wraase SC2-180", 55, 320, 256, 711.0225, 5.5225, []part{{'R', 6.0225, 235}, {'G', 241.0225, 235}, {'B', 476.0225, 235}}, false})
	pd := func(name string, vis, w, h int, c float64) {
		out = append(out, tvMode{name, vis, w, h, 22.08 + 4*c, 20, []part{{'Y', 22.08, c}, {'U', 22.08 + c, c}, {'V', 22.08 + 2*c, c}, {'y', 22.08 + 3*c, c}}, true})
	}
	pd("PD 50", 93, 320, 256, 91.52)
	pd("PD 90", 99, 320, 256, 170.24)
	pd("PD 120", 95, 640, 496, 121.6)
	pd("PD 160", 98, 512, 400, 195.584)
	pd("PD 180", 96, 640, 496, 183.04)
	pd("PD 240", 97, 640, 496, 244.48)
	pd("PD 290", 94, 800, 616, 228.8)
	return
}()

type pitch struct {
	rate float64
	sum  []float64 // of the tone, so that any stretch can be averaged at once
	low  []float64 // of how much is a pulse
	loud []float64
}

func (p *pitch) mean(v []float64, a, b float64) float64 { // from and to in milliseconds
	at := func(ms float64) float64 {
		x := math.Min(math.Max(ms*p.rate/1000, 0), float64(len(v)-1))
		i := int(x)
		if i+1 >= len(v) {
			return v[i]
		}
		return v[i] + (v[i+1]-v[i])*(x-float64(i))
	}
	return (at(b) - at(a)) / math.Max((b-a)*p.rate/1000, 1e-9)
}

func follow(x []float32, rate int) *pitch {
	every := max(rate/11000, 1)
	out := float64(rate) / float64(every)
	taps := rate*2/1000 | 1
	f := make([]float64, taps)
	sum := 0.0
	for i := range f {
		t := float64(i - taps/2)
		f[i] = 2 * 1050 / float64(rate) * (.54 + .46*math.Cos(2*math.Pi*t/float64(taps)))
		if t != 0 {
			f[i] = math.Sin(2*math.Pi*1050*t/float64(rate)) / (math.Pi * t) * (.54 + .46*math.Cos(2*math.Pi*t/float64(taps)))
		}
		sum += f[i]
	}
	n := len(x)/every - 1
	p := &pitch{rate: out, sum: make([]float64, n+1), low: make([]float64, n+1), loud: make([]float64, n+1)}
	mixed := make([]complex128, len(x))
	step, w := cmplx.Rect(1, -2*math.Pi*1900/float64(rate)), complex(1, 0)
	for i, v := range x {
		mixed[i] = complex(float64(v), 0) * w
		if w *= step; i&1023 == 1023 {
			w /= complex(cmplx.Abs(w), 0)
		}
	}
	var last complex128
	for i := range n {
		var s complex128
		c := i * every
		for k, g := range f {
			if j := c + k - taps/2; j >= 0 && j < len(x) {
				s += mixed[j] * complex(g, 0)
			}
		}
		hz := 1900.0
		if last != 0 && s != 0 {
			hz += cmplx.Phase(s*cmplx.Conj(last)) / (2 * math.Pi) * out
		}
		last = s
		hz = math.Min(math.Max(hz, 900), 2600)
		p.sum[i+1] = p.sum[i] + hz
		p.low[i+1] = p.low[i] + math.Min(math.Max((1400-hz)/150, 0), 1)
		p.loud[i+1] = p.loud[i] + cmplx.Abs(s)
	}
	return p
}

// SSTV finds the pictures in a recording.
func SSTV(x []float32, rate int) (out []Signal) {
	if rate < 5000 || len(x) < 3*rate {
		return nil
	}
	p := follow(x, rate)
	end := float64(len(p.sum)-1) / p.rate * 1000
	for t := 300.0; t < end-1000; t += 2 {
		// 1900 Hz, a start bit, seven bits and a check, and a stop bit.
		if p.mean(p.low, t, t+30) < .8 || math.Abs(p.mean(p.sum, t-250, t-10)-1900) > 45 {
			continue
		}
		best, vis := 0.0, -1
		from := t
		for d := -8.0; d <= 8; d += 1 {
			fit, v, ones := 0.0, 0, 0
			for b := range 8 {
				hz := p.mean(p.sum, t+d+30*float64(b)+36, t+d+30*float64(b)+54)
				one := hz < 1200
				if one {
					ones++
					v |= 1 << b
				}
				want := 1300.0
				if one {
					want = 1100
				}
				fit += math.Max(0, 1-math.Abs(hz-want)/70)
			}
			fit += 2 * p.mean(p.low, t+d, t+d+28)
			if ones%2 == 0 && fit > best {
				best, vis, from = fit, v&127, t+d
			}
		}
		if best < 7 {
			continue
		}
		for _, m := range tvModes {
			if m.vis != vis {
				continue
			}
			if s, stop := m.draw(p, from+300, end, false); s != nil {
				out = append(out, *s)
				t = stop
			}
			break
		}
		t += 300
	}
	if len(out) > 0 {
		return out
	}
	// The start can be missing. The pulses still tell which kind it is.
	if a := p.mean(p.sum, 0, end); a > 1400 && a < 2200 {
		var best *Signal
		for _, m := range tvModes {
			if end < 20*m.line {
				continue
			}
			if s, _ := m.draw(p, 0, end, true); s != nil && (best == nil || s.Score > best.Score) {
				best = s
			}
		}
		if best != nil && best.Score > .8 {
			best.Rows = append(best.Rows, [2]string{"Note", "The beginning is missing, so the kind is a guess"})
			out = append(out, *best)
		}
	}
	return out
}

func (m tvMode) draw(p *pitch, start, end float64, search bool) (*Signal, float64) {
	lines := m.h
	if m.two {
		lines /= 2
	}
	// Scottie's first line starts with a pulse of its own and then two colours.
	first := start
	if m.parts[1].at < 0 && !search {
		first += 9 - m.parts[1].at + 1.5
	}
	lines = min(lines, int((end-first+m.line*.2)/m.line))
	if lines < 8 {
		return nil, 0
	}
	// Recorders run a little fast or slow, which would make the picture lean.
	score := func(from, long float64) float64 {
		s := 0.0
		k := max(1, lines/60)
		n := 0
		for i := 0; i < lines; i += k {
			a := from + float64(i)*long
			s += p.mean(p.low, a+m.pulse*.15, a+m.pulse*.85) - p.mean(p.low, a+m.pulse*1.6, a+m.pulse*2.2)*.5 - p.mean(p.low, a-m.pulse*1.2, a-m.pulse*.4)*.5
			n++
		}
		return s / float64(n)
	}
	best, long, from := -1.0, m.line, first
	try := func(a, l float64) {
		if s := score(a, l); s > best {
			best, from, long = s, a, l
		}
	}
	lo, hi := -30.0, 30.0
	if search {
		lo, hi = 0, m.line
	}
	for a := lo; a <= hi; a += m.pulse * .3 {
		for e := -.002; e <= .002; e += m.pulse * .3 / m.line / float64(lines) {
			try(first+a, m.line*(1+e))
		}
	}
	for w := m.pulse * .15; w > .02; w /= 2 {
		a, l := from, long
		for i := -2.0; i <= 2; i++ {
			for j := -2.0; j <= 2; j++ {
				try(a+i*w, l+j*w/float64(lines))
			}
		}
	}
	if best < .35 {
		if search {
			return nil, 0
		}
		from, long = first, m.line
	}
	scale := long / m.line
	im := image.NewNRGBA(image.Rect(0, 0, m.w, m.h))
	row := func(a float64, q part) []float64 {
		out := make([]float64, m.w)
		each := q.long / float64(m.w)
		for i := range out {
			c := q.at + (float64(i)+.5)*each
			half := math.Max(each*.5, .12)
			out[i] = math.Min(math.Max((p.mean(p.sum, a+(c-half)*scale, a+(c+half)*scale)-1500)/800*255, 0), 255)
		}
		return out
	}
	put := func(x, y int, r, g, b float64) {
		c := func(v float64) uint8 { return uint8(math.Min(math.Max(v+.5, 0), 255)) }
		im.SetNRGBA(x, y, color.NRGBA{R: c(r), G: c(g), B: c(b), A: 255})
	}
	yuv := func(x, y int, l, u, v float64) {
		u, v = u-128, v-128
		put(x, y, l+1.402*u, l-.344*v-.714*u, l+1.772*v)
	}
	var u, v []float64
	for i := range lines {
		a := from + float64(i)*long
		got := map[byte][]float64{}
		for _, q := range m.parts {
			got[q.what] = row(a, q)
		}
		if c := got['C']; c != nil { // one line has the red part and the next the blue
			if p.mean(p.sum, a+101*scale, a+104*scale) < 1900 {
				u = c
			} else {
				v = c
			}
			if i%2 == 1 && u != nil && v != nil {
				prev := row(a-long, m.parts[0])
				for x := range m.w {
					yuv(x, i-1, prev[x], u[x], v[x])
					yuv(x, i, got['Y'][x], u[x], v[x])
				}
			}
			continue
		}
		for x := range m.w {
			switch {
			case m.two:
				yuv(x, 2*i, got['Y'][x], got['U'][x], got['V'][x])
				yuv(x, 2*i+1, got['y'][x], got['U'][x], got['V'][x])
			case got['Y'] != nil:
				yuv(x, i, got['Y'][x], got['U'][x], got['V'][x])
			default:
				put(x, i, got['R'][x], got['G'][x], got['B'][x])
			}
		}
	}
	var b bytes.Buffer
	png.Encode(&b, im)
	return &Signal{Kind: "A picture (SSTV)", Picture: b.Bytes(), Score: math.Max(best, .5), Rows: [][2]string{{"Kind", m.name}, {"Starts At", clock(start / 1000)}}}, from + float64(lines)*long
}

func clock(s float64) string { return fmt.Sprintf("%d:%04.1f", int(s)/60, math.Mod(s, 60)) }
