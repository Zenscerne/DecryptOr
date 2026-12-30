package sound

import (
	"cmp"
	"math"
	"math/cmplx"
	"slices"
	"strings"

	"decryptor/internal/lang"
)

// Morse code is read in three steps. First come the ways it can be heard: the
// strength of one tone, the loudness of everything, a tone that wanders, or a pitch
// that goes up and down. Then every way to cut that into dots, dashes and gaps is
// weighed at once, so that noise and fading don't break a dash in two. Last, where
// a hand was uneven, English decides what was meant.

// A heard is how much of a signal there is, once every step seconds.
type heard struct {
	name string
	step float64
	v    []float64
	win  float64 // how long each value was measured for
}

// piece is a stretch of sound or silence.
type piece struct {
	on   bool
	kind int // 1, 3 or 7 units
	n    float64
	unit float64
}

// smoothed quantiles over time, for a signal that fades.
func local(v []float64, w int, q float64) []float64 {
	n := len(v)
	hop := max(w/3, 1)
	var at []float64
	for i := 0; i < n || len(at) == 0; i += hop {
		at = append(at, quantile(v[max(0, i-w/2):min(n, i+w/2+1)], q))
	}
	out := make([]float64, n)
	for i := range out {
		k := i / hop
		f := float64(i%hop) / float64(hop)
		if k+1 < len(at) {
			out[i] = at[k]*(1-f) + at[k+1]*f
		} else {
			out[i] = at[len(at)-1]
		}
	}
	return out
}

// onOff says for every step how likely it is that the signal is on, above 0, or off.
func (h heard) onOff(cut, over float64) []float64 {
	w := max(int(over/h.step), 5)
	hi, lo := local(h.v, w, .93), local(h.v, w, .1)
	top, low := quantile(h.v, .95), quantile(h.v, .08)
	out := make([]float64, len(h.v))
	each := math.Min(1, h.step/h.win)
	for i, v := range h.v {
		// Where it is silent for long, the noise isn't turned up.
		a, b := math.Max(hi[i], low+(top-low)*.07), math.Min(lo[i], low+(top-low)*.6)
		x := (v - b - (a-b)*cut) / (a - b + 1e-12)
		if x > 0 {
			x /= 1 - cut
		} else {
			x /= cut
		}
		out[i] = math.Max(-1, math.Min(1, x*1.3)) * each * 3
	}
	return out
}

const parts = 6 // steps in one unit

// resample gives a signal parts values for each unit, when the units change slowly.
// The result also says how long a unit was at each value.
func resample(l []float64, step float64, unit func(t float64) float64) (out, units []float64) {
	sum := make([]float64, len(l)+1)
	for i, v := range l {
		sum[i+1] = sum[i] + v
	}
	at := func(t float64) float64 {
		x := t / step
		i := int(x)
		if i >= len(l) {
			return sum[len(l)]
		}
		return sum[i] + (sum[i+1]-sum[i])*(x-float64(i))
	}
	end := float64(len(l)) * step
	for t := 0.0; t < end; {
		u := unit(t)
		d := u / parts
		out = append(out, at(t+d)-at(t))
		units = append(units, u)
		t += d
	}
	return
}

// What a stretch of so many steps costs as a dot, a dash or a gap.
var costs = func() (c struct{ mark, gap [16*parts + 1][2]float64 }) {
	bell := func(d, k, wide float64) float64 { x := math.Log(d/k) / wide; return x * x / 2 }
	for i := 1; i < len(c.mark); i++ {
		d := float64(i) / parts
		a, b := bell(d, 1, .26)+.7, bell(d, 3, .22)+.7
		c.mark[i] = [2]float64{a, 1}
		if b < a {
			c.mark[i] = [2]float64{b, 3}
		}
		a, b = bell(d, 1, .28)+.5, bell(d, 3, .27)+1.2
		w := 2.2
		if d < 7 {
			w += bell(d, 7, .3)
		}
		c.gap[i] = [2]float64{a, 1}
		if b < a && b <= w {
			c.gap[i] = [2]float64{b, 3}
		} else if w < a {
			c.gap[i] = [2]float64{w, 7}
		}
	}
	return
}()

