package stego

import (
	"cmp"
	"math"
	"slices"
	"strings"
)

// readDots reads pictures made of nothing but dots and dashes: Morse code and
// Braille.
func readDots(parts []box) *Symbols {
	round, long, other := 0, 0, 0
	for _, b := range parts {
		w, h := float64(b.w()), float64(b.h())
		full := float64(b.n) / (w * h)
		switch {
		case w < 1.45*h && h < 1.45*w && full > .55 || w <= 3 && h <= 3:
			round++
		case w >= 1.8*h && full > .6:
			long++
		case w < 1.3*h && h < 1.3*w && full > .15 && full < .5: // a ring, for an empty place
			round++
		default:
			other++
		}
	}
	n := len(parts)
	if other*20 > n || n < 3 {
		return nil
	}
	if long*12 >= n && round > 0 || long == n && n > 3 {
		return morsePicture(parts)
	}
	if round*20 >= n*19 && n >= 4 {
		return braillePicture(parts)
	}
	return nil
}

func one(name, text string, fit float64, glyphs []Glyph) *Symbols {
	r := Reading{Name: name, Text: text, Fit: fit, Score: 1}
	r.Sure = r.sure()
	return &Symbols{Glyphs: glyphs, Readings: []Reading{r}, Text: text}
}

func boxes(parts []box) (out []Glyph) {
	for _, b := range parts {
		out = append(out, Glyph{X: b.x0, Y: b.y0, W: b.w(), H: b.h()})
	}
	return
}

func morsePicture(parts []box) *Symbols {
	var hs []float64
	for _, b := range parts {
		hs = append(hs, float64(b.h()))
	}
	tall := median(hs)
	list := slices.Clone(parts)
	slices.SortFunc(list, func(a, b box) int { return cmp.Compare(a.y0+a.y1, b.y0+b.y1) })
	var rows [][]box
	for _, b := range list {
		if k := len(rows); k > 0 && math.Abs(float64(b.y0+b.y1-rows[k-1][0].y0-rows[k-1][0].y1))/2 < tall*.9 {
			rows[k-1] = append(rows[k-1], b)
		} else {
			rows = append(rows, []box{b})
		}
	}
	var gaps []float64
	for _, r := range rows {
		slices.SortFunc(r, func(a, b box) int { return cmp.Compare(a.x0, b.x0) })
		for i := 1; i < len(r); i++ {
			gaps = append(gaps, float64(r[i].x0-r[i-1].x1-1))
		}
	}
	// The gaps come in two or three lengths: in a letter, between letters and
	// between words. The splits are where they jump the most.
	slices.Sort(gaps)
	cutLetter, cutWord := math.Inf(1), math.Inf(1)
	if len(gaps) > 0 {
		small := gaps[len(gaps)/10]
		small = math.Max(small, 1)
		best := 1.45
		for i := 1; i < len(gaps); i++ {
			if r := gaps[i] / math.Max(gaps[i-1], 1); r > best && gaps[i-1] <= 1.8*small {
				best, cutLetter = r, (gaps[i]+gaps[i-1])/2
			}
		}
		best = 1.35
		start := cutLetter
		for i := 1; i < len(gaps); i++ {
			if gaps[i-1] > start {
				if r := gaps[i] / gaps[i-1]; r > best {
					best, cutWord = r, (gaps[i]+gaps[i-1])/2
				}
			}
		}
	}
	var s strings.Builder
	for ri, r := range rows {
		if ri > 0 {
			s.WriteString(" / ")
		}
		for i, b := range r {
			if i > 0 {
				if g := float64(b.x0 - r[i-1].x1 - 1); g > cutWord {
					s.WriteString(" / ")
				} else if g > cutLetter {
					s.WriteByte(' ')
				}
			}
			if float64(b.w()) >= 1.65*float64(b.h()) {
				s.WriteByte('-')
			} else {
				s.WriteByte('.')
			}
		}
	}
	return one("Morse code", s.String(), 1, boxes(parts))
}

var brailleLetters = map[int]string{1: "A", 3: "B", 9: "C", 25: "D", 17: "E", 11: "F", 27: "G", 19: "H", 10: "I", 26: "J", 5: "K", 7: "L", 13: "M", 29: "N", 21: "O", 15: "P", 31: "Q", 23: "R", 14: "S", 30: "T",
	37: "U", 39: "V", 58: "W", 45: "X", 61: "Y", 53: "Z", 2: ",", 6: ";", 18: ":", 50: ".", 38: "?", 22: "!", 4: "'", 36: "-", 0: " ", 63: "=", 52: "\"", 54: "()"}

