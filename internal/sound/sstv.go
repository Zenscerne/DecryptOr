package sound

import (
	"bytes"
	"cmp"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"math"
	"math/cmplx"
	"slices"
)

// Slow-scan television sends a picture as a changing tone: 1500 Hz is black and
// 2300 Hz is white, with a short 1200 Hz pulse for each line.

type part struct {
	what byte    // R, G, B, Y, U (red minus Y), V (blue minus Y), y (Y of the second line), C (one or the other), K (grey)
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
	martin := func(name string, vis, h int, c float64) {
		a := 4.862 + .572
		out = append(out, tvMode{name, vis, 320, h, a + 3*(c+.572), 4.862, []part{{'G', a, c}, {'B', a + c + .572, c}, {'R', a + 2*(c+.572), c}}, false})
	}
	martin("Martin 1", 44, 256, 146.432)
	martin("Martin 2", 40, 256, 73.216)
	martin("Martin 3", 36, 128, 146.432)
	martin("Martin 4", 32, 128, 73.216)
	scottie := func(name string, vis, h int, c float64) { // the pulse is in the middle of the line
		l := 9 + 1.5 + c + 2*(c+1.5)
		out = append(out, tvMode{name, vis, 320, h, l, 9, []part{{'R', 10.5, c}, {'G', -2*c - 1.5, c}, {'B', -c, c}}, false})
	}
	// The gap in front of each colour is part of the time that is usually given.
	scottie("Scottie 1", 60, 256, 136.74)
	scottie("Scottie 2", 56, 256, 86.564)
	scottie("Scottie DX", 76, 256, 344.1)
	scottie("Scottie 3", 52, 128, 136.74)
	scottie("Scottie 4", 48, 128, 86.564)
	out = append(out, tvMode{"Robot 36", 8, 320, 240, 150, 9, []part{{'Y', 12, 88}, {'C', 106, 44}}, false},
		tvMode{"Robot 72", 12, 320, 240, 300, 9, []part{{'Y', 12, 138}, {'U', 156, 69}, {'V', 231, 69}}, false},
		tvMode{"Robot 24", 4, 160, 120, 200, 6, []part{{'Y', 8, 92}, {'U', 104, 46}, {'V', 154, 46}}, false})
	grey := func(name string, vis, w, h int, line, scan float64) {
		out = append(out, tvMode{name, vis, w, h, line, 7, []part{{'K', 7, scan}}, false})
	}
	grey("Robot 8, black and white", 2, 160, 120, 66.9, 59.9)
	grey("Robot 12, black and white", 6, 160, 120, 100, 93)
	grey("Robot 24, black and white", 10, 320, 240, 100, 93)
	wraase := func(name string, vis int, gap, c float64) {
		a := 5.5225 + gap
		out = append(out, tvMode{name, vis, 320, 256, a + 3*c + b2f(gap < .5)*0, 5.5225, []part{{'R', a, c}, {'G', a + c, c}, {'B', a + 2*c, c}}, false})
	}
	wraase("Wraase SC2-180", 55, .5, 235)
	out = append(out, tvMode{"Wraase SC2-120", 63, 320, 256, 5.5225 + 3*156.5, 5.5225, []part{{'R', 6.0225, 156}, {'G', 162.5225, 156}, {'B', 319.0225, 156}}, false})
	pasokon := func(name string, vis int, u float64) {
		g, c := 5*u, 640*u
		out = append(out, tvMode{name, vis, 640, 496, 25*u + 3*c + 4*g, 25 * u, []part{{'R', 25*u + g, c}, {'G', 25*u + 2*g + c, c}, {'B', 25*u + 3*g + 2*c, c}}, false})
	}
	pasokon("Pasokon P3", 113, 1/4.8)
	pasokon("Pasokon P5", 114, 1/3.2)
	pasokon("Pasokon P7", 115, 1/2.4)
	pd := func(name string, vis, w, h int, pulse, c float64) {
		a := pulse + 2.08
		if pulse < 20 {
			a = pulse + 1
		}
		out = append(out, tvMode{name, vis, w, h, a + 4*c, pulse, []part{{'Y', a, c}, {'U', a + c, c}, {'V', a + 2*c, c}, {'y', a + 3*c, c}}, true})
	}
	pd("PD 50", 93, 320, 256, 20, 91.52)
	pd("PD 90", 99, 320, 256, 20, 170.24)
	pd("PD 120", 95, 640, 496, 20, 121.6)
	pd("PD 160", 98, 512, 400, 20, 195.584)
	pd("PD 180", 96, 640, 496, 20, 183.04)
	pd("PD 240", 97, 640, 496, 20, 244.48)
	pd("PD 290", 94, 800, 616, 20, 228.8)
	// These have a longer start, which isn't read. Their lines give them away.
	pd("MP 73", -1, 320, 256, 9, 140)
	pd("MP 115", -1, 320, 256, 9, 223)
	pd("MP 140", -1, 320, 256, 9, 270)
	pd("MP 175", -1, 320, 256, 9, 340)
	mr := func(name string, y float64) {
		out = append(out, tvMode{name, -1, 320, 256, 10 + 2*y + .3, 9, []part{{'Y', 10, y}, {'U', 10 + y + .1, y / 2}, {'V', 10 + 1.5*y + .2, y / 2}}, false})
	}
	mr("MR 73", 138)
	mr("MR 90", 171)
	mr("MR 115", 220)
	mr("MR 140", 269)
	mr("MR 175", 337)
	return
}()

