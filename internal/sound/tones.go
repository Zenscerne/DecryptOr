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

// strength follows how loud one frequency is, once every hop samples.
func strength(x []float32, rate int, f float64, win, hop int) []float64 {
	n := len(x)/hop + 1
	out := make([]float64, n)
	// Turned down to zero, and added up over the window.
	sum := make([]complex128, len(x)+1)
	step := cmplx.Rect(1, -2*math.Pi*f/float64(rate))
	w := complex(1, 0)
	for i, v := range x {
		sum[i+1] = sum[i] + complex(float64(v), 0)*w
		if w *= step; i&1023 == 1023 {
			w /= complex(cmplx.Abs(w), 0)
		}
	}
	for i := range out {
		a, b := max(i*hop-win/2, 0), min(i*hop+win/2, len(x))
		if b > a {
			out[i] = cmplx.Abs(sum[b]-sum[a]) / float64(win)
		}
	}
	return out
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
}

// ---- telephone keys ----

// DTMF reads the tones of telephone keys.
func DTMF(x []float32, rate int) *Signal {
	if rate < 3500 {
		return nil
	}
	low, high := []float64{697, 770, 852, 941}, []float64{1209, 1336, 1477, 1633}
	hop, win := max(rate/125, 1), rate*30/1000
	var rows, cols [4][]float64
	for i := range 4 {
		rows[i], cols[i] = strength(x, rate, low[i], win, hop), strength(x, rate, high[i], win, hop)
	}
	power := make([]float64, len(x)+1)
	for i, v := range x {
		power[i+1] = power[i] + float64(v)*float64(v)
	}
	var out []byte
	var starts []int
	last, run, gap := byte(0), 0, 99
	loud := 0.0
	n := len(rows[0])
	keys := make([]byte, n)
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
		// Two tones and nothing else: each is a sine with an amplitude of 2a.
		if a > 2.2*a2 && b > 2.2*b2 && a < 8*b && b < 8*a && 2*(a*a+b*b) > .55*all && all > 1e-7 {
			keys[t] = "123A456B789C*0#D"[r*4+c]
			loud = max(loud, a+b)
		}
	}
	for t, k := range keys {
		if k != 0 && rows[0][t]+rows[1][t]+rows[2][t]+rows[3][t] < loud/30 {
			k = 0
		}
		if k == last {
			run++
		} else {
			run = 1
		}
		last = k
		if k == 0 {
			gap++
		} else if run == 3 && (gap >= 2 || len(out) == 0 || out[len(out)-1] != k) {
			out, starts, gap = append(out, k), append(starts, t), 0
		} else if run > 3 {
			gap = 0
		}
	}
	if len(out) < 2 {
		return nil
	}
	// Pauses are part of it, when a letter is typed by pressing a key again.
	var s strings.Builder
	var steps []float64
	for i := 1; i < len(starts); i++ {
		steps = append(steps, float64(starts[i]-starts[i-1]))
	}
	usual := quantile(steps, .3)
	for i, k := range out {
		if i > 0 && steps[i-1] > 1.7*usual {
			s.WriteByte(' ')
		}
		s.WriteByte(k)
	}
	return &Signal{Kind: "Telephone keys (DTMF)", Text: s.String(), Score: 1 + float64(len(out))}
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

// Morse finds beeps, at any height, also above what people hear.
func Morse(x []float32, rate int) *Signal {
	var best *Signal
	try := func(f float64) {
		for _, ms := range []int{12, 30} {
			hop := max(rate*3/1000, 1)
			var env []float64
			name := "loudness"
			if f > 0 {
				env = strength(x, rate, f, rate*ms/1000, hop)
				name = trim(f) + " Hz"
			} else { // the loudness of everything, for clicks or knocks
				sum := make([]float64, len(x)+1)
				for i, v := range x {
					sum[i+1] = sum[i] + float64(v)*float64(v)
				}
				w := rate * ms / 1000
				for i := 0; i < len(x); i += hop {
					a, b := max(i-w/2, 0), min(i+w/2, len(x))
					env = append(env, math.Sqrt((sum[b]-sum[a])/float64(b-a)))
				}
			}
			if s := keyed(env, float64(hop)/float64(rate)); s != nil && (best == nil || s.Score > best.Score+.02) {
				s.Rows = append([][2]string{{"Heard At", name}}, s.Rows...)
				best = s
			}
		}
	}
	for _, f := range peaks(x, rate, 6) {
		try(f)
	}
	if best == nil || best.Score < .9 {
		try(0)
	}
	return best
}