func braillePicture(parts []box) *Symbols {
	// Empty places are sometimes drawn too: smaller, or as rings.
	on := slices.Clone(parts)
	var full, size []float64
	for _, b := range parts {
		full = append(full, float64(b.n)/float64(b.w()*b.h()))
		size = append(size, float64(b.w()*b.h()))
	}
	lo, hi := slices.Min(size), slices.Max(size)
	if hi > 2.2*lo {
		on = slices.DeleteFunc(on, func(b box) bool { return float64(b.w()*b.h()) < math.Sqrt(hi*lo) })
	} else if slices.Min(full) < .5 && slices.Max(full) > .6 {
		on = slices.DeleteFunc(on, func(b box) bool { return float64(b.n)/float64(b.w()*b.h()) < .52 })
	}
	line := func(of []box, get func(box) float64) []float64 {
		v := make([]float64, len(of))
		for i, b := range of {
			v[i] = get(b)
		}
		slices.Sort(v)
		unit := math.Sqrt(median(size))
		var out []float64
		sum, k := 0.0, 0
		for i, x := range v {
			if i > 0 && x-v[i-1] > unit*.6 {
				out = append(out, sum/float64(k))
				sum, k = 0, 0
			}
			sum += x
			k++
		}
		return append(out, sum/float64(k))
	}
	xs, ys := line(parts, box.cx), line(parts, box.cy)
	if len(xs) < 2 || len(ys) < 2 || len(ys) > 200 {
		return nil
	}
	step := math.Inf(1)
	for _, v := range [][]float64{xs, ys} {
		for i := 1; i < len(v); i++ {
			step = math.Min(step, v[i]-v[i-1])
		}
	}
	// The distance from one cell to the next, and where the first one starts.
	fit := func(v []float64, inside int, from, to float64) (first, pitch, off float64) {
		off = math.Inf(1)
		span := v[len(v)-1] - v[0]
		for p := from * step; p <= to*step; p += step * .02 {
			for back := range inside {
				start, sum := v[0]-float64(back)*step, 0.0
				for _, x := range v {
					r := math.Mod(x-start+step*.3, p) - step*.3
					best := math.Inf(1)
					for k := range inside {
						best = math.Min(best, math.Abs(r-float64(k)*step))
					}
					sum += best * best
				}
				if sum = math.Sqrt(sum/float64(len(v)))/step + .015*float64(back); sum < off-.004 {
					first, pitch, off = start, p, sum
				}
			}
			if p > span+float64(inside)*step {
				break
			}
		}
		return
	}
	fx, px, ox := fit(xs, 2, 2.15, 4.5)
	fy, py, oy := fit(ys, 3, 3.2, 9)
	if ox > .2 || oy > .2 {
		return nil
	}
	cells := map[[2]int]int{}
	cols, rows := 0, 0
	for _, b := range on {
		x, y := b.cx()-fx, b.cy()-fy
		c, r := int((x+step*.4)/px), int((y+step*.4)/py)
		dx, dy := int(math.Round((x-float64(c)*px)/step)), int(math.Round((y-float64(r)*py)/step))
		if dx < 0 || dx > 1 || dy < 0 || dy > 2 {
			continue
		}
		cells[[2]int{r, c}] |= 1 << (dx*3 + dy)
		cols, rows = max(cols, c), max(rows, r)
	}
	var s strings.Builder
	digits, capital, bad := false, false, 0
	for r := 0; r <= rows; r++ {
		if r > 0 {
			s.WriteByte('\n')
		}
		line := ""
		for c := 0; c <= cols; c++ {
			k := cells[[2]int{r, c}]
			switch k {
			case 60:
				digits = true
				continue
			case 32:
				capital = true
				continue
			}
			l, ok := brailleLetters[k]
			if !ok {
				bad++
				l = "?"
			}
			if digits && l >= "A" && l <= "J" && len(l) == 1 {
				l = string("1234567890"[l[0]-'A'])
			} else if k != 2 && k != 50 {
				digits = false
				if !capital && len(l) == 1 {
					l = strings.ToLower(l)
				}
			}
			capital = false
			line += l
		}
		s.WriteString(strings.TrimRight(line, " "))
	}
	text := s.String()
	if bad*4 > len(cells) || strings.TrimSpace(text) == "" {
		return nil
	}
	if text == strings.ToLower(text) {
		text = strings.ToUpper(text)
	}
	return one("Braille", text, 1-float64(bad)/float64(max(len(cells), 1)), boxes(parts))
}