func b2f(b bool) float64 { return float64(b2i(b)) }

// A tuning says how what is heard differs from what was sent: another pitch when a
// radio was a little off, another speed as well when a tape was, or upside down.
type tuning struct {
	shift, speed float64
	flip         bool
}

func (t tuning) hz(f float64) float64 {
	if t.flip {
		return 1900 - (f - t.shift - 1900)
	}
	return f/t.speed - t.shift
}

// pitch follows the tone. Every value is how much the wave turned since the last
// one, times how loud it was, so that adding them up gives a good average even
// when there is a lot of noise.
type pitch struct {
	rate float64
	turn []complex128
	loud []float64
	pure []float64 // how much of it is one tone, for every half second
	hiss float64   // how much noise turns, which is always towards the middle
}

func (p *pitch) at(ms float64) (complex128, float64) {
	x := math.Min(math.Max(ms*p.rate/1000, 0), float64(len(p.turn)-1))
	i := int(x)
	if i+1 >= len(p.turn) {
		return p.turn[i], p.loud[i]
	}
	f := x - float64(i)
	return p.turn[i] + (p.turn[i+1]-p.turn[i])*complex(f, 0), p.loud[i] + (p.loud[i+1]-p.loud[i])*f
}

// tone is the pitch between two times in milliseconds, and how clear it was.
func (p *pitch) tone(a, b float64) (hz, clear float64) {
	t0, l0 := p.at(a)
	t1, l1 := p.at(b)
	d := t1 - t0 - complex(p.hiss*(b-a)*p.rate/1000, 0)
	if l1-l0 < 1e-15 {
		return 1900, 0
	}
	return 1900 + cmplx.Phase(d)/(2*math.Pi)*p.rate, cmplx.Abs(d) / (l1 - l0)
}

func (p *pitch) end() float64 { return float64(len(p.turn)-1) / p.rate * 1000 }

