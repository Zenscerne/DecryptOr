package sound

import (
	"cmp"
	"math"
	"math/cmplx"
	"slices"
	"strings"
)

// fft works in place. The length has to be a power of two.
func fft(x []complex128) {
	n := len(x)
	for i, j := 1, 0; i < n; i++ {
		b := n >> 1
		for ; j&b != 0; b >>= 1 {
			j ^= b
		}
		if j ^= b; i < j {
			x[i], x[j] = x[j], x[i]
		}
	}
	for l := 2; l <= n; l <<= 1 {
		w := make([]complex128, l/2)
		for i := range w {
			w[i] = cmplx.Rect(1, -2*math.Pi*float64(i)/float64(l))
		}
		for i := 0; i < n; i += l {
			for k := range l / 2 {
				a, b := x[i+k], x[i+k+l/2]*w[k]
				x[i+k], x[i+k+l/2] = a+b, a-b
			}
		}
	}
}

// spectrum is the average strength of each frequency.
func spectrum(x []float32, n int) []float64 {
	out := make([]float64, n/2)
	hop := max(n/2, len(x)/600)
	buf := make([]complex128, n)
	count := 0
	for at := 0; at+n <= len(x); at += hop {
		for i := range buf {
			buf[i] = complex(float64(x[at+i])*(.5-.5*math.Cos(2*math.Pi*float64(i)/float64(n))), 0)
		}
		fft(buf)
		for i := range out {
			out[i] += real(buf[i])*real(buf[i]) + imag(buf[i])*imag(buf[i])
		}
		count++
	}
	for i := range out {
		out[i] /= float64(max(count, 1))
	}
	return out
}

// around adds up what is near one frequency, over a window that moves by hop samples.
func around(x []float32, rate int, f float64, win, hop int, each func(i int, s complex128)) {
	size := 1
	for size < win+hop+2 {
		size *= 2
	}
	ring := make([]complex128, size)
	step, w := cmplx.Rect(1, -2*math.Pi*f/float64(rate)), complex(1, 0)
	var sum complex128
	from, to := 0, 0
	for i := 0; i <= len(x)/hop; i++ {
		a, b := max(i*hop-win/2, 0), min(i*hop+win/2, len(x))
		for ; to < b; to++ {
			v := complex(float64(x[to]), 0) * w // turned down to zero
			ring[to&(size-1)] = v
			sum += v
			if w *= step; to&1023 == 1023 {
				w /= complex(cmplx.Abs(w), 0)
			}
			if to-from >= size-1 {
				sum -= ring[from&(size-1)]
				from++
			}
		}
		for ; from < min(a, b); from++ {
			sum -= ring[from&(size-1)]
		}
		each(i, sum)
	}
}

// strength follows how loud one frequency is, once every hop samples.
func strength(x []float32, rate int, f float64, win, hop int) []float64 {
	out := make([]float64, len(x)/hop+1)
	around(x, rate, f, win, hop, func(i int, s complex128) { out[i] = cmplx.Abs(s) / float64(win) })
	return out
}

// thin leaves out samples that aren't needed for what is below a third of the new
// rate, which is at least the one that is asked for.
func thin(x []float32, rate, least int) ([]float32, int) {
	k := rate / least
	if k < 2 {
		return x, rate
	}
	taps := 24*k | 1
	f := make([]float32, taps)
	for i := range f {
		t, w := float64(i-taps/2), .42-.5*math.Cos(2*math.Pi*float64(i)/float64(taps-1))+.08*math.Cos(4*math.Pi*float64(i)/float64(taps-1))
		f[i] = float32(.86 / float64(k) * w)
		if t != 0 {
			f[i] = float32(math.Sin(math.Pi*t*.86/float64(k)) / (math.Pi * t) * w)
		}
	}
	out := make([]float32, len(x)/k)
	for i := range out {
		c := i*k - taps/2
		var s float32
		skip := max(0, -c)
		for j, g := range f[skip:min(taps, len(x)-c)] {
			s += x[c+skip+j] * g
		}
		out[i] = s
	}
	return out, rate / k
}

