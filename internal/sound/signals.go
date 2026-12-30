package sound

import (
	"fmt"
	"math"
	"math/cmplx"
	"slices"
	"strings"

	"decryptor/internal/lang"
)

// ---- packets, and the bursts in front of a warning ----

// bitsOf cuts two tones into bits, following the speed as it goes.
func bitsOf(x []float32, rate int, mark, space, baud float64) (bits []byte, at []int) {
	each := float64(rate) / baud
	if each < 4 {
		return
	}
	hop := max(int(each/12), 1)
	d, loud := lean(x, rate, mark, space, max(int(each*.9), 4), hop)
	step := each / float64(hop)
	t, last := step/2, false
	for i := 1; i < len(d); i++ {
		now := d[i] > 0
		if now != last { // a change should come half a bit before the next look
			off := t - float64(i) - step/2
			t -= off * .3
			last = now
		}
		if float64(i) >= t {
			b := byte(0)
			if now {
				b = 1
			}
			if loud[i] < .2 {
				b = 2
			}
			bits, at = append(bits, b), append(at, i*hop)
			t += step
		}
	}
	return
}

// packets reads packet radio, and the header of an emergency broadcast. Both can be
// checked, so there is no guessing.
func packets(x []float32, rate int) (out []Signal) {
	seen := map[string]bool{}
	for _, m := range [][3]float64{{1200, 2200, 1200}, {1600, 1800, 300}, {2110, 2310, 300}, {1300, 2100, 1200}} {
		if m[1]*2.2 > float64(rate) {
			continue
		}
		bits, at := bitsOf(x, rate, m[0], m[1], m[2])
		// A change is a 0, and no change is a 1. Packets are between two flags.
		reg, n, cur, ones := 0, 0, []byte(nil), 0
		for i := 1; i < len(bits); i++ {
			b := b2i(bits[i] == bits[i-1] && bits[i] < 2)
			if b == 1 {
				ones++
			}
			switch {
			case b == 0 && ones == 6: // a flag
				if len(cur) > 16 {
					if s := frame(cur); s != nil && !seen[s.Text] {
						seen[s.Text] = true
						s.Rows = append(s.Rows, [2]string{"Speed", trim(m[2]) + " bits a second"}, [2]string{"Heard At", clock(float64(at[i]) / float64(rate))})
						out = append(out, *s)
					}
				}
				cur, reg, n = nil, 0, 0
			case ones > 6:
				cur, reg, n = nil, 0, 0
			case b == 0 && ones == 5: // put in so that data never looks like a flag
			default:
				reg |= b << n
				if n++; n == 8 {
					cur, reg, n = append(cur, byte(reg)), 0, 0
				}
			}
			if b == 0 {
				ones = 0
			}
			if len(cur) > 4000 {
				cur = nil
			}
		}
	}
	if rate > 4800 {
		bits, _ := bitsOf(x, rate, 2083.3, 1562.5, 520.83)
		for i := 0; i+32*8 < len(bits); i++ {
			ok := true
			for k, b := range bits[i : i+32] {
				if b != byte(0xab>>(k%8)&1) {
					ok = false
					break
				}
			}
			if !ok {
				continue
			}
			for i+8 < len(bits) && byteAt(bits[i:]) == 0xab {
				i += 8
			}
			var s []byte
			for ; i+8 <= len(bits) && len(s) < 270; i += 8 {
				c := byteAt(bits[i:])
				if c < 32 || c > 126 {
					break
				}
				s = append(s, c)
			}
			if t := string(s); (strings.HasPrefix(t, "ZCZC") || strings.HasPrefix(t, "NNNN")) && !seen[t] {
				seen[t] = true
				out = append(out, Signal{Kind: "An emergency alert header (SAME)", Text: t, Score: 3, Rows: [][2]string{{"Used For", "Warnings on American radio and television"}}})
			}
		}
	}
	return
}

func byteAt(bits []byte) (c byte) {
	for k := range 8 {
		c |= bits[k] & 1 << k
	}
	return
}