func follow(x []float32, rate int) *pitch {
	every := max(rate/8000, 1)
	out := float64(rate) / float64(every)
	taps := rate*2/1000 | 1
	f := make([]float64, taps)
	for i := range f {
		t := float64(i - taps/2)
		w := .54 + .46*math.Cos(2*math.Pi*t/float64(taps))
		f[i] = 2 * 990 / float64(rate) * w
		if t != 0 {
			f[i] = math.Sin(2*math.Pi*990*t/float64(rate)) / (math.Pi * t) * w
		}
	}
	n := max(len(x)/every-1, 1)
	p := &pitch{rate: out, turn: make([]complex128, n+1), loud: make([]float64, n+1)}
	re, im := make([]float64, len(x)), make([]float64, len(x))
	step, w := cmplx.Rect(1, -2*math.Pi*1900/float64(rate)), complex(1, 0)
	for i, v := range x {
		re[i], im[i] = float64(v)*real(w), float64(v)*imag(w)
		if w *= step; i&1023 == 1023 {
			w /= complex(cmplx.Abs(w), 0)
		}
	}
	var last complex128
	for i := range n {
		var a, b float64
		c := i*every - taps/2
		for k, g := range f[max(0, -c):min(taps, len(x)-c)] {
			j := c + max(0, -c) + k
			a += re[j] * g
			b += im[j] * g
		}
		s := complex(a, b)
		p.turn[i+1] = p.turn[i] + s*cmplx.Conj(last)
		p.loud[i+1] = p.loud[i] + real(s)*real(s) + imag(s)*imag(s)
		last = s
	}
	// A steady tone turns as much as it is loud. What is missing is noise, and how
	// much that turns is known from the filter.
	same, next := 0.0, 0.0
	for i, g := range f {
		same += g * g
		if i+every < len(f) {
			next += g * f[i+every]
		}
	}
	k := next / same
	var noise []float64
	each := int(out * .005)
	for i := each; i < n; i += each * 2 {
		a := (p.turn[i] - p.turn[i-each]) / complex(float64(each), 0)
		w := (p.loud[i] - p.loud[i-each]) / float64(each)
		// |a - N k| = w - N
		q, b, c := 1-k*k, -2*(w-k*real(a)), w*w-real(a)*real(a)-imag(a)*imag(a)
		if d := b*b - 4*q*c; d > 0 && w > 0 {
			noise = append(noise, math.Max(0, (-b-math.Sqrt(d))/(2*q)))
		}
	}
	p.hiss = quantile(noise, .3) * k
	return p
}

// start is where the lines of a picture begin, and what is known about it.
type start struct {
	at   float64
	mode *tvMode
	tune tuning
	fit  float64
	or   []start // other ways to hear it, nearly as good
}

// begins finds the tones in front of a picture: 1900 Hz, a start bit, seven bits
// and a check, and a stop bit.
func (p *pitch) begins() (out []start) {
	end := p.end()
	for t := 200.0; t < end-1500; t += 4 {
		f0, clear := p.tone(t-190, t-12)
		if clear < .45 || f0 < 1500 || f0 > 2350 {
			continue
		}
		// The leader is steady.
		steady := true
		for k := range 4 {
			a := t - 190 + 44*float64(k)
			f, _ := p.tone(a, a+44)
			steady = steady && math.Abs(f-f0) < 45+60*(1-clear)
		}
		g, _ := p.tone(t+4, t+24)
		if !steady || math.Abs(math.Abs(g-f0)-700) > 230 {
			continue
		}
		var best start
		var all []start
		for _, u := range []tuning{{f0 - 1900, 1, false}, {0, f0 / 1900, false}, {f0 - 1900, 1, true}} {
			if u.flip != (g > f0) {
				continue
			}
			bit := 30 / u.speed
			best := start{}
			for d := -9.0; d <= 9; d++ {
				fit, v, ones := 0.0, 0, 0
				for b := range 10 {
					a := t + d + bit*float64(b)
					hz, _ := p.tone(a+bit*.2, a+bit*.8)
					hz = u.hz(hz)
					want := 1200.0
					if b > 0 && b < 9 {
						want = 1300
						if hz < 1200 {
							want = 1100
							ones++
							v |= 1 << (b - 1)
						}
					}
					fit += math.Max(-.5, 1-math.Abs(hz-want)/90)
				}
				// Between the bits the pitch jumps, which tells where they are exactly.
				if ones%2 == 0 {
					fit += .3
				}
				if fit <= best.fit {
					continue
				}
				for i := range tvModes {
					if m := &tvModes[i]; m.vis == v&127 {
						best = start{t + d + 10*bit, m, u, fit, nil}
					}
				}
			}
			if best.fit > 5.5 {
				all = append(all, best)
			}
		}
		for _, s := range all {
			if s.fit > best.fit {
				best = s
			}
		}
		best.or = all
		if best.fit > 6 {
			out = append(out, best)
			t += 600
		}
	}
	return
}