// cutUp finds the likeliest dots, dashes and gaps in a resampled signal.
func cutUp(l []float64, want bool) (score float64, runs []piece) {
	n := len(l)
	sum := make([]float64, n+1)
	for i, v := range l {
		sum[i+1] = sum[i] + v
	}
	inf := math.Inf(-1)
	// mark[i] is the best that ends with a mark at i, and gap[i] with a gap. rest is
	// silence that can go on for ever.
	mark, gap, rest := make([]float64, n+1), make([]float64, n+1), make([]float64, n+1)
	fromM, fromG, fromR := make([]int32, n+1), make([]int32, n+1), make([]int32, n+1)
	mark[0], gap[0], rest[0] = inf, 0, 0
	const longMark, longGap = 5 * parts, 13 * parts
	for i := 1; i <= n; i++ {
		b, f := inf, int32(0)
		for d := 2; d <= longMark && d <= i; d++ {
			if s := gap[i-d] + sum[i] - sum[i-d] - costs.mark[d][0]; s > b {
				b, f = s, int32(d)
			}
		}
		mark[i], fromM[i] = b, f
		b, f = inf, 0
		for d := 2; d <= longGap && d <= i; d++ {
			if s := mark[i-d] - sum[i] + sum[i-d] - costs.gap[d][0]; s > b {
				b, f = s, int32(d)
			}
		}
		rest[i], fromR[i] = rest[i-1]-l[i-1], fromR[i-1]+1
		if i > longGap {
			if s := mark[i-longGap] - sum[i] + sum[i-longGap] - costs.gap[longGap][0]; s > rest[i] {
				rest[i], fromR[i] = s, longGap
			}
		}
		if rest[i] > b {
			b, f = rest[i], -fromR[i]
		}
		gap[i], fromG[i] = b, f
	}
	score = math.Max(mark[n], gap[n])
	if !want {
		return
	}
	on := mark[n] > gap[n]
	for i := n; i > 0; on = !on {
		var d int32
		p := piece{on: on}
		if on {
			d = fromM[i]
			p.kind = int(costs.mark[d][1])
		} else if d = fromG[i]; d < 0 {
			d, p.kind = -d, 9
		} else {
			p.kind = int(costs.gap[d][1])
		}
		if d == 0 {
			break
		}
		p.n = float64(d) / parts
		runs = append(runs, p)
		i -= int(d)
		if i > 0 {
			runs[len(runs)-1].unit = float64(i)
		}
	}
	slices.Reverse(runs)
	return
}

func power(l []float64) (s float64) {
	for _, v := range l {
		s += math.Abs(v)
	}
	return
}

var speedsToTry = func() (out []float64) {
	for u := .018; u < .42; u *= 1.17 {
		out = append(out, u)
	}
	return
}()

// tempo finds how long a unit is, which can change along the way.
func tempo(l []float64, step float64, most int) (list []func(float64) float64) {
	long := float64(len(l)) * step
	whole := make([]float64, len(speedsToTry))
	parts := int(math.Max(1, math.Round(long/9)))
	part := make([][]float64, parts)
	for k, u := range speedsToTry {
		if u < step*1.5 || long < 8*u {
			whole[k] = math.Inf(-1)
		}
	}
	all := math.Max(power(l), 1e-9)
	for p := range part {
		a, b := len(l)*p/parts, len(l)*(p+1)/parts
		part[p] = make([]float64, len(speedsToTry))
		for k, u := range speedsToTry {
			if math.IsInf(whole[k], -1) {
				part[p][k] = math.Inf(-1)
				continue
			}
			r, _ := resample(l[a:b], step, func(float64) float64 { return u })
			s, _ := cutUp(r, false)
			part[p][k] = s / all
			whole[k] += part[p][k]
		}
	}
	order := make([]int, len(whole))
	for i := range order {
		order[i] = i
	}
	slices.SortFunc(order, func(a, b int) int { return cmp.Compare(whole[b], whole[a]) })
	fine := func(k int) float64 { // between the speeds that were tried
		if k == 0 || k == len(whole)-1 || math.IsInf(whole[k-1]+whole[k+1], -1) {
			return speedsToTry[k]
		}
		a, b, c := whole[k-1], whole[k], whole[k+1]
		if d := a - 2*b + c; d < 0 {
			return speedsToTry[k] * math.Pow(1.17, math.Max(-.5, math.Min(.5, .5*(a-c)/d)))
		}
		return speedsToTry[k]
	}
	var used []int
	for _, k := range order {
		if len(list) == most || math.IsInf(whole[k], -1) {
			break
		}
		if slices.ContainsFunc(used, func(o int) bool { return o-k < 3 && k-o < 3 }) {
			continue
		}
		used = append(used, k)
		u := fine(k)
		list = append(list, func(float64) float64 { return u })
	}
	if parts > 1 { // the best way through all the parts, without jumps
		best := slices.Clone(part[0])
		from := make([][]int, parts)
		for p := 1; p < parts; p++ {
			next := make([]float64, len(best))
			from[p] = make([]int, len(best))
			for k := range next {
				next[k] = math.Inf(-1)
				for o := max(0, k-4); o < min(len(best), k+5); o++ {
					if s := best[o] - float64((k-o)*(k-o))*.0025; s > next[k] {
						next[k], from[p][k] = s, o
					}
				}
				next[k] += part[p][k]
			}
			best = next
		}
		k := 0
		for i, s := range best {
			if s > best[k] {
				k = i
			}
		}
		way := make([]float64, parts)
		changes := false
		for p := parts - 1; p >= 0; p-- {
			way[p] = math.Log(speedsToTry[k])
			if p > 0 {
				changes = changes || from[p][k] != k
				k = from[p][k]
			}
		}
		if changes {
			each := long / float64(parts)
			list = append(list, func(t float64) float64 {
				x := math.Max(0, math.Min(float64(parts-1), t/each-.5))
				i := min(int(x), parts-2)
				return math.Exp(way[i] + (way[i+1]-way[i])*(x-float64(i)))
			})
		}
	}
	return
}

