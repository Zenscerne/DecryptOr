package sound

import (
	"fmt"
	"math"
	"slices"
	"strings"
)

type modem struct {
	name        string
	mark, space float64
	baud        float64
	bits        int // 8, or 5 for teleprinters
}

var modems = []modem{
	{"Bell 202", 1200, 2200, 1200, 8}, {"Bell 103, calling", 1270, 1070, 300, 8}, {"Bell 103, answering", 2225, 2025, 300, 8},
	{"V.21, calling", 980, 1180, 300, 8}, {"V.21, answering", 1650, 1850, 300, 8}, {"V.23", 1300, 2100, 1200, 8}, {"Kansas City cassette", 2400, 1200, 300, 8},
	{"Teleprinter (RTTY)", 2125, 2295, 45.45, 5}, {"Teleprinter (RTTY)", 1585, 1415, 45.45, 5}, {"Teleprinter (RTTY)", 2295, 2125, 45.45, 5}, {"Teleprinter (RTTY)", 915, 1085, 45.45, 5},
}

// Modem reads data sent as two tones.
func Modem(x []float32, rate int) *Signal {
	if len(x) < rate/20 {
		return nil
	}
	var best *Signal
	keep := func(s *Signal) {
		if s != nil && (best == nil || s.Score > best.Score) {
			best = s
		}
	}
	for _, m := range modems {
		if m.mark < float64(rate)/2.2 && m.space < float64(rate)/2.2 {
			keep(m.read(x, rate))
		}
	}
	if best != nil && best.Score > .8 {
		return best
	}
	p := peaks(x, rate, 4)
	for i := range p {
		for j := range i {
			for _, m := range [2][2]float64{{p[i], p[j]}, {p[j], p[i]}} {
				for _, baud := range speeds(x, rate, m[0], m[1]) {
					for _, bits := range []int{8, 5} {
						if bits == 5 && baud > 110 {
							continue
						}
						keep(modem{"Two tones", m[0], m[1], baud, bits}.read(x, rate))
					}
				}
			}
		}
	}
	if best == nil && len(p) >= 2 {
		best = twoTones(x, rate, min(p[0], p[1]), max(p[0], p[1]))
	}
	return best
}

// lean is above 0 where the first tone is the louder one, and below 0 where the
// second is. loud says how much there is of either.
func lean(x []float32, rate int, a, b float64, win, hop int) (d, loud []float64) {
	p, q := strength(x, rate, a, win, hop), strength(x, rate, b, win, hop)
	top := 0.0
	loud = make([]float64, len(p))
	for i := range p {
		loud[i] = p[i] + q[i]
	}
	top = quantile(loud, .9)
	for i := range p {
		loud[i] /= top + 1e-12
		p[i] = (p[i] - q[i]) / (p[i] + q[i] + top*.02 + 1e-12)
	}
	return p, loud
}

// speeds guesses how long one bit is from the shortest stretches of one tone.
func speeds(x []float32, rate int, a, b float64) (out []float64) {
	win := max(int(float64(rate)/math.Max(math.Abs(a-b), 60)), 8)
	hop := max(win/8, 1)
	d, loud := lean(x, rate, a, b, win, hop)
	var runs []float64
	n := 0
	for i := 1; i < len(d); i++ {
		if n++; (d[i] > 0) != (d[i-1] > 0) || loud[i] < .3 {
			if n > 2 && loud[i-1] >= .3 {
				runs = append(runs, float64(n*hop)/float64(rate))
			}
			n = 0
		}
	}
	if len(runs) < 6 {
		return nil
	}
	guess := 1 / quantile(runs, .15)
	for _, v := range []float64{45.45, 50, 75, 100, 110, 150, 200, 300, 600, 1200, 2400} {
		if r := guess / v; r > .75 && r < 1.35 {
			out = append(out, v)
		}
	}
	if len(out) == 0 {
		out = []float64{guess}
	}
	return
}