// pulses is how much there is of the pulse in every half millisecond.
func (p *pitch) pulses(u tuning) []float64 {
	out := make([]float64, int(p.end()*2))
	for i := range out {
		t := float64(i) / 2
		hz, clear := p.tone(t-.4, t+.9)
		out[i] = math.Min(math.Max((1390-u.hz(hz))/140, 0), 1) * math.Min(1, clear*1.3)
	}
	return out
}

// fold lays all lines over each other and finds where in the line the pulse is, for
// lines that take long half milliseconds.
func fold(v []float64, from, lines int, long, pulse float64, buf []float64) (score, at float64) {
	n := int(long)
	if n < 8 || from+int(long*float64(lines)) > len(v) {
		return -1, 0
	}
	b := buf[:n]
	for i := range b {
		b[i] = 0
	}
	for k := range lines {
		a := from + int(float64(k)*long+.5)
		if a+n > len(v) {
			break
		}
		for i, q := range v[a : a+n] {
			b[i] += q
		}
	}
	w := max(int(pulse*.8+.5), 2)
	side := max(int(pulse*.7), 2)
	sum := 0.0
	at2 := func(i int) float64 { return b[((i%n)+n)%n] }
	for i := range w {
		sum += at2(i)
	}
	score = -1
	gap := max(1, int(pulse*.35))
	l, r := 0.0, 0.0
	for i := range side {
		l += at2(-gap - side + i)
		r += at2(w + gap + i)
	}
	all := make([]float64, n)
	for i := range n {
		all[i] = sum / float64(w) / float64(lines)
		if s := (sum/float64(w) - .6*math.Max(l, r)/float64(side)) / float64(lines); s > score {
			score, at = s, float64(i)
		}
		sum += at2(i+w) - at2(i)
		l += at2(i-gap) - at2(i-gap-side)
		r += at2(i+w+gap+side) - at2(i+w+gap)
	}
	// With a second pulse in it, a line is really two.
	if score > .1 {
		other := 0.0
		for i, s := range all {
			if d := math.Abs(math.Mod(float64(i)-at+1.5*float64(n), float64(n)) - float64(n)/2); d > float64(n)/8 {
				other = max(other, s)
			}
		}
		score -= .5 * other
	}
	return
}

// grid is where the lines are: the first pulse and how far apart they are, in
// milliseconds.
type grid struct{ from, long, score float64 }

