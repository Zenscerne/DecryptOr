package sound

import (
	"bytes"
	"image/png"
	"math"
	"math/rand"
	"os"
	"slices"
	"strings"
	"testing"
)

const rate = 11025

type tape struct {
	x     []float32
	phase float64
	left  float64
}

// tone adds a sound without a jump, so that the timing stays exact.
func (t *tape) tone(hz, ms, loud float64) {
	t.left += ms * rate / 1000
	for ; t.left >= 1; t.left-- {
		t.phase += 2 * math.Pi * hz / rate
		t.x = append(t.x, float32(loud*math.Sin(t.phase)))
	}
}

func (t *tape) noise(loud float64) []float32 {
	r := rand.New(rand.NewSource(1))
	for i := range t.x {
		t.x[i] += float32(r.NormFloat64() * loud)
	}
	return t.x
}

func TestMorse(t *testing.T) {
	codes := map[rune]string{' ': " "}
	for c, l := range morse {
		codes[rune(l)] = c
	}
	for _, c := range []struct{ hz, wpm float64 }{{600, 12}, {900, 25}, {5000, 18}} {
		var tp tape
		u := 1200 / c.wpm
		tp.tone(0, 300, 0)
		for _, l := range "SOS THE KEY IS 42" {
			for _, m := range codes[l] {
				switch m {
				case '.':
					tp.tone(c.hz, u, .5)
				case '-':
					tp.tone(c.hz, 3*u, .5)
				default:
					tp.tone(0, 3*u, 0)
				}
				tp.tone(0, u, 0)
			}
			tp.tone(0, 2*u, 0)
		}
		if s := Morse(tp.noise(.05), rate); s == nil || strings.TrimSpace(s.Text) != "SOS THE KEY IS 42" {
			t.Errorf("%v: %+v", c, s)
		}
	}
}

func TestDTMF(t *testing.T) {
	low, high := []float64{697, 770, 852, 941}, []float64{1209, 1336, 1477, 1633}
	const want = "0118999#*BD"
	var x []float32
	for _, k := range want {
		i := strings.IndexRune("123A456B789C*0#D", k)
		for j := range rate * 7 / 100 {
			p := 2 * math.Pi * float64(j) / rate
			x = append(x, float32(.3*math.Sin(p*low[i/4])+.25*math.Sin(p*high[i%4])))
		}
		x = append(x, make([]float32, rate*6/100)...)
	}
	if s := DTMF(x, rate); s == nil || s.Text != want {
		t.Errorf("%+v", s)
	}
}

func TestModem(t *testing.T) {
	const text = "The lamp is in the attic.\n"
	for _, m := range []modem{{"", 1200, 2200, 1200, 8}, {"", 1270, 1070, 300, 8}, {"", 2225, 2025, 300, 8}, {"", 1500, 1000, 100, 8}} {
		var tp tape
		each := 1000 / m.baud
		tp.tone(m.mark, 100, .5)
		for _, c := range []byte(text) {
			tp.tone(m.space, each, .5)
			for b := range 8 {
				if c>>b&1 == 1 {
					tp.tone(m.mark, each, .5)
				} else {
					tp.tone(m.space, each, .5)
				}
			}
			tp.tone(m.mark, each, .5)
		}
		tp.tone(m.mark, 100, .5)
		if s := Modem(tp.noise(.04), rate); s == nil || s.Text != text {
			t.Errorf("%v: %+v", m, s)
		}
	}
}

func TestSSTV(t *testing.T) {
	var tp tape
	tp.tone(1900, 300, .5)
	tp.tone(1200, 10, .5)
	tp.tone(1900, 300, .5)
	tp.tone(1200, 30, .5)
	ones := 0
	for b := range 8 {
		one := 40>>b&1 == 1
		if b == 7 {
			one = ones%2 == 1
		}
		if one {
			ones++
			tp.tone(1100, 30, .5)
		} else {
			tp.tone(1300, 30, .5)
		}
	}
	tp.tone(1200, 30, .5)
	// Martin 2: a red square on green, from a recorder that runs a little fast.
	const fast = 1.0012
	for y := range 256 {
		tp.tone(1200, 4.862*fast, .5)
		tp.tone(1500, .572*fast, .5)
		for c := range 3 {
			for x := range 64 {
				in := x > 16 && x < 48 && y > 64 && y < 192
				hz := 1500.0
				if c == 0 && !in || c == 2 && in {
					hz = 2300
				}
				tp.tone(hz, 73.216/64*fast, .5)
			}
			tp.tone(1500, .572*fast, .5)
		}
	}
	got := SSTV(tp.noise(.05), rate)
	if len(got) != 1 || got[0].Rows[0][1] != "Martin 2" {
		t.Fatalf("%d", len(got))
	}
	m, err := png.Decode(bytes.NewReader(got[0].Picture))
	if err != nil {
		t.Fatal(err)
	}
	for _, y := range []int{10, 100, 150, 240} {
		for _, x := range []int{20, 150, 200, 300} {
			r, g, _, _ := m.At(x, y).RGBA()
			if in := x > 100 && x < 220 && y > 70 && y < 185; in != (r > g) {
				t.Errorf("%d,%d is %d %d", x, y, r>>8, g>>8)
			}
		}
	}
}

func TestFiles(t *testing.T) {
	var all []*Sound
	for _, f := range []string{"lsb.wav", "lsb.flac"} {
		b, err := os.ReadFile("testdata/" + f)
		if err != nil {
			t.Fatal(err)
		}
		s, err := Open(b)
		if err != nil {
			t.Fatal(f, err)
		}
		all = append(all, s)
		if l := s.LowBits(); len(l) == 0 || l[0].Text != "the samples hide this message" {
			t.Errorf("%s: %+v", f, l)
		}
	}
	if !slices.Equal(all[0].Raw[0], all[1].Raw[0]) {
		t.Error("the FLAC differs from the WAV it was made from")
	}
	b, _ := os.ReadFile("testdata/song.mid")
	m, err := MIDI(b)
	if err != nil || len(m.Notes) != 12 || m.Notes[0].Key != 'S' || m.Notes[1].At != .25 || !slices.Contains(m.Words, [2]string{"Lyrics", "hidden"}) {
		t.Errorf("%v %+v", err, m)
	}
}

func TestQuiet(t *testing.T) {
	r := rand.New(rand.NewSource(2))
	for range 5 {
		x := make([]float32, rate*8)
		v := 0.0
		for i := range x {
			v = v*.98 + r.NormFloat64()*.05
			x[i] = float32(v + .2*math.Sin(float64(i)*.1)*math.Sin(float64(i)*.0007))
		}
		if f := Report([][]float32{x}, rate); len(f) > 0 {
			t.Errorf("found %+v in noise", f[0])
		}
	}
}

// Broken files must give an error and not a crash.
func FuzzOpen(f *testing.F) {
	for _, n := range []string{"lsb.wav", "lsb.flac", "song.mid"} {
		b, _ := os.ReadFile("testdata/" + n)
		f.Add(b[:min(len(b), 6000)])
	}
	f.Fuzz(func(t *testing.T, b []byte) {
		if s, err := Open(b); err == nil {
			s.LowBits()
		}
		MIDI(b)
	})
}