func trim(f float64) string {
	s := math.Round(f)
	b := []byte{}
	for n := int(s); n > 0 || len(b) == 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

// keyed turns a loudness that goes on and off into Morse code.
func keyed(env []float64, step float64) *Signal {
	hi, lo := quantile(env, .97), quantile(env, .05)
	if hi < 4*lo+1e-5 {
		return nil
	}
	cut := math.Max(hi*.4, lo*2)
	type run struct {
		on bool
		n  int
	}
	var runs []run
	on := false
	for _, v := range env {
		if v > cut*1.12 {
			on = true
		} else if v < cut*.88 {
			on = false
		}
		if k := len(runs); k > 0 && runs[k-1].on == on {
			runs[k-1].n++
		} else {
			runs = append(runs, run{on, 1})
		}
	}
	// Very short ones are noise.
	for i := 1; i+1 < len(runs); i++ {
		if float64(runs[i].n)*step < .012 {
			runs[i-1].n += runs[i].n + runs[i+1].n
			runs = slices.Delete(runs, i, i+2)
			i = max(0, i-2)
		}
	}
	if len(runs) > 0 && !runs[0].on {
		runs = runs[1:]
	}
	if len(runs) > 0 && !runs[len(runs)-1].on {
		runs = runs[:len(runs)-1]
	}
	if len(runs) < 5 {
		return nil
	}
	var ons, offs []float64
	for _, r := range runs {
		if r.on {
			ons = append(ons, float64(r.n))
		} else {
			offs = append(offs, float64(r.n))
		}
	}
	// The unit is the length that explains everything as 1, 3 or 7 of it.
	unit, off := 0.0, math.Inf(1)
	small := quantile(ons, .1)
	for u := small * .28; u <= small*1.3; u *= 1.03 {
		d := 0.0
		for _, v := range ons {
			d += math.Min(math.Abs(math.Log(v/u)), math.Abs(math.Log(v/(3*u))))
		}
		d /= float64(len(ons))
		e := 0.0
		for _, v := range offs {
			e += math.Min(math.Min(math.Abs(math.Log(v/u)), math.Abs(math.Log(v/(3*u)))), math.Abs(math.Log(math.Min(v, 7*u)/(7*u))))
		}
		if e = d + .6*e/float64(len(offs)); e < off {
			unit, off = u, e
		}
	}
	if off > .45 {
		return nil
	}
	var raw, text strings.Builder
	cur := ""
	good, bad := 0, 0
	flush := func() {
		if cur == "" {
			return
		}
		if c, ok := morse[cur]; ok {
			text.WriteByte(c)
			good++
		} else {
			text.WriteByte('?')
			bad++
		}
		cur = ""
	}
	for _, r := range runs {
		k := float64(r.n) / unit
		switch {
		case r.on && k < 1.9:
			cur += "."
			raw.WriteByte('.')
		case r.on:
			cur += "-"
			raw.WriteByte('-')
		case k > 5:
			flush()
			raw.WriteString(" / ")
			text.WriteByte(' ')
		case k > 1.9:
			flush()
			raw.WriteByte(' ')
		}
	}
	flush()
	if good < 2 || bad*4 > good || strings.Trim(raw.String(), ". /") == "" && good < 3 {
		return nil
	}
	if t := strings.ReplaceAll(text.String(), " ", ""); strings.Trim(t, "ET") == "" { // the letters that anything can turn into
		return nil
	}
	score := (1 - off) * float64(good) / float64(good+bad) * math.Min(1, float64(good)/6+.4)
	return &Signal{Kind: "Morse code", Text: text.String(), Raw: raw.String(), Score: score, Rows: [][2]string{{"Speed", trim(1.2/(unit*step)) + " words a minute"}}}
}