// lines finds the lines of one kind of picture between two times. Recorders run a
// little fast or slow, which would make the picture lean.
func (m *tvMode) lines(v []float64, from, to float64, speed, slack float64) grid {
	long, pulse := m.line/speed*2, m.pulse/speed*2
	a, b := int(from*2), min(int(to*2), len(v))
	all := int(float64(b-a) / long)
	if all < 6 {
		return grid{}
	}
	buf := make([]float64, int(long*(1+slack))+4)
	// A few lines first, in several places, and then more and more of them.
	k := min(all, 14)
	best, at, l := -1.0, 0.0, long
	origin := a
	for q := range 3 {
		s := a + int(float64((all-k)*q/2)*long)
		if q > 0 && all < 2*k {
			break
		}
		for e := -slack; e <= slack; e += pulse * .3 / long / float64(k) {
			if s2, i := fold(v, s, k, long*(1+e), pulse, buf); s2-math.Abs(e)*4 > best {
				best, at, l, origin = s2-math.Abs(e)*4, i, long*(1+e), s
			}
		}
	}
	if best < .12 {
		return grid{score: best}
	}
	first := float64(origin) + at
	first -= math.Floor((first-float64(a))/l) * l
	score := func(first, l float64, n int) float64 { // every pulse has to be there, with nothing beside it
		s, c := 0.0, 0
		w := pulse
		mean := func(x0, x1 float64) float64 {
			i, j := int(x0+.5), int(x1+.5)
			if i < 0 || j > len(v) || j <= i {
				return 0
			}
			t := 0.0
			for _, q := range v[i:j] {
				t += q
			}
			return t / float64(j-i)
		}
		for i := range n {
			x := first + float64(i)*l
			if x+w > float64(b) {
				break
			}
			s += mean(x+w*.1, x+w*.9) - .5*mean(x-w*.7, x-w*.15) - .5*mean(x+w*1.15, x+w*1.7)
			c++
		}
		return s / math.Max(1, float64(c))
	}
	// From where the few lines were, outwards.
	mid := math.Round((float64(origin) - float64(a)) / l)
	for n := k; ; n = min(n*2, all) {
		lo := math.Max(0, math.Min(mid+float64(k)/2-float64(n)/2, float64(all-n)))
		x0 := first + math.Floor(lo)*l
		top, bx, bl := -1.0, x0, l
		for w := pulse * .35; w > .08; w /= 2 {
			cx, cl := bx, bl
			for i := -3.0; i <= 3; i++ {
				for j := -3.0; j <= 3; j++ {
					ll := cl + j*w/float64(n)*1.5
					if s := score(cx+i*w, ll, n); s > top {
						top, bx, bl = s, cx+i*w, ll
					}
				}
			}
		}
		first, l = bx-math.Floor(lo)*bl, bl
		best = top
		if n == all {
			break
		}
	}
	other := 0.0 // pulses in between: these are several lines of another kind
	for q := 2; q < 8; q++ {
		for j := 1; j < q; j++ {
			other = max(other, score(first+l*float64(j)/float64(q), l, all-1))
		}
	}
	return grid{first / 2, l / 2, best - .5*other}
}

// SSTV finds the pictures in a recording.
func SSTV(x []float32, rate int) (out []Signal) {
	if rate < 5000 || len(x) < 3*rate {
		return nil
	}
	p := follow(x, rate)
	read := func(p *pitch, how string) bool {
		found := false
		v, tuned := []float64(nil), tuning{}
		done := 0.0
		for _, s := range p.begins() {
			if s.at < done {
				continue
			}
			if len(s.or) > 1 { // the lines of the picture tell which is right
				top := -1.0
				for _, o := range s.or {
					long := float64(o.mode.h) * o.mode.line / o.tune.speed
					if o.mode.two {
						long /= 2
					}
					if g := o.mode.lines(p.pulses(o.tune), o.at-20, math.Min(p.end(), o.at+math.Min(long, 60*o.mode.line)), o.tune.speed, .012); g.score > top {
						top, s = g.score, o
					}
				}
			}
			if v == nil || tuned != s.tune {
				v, tuned = p.pulses(s.tune), s.tune
			}
			if sig, stop := s.mode.draw(p, v, s, p.end(), how); sig != nil {
				out = append(out, *sig)
				found, done = true, stop
			}
		}
		return found
	}
	if read(p, "") {
		return
	}
	// Played backwards the start is at the end.
	back := slices.Clone(x)
	slices.Reverse(back)
	if q := follow(back, rate); read(q, "The recording is backwards") {
		return
	}
	// Without a start it has to be most of what is heard.
	all := 0.0
	for _, v := range x {
		all += float64(v) * float64(v)
	}
	if p.loud[len(p.loud)-1]/p.rate < .1*all/float64(rate)/2 {
		return
	}
	// The start can be missing. The pulses still tell which kind it is.
	if s := p.headless(); s != nil {
		out = append(out, *s)
	} else if s := p.anyPicture(); s != nil && p.loud[len(p.loud)-1]/p.rate > .5*all/float64(rate)/2 {
		out = append(out, *s)
	}
	return
}