func frame(b []byte) *Signal {
	c := uint16(0xffff)
	for _, v := range b[:len(b)-2] {
		c ^= uint16(v)
		for range 8 {
			if c&1 != 0 {
				c = c>>1 ^ 0x8408
			} else {
				c >>= 1
			}
		}
	}
	if c = ^c; byte(c) != b[len(b)-2] || byte(c>>8) != b[len(b)-1] {
		return nil
	}
	var calls []string
	i := 0
	for ; i+7 <= len(b)-2 && i < 70; i += 7 {
		n := ""
		for _, v := range b[i : i+6] {
			n += string(rune(v >> 1))
		}
		n = strings.TrimSpace(n)
		if id := b[i+6] >> 1 & 15; id > 0 {
			n += fmt.Sprint("-", id)
		}
		calls = append(calls, n)
		if b[i+6]&1 != 0 {
			i += 7
			break
		}
	}
	if len(calls) < 2 || i+2 > len(b)-2 {
		return nil
	}
	s := &Signal{Kind: "Packet radio (AX.25)", Score: 4, Rows: [][2]string{{"From", calls[1]}, {"To", calls[0]}}}
	if len(calls) > 2 {
		s.Rows = append(s.Rows, [2]string{"Passed On By", strings.Join(calls[2:], ", ")})
	}
	body := b[i+2 : len(b)-2]
	for _, v := range body {
		if v >= 32 && v < 127 || v == '\n' || v == '\r' || v == '\t' {
			s.Text += string(rune(v))
		} else {
			s.Text += "·"
		}
	}
	s.Text = strings.TrimSpace(s.Text)
	return s
}

// ---- beeps one after another, each with its own meaning ----

type note struct{ hz, from, long float64 }

// beepsOf are the steady tones in a sound where only one is heard at a time. nil
// means that it is something else, such as music or speech.
func beepsOf(x []float32, rate int) (out []note) {
	n := 256
	for float64(n)*1.5 < float64(rate)*.045 {
		n *= 2
	}
	if len(x) < 2*n {
		return
	}
	hop := max(rate/100, 1)
	size := 4 * n // more dots between the pitches
	buf := make([]complex128, size)
	p := make([]float64, size/2)
	type look struct{ hz, loud, share float64 }
	var list []look
	top := 0.0
	for at := 0; at+n/2 <= len(x); at += hop {
		for i := range buf {
			buf[i] = 0
		}
		for i := range n {
			if k := at - n/2 + i; k >= 0 && k < len(x) {
				buf[i] = complex(float64(x[k])*(.5-.5*math.Cos(2*math.Pi*float64(i)/float64(n))), 0)
			}
		}
		fft(buf)
		all, best := 0.0, 2
		for i := range p {
			p[i] = real(buf[i])*real(buf[i]) + imag(buf[i])*imag(buf[i])
			if i > 1 {
				all += p[i]
				if p[i] > p[best] {
					best = i
				}
			}
		}
		around := func(k int) (s float64) {
			for i := max(0, k-9); i <= min(len(p)-1, k+9); i++ {
				s += p[i]
			}
			return
		}
		// The lowest of a row of overtones is the one that is heard.
		for _, q := range []int{3, 2} {
			if k := best / q; k > 16 && around(k) > .12*around(best) {
				best = k
				for i := k - 5; i <= k+5; i++ {
					if p[i] > p[best] {
						best = i
					}
				}
				break
			}
		}
		l := look{loud: math.Sqrt(all)}
		if best > 0 && best < len(p)-1 && all > 0 {
			a, b, c := math.Log(p[best-1]+1e-30), math.Log(p[best]+1e-30), math.Log(p[best+1]+1e-30)
			d := 0.0
			if q := a - 2*b + c; q < 0 {
				d = math.Max(-.5, math.Min(.5, .5*(a-c)/q))
			}
			l.hz = (float64(best) + d) * float64(rate) / float64(size)
			for k := 1; k < 7 && best*k < len(p); k++ {
				l.share += around(best*k) / all
			}
		}
		list = append(list, l)
		top = max(top, l.loud)
	}
	steady, sounding := 0, 0
	for i := 0; i < len(list); {
		l := list[i]
		if l.loud < top*.12 || l.loud < top*.35 && l.share < .6 { // silence, or hiss
			i++
			continue
		}
		k := i + 1
		sum, w := l.hz*l.loud, l.loud
		for k < len(list) && list[k].loud >= top*.12 && math.Abs(list[k].hz*w/sum-1) < .014+4/l.hz && list[k].share > .55 {
			sum += list[k].hz * list[k].loud
			w += list[k].loud
			k++
		}
		sounding += k - i
		if k-i >= 4 && l.share > .4 {
			steady += k - i
			hz := sum / w
			if m := len(out); m > 0 && math.Abs(out[m-1].hz/hz-1) < .01 && float64(i)/100-out[m-1].from-out[m-1].long < .015 {
				out[m-1].long = float64(k)/100 - out[m-1].from
			} else {
				out = append(out, note{hz, float64(i) / 100, float64(k-i) / 100})
			}
		}
		i = k
	}
	if len(out) < 4 || len(out) > 600 || steady*10 < sounding*6 {
		return nil
	}
	return
}