// Signal is something that was read from a sound.
type Signal struct {
	Kind    string      `json:"kind"`
	Text    string      `json:"text,omitempty"`
	Raw     string      `json:"raw,omitempty"`
	Rows    [][2]string `json:"rows,omitempty"`
	Picture []byte      `json:"picture,omitempty"`
	Data    []byte      `json:"data,omitempty"`
	Score   float64     `json:"score"`
	Plain   bool        `json:"-"` // worth knowing, but not a message
}

// ---- telephone keys ----

// DTMF reads the tones of telephone keys. A tape can run a little fast or slow.
func DTMF(x []float32, rate int) *Signal {
	best := dtmf(x, rate, 1)
	if best != nil {
		return best
	}
	for _, k := range []float64{.975, 1.025, .95, 1.05} {
		if s := dtmf(x, rate, k); s != nil && len(s.Raw) > 3 && (best == nil || len(s.Raw) > len(best.Raw)) {
			best = s
			best.Rows = append(best.Rows, [2]string{"Speed", trim(k*100) + "%"})
		}
	}
	return best
}

func dtmf(x []float32, rate int, speed float64) *Signal {
	if rate < 3500 {
		return nil
	}
	low, high := []float64{697, 770, 852, 941}, []float64{1209, 1336, 1477, 1633}
	hop, win := max(rate/125, 1), rate*30/1000
	var rows, cols [4][]float64
	var near [2][4][2][]float64 // a little lower and higher, where a real key is weaker
	for i := range 4 {
		for k, by := range []float64{.957, 1.043} {
			near[0][i][k], near[1][i][k] = strength(x, rate, low[i]*speed*by, win, hop), strength(x, rate, high[i]*speed*by, win, hop)
		}
		rows[i], cols[i] = strength(x, rate, low[i]*speed, win, hop), strength(x, rate, high[i]*speed, win, hop)
	}
	// Pitches in between, where a telephone never has anything.
	var beside [][]float64
	for _, f := range []float64{630, 733, 811, 1010, 1100, 1272, 1406, 1555, 1720} {
		beside = append(beside, strength(x, rate, f*speed, win, hop))
	}
	power := make([]float64, len(x)+1)
	for i, v := range x {
		power[i+1] = power[i] + float64(v)*float64(v)
	}
	n := len(rows[0])
	keys, strict := make([]byte, n), make([]bool, n)
	loud := 0.0
	for t := range n {
		best := func(s [4][]float64) (k int, v, next float64) {
			for i := range s {
				if s[i][t] > v {
					k, v, next = i, s[i][t], v
				} else {
					next = max(next, s[i][t])
				}
			}
			return
		}
		r, a, a2 := best(rows)
		c, b, b2 := best(cols)
		i, j := max(t*hop-win/2, 0), min(t*hop+win/2, len(x))
		all := (power[j] - power[i]) / float64(max(j-i, 1))
		if a < 2.2*a2 || b < 2.2*b2 || a > 8*b || b > 8*a || all < 1e-7 {
			continue
		}
		if max(near[0][r][0][t], near[0][r][1][t]) > a || max(near[1][c][0][t], near[1][c][1][t]) > b {
			continue
		}
		side := 0.0
		for _, s := range beside {
			side = max(side, s[t])
		}
		// Two tones and nothing else: each is a sine with an amplitude of 2a. In noise
		// they only have to stand out from what is beside them.
		strict[t] = 2*(a*a+b*b) > .55*all
		if strict[t] || side < .5*math.Min(a, b) {
			keys[t] = "123A456B789C*0#D"[r*4+c]
			loud = max(loud, a+b)
		}
	}
	for t, k := range keys {
		if k != 0 && rows[0][t]+rows[1][t]+rows[2][t]+rows[3][t] < loud/30 {
			keys[t] = 0
		}
	}
	// A key that is heard for a moment on its own is chance.
	type press struct {
		k          byte
		from, long int
		clean      bool
	}
	var list []press
	for t := 0; t < n; {
		k := keys[t]
		if k == 0 {
			t++
			continue
		}
		p := press{k: k, from: t}
		last, clean := t, 0
		for ; t < n && (keys[t] == k || keys[t] == 0 && t-last < 2); t++ {
			if keys[t] == k {
				last = t
				clean += b2i(strict[t])
			}
		}
		p.long = last - p.from + 1
		p.clean = clean*2 > p.long
		if p.long >= 3 {
			list = append(list, p)
		}
	}
	if len(list) < 2 {
		return nil
	}
	var longs, steps []float64
	clean := 0
	for i, p := range list {
		longs = append(longs, float64(p.long))
		clean += b2i(p.clean)
		if i > 0 {
			steps = append(steps, float64(p.from-list[i-1].from))
		}
	}
	usual := quantile(longs, .5)
	if !slices.ContainsFunc(list, func(p press) bool { return p.k != list[0].k }) && quantile(longs, .85) > 1.6*quantile(longs, .2) {
		return nil // one key held for different times is two beeps that happen to fit
	}
	list = slices.DeleteFunc(list, func(p press) bool { return float64(p.long) < usual*.45 })
	if clean*3 < len(list)*2 { // in noise the keys have to be alike and close together
		if len(list) < 4 || quantile(longs, .85) > 1.7*quantile(longs, .3) || quantile(steps, .8) > 2.5*quantile(steps, .3) || usual < 5 {
			return nil
		}
	}
	// Pauses are part of it, when a letter is typed by pressing a key again.
	steps = steps[:0]
	for i := 1; i < len(list); i++ {
		steps = append(steps, float64(list[i].from-list[i-1].from))
	}
	step := quantile(steps, .3)
	var s, raw strings.Builder
	for i, p := range list {
		if i > 0 && steps[i-1] > 1.7*step {
			s.WriteByte(' ')
		}
		s.WriteByte(p.k)
		raw.WriteByte(p.k)
	}
	return &Signal{Kind: "Telephone keys (DTMF)", Text: s.String(), Raw: raw.String(), Score: 1 + float64(len(list))}
}