// where the sound is mostly one tone between 1100 and 2400 Hz, the longest such stretch.
func (p *pitch) busy() (from, to float64) {
	end := p.end()
	a, miss := -1.0, 0
	top := 0.0
	for t := 0.0; t+500 < end; t += 500 {
		_, l0 := p.at(t)
		_, l1 := p.at(t + 500)
		top = max(top, l1-l0)
	}
	for t := 0.0; ; t += 500 {
		ok := false
		if t+500 < end {
			_, l0 := p.at(t)
			_, l1 := p.at(t + 500)
			sum, n := 0.0, 0.0
			for q := t; q < t+500; q += 5 {
				_, c := p.tone(q, q+4)
				sum += c
				n++
			}
			ok = l1-l0 > top*.02 && sum/n > .5
			p.pure = append(p.pure, sum/n)
		}
		if ok {
			if a < 0 {
				a = t
			}
			miss = 0
		} else if a >= 0 {
			if miss++; miss > 2 || t+500 >= end {
				if e := t - float64(miss-1)*500; e-a > to-from {
					from, to = a, e
				}
				a = -1
			}
		}
		if t+500 >= end {
			break
		}
	}
	return
}

func (p *pitch) headless() *Signal {
	from, to := p.busy()
	if to-from < 2500 {
		return nil
	}
	// The pulse is the one pitch below the picture that keeps coming back.
	hist := make([]float64, 110) // from 900 Hz in steps of 5
	for t := from; t < to; t += 2 {
		if hz, c := p.tone(t, t+3.5); hz > 900 && hz < 1450 {
			hist[int((hz-900)/5)] += c
		}
	}
	peak, top := 0, 0.0
	for i := 3; i+3 < len(hist); i++ {
		if s := hist[i-2] + hist[i-1] + hist[i] + hist[i+1] + hist[i+2]; s > top {
			peak, top = i, s
		}
	}
	f := 902.5 + 5*float64(peak)
	type found struct {
		s start
		g grid
	}
	var list []found
	tunes := []tuning{{f - 1200, 1, false}}
	if math.Abs(f-1200) > 12 {
		tunes = append(tunes, tuning{0, f / 1200, false})
	}
	for k, u := range tunes {
		v := p.pulses(u)
		for i := range tvModes {
			m := &tvModes[i]
			g := m.lines(v, from, min(to, from+40*m.line), u.speed, .012)
			// The lengths everyone uses are likelier than the rest.
			w := g.score - .03*float64(k) - .06*b2f(m.vis < 0) - .015*b2f(m.h == 128) - math.Abs(g.long*u.speed/m.line-1)*5
			if g.score*math.Sqrt(math.Min(40, (to-from)/m.line)) > 1.7 && g.score > .3 && to-from > 11*m.line {
				list = append(list, found{start{at: from, mode: m, tune: u, fit: w}, g})
			}
		}
	}
	slices.SortFunc(list, func(a, b found) int { return cmp.Compare(b.s.fit, a.s.fit) })
	for _, l := range list[:min(len(list), 3)] {
		m := l.s.mode
		v := p.pulses(l.s.tune)
		l.s.at = -1
		if s, _ := m.draw(p, v, start{at: from, mode: m, tune: l.s.tune, fit: -1}, to, "The beginning is missing, so the kind is a guess"); s != nil {
			return s
		}
	}
	return nil
}

