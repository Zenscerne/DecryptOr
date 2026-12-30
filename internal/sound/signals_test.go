package sound

import (
	"math"
	"math/rand"
	"strings"
	"testing"
)

// under puts a sound below hiss, by so many decibels.
func (t *tape) under(db float64) []float32 {
	p := 0.0
	for _, v := range t.x {
		p += float64(v) * float64(v) / float64(len(t.x))
	}
	return t.noise(math.Sqrt(p * math.Pow(10, db/10)))
}

// first is the first message of a sound, the way the page shows it.
func first(x []float32) string {
	if f := Report([][]float32{x}, rate); len(f) > 0 {
		return f[0].Text
	}
	return ""
}

// keyed is Morse by a hand: the speed wanders, and no two dots are the same.
func keyed(text string, unit, hz, uneven, wander float64) *tape {
	codes := map[rune]string{}
	for c, l := range morse {
		codes[rune(l)] = c
	}
	r := rand.New(rand.NewSource(3))
	t := &tape{}
	hold := func(hz, n float64) {
		slow := 1 + wander*math.Sin(float64(len(t.x))/rate*.4)
		t.tone(hz, unit*n*slow*(1+uneven*r.NormFloat64()), .5)
	}
	t.tone(0, 400, 0)
	for _, w := range strings.Fields(text) {
		for _, l := range w {
			for _, m := range codes[l] {
				hold(hz, map[rune]float64{'.': 1, '-': 3}[m])
				hold(0, 1)
			}
			hold(0, 2)
		}
		hold(0, 4)
	}
	return t
}

func TestFaintMorse(t *testing.T) {
	const want = "THE OLD LAMP HIDES A KEY"
	for name, x := range map[string][]float32{
		"uneven":       keyed(want, 70, 700, .12, 0).under(-10),
		"wandering":    keyed(want, 60, 650, .05, .25).under(-10),
		"below hiss":   keyed(want, 80, 800, 0, 0).under(8),
		"fast and low": keyed(want, 34, 300, .03, 0).under(-6),
	} {
		if s := first(x); s != want {
			t.Errorf("%s: %q", name, s)
		}
	}
}

func TestFaintKeys(t *testing.T) {
	const want = "0791554382#19*"
	low, high := []float64{697, 770, 852, 941}, []float64{1209, 1336, 1477, 1633}
	for _, c := range []struct{ speed, db float64 }{{1, 0}, {1, 4}, {.975, -10}} {
		tp := tape{x: make([]float32, rate/3)}
		for _, k := range want {
			i := strings.IndexRune("123A456B789C*0#D", k)
			for j := range rate / 11 {
				p := 2 * math.Pi * c.speed * float64(j) / rate
				tp.x = append(tp.x, float32(.3*math.Sin(p*low[i/4])+.3*math.Sin(p*high[i%4])))
			}
			tp.x = append(tp.x, make([]float32, rate/14)...)
		}
		if s := first(tp.under(c.db)); s != want {
			t.Errorf("%v: %q", c, s)
		}
	}
}

func TestBeeps(t *testing.T) {
	notes := map[rune]float64{'A': 440, 'B': 493.88, 'C': 261.63, 'D': 293.66, 'E': 329.63, 'F': 349.23, 'G': 392}
	for _, c := range []struct {
		want string
		hz   func(rune) float64
	}{
		{"MEETATDAWN", func(c rune) float64 { return float64(c) * 10 }},
		{"THELANTERNISUNDERTHEBRIDGE", func(c rune) float64 { return 400 + 50*float64(c-'A') }},
		{"THELANTERNISUNDERTHEBRIDGE", func(c rune) float64 { return 220 * math.Pow(2, float64(c-'A')/12) }},
		{"DEADBEEFCAGE", func(c rune) float64 { return notes[c] }},
	} {
		var tp tape
		for _, l := range c.want {
			tp.tone(c.hz(l), 230, .5)
			tp.tone(0, 40, 0)
		}
		if s := first(tp.noise(.02)); s != c.want {
			t.Errorf("%q: %q", c.want, s)
		}
	}
}

func TestPackets(t *testing.T) {
	const want = ">the package is in locker 12"
	call := func(s string, last byte) (b []byte) {
		for _, c := range []byte((s + "      ")[:6]) {
			b = append(b, c<<1)
		}
		return append(b, 0x60|last)
	}
	b := append(append(append(call("APRS", 0), call("N0CALL", 1)...), 3, 0xf0), want...)
	c := uint16(0xffff)
	for _, v := range b {
		c ^= uint16(v)
		for range 8 {
			if c&1 != 0 {
				c = c>>1 ^ 0x8408
			} else {
				c >>= 1
			}
		}
	}
	b = append(b, byte(^c), byte(^c>>8))
	var tp tape
	mark, ones := true, 0
	send := func(one bool) {
		mark = mark == one
		tp.tone(map[bool]float64{true: 1200, false: 2200}[mark], 1000./1200, .5)
	}
	flag := func() {
		for i := range 8 {
			send(i > 0 && i < 7)
		}
	}
	for range 30 {
		flag()
	}
	for _, v := range b {
		for i := range 8 {
			one := v>>i&1 == 1
			send(one)
			if ones++; !one {
				ones = 0
			}
			if ones == 5 {
				send(false)
				ones = 0
			}
		}
	}
	flag()
	flag()
	if s := first(tp.noise(.1)); s != want {
		t.Errorf("%q", s)
	}
}

func TestPSK31(t *testing.T) {
	const want = "The safe is behind the painting in the hall"
	codes := map[rune]string{}
	for c, l := range varicode {
		codes[rune(l)] = c
	}
	bits := strings.Repeat("0", 40)
	for _, c := range want {
		bits += codes[c] + "00"
	}
	bits += strings.Repeat("1", 20)
	var tp tape
	each, was := rate/31.25, 1.0
	for i, b := range bits {
		is := was
		if b == '0' {
			is = -was
		}
		for j := int(float64(i) * each); j < int(float64(i+1)*each); j++ {
			k := (float64(j)/each - float64(i)) * math.Pi / 2
			tp.x = append(tp.x, float32((was*math.Cos(k)*math.Cos(k)+is*math.Sin(k)*math.Sin(k))*math.Sin(2*math.Pi*1000*float64(j)/rate)))
		}
		was = is
	}
	if s := first(tp.under(0)); s != want {
		t.Errorf("%q", s)
	}
}

// A picture whose start was cut off, received 120 Hz too high, in hiss.
func TestCutSSTV(t *testing.T) {
	var tp tape
	for y := range 150 {
		tp.tone(1320, 4.862, .5)
		tp.tone(1620, .572, .5)
		for range 3 {
			for x := range 64 {
				hz := 1620.0
				if (x/8+y/16)%2 == 0 {
					hz = 2420
				}
				tp.tone(hz, 146.432/64, .5)
			}
			tp.tone(1620, .572, .5)
		}
	}
	got := SSTV(tp.under(-8), rate)
	if len(got) != 1 || !strings.HasPrefix(got[0].Rows[0][1], "Martin 1") {
		for _, g := range got {
			t.Log(g.Rows)
		}
		t.Fatalf("%d pictures", len(got))
	}
}