func quantile(v []float64, q float64) float64 {
	if len(v) == 0 {
		return 0
	}
	v = slices.Clone(v)
	slices.Sort(v)
	return v[int(float64(len(v)-1)*q)]
}

// ---- Morse ----

var morse = func() map[string]byte {
	m := map[string]byte{}
	for i, c := range strings.Fields(".- -... -.-. -.. . ..-. --. .... .. .--- -.- .-.. -- -. --- .--. --.- .-. ... - ..- ...- .-- -..- -.-- --.. ----- .---- ..--- ...-- ....- ..... -.... --... ---.. ----. .-.-.- --..-- ..--.. -..-. -...- -....- .--.-. ---... .----. -.-.-- -.--. -.--.-") {
		m[c] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789.,?/=-@:'!()"[i]
	}
	return m
}()

// peaks are the frequencies that stand out.
func peaks(x []float32, rate, most int) (out []float64) {
	n := 4096
	for n > 256 && n > len(x) {
		n /= 2
	}
	if len(x) < n {
		return nil
	}
	s := spectrum(x, n)
	type peak struct{ f, v float64 }
	var list []peak
	for i := 4; i+4 < len(s); i++ {
		if s[i] > s[i-1] && s[i] >= s[i+1] {
			around := 0.0
			for k := max(i-24, 1); k < min(i+25, len(s)); k++ {
				if k < i-3 || k > i+3 {
					around += s[k]
				}
			}
			if s[i] > around/42*6 {
				d := (s[i+1] - s[i-1]) / (2 * (2*s[i] - s[i-1] - s[i+1] + 1e-30))
				list = append(list, peak{(float64(i) + d) * float64(rate) / float64(n), s[i]})
			}
		}
	}
	slices.SortFunc(list, func(a, b peak) int { return cmp.Compare(b.v, a.v) })
	for _, p := range list {
		if len(out) == most || p.v < list[0].v*1e-5 {
			break
		}
		if !slices.ContainsFunc(out, func(f float64) bool { return math.Abs(f-p.f) < 60 }) {
			out = append(out, p.f)
		}
	}
	return
}

func trim(f float64) string {
	s := math.Round(f)
	b := []byte{}
	for n := int(s); n > 0 || len(b) == 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}
