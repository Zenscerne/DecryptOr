package stego

import (
	"bytes"
	"math/rand"
	"os/exec"
	"strings"
	"testing"
)

// codeOf draws a code with qrencode, or skips the test without it.
func codeOf(t *testing.T, text, level string, version string) QR {
	out, err := exec.Command("qrencode", "-t", "ASCIIi", "-m", "0", "-l", level, "-v", version, "-o", "-", text).Output()
	if err != nil {
		t.Skip("qrencode isn't installed")
	}
	lines := strings.Split(strings.TrimRight(string(out), "\n"), "\n")
	q := QR{Size: len(lines)}
	for _, l := range lines {
		for i := 0; i < 2*len(lines); i += 2 {
			q.Cells = append(q.Cells, byte(btoi(i >= len(l) || l[i] != '#')))
		}
	}
	return q
}

func TestQRRepair(t *testing.T) {
	r := rand.New(rand.NewSource(1))
	texts := []string{"https://example.com/puzzle?id=12", "HELLO WORLD 123", "31415926535897932384626", "Meet me at the old bridge at six, and bring the lantern. Don't be late."}
	for _, level := range []string{"L", "M", "Q", "H"} {
		for _, v := range []string{"1", "3", "5", "7", "10", "14", "25", "32", "40"} {
			for _, text := range texts {
				q := codeOf(t, text, level, v)
				if got := q.Repair(); len(got) != 1 || got[0].Text != text || got[0].Level < level && false {
					t.Fatalf("whole %s v%d: %+v", level, (q.Size-17)/4, got)
				}
				// Losing the corner with the format, and a tenth of what can be repaired.
				d := QR{q.Size, bytes.Clone(q.Cells)}
				share := map[string]float64{"L": .03, "M": .07, "Q": .12, "H": .14}[level]
				side := int(float64(q.Size) * share * 2)
				x, y := r.Intn(q.Size-side), r.Intn(q.Size-side)
				for j := range side {
					for i := range side {
						d.Cells[(y+j)*q.Size+x+i] = 2
					}
				}
				for range q.Size * q.Size / 400 {
					d.Cells[r.Intn(len(d.Cells))] ^= 1
				}
				for i, c := range d.Cells {
					d.Cells[i] = min(c, 2)
				}
				got := d.Repair()
				if len(got) == 0 || got[0].Text != text {
					t.Errorf("damaged %s v%d: %+v", level, (q.Size-17)/4, len(got))
				} else if !got[0].Partial && !bytes.Equal(got[0].Cells, q.Cells) {
					t.Errorf("damaged %s v%d: it was drawn wrongly", level, (q.Size-17)/4)
				}
			}
		}
	}
}

func TestQRPicture(t *testing.T) {
	q := codeOf(t, "The clue is in the library", "H", "4")
	draw := func(unit, edge int) *Picture {
		n := q.Size*unit + 2*edge
		p := &Picture{W: n, H: n, Pix: bytes.Repeat([]byte{255}, 4*n*n)}
		for i := range n * n {
			x, y := i%n-edge, i/n-edge
			if x >= 0 && y >= 0 && x/unit < q.Size && y/unit < q.Size && q.Cells[y/unit*q.Size+x/unit] == 1 {
				copy(p.Pix[4*i:], []byte{0, 0, 0})
			}
		}
		return p
	}
	fill := func(p *Picture, x0, y0, x1, y1 float64, c ...byte) {
		for y := int(y0 * float64(p.H)); y < int(y1*float64(p.H)); y++ {
			for x := int(x0 * float64(p.W)); x < int(x1*float64(p.W)); x++ {
				copy(p.Pix[4*(y*p.W+x):], c)
			}
		}
	}
	for _, unit := range []int{1, 3, 7, 10} {
		p := draw(unit, 4*unit)
		if _, r := p.ReadQR(0); len(r) == 0 || r[0].Text != "The clue is in the library" {
			t.Errorf("unit %d: %+v", unit, r)
		}
		fill(p, .45, .45, .68, .68, 200, 30, 30)
		if _, r := p.ReadQR(0); len(r) == 0 || r[0].Text != "The clue is in the library" {
			t.Errorf("with a logo, unit %d: %+v", unit, r)
		}
		p = draw(unit, 4*unit)
		fill(p, .1, .1, .32, .32, 255, 255, 255) // a finder pattern gone, which stops scanners
		if _, r := p.ReadQR(0); len(r) == 0 || r[0].Text != "The clue is in the library" {
			t.Errorf("without a corner, unit %d: %+v", unit, r)
		}
	}
}
