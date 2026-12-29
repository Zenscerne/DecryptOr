package stego

import (
	"bytes"
	"encoding/binary"
	"hash/crc32"
	"image"
	"image/png"
	"math/rand"
	"os"
	"strings"
	"testing"
)

func file(t *testing.T, name string) []byte {
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// The files were made with OutGuess 0.4 itself.
func TestOutGuess(t *testing.T) {
	for _, c := range []struct {
		file, key string
		ecc       bool
		want      string
	}{
		{"outguess-default.jpg", DefaultKey, false, "The next clue is under the old bridge."},
		{"outguess-key.jpg", "blue moon", false, "second message, longer than the first one: 1,2,3"},
		{"outguess-ecc.jpg", "ecc", true, "short but corrected"},
	} {
		j, err := ReadJPEG(file(t, c.file))
		if err != nil {
			t.Fatal(err)
		}
		got, err := OutGuess(j, c.key, c.ecc)
		if err != nil || !strings.HasPrefix(string(got), c.want) || strings.HasPrefix(c.want, "second") && !strings.HasSuffix(string(got), ",98,99") {
			t.Errorf("%s: %q %v", c.file, got, err)
		}
	}
}

// The files were made with gifshuffle 2.0 itself.
func TestGIFShuffle(t *testing.T) {
	for _, c := range []struct{ file, key, want string }{
		{"shuffle-plain.gif", "", "Look behind the third door"}, {"shuffle-comp.gif", "", "compressed words are here for you"},
		{"shuffle-key.gif", "hello world", "Meet me at 6"}, {"shuffle-v1.gif", "k", "old version"},
	} {
		list, err := GIFShuffle(file(t, c.file), c.key)
		if err != nil {
			t.Fatal(err)
		}
		ok := false
		for _, s := range list {
			ok = ok || string(s.Data) == c.want
		}
		if !ok {
			t.Errorf("%s: %+v", c.file, list)
		}
	}
}

func noise(w, h int, seed int64) *Picture {
	r := rand.New(rand.NewSource(seed))
	p := &Picture{Format: "PNG", W: w, H: h, Pix: make([]byte, 4*w*h)}
	r.Read(p.Pix)
	for i := 3; i < len(p.Pix); i += 4 {
		p.Pix[i] = 255
	}
	return p
}

func TestLowBits(t *testing.T) {
	text := "The treasure is buried under the tallest tree."
	for _, c := range []struct {
		o    Bits
		data string
	}{
		{Bits{Channels: "rgb", Planes: []int{0}}, text + "\x00"}, {Bits{Channels: "rgb", Planes: []int{0}, LowFirst: true}, text}, {Bits{Channels: "bgr", Planes: []int{0}}, text},
		{Bits{Channels: "g", Planes: []int{0}, Down: true}, text}, {Bits{Channels: "b", Planes: []int{1}}, text}, {Bits{Channels: "rgb", Planes: []int{1, 0}}, text},
		{Bits{Channels: "r", Planes: []int{0}}, "\x00\x00\x00\x05hello"}, {Bits{Channels: "rgb", Planes: []int{0}}, "\x00\x30hidden after a length that is given in two bytes"},
	} {
		p := noise(200, 150, 3)
		p.Embed(c.o, []byte(c.data))
		got := p.SearchLSB()
		want := strings.Trim(c.data, "\x00\x050")
		if len(got) == 0 || !strings.HasPrefix(got[0].Text, want) {
			t.Errorf("%s: %+v", c.o, got)
		}
	}
	p := noise(300, 200, 4)
	var small bytes.Buffer
	png.Encode(&small, image.NewGray(image.Rect(0, 0, 40, 40)))
	p.Embed(Bits{Channels: "rgb", Planes: []int{0}}, small.Bytes())
	if got := p.SearchLSB(); len(got) == 0 || !bytes.Equal(got[0].Data, small.Bytes()) {
		t.Errorf("a PNG in the low bits: %+v", got)
	}
	for seed := range int64(6) {
		if got := noise(700, 500, 10+seed).SearchLSB(); len(got) > 0 {
			t.Errorf("found something in noise: %+v", got[0])
		}
	}
}

func TestChangedPNG(t *testing.T) {
	m := image.NewNRGBA(image.Rect(0, 0, 60, 90))
	for i := range m.Pix {
		m.Pix[i] = byte(i * 7)
	}
	var b bytes.Buffer
	png.Encode(&b, m)
	cut := bytes.Clone(b.Bytes())
	cut[23] = 40 // a smaller height, with the old checksum
	p, err := Open(cut)
	if err != nil || p.H != 90 || len(p.Notes) == 0 {
		t.Fatalf("%v %+v", err, p)
	}
	binary.BigEndian.PutUint32(cut[29:], crc32.ChecksumIEEE(cut[12:29])) // and with a new one
	if p, err = Open(cut); err != nil || p.H != 90 || len(p.Notes) == 0 {
		t.Fatalf("%v %+v", err, p)
	}
}