// ---- what was meant ----

type telling struct {
	text, raw string
	letters   int
	plain     int // letters and not digits
	bad       int
	marks     int
	off       float64 // how uneven the lengths are
	eng       float64 // how much like English, in powers of ten for each letter
}

type guess struct {
	cost    float64 // all of it
	lm      float64 // the part that is about letters
	code    string
	last    [3]int8 // letters before this one, or -1
	text    *link
	raw     *link
	pending bool
}

type link struct {
	c    byte
	prev *link
}

func (l *link) String() string {
	var b []byte
	for ; l != nil; l = l.prev {
		b = append(b, l.c)
	}
	slices.Reverse(b)
	return string(b)
}

// centre splits lengths into shorter and longer ones. ok is false when there is
// only one kind.
func twoKinds(v []float64) (a, b float64, ok bool) {
	if len(v) < 4 {
		return
	}
	s := slices.Clone(v)
	slices.Sort(s)
	best := 0.0
	n := len(s)
	sum, all := 0.0, 0.0
	for i := range s {
		s[i] = math.Log(s[i])
		all += s[i]
	}
	mean := all / float64(n)
	total := 0.0
	for _, x := range s {
		total += (x - mean) * (x - mean)
	}
	for i := 1; i < n; i++ {
		sum += s[i-1]
		if i*14 < n || (n-i)*14 < n {
			continue
		}
		p, q := sum/float64(i), (all-sum)/float64(n-i)
		if d := float64(i) * float64(n-i) / float64(n) * (q - p) * (q - p); d > best {
			best, a, b = d, p, q
		}
	}
	ok = best > .72*total && b-a > .4
	return math.Exp(a), math.Exp(b), ok
}