// draw makes the picture. A start with a negative fit is a guess, and the picture
// begins with the first line there is.
func (m *tvMode) draw(p *pitch, v []float64, s start, end float64, note string) (*Signal, float64) {
	lines := m.h
	if m.two {
		lines /= 2
	}
	long := m.line / s.tune.speed
	guessed := s.fit < 0
	// Scottie's first line starts with a pulse of its own and then two colours.
	first := s.at
	if m.parts[len(m.parts)-1].at < 0 && !guessed {
		first += (9 - m.parts[1].at + 1.5) / s.tune.speed
	}
	room := (end - first) / long
	if room < 7 {
		return nil, 0
	}
	stop := math.Min(end, first+float64(lines)*long*1.02)
	if guessed {
		stop = math.Min(end, first+float64(lines+2)*long)
	}
	g := m.lines(v, math.Max(0, first-20), stop, s.tune.speed, .012)
	switch {
	case g.score < .2 && (guessed || s.fit < 7.5):
		return nil, 0
	case g.score < .2 || !guessed && g.score < .3 && math.Abs(g.long/long-1) > .004:
		g = grid{first, long, g.score}
	case !guessed: // the pulse nearest to where the first should be
		g.from += math.Round((first-g.from)/g.long) * g.long
	default:
		for g.from-g.long > first-20 {
			g.from -= g.long
		}
		for g.from+math.Min(0, m.parts[len(m.parts)-1].at)-b2f(m.parts[len(m.parts)-1].at < 0)*200 < 0 && m.parts[len(m.parts)-1].at < 0 {
			g.from += g.long
		}
	}
	lines = min(lines, int((end-g.from)/g.long+.15))
	if lines < 7 {
		return nil, 0
	}
	scale := g.long / m.line
	im := image.NewNRGBA(image.Rect(0, 0, m.w, m.h))
	// With a lot of noise, more of the sound goes into each dot.
	clear := 0.0
	for i := range 40 {
		a := g.from + float64(lines)*g.long*(float64(i)+.5)/40
		_, c := p.tone(a, a+2)
		clear += c / 40
	}
	wide := math.Max(.5, math.Min(2.2, .5+(.9-clear)*3))
	row := func(a float64, q part) []float64 {
		out := make([]float64, m.w)
		each := q.long / float64(m.w)
		for i := range out {
			c := q.at + (float64(i)+.5)*each
			half := math.Max(each*wide, .13)
			lo, hi := math.Max(c-half, q.at), math.Min(c+half, q.at+q.long)
			hz, _ := p.tone(a+lo*scale, a+hi*scale)
			out[i] = math.Min(math.Max((s.tune.hz(hz)-1500)/800*255, 0), 255)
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
	var u, w []float64
	odd := 0.0 // Robot 36: which lines have the red part
	if m.parts[len(m.parts)-1].what == 'C' {
		for i := range lines {
			a := g.from + float64(i)*g.long
			hz, _ := p.tone(a+100.8*scale, a+104.2*scale)
			if (s.tune.hz(hz) < 1900) == (i%2 == 0) {
				odd++
			} else {
				odd--
			}
		}
	}
	for i := range lines {
		a := g.from + float64(i)*g.long
		got := map[byte][]float64{}
		for _, q := range m.parts {
			got[q.what] = row(a, q)
		}
		if c := got['C']; c != nil { // one line has the red part and the next the blue
			if (i%2 == 0) == (odd >= 0) {
				u = c
			} else {
				w = c
			}
			if i%2 == 1 && u != nil && w != nil {
				prev := row(a-g.long, m.parts[0])
				for x := range m.w {
					yuv(x, i-1, prev[x], u[x], w[x])
					yuv(x, i, got['Y'][x], u[x], w[x])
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
			case got['K'] != nil:
				put(x, i, got['K'][x], got['K'][x], got['K'][x])
			default:
				put(x, i, got['R'][x], got['G'][x], got['B'][x])
			}
		}
	}
	if clear < .8 {
		im = calm(im)
	}
	var b bytes.Buffer
	png.Encode(&b, im)
	rows := [][2]string{{"Kind", m.name}, {"Starts At", clock(g.from / 1000)}}
	if d := math.Round(s.tune.shift); math.Abs(d) > 15 {
		rows = append(rows, [2]string{"Tuned", fmt.Sprintf("%+.0f Hz off, put right", d)})
	}
	if d := (s.tune.speed*m.line/s.tune.speed/g.long - 1) * 100; math.Abs(d) > 1.5 {
		rows = append(rows, [2]string{"Speed", fmt.Sprintf("%.1f%%, put right", 100+d)})
	}
	if s.tune.flip {
		rows = append(rows, [2]string{"Pitch", "Upside down, put right"})
	}
	if note != "" {
		rows = append(rows, [2]string{"Note", note})
	}
	return &Signal{Kind: "A picture (SSTV)", Picture: b.Bytes(), Score: math.Max(g.score, .5), Rows: rows}, g.from + float64(lines)*g.long
}

// calm takes the middle one of nine dots, which removes specks.
func calm(im *image.NRGBA) *image.NRGBA {
	out := image.NewNRGBA(im.Rect)
	w, h := im.Rect.Dx(), im.Rect.Dy()
	var v [9]uint8
	for y := range h {
		for x := range w {
			for c := range 3 {
				n := 0
				for j := max(0, y-1); j <= min(h-1, y+1); j++ {
					for i := max(0, x-1); i <= min(w-1, x+1); i++ {
						v[n] = im.Pix[j*im.Stride+4*i+c]
						n++
					}
				}
				for i := 1; i < n; i++ {
					for k := i; k > 0 && v[k] < v[k-1]; k-- {
						v[k], v[k-1] = v[k-1], v[k]
					}
				}
				out.Pix[y*out.Stride+4*x+c] = v[n/2]
			}
			out.Pix[y*out.Stride+4*x+3] = 255
		}
	}
	return out
}

// anyPicture draws a picture of a kind that isn't known, such as a weather map, when
// a pitch does nearly the same thing again and again.
func (p *pitch) anyPicture() *Signal {
	from, to := p.busy()
	if to-from < 6000 || quantile(p.pure, .5) < .85 {
		return nil
	}
	n := int((to - from) / 2) // every 2 milliseconds
	v := make([]float64, n)
	mean := 0.0
	for i := range v {
		v[i], _ = p.tone(from+2*float64(i)-.5, from+2*float64(i)+2.5)
		mean += v[i] / float64(n)
	}
	power := 0.0
	for i := range v {
		v[i] -= mean
		power += v[i] * v[i]
	}
	if power/float64(n) < 60*60 {
		return nil
	}
	size := 1
	for size < 2*n {
		size *= 2
	}
	z := make([]complex128, size)
	for i, q := range v {
		z[i] = complex(q, 0)
	}
	fft(z)
	for i := range z {
		z[i] = complex(real(z[i])*real(z[i])+imag(z[i])*imag(z[i]), 0)
	}
	fft(z)
	like := func(k int) float64 { return real(z[k]) / float64(size) / power * float64(n) / float64(n-k) }
	best, at := .35, 0
	fell := false
	for k := 30; k < min(n/12, 1200); k++ {
		c := like(k)
		fell = fell || c < .3
		if fell && c > best+.02 {
			best, at = c, k
		}
	}
	if at == 0 {
		return nil
	}
	// Many lines later the same length is known much better.
	long := float64(at)
	for k := 2; float64(k)*long < float64(n)*.6; k = k*3/2 + 1 {
		c := int(float64(k)*long + .5)
		top, to := -1.0, c
		for i := max(1, c-k-2); i <= min(n-1, c+k+2) && i < c+int(long/3); i++ {
			if q := like(i); q > top {
				top, to = q, i
			}
		}
		if top < .2 {
			break
		}
		long = float64(to) / float64(k)
	}
	line := long * 2
	h := int((to - from) / line)
	w := min(int(line/.35), 1200)
	if h < 12 {
		return nil
	}
	h = min(h, 2400)
	lo, hi := quantile(v, .03)+mean, quantile(v, .97)+mean
	im := image.NewGray(image.Rect(0, 0, w, h))
	for y := range h {
		for x := range w {
			a := from + line*(float64(y)+float64(x)/float64(w))
			hz, _ := p.tone(a, a+math.Max(line/float64(w), .3))
			im.Pix[y*im.Stride+x] = uint8(math.Min(math.Max((hz-lo)/(hi-lo)*255, 0), 255))
		}
	}
	var b bytes.Buffer
	png.Encode(&b, im)
	return &Signal{Kind: "A picture drawn with pitch", Picture: b.Bytes(), Score: best, Rows: [][2]string{{"Lines", fmt.Sprintf("%d, each %.1f ms long", h, line)}, {"Note", "Not a kind of slow-scan TV that is known. It could be a weather map"}}}
}

func clock(s float64) string { return fmt.Sprintf("%d:%04.1f", int(s)/60, math.Mod(s, 60)) }