var pagers = []struct {
	name string
	f    [10]float64
	back float64 // stands for the same again
}{
	{"CCIR", [10]float64{1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860}, 2110},
	{"ZVEI 1", [10]float64{2400, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000, 2200}, 2600},
	{"ZVEI 2", [10]float64{2200, 970, 1060, 1160, 1270, 1400, 1530, 1670, 1830, 2000}, 2400},
	{"EEA", [10]float64{1981, 1124, 1197, 1275, 1358, 1446, 1540, 1640, 1747, 1860}, 2110},
	{"EIA", [10]float64{600, 741, 882, 1023, 1164, 1305, 1446, 1587, 1728, 1869}, 459},
}

var noteNames = [12]string{"C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"}

// english is how much letters look like English, in powers of ten for each.
func english(s string) float64 {
	lang.Load()
	var l []uint8
	for _, c := range strings.ToUpper(s) {
		if c >= 'A' && c <= 'Z' {
			l = append(l, uint8(c-'A'))
		}
	}
	if len(l) == 0 {
		return -9
	}
	return lang.Segment(l) / float64(len(l))
}

// name says what a row of beeps could stand for.
func name(list []note) *Signal {
	if len(list) < 4 {
		return nil
	}
	hz := make([]float64, len(list))
	var names, numbers []string
	letters := ""
	off := 0.0
	for i, n := range list {
		hz[i] = n.hz
		k := 69 + 12*math.Log2(n.hz/440)
		r := int(math.Round(k))
		off += math.Abs(k-float64(r)) / float64(len(list))
		names = append(names, noteNames[((r%12)+12)%12]+fmt.Sprint(r/12-1))
		numbers = append(numbers, trim(n.hz))
		if s := noteNames[((r%12)+12)%12]; len(s) == 1 {
			letters += s
		} else {
			letters += "?"
		}
	}
	rows := func(s *Signal) *Signal {
		s.Rows = append(s.Rows, [2]string{"Tones", strings.Join(numbers[:min(len(numbers), 40)], ", ") + " Hz"})
		if off < .12 {
			s.Rows = append(s.Rows, [2]string{"Notes", strings.Join(names[:min(len(names), 60)], " ")})
		}
		return s
	}
	kinds := slices.Clone(hz)
	slices.Sort(kinds)
	kinds = slices.CompactFunc(kinds, func(a, b float64) bool { return math.Abs(math.Log(b/a)) < .012 })
	if len(kinds) < 3 {
		return nil // two kinds are noughts and ones, or Morse code
	}
	// Pagers and radios call each other with five tones.
	if len(list) >= 5 && len(list) < 9 {
		for _, p := range pagers {
			t := ""
			for _, f := range hz {
				k := slices.IndexFunc(p.f[:], func(g float64) bool { return math.Abs(f/g-1) < .012 })
				if k < 0 && math.Abs(f/p.back-1) < .012 && t != "" {
					k = int(t[len(t)-1] - '0')
				}
				if k < 0 {
					break
				}
				t += string(rune('0' + k))
			}
			if len(t) == len(list) && list[0].long < .2 {
				return rows(&Signal{Kind: "Radio call tones (" + p.name + ")", Text: t, Score: 3})
			}
		}
	}
	// The number of the tone can be the number of a letter.
	for _, by := range []float64{1, 10, 100, 5, 2} {
		t := ""
		bad := 0.0
		for _, f := range hz {
			k := math.Round(f / by)
			bad = max(bad, math.Abs(f/by-k)*by)
			if k < 32 || k > 126 {
				break
			}
			t += string(rune(k))
		}
		if len(t) == len(hz) && bad < math.Max(1.2, by*.3) {
			plain := 0
			for _, c := range t {
				plain += b2i(c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == ' ')
			}
			if plain*10 >= len(t)*9 && (len(t) < 6 || english(t) > -1.5) || plain*10 >= len(t)*6 && len(t) > 7 && english(t) > -1.1 {
				how := "The number of Hz is the number of a character (ASCII)"
				if by != 1 {
					how = fmt.Sprintf("The number of Hz divided by %g is the number of a character (ASCII)", by)
				}
				return rows(&Signal{Kind: "Tones that spell letters", Text: t, Score: 3, Rows: [][2]string{{"How", how}}})
			}
		}
	}
	// Evenly spaced tones, either in Hz or like the keys of a piano.
	if len(list) >= 6 && len(kinds) >= 4 {
		var best *Signal
		top := -1.25
		for _, music := range []bool{false, true} {
			v := make([]float64, len(hz))
			for i, f := range hz {
				if v[i] = f; music {
					v[i] = 12 * math.Log2(f)
				}
			}
			s := slices.Clone(v)
			slices.Sort(s)
			lo, wide := s[0], s[len(s)-1]-s[0]
			for k := len(kinds) - 1; k < 26; k++ { // how many steps there are from the lowest to the highest
				step := wide / float64(k)
				if music && math.Abs(step-math.Round(step)) > .06 {
					continue
				}
				t := make([]byte, len(v))
				bad := 0.0
				for i, q := range v {
					n := (q - lo) / step
					bad += math.Abs(n-math.Round(n)) / float64(len(v))
					t[i] = byte(math.Round(n))
				}
				if bad > .12 {
					continue
				}
				for first := 0; first+k < 26; first++ {
					for _, down := range []bool{false, true} {
						var b strings.Builder
						for _, n := range t {
							if down {
								b.WriteByte('A' + byte(first+k) - n)
							} else {
								b.WriteByte('A' + byte(first) + n)
							}
						}
						if e := english(b.String()) + math.Min(0, float64(len(v)-14)*.03); e > top {
							top = e
							how := fmt.Sprintf("One letter for every %.4g Hz", step)
							if music {
								how = "One letter for every half step on a piano"
							}
							if down {
								how += ", downwards"
							}
							best = &Signal{Kind: "Tones that spell letters", Text: b.String(), Score: 2.5, Rows: [][2]string{{"How", how}, {"A Is", fmt.Sprintf("%.0f Hz", tuned(lo, step, first, k, down, music))}}}
						}
					}
				}
			}
		}
		if best != nil {
			return rows(best)
		}
	}
	if off < .12 && !strings.Contains(letters, "?") && len(letters) < 80 {
		s := &Signal{Kind: "A tune with one note at a time", Text: letters, Score: 1}
		if s.Plain = english(letters) < -1.15; !s.Plain {
			s.Score = 2.2
		}
		return rows(s)
	}
	if len(list) > 60 {
		return nil // a tune
	}
	s := rows(&Signal{Kind: "Beeps, one at a time", Score: .3, Plain: true})
	s.Rows = append([][2]string{{"How Many", fmt.Sprint(len(list))}}, s.Rows...)
	return s
}