// tell turns pieces into letters. Where a length could be two things, the letters
// before it help to choose.
func tell(runs []piece) *telling {
	lang.Load()
	for len(runs) > 0 && !runs[0].on {
		runs = runs[1:]
	}
	for len(runs) > 0 && !runs[len(runs)-1].on {
		runs = runs[:len(runs)-1]
	}
	if len(runs) < 3 {
		return nil
	}
	// What a dash and the gaps really last here.
	var dots, dashes, small, wide []float64
	for _, r := range runs {
		switch {
		case r.on && r.kind == 1:
			dots = append(dots, r.n)
		case r.on:
			dashes = append(dashes, r.n)
		case r.kind == 1:
			small = append(small, r.n)
		default:
			wide = append(wide, math.Min(r.n, 16))
		}
	}
	mid := func(v []float64, usual, least, most float64) float64 {
		if len(v) < 3 {
			return usual
		}
		return math.Max(least, math.Min(most, quantile(v, .5)))
	}
	dot, dash, in := mid(dots, 1, .6, 1.5), mid(dashes, 3, 2, 4.6), mid(small, 1, .5, 1.8)
	letter, word := mid(wide, 3, 1.9, 9), 0.0
	if a, b, ok := twoKinds(wide); ok {
		letter, word = math.Max(a, 1.7*in), b
	} else {
		word = math.Max(letter*2.2, 6)
		if letter > 5 && len(wide) < 4 {
			letter, word = 3, 7
		}
	}
	spread := func(v []float64, c float64) float64 {
		s := 0.0
		for _, x := range v {
			d := math.Log(x / c)
			s += d * d
		}
		return s
	}
	off := math.Sqrt((spread(dots, dot) + spread(dashes, dash) + spread(small, in)) / math.Max(1, float64(len(dots)+len(dashes)+len(small))))
	sharp := math.Max(.12, math.Min(.4, off*1.1))
	bell := func(d, k float64) float64 { x := math.Log(d/k) / sharp; return math.Min(x*x/2, 14) }
	cost := lang.Cost(3)
	scale := math.Ln10 / lang.PerUnit * math.Min(1.1, .7+off*1.6)
	list := []guess{{last: [3]int8{-1, -1, -1}}}
	close := func(g guess) (guess, bool) { // the end of a letter
		c, ok := morse[g.code]
		price := 0.0
		switch {
		case !ok:
			if len(g.code) > 8 {
				return g, false
			}
			c, price = '?', 9
			g.last = [3]int8{-1, -1, -1}
		case c >= 'A' && c <= 'Z':
			x := int8(c - 'A')
			if g.last[0] >= 0 {
				price = float64(cost[((int(g.last[0])*26+int(g.last[1]))*26+int(g.last[2]))*26+int(x)]) * scale
			} else if g.last[2] >= 0 {
				price = float64(lang.Cost(1)[int(g.last[2])*26+int(x)]) * scale
			} else {
				price = float64(lang.Cost(0)[x]) * scale
			}
			g.last = [3]int8{g.last[1], g.last[2], x}
		case c >= '0' && c <= '9':
			price = 3.2
			g.last = [3]int8{-1, -1, -1}
		default:
			price = 5
			g.last = [3]int8{-1, -1, -1}
		}
		g.cost += price
		if c >= 'A' && c <= 'Z' {
			g.lm += price
		}
		g.code = ""
		g.text = &link{c, g.text}
		return g, true
	}
	for _, r := range runs {
		next := make([]guess, 0, 3*len(list))
		for _, g := range list {
			if r.on {
				a, b := g, g
				a.cost += bell(r.n, dot)
				a.code += "."
				a.raw = &link{'.', g.raw}
				b.cost += bell(r.n, dash)
				b.code += "-"
				b.raw = &link{'-', g.raw}
				next = append(next, a, b)
				continue
			}
			if len(g.code) < 7 {
				a := g
				a.cost += bell(r.n, in)
				next = append(next, a)
			}
			if b, ok := close(g); ok {
				c := b
				b.cost += bell(r.n, letter) + .4
				b.raw = &link{' ', g.raw}
				c.cost += 1.2
				if r.n < word {
					c.cost += bell(r.n, word)
				}
				c.raw = &link{'/', g.raw}
				c.text = &link{' ', c.text}
				next = append(next, b, c)
			}
		}
		slices.SortFunc(next, func(a, b guess) int { return cmp.Compare(a.cost, b.cost) })
		// Of those that will go on in the same way from here only the cheapest count.
		type same struct {
			code string
			last [3]int8
		}
		seen := map[same]int{}
		list = list[:0]
		for _, g := range next {
			k := same{g.code, g.last}
			if seen[k] > 2 {
				continue
			}
			seen[k]++
			if list = append(list, g); len(list) == 240 {
				break
			}
		}
	}
	// Whole words say more than letters after one another.
	var best *guess
	for i, g := range list {
		if i == 60 {
			break
		}
		g, ok := close(g)
		if !ok {
			continue
		}
		var l []uint8
		for k := g.text; k != nil; k = k.prev {
			if k.c >= 'A' && k.c <= 'Z' {
				l = append(l, k.c-'A')
			}
		}
		slices.Reverse(l)
		if len(l) > 0 {
			g.cost += -lang.Segment(l)*math.Ln10*math.Min(1.1, .7+off*1.6) - g.lm
		}
		if best == nil || g.cost < best.cost {
			best = &g
		}
	}
	if best == nil {
		return nil
	}
	t := &telling{text: best.text.String(), raw: strings.ReplaceAll(best.raw.String(), "/", " / "), marks: len(dots) + len(dashes), off: off}
	var l []uint8
	for i := range len(t.text) {
		switch c := t.text[i]; {
		case c == '?':
			t.bad++
		case c >= 'A' && c <= 'Z':
			l = append(l, c-'A')
		}
		if t.text[i] != ' ' {
			t.letters++
		}
	}
	t.eng, t.plain = -1.6, len(l)
	if len(l) > 0 {
		t.eng = lang.Segment(l) / float64(len(l))
	}
	return t
}