func (m modem) read(x []float32, rate int) *Signal {
	each := float64(rate) / m.baud
	if each < 6 {
		return nil
	}
	hop := max(int(each/10), 1)
	win := int(math.Min(each*.9, float64(rate)/math.Abs(m.mark-m.space)*2+each*.4))
	d, loud := lean(x, rate, m.mark, m.space, win, hop)
	// Tones close together are heard in each other when the bits are short.
	z := math.Pi * math.Abs(m.mark-m.space) * float64(win) / float64(rate)
	leak := math.Abs(math.Sin(z) / z)
	for i := range d {
		d[i] = math.Max(-1, math.Min(1, d[i]*(1+leak)/(1-leak+.05)))
	}
	step := each / float64(hop)
	at := func(t float64) float64 {
		i := int(t + .5)
		if i < 0 || i >= len(d) || loud[i] < .25 {
			return 0
		}
		return d[i]
	}
	var got []byte
	good, bad, sure, covered := 0, 0, 0.0, 0.0
	for t := 1.0; int(t) < len(d); {
		i := int(t)
		if !(d[i] < 0 && d[i-1] >= 0 && loud[i] > .25) { // a start bit: from mark to space
			t++
			continue
		}
		zero := t - 1 + d[i-1]/(d[i-1]-d[i]+1e-12)
		if at(zero+step*.5) > -.2 {
			t++
			continue
		}
		v, s := 0, 0.0
		for b := range m.bits {
			q := at(zero + step*(float64(b)+1.5))
			if q > 0 {
				v |= 1 << b
			}
			s += math.Abs(q)
		}
		stop := at(zero + step*(float64(m.bits)+1.5))
		if stop > .1 {
			good++
			sure += (s + stop) / float64(m.bits+1)
			got = append(got, byte(v))
			covered += float64(m.bits + 2)
			t = zero + step*(float64(m.bits)+1.35)
		} else {
			bad++
			t++
		}
	}
	if good < 3 || bad*3 > good {
		return nil
	}
	sound := 0.0
	for _, l := range loud {
		if l > .25 {
			sound++
		}
	}
	s := &Signal{Kind: "Modem", Rows: [][2]string{{"Kind", m.name}, {"Tones", trim(m.mark) + " and " + trim(m.space) + " Hz"}, {"Speed", trim(m.baud) + " bits a second"}}}
	s.Score = sure / float64(good) * float64(good) / float64(good+2*bad) * math.Min(1, .35+covered*step/math.Max(sound, 1))
	if m.bits == 5 {
		s.Text = baudot(got)
		letters := 0
		for _, c := range s.Text {
			letters += b2i(c >= 'A' && c <= 'Z' || c == ' ')
		}
		if len(s.Text) < 3 || letters*2 < len(s.Text) && good > 6 {
			s.Score *= .5
		}
	} else {
		fine := 0
		for _, c := range got {
			fine += b2i(c >= 32 && c < 127 || c == '\n' || c == '\r' || c == '\t')
		}
		if fine*10 >= len(got)*9 {
			var b strings.Builder
			for _, c := range got {
				if c < 128 && (c >= 32 || c == '\n' || c == '\t') {
					b.WriteByte(c)
				}
			}
			s.Text = b.String()
			s.Score += .1
		} else {
			s.Data = got
			s.Score *= .8
		}
	}
	if s.Score < .55 || len(s.Text) > 7 && strings.Trim(s.Text, s.Text[:1]) == "" { // the same letter again and again is only a hum
		return nil
	}
	return s
}

func b2i(b bool) int {
	if b {
		return 1
	}
	return 0
}

func baudot(b []byte) string {
	const letters, figures = "\x00E\nA SIU\rDRJNFCKTZLWHYPQOBG\x0eMXV\x0f", "\x003\n- '87\r$4\a,!:(5\")2#6019?&\x0e./;\x0f"
	var s strings.Builder
	set := letters
	for _, c := range b {
		switch c &= 31; c {
		case 27:
			set = figures
		case 31:
			set = letters
		default:
			if k := set[c]; k >= 32 || k == '\n' {
				s.WriteByte(k)
			}
		}
	}
	return s.String()
}

// twoTones writes a plain row of two different beeps as noughts and ones.
func twoTones(x []float32, rate int, low, high float64) *Signal {
	win := max(rate/40, 16)
	hop := max(win/6, 1)
	d, loud := lean(x, rate, high, low, win, hop)
	// Music has many tones at once. This has two, and nothing else.
	p, q := strength(x, rate, low, win, hop), strength(x, rate, high, win, hop)
	two, all := 0.0, 0.0
	for i := range p {
		if loud[i] > .35 {
			two += 2 * math.Max(p[i], q[i]) * math.Max(p[i], q[i])
			for k := max(0, i*hop-hop/2); k < min(len(x), i*hop+hop/2); k++ {
				all += float64(x[k]) * float64(x[k]) / float64(hop)
			}
		}
	}
	if two < .5*all {
		return nil
	}
	type run struct {
		s, n int
	}
	var runs []run
	for i, v := range d {
		s := 0
		if loud[i] > .35 {
			s = 1
			if v < 0 {
				s = -1
			}
		}
		if k := len(runs); k > 0 && runs[k-1].s == s {
			runs[k-1].n++
		} else {
			runs = append(runs, run{s, 1})
		}
	}
	runs = slices.DeleteFunc(runs, func(r run) bool { return r.n < 3 })
	var ls []float64
	for _, r := range runs {
		if r.s != 0 {
			ls = append(ls, float64(r.n))
		}
	}
	if len(ls) < 6 {
		return nil
	}
	unit, off := quantile(ls, .1), 0.0
	still := 0
	for _, r := range runs {
		if r.s == 0 {
			still += r.n
		}
	}
	score := .56
	if still*12 < len(d) { // one tone or the other all the time isn't Morse code
		score = 1.2
	}
	var s strings.Builder
	for _, r := range runs {
		if r.s == 0 {
			if float64(r.n) > 1.7*unit {
				s.WriteByte(' ')
			}
			continue
		}
		k := math.Max(1, math.Round(float64(r.n)/unit))
		off += math.Abs(float64(r.n)/unit - k)
		c := "0"
		if r.s > 0 {
			c = "1"
		}
		s.WriteString(strings.Repeat(c, min(int(k), 64)))
	}
	t := strings.TrimSpace(s.String())
	if off/float64(len(ls)) > .22 || !strings.Contains(t, "0") || !strings.Contains(t, "1") || len(t) < 7 {
		return nil
	}
	return &Signal{Kind: "Two tones as noughts and ones", Text: t, Score: score, Rows: [][2]string{{"0", trim(low) + " Hz"}, {"1", trim(high) + " Hz"}, {"Length", fmt.Sprint(len(strings.ReplaceAll(t, " ", "")))}}}
}