func tuned(lo, step float64, first, k int, down, music bool) float64 {
	v := lo - step*float64(first)
	if down {
		v = lo + step*float64(first+k)
	}
	if music {
		return math.Exp2(v / 12)
	}
	return v
}

// ---- PSK31 ----

var varicode = func() map[string]byte {
	m := map[string]byte{}
	list := strings.Fields("11101 11111 111111111 101011111 111110101 111011011 1011010101 1010111011 101111111 11111011 11110111 101101111 111011111 1110101 110101 1010111 110101111 10110111 10111101 11101101 11111111 101110111 101011011 101101011 110101101 110101011 110110111 11110101 110111101 111101101 1010101 111010111 1010101111 1010111101 1111101 11101011 10101101 10110101 1110111 11011011 11111101 101010101 1111111 111111101 101111101 11010111 10111011 11011101 10101011 11010101 111011101 10101111 1101111 1101101 101010111 110110101 101011101 101110101 101111011 1010101101 111110111 111101111 111111011 1010111111 101101101 1011011111 1011 1011111 101111 101101 11 111101 1011011 101011 1101 111101011 10111111 11011 111011 1111 111 111111 110111111 10101 10111 101 110111 1111011 1101011 11011111 1011101 111010101 1010110111 110111011 1010110101 1011010111")
	m[list[0]], m[list[1]] = '\n', '\r'
	m["1"] = ' '
	for i, c := range list[2:] { // from ! to ~
		if k := 33 + i; k < 127 {
			m[c] = byte(k)
		}
	}
	return m
}()