// worth is how sure it is that this is Morse code: above 2 or 3 it is. fits is how
// much of the sound the dots and dashes explain.
func (t *telling) worth(fits float64) float64 {
	n := float64(t.letters)
	rich := float64(t.marks) / n // chance makes short letters, uneven lengths and short words
	words := float64(len(strings.Fields(t.text)))
	few := math.Min(1, n/8)
	s := math.Max(-1.6, math.Min(1.2, 1.6*(rich-2))) + 6*(.2-t.off) + 3*(fits-.85) + .06*math.Min(n, 16) - float64(t.bad)/n*6
	s += math.Max(-1.2, math.Min(1.7, 2.5*(t.eng+1.5))) * math.Min(1, float64(t.plain)/8)
	s -= math.Max(0, 2.6-n/words) * .7 * few
	if t.eng < -1.15 || t.plain < 8 { // without words the rest has to be good
		s -= math.Max(0, .88-fits) * 12
	}
	if k := strings.Count(t.raw, "-"); t.marks > 10 && (k*9 < t.marks || k*9 > 8*t.marks) {
		s -= 1.5
	}
	if n < 3 || n < 5 && t.eng < -1.9 && t.off > .1 {
		s--
	}
	return s
}

// best reads one way of hearing it.
func (h heard) read(cuts [][2]float64, most int, known ...func(float64) float64) (*telling, float64, func(float64) float64) {
	var best *telling
	top := math.Inf(-1)
	var unit func(float64) float64
	for _, c := range cuts {
		l := h.onOff(c[0], c[1])
		all := math.Max(power(l), 1e-9)
		list := known
		if len(list) == 0 {
			list = tempo(l, h.step, most)
		}
		for _, u := range list {
			if u(0) < h.win*.9 {
				continue
			}
			r, _ := resample(l, h.step, u)
			s, runs := cutUp(r, true)
			if len(runs) < 3 {
				continue
			}
			t := tell(runs)
			if t == nil {
				continue
			}
			w := t.worth(s / all)
			if w > top {
				best, top, unit = t, w, u
			}
		}
	}
	return best, top, unit
}

// tones are the pitches that stand out from what is around them, also when they are
// there for only a part of the time.
func tones(x []float32, rate, most int) []float64 {
	n := 512
	for n*20 < rate {
		n *= 2
	}
	if len(x) < 2*n {
		return peaks(x, rate, most)
	}
	hop := max(n/2, len(x)/1200)
	var rows [][]float64
	buf := make([]complex128, n)
	for at := 0; at+n <= len(x); at += hop {
		for i := range buf {
			buf[i] = complex(float64(x[at+i])*(.5-.5*math.Cos(2*math.Pi*float64(i)/float64(n))), 0)
		}
		fft(buf)
		r := make([]float64, n/2)
		for i := range r {
			r[i] = real(buf[i])*real(buf[i]) + imag(buf[i])*imag(buf[i])
		}
		rows = append(rows, r)
	}
	avg := make([]float64, n/2)
	v := make([]float64, len(rows))
	for i := range avg {
		for k, r := range rows {
			v[k] = r[i]
		}
		slices.Sort(v)
		for _, a := range v[len(v)*2/3:] {
			avg[i] += a
		}
	}
	type peak struct{ f, v float64 }
	var list []peak
	for i := 2; i+2 < len(avg); i++ {
		if avg[i] > avg[i-1] && avg[i] >= avg[i+1] {
			around := quantile(avg[max(1, i-16):min(len(avg), i+17)], .5)
			if r := avg[i] / (around + 1e-30); r > 1.6 {
				d := (avg[i+1] - avg[i-1]) / (2 * (2*avg[i] - avg[i-1] - avg[i+1] + 1e-30))
				list = append(list, peak{(float64(i) + d) * float64(rate) / float64(n), r})
			}
		}
	}
	slices.SortFunc(list, func(a, b peak) int { return cmp.Compare(b.v, a.v) })
	out := []float64{}
	for _, p := range list {
		if len(out) == most {
			break
		}
		if !slices.ContainsFunc(out, func(f float64) bool { return math.Abs(f-p.f) < 45 }) {
			out = append(out, p.f)
		}
	}
	return out
}

// wander follows the strongest tone while it moves.
func wander(x []float32, rate int) (h, pitch heard) {
	n := 256
	for n*28 < rate {
		n *= 2
	}
	hop := n / 5
	h = heard{name: "a tone that moves", step: float64(hop) / float64(rate), win: float64(n) / float64(rate) * .5}
	if len(x) < 4*n {
		return
	}
	var rows [][]float64
	buf := make([]complex128, n)
	mean := make([]float64, n/2)
	for at := 0; at+n <= len(x); at += hop {
		for i := range buf {
			buf[i] = complex(float64(x[at+i])*(.5-.5*math.Cos(2*math.Pi*float64(i)/float64(n))), 0)
		}
		fft(buf)
		r := make([]float64, n/2)
		for i := range r {
			r[i] = cmplx.Abs(buf[i])
			mean[i] += r[i]
		}
		rows = append(rows, r)
	}
	top := 0.0
	for _, v := range mean {
		top = max(top, v)
	}
	floor := top / float64(len(rows)) * .05
	// The best way through, moving at most one step at a time.
	m := n/2 - 2
	best := make([]float64, m)
	from := make([][]int8, len(rows))
	for t, r := range rows {
		from[t] = make([]int8, m)
		next := make([]float64, m)
		for i := 2; i < m; i++ {
			b, f := best[i], int8(0)
			if i > 2 && best[i-1]-.8 > b {
				b, f = best[i-1]-.8, -1
			}
			if i+1 < m && best[i+1]-.8 > b {
				b, f = best[i+1]-.8, 1
			}
			next[i], from[t][i] = b+math.Log(r[i]+floor), f
		}
		best = next
	}
	k := 2
	for i := 2; i < m; i++ {
		if best[i] > best[k] {
			k = i
		}
	}
	h.v = make([]float64, len(rows))
	for t := len(rows) - 1; t >= 0; t-- {
		h.v[t] = math.Max(rows[t][k], math.Max(rows[t][k-1], rows[t][k+1]))
		k += int(from[t][k])
	}
	return
}

// swing is how the pitch near f goes up and down, for a tone that never stops.
func swing(x []float32, rate int, f, wide float64) heard {
	n := int(float64(rate) / wide)
	hop := max(rate*4/1000, 1)
	h := heard{name: "a pitch that goes up and down", step: float64(hop) / float64(rate), win: float64(n+hop) / float64(rate)}
	var a, b complex128
	around(x, rate, f, n, hop, func(i int, c complex128) {
		if i > 0 {
			h.v = append(h.v, cmplx.Phase(c*cmplx.Conj(a))/(4*math.Pi*float64(hop))*float64(rate))
		}
		a, b = b, c
	})
	for i := 1; i+1 < len(h.v); i++ { // a jump of the phase isn't a pitch
		a, b, c := h.v[i-1], h.v[i], h.v[i+1]
		h.v[i] = math.Max(math.Min(a, b), math.Min(math.Max(a, b), c))
	}
	return h
}