// psk31 reads the quiet warble that amateurs type to each other with.
func psk31(x []float32, rate int) *Signal {
	const baud = 31.25
	each := float64(rate) / baud
	if float64(len(x)) < 40*each {
		return nil
	}
	var best *Signal
	hop := int(each / 16)
	for _, f0 := range tones(x, rate, 6) {
		// The warble has its two strongest pitches beside the middle.
		for _, f := range []float64{f0, f0 - baud/2, f0 + baud/2} {
			if f < 200 || f > float64(rate)/2.2 {
				continue
			}
			var z []complex128
			around(x, rate, f, int(each), hop, func(_ int, s complex128) { z = append(z, s) })
			// It is quiet when the phase turns over, which gives the beat.
			top, start := 0.0, 0
			for s := range 16 {
				p := 0.0
				for k := s; k < len(z); k += 16 {
					p += cmplx.Abs(z[k])
				}
				if p > top {
					top, start = p, s
				}
			}
			var bits strings.Builder
			var last, drift complex128
			sure, n := 0.0, 0.0
			for k := start; k < len(z); k += 16 {
				d := z[k] * cmplx.Conj(last)
				last = z[k]
				q := d * d // both phases point the same way when squared
				if a := cmplx.Abs(q); a > 0 {
					drift = drift*.93 + q/complex(math.Sqrt(a), 0)
				}
				turn := cmplx.Rect(1, -cmplx.Phase(drift)/2)
				r := real(d * turn)
				if math.Abs(cmplx.Phase(drift)) > 2.9 {
					r = real(d)
				}
				if a := cmplx.Abs(d); a > 0 {
					sure += math.Abs(r) / a
					n++
				}
				if r > 0 {
					bits.WriteByte('1')
				} else {
					bits.WriteByte('0')
				}
			}
			text, good, bad := "", 0, 0
			for _, c := range strings.Split(bits.String(), "00") {
				if c = strings.Trim(c, "0"); c == "" {
					continue
				}
				if b, ok := varicode[c]; ok {
					good++
					if b >= 32 || b == '\n' {
						text += string(rune(b))
					}
				} else {
					bad++
				}
			}
			text = strings.TrimSpace(text)
			if good < 8 || bad*4 > good || sure/n < .8 || english(text) < -1.35 || strings.Count(text, " ")*3 > len(text) {
				continue
			}
			if s := 1 + float64(good)/float64(good+3*bad) + sure/n; best == nil || s > best.Score {
				best = &Signal{Kind: "PSK31", Text: text, Score: s, Rows: [][2]string{{"Heard At", trim(f) + " Hz"}}}
			}
		}
	}
	return best
}