// Morse finds everything that sounds like Morse code, the surest first.
func Morse(x []float32, rate int) (out []Signal) {
	if len(x) < rate/4 {
		return nil
	}
	add := func(name string, t0 *telling, w float64, unit func(float64) float64) bool {
		if t0 == nil {
			return false
		}
		need := 2.9 + math.Max(0, t0.off-.12)*9
		if strings.Contains(name, "Hz") {
			need = 2 + math.Max(0, t0.off-.12)*9
			if t0.letters > 14 && t0.off < .32 { // long enough that chance would show
				need = min(need, 2.5)
			}
		}
		if w < need {
			return false
		}
		text := strings.TrimSpace(t0.text)
		for i, o := range out {
			if alike(o.Text, text) > .45 {
				if w > o.Score {
					out[i].Text, out[i].Raw, out[i].Score = text, t0.raw, w
					out[i].Rows[0][1] = name
				}
				return true
			}
		}
		rows := [][2]string{{"Heard At", name}}
		if unit != nil {
			rows = append(rows, [2]string{"Speed", trim(1.2/unit(float64(len(x))/float64(rate)/2)) + " words a minute"})
		}
		out = append(out, Signal{Kind: "Morse code", Text: text, Raw: t0.raw, Score: w, Rows: rows})
		return true
	}
	usual, more := [][2]float64{{.5, 3.2}}, [][2]float64{{.5, 1.3}, {.45, .7}, {.12, 3.2}, {.06, 3.2}, {.3, 3.2}, {.72, 3.2}, {.86, 3.2}}
	try := func(h heard) float64 {
		if len(h.v) < 20 {
			return -9
		}
		if quantile(h.v, .93) < quantile(h.v, .1)*1.25 && h.v[0] >= 0 {
			return -9 // it never stops
		}
		// Much of a long recording has nothing in it, which a part of it shows.
		if n := int(26 / h.step); len(h.v) > 2*n {
			from, top := 0, 0.0
			for a := 0; a+n <= len(h.v); a += n / 2 {
				if s := quantile(h.v[a:a+n], .9) - quantile(h.v[a:a+n], .1); s > top {
					from, top = a, s
				}
			}
			part := h
			part.v = h.v[from : from+n]
			if _, w, _ := part.read(usual, 2); w < .4 {
				return w
			}
		}
		t, w, u := h.read(usual, 3)
		if t != nil && w < 2.9 && w > .9 { // the speed is known by now
			known := u
			if t2, w2, u2 := h.read(more, 1, known, func(t float64) float64 { return known(t) / 1.17 }); w2 > w+.25 {
				t, w, u = t2, w2, u2
			}
		}
		if t != nil && w > .9 && t.eng < -1.4 && t.letters > 3 {
			back := h
			back.v = slices.Clone(h.v)
			slices.Reverse(back.v)
			if t2, w2, u2 := back.read(usual, 2); w2 > w+.6 && t2.eng > t.eng+.25 {
				add(h.name+", played backwards", t2, w2, u2)
				return w2
			}
		}
		add(h.name, t, w, u)
		return w
	}
	flip := func(h heard) heard {
		h.v = slices.Clone(h.v)
		for i := range h.v {
			h.v[i] = -h.v[i]
		}
		return h
	}
	hop := max(rate*4/1000, 1)
	list := tones(x, rate, 9)
	loud := 0.0
	for _, v := range x {
		loud += float64(v) * float64(v)
	}
	loud = math.Sqrt(loud / float64(len(x)))
	for i, f := range list {
		top := -9.0
		for _, ms := range []int{12, 32, 80} {
			h := heard{trim(f) + " Hz", float64(hop) / float64(rate), strength(x, rate, f, rate*ms/1000, hop), float64(ms) / 1000}
			if quantile(h.v, .97) < loud*.003 { // only the edges of something else
				break
			}
			w := try(h)
			if top = max(top, w); w > 3.2 {
				break
			}
		}
		if i > 2 && top < 1 && len(out) > 0 || i > 5 && top < 0 {
			break
		}
	}
	good := func() bool {
		return len(out) > 0 && slices.MaxFunc(out, func(a, b Signal) int { return cmp.Compare(a.Score, b.Score) }).Score > 3.1
	}
	if !good() {
		for _, ms := range []int{10, 30} { // the loudness of everything, for clicks, knocks or hiss
			sum := make([]float64, len(x)+1)
			for i, v := range x {
				sum[i+1] = sum[i] + float64(v)*float64(v)
			}
			w := rate * ms / 1000
			h := heard{name: "loudness", step: float64(hop) / float64(rate), win: float64(ms) / 1000}
			for i := 0; i < len(x); i += hop {
				a, b := max(i-w/2, 0), min(i+w/2, len(x))
				h.v = append(h.v, math.Sqrt((sum[b]-sum[a])/float64(b-a)))
			}
			try(h)
		}
	}
	if !good() {
		h, _ := wander(x, rate)
		try(h)
	}
	if !good() {
		for _, f := range list[:min(len(list), 3)] {
			if v := strength(x, rate, f, rate*32/1000, hop); quantile(v, .9) > 4*quantile(v, .1) && quantile(strength(x, rate, f, rate*6/1000, hop), .1) < loud*.2 {
				continue // it stops too often to be read by its pitch
			}
			for _, wide := range []float64{30, 110} {
				h := swing(x, rate, f, wide)
				try(h)
				try(flip(h))
			}
		}
	}
	if !good() {
		for _, t := range beeps(x, rate) {
			add("two kinds of beeps", t.t, t.w, nil)
		}
	}
	slices.SortFunc(out, func(a, b Signal) int { return cmp.Compare(b.Score, a.Score) })
	if len(out) > 0 { // the rest has to be nearly as good, or it is an echo of the first
		out = slices.DeleteFunc(out, func(s Signal) bool { return s.Score < out[0].Score*.55 })
	}
	return
}

// alike is how much two texts have in common, from 0 to 1.
func alike(a, b string) float64 {
	a, b = strings.ReplaceAll(a, " ", ""), strings.ReplaceAll(b, " ", "")
	if a == "" || b == "" {
		return 0
	}
	d := make([]int, len(b)+1)
	for j := range d {
		d[j] = j
	}
	for i := range len(a) {
		last := d[0]
		d[0] = i + 1
		for j := range len(b) {
			c := last + b2i(a[i] != b[j])
			last = d[j+1]
			d[j+1] = min(c, d[j]+1, last+1)
		}
	}
	return 1 - float64(d[len(b)])/float64(max(len(a), len(b)))
}

type beepReading struct {
	t *telling
	w float64
}

// beeps reads Morse code whose dots and dashes differ in pitch or loudness and not
// in length.
func beeps(x []float32, rate int) (out []beepReading) {
	hop, w := max(rate*5/1000, 1), rate*24/1000
	var env []float64
	sum := make([]float64, len(x)+1)
	for i, v := range x {
		sum[i+1] = sum[i] + float64(v)*float64(v)
	}
	for i := 0; i < len(x); i += hop {
		a, b := max(i-w/2, 0), min(i+w/2, len(x))
		env = append(env, math.Sqrt((sum[b]-sum[a])/float64(max(b-a, 1))))
	}
	hi, lo := quantile(env, .95), quantile(env, .05)
	if hi < 4*lo+1e-5 {
		return
	}
	type beep struct {
		a, b        int
		pitch, loud float64
	}
	var list []beep
	cut := lo + (hi-lo)*.12
	for i := 0; i < len(env); i++ {
		if env[i] < cut {
			continue
		}
		k := i
		for i < len(env) && env[i] >= cut {
			i++
		}
		if i-k < 4 {
			continue
		}
		b := beep{a: k, b: i}
		for _, v := range env[k:i] {
			b.loud = max(b.loud, v)
		}
		from, to := k*hop, min(i*hop, len(x))
		if p := peaks(x[from:to], rate, 1); len(p) > 0 {
			b.pitch = p[0]
		}
		list = append(list, b)
	}
	if len(list) < 6 || len(list) > 4000 {
		return
	}
	var gaps []float64
	for i := 1; i < len(list); i++ {
		gaps = append(gaps, float64(list[i].a-list[i-1].b))
	}
	in := quantile(gaps, .2)
	for _, get := range []func(beep) float64{func(b beep) float64 { return b.pitch }, func(b beep) float64 { return b.loud }} {
		var v []float64
		for _, b := range list {
			if g := get(b); g > 0 {
				v = append(v, g)
			}
		}
		if len(v)*10 < len(list)*9 {
			continue
		}
		s := slices.Clone(v)
		slices.Sort(s)
		gap, mid := 1.0, 0.0
		for i := 1; i < len(s); i++ {
			if i*12 >= len(s) && (len(s)-i)*12 >= len(s) {
				if r := s[i] / s[i-1]; r > gap {
					gap, mid = r, math.Sqrt(s[i]*s[i-1])
				}
			}
		}
		if gap < 1.03 || s[len(s)-1]/mid > 1+(mid/s[0]-1)*6+.5 {
			continue
		}
		low, high := 0.0, 0.0
		for _, x := range s { // both kinds have to be close together
			if x < mid {
				low = max(low, x/s[0])
			} else {
				high = max(high, s[len(s)-1]/x)
			}
		}
		if low*high > math.Pow(gap, 1.2) && gap < 1.2 {
			continue
		}
		for _, up := range []bool{false, true} {
			var runs []piece
			for i, b := range list {
				if i > 0 {
					g := gaps[i-1] / in
					kind := 1
					if g > 1.8 {
						kind = 3
					}
					runs = append(runs, piece{kind: kind, n: g})
				}
				p := piece{on: true, kind: 1, n: 1}
				if get(b) > mid == up {
					p.kind, p.n = 3, 3
				}
				runs = append(runs, p)
			}
			if t := tell(runs); t != nil {
				out = append(out, beepReading{t, t.worth(.8)})
			}
		}
	}
	return
}
