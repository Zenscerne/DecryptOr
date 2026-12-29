package stego

import (
	"cmp"
	"encoding/binary"
	"fmt"
	"slices"
	"strings"

	"decryptor/internal/lang"
)

// Bits says which bits to take from a picture, and in what order.
type Bits struct {
	Channels string  `json:"channels"` // such as rgb, bgr or a; i is the palette number
	Planes   []int   `json:"planes"`   // 0 is the lowest bit. Taken in this order for each channel
	Down     bool    `json:"down"`     // column by column instead of row by row
	LowFirst bool    `json:"lowFirst"` // the first bit is the lowest of its byte
	BitRows  bool    `json:"planeFirst"`
	Low      bool    `json:"low"` // the lower byte of 16-bit colours
	Skip     int     `json:"skip"`
	Each     [][]int `json:"each"` // for each channel, when they differ. Planes is ignored then
}

func (o Bits) String() string {
	var p []string
	for _, n := range o.Planes {
		p = append(p, fmt.Sprint(n))
	}
	s := "bit " + strings.Join(p, " and ") + " of " + strings.ToUpper(strings.ReplaceAll(o.Channels, "i", "palette"))
	if o.Down {
		s += ", down the columns"
	}
	if o.LowFirst {
		s += ", lowest bit first"
	}
	return s
}

// Extract takes the bits. limit is the most bytes to return, or 0 for all.
func (p *Picture) Extract(o Bits, limit int) []byte {
	src, each := p.Pix, 4
	if o.Low && p.Low != nil {
		src = p.Low
	}
	var offs []int
	for _, c := range o.Channels {
		switch c {
		case 'i':
			if p.Index == nil {
				return nil
			}
			src, each, offs = p.Index, 1, []int{0}
		default:
			if k := strings.IndexRune("rgba", c); k >= 0 {
				offs = append(offs, k)
			}
		}
	}
	perPixel := len(offs) * len(o.Planes)
	if len(o.Each) > 0 {
		perPixel = 0
		for _, e := range o.Each[:min(len(o.Each), len(offs))] {
			perPixel += len(e)
		}
	}
	if perPixel == 0 || p.W == 0 {
		return nil
	}
	total := p.W * p.H * perPixel / 8
	if limit > 0 {
		total = min(total, limit)
	}
	out := make([]byte, 0, total)
	var cur byte
	n := -o.Skip
	put := func(bit byte) {
		if n < 0 {
			n++
			return
		}
		if o.LowFirst {
			cur |= bit << n
		} else {
			cur = cur<<1 | bit
		}
		if n++; n == 8 {
			out = append(out, cur)
			cur, n = 0, 0
		}
	}
	a, b := p.H, p.W
	if o.Down {
		a, b = b, a
	}
	for i := range a {
		for j := range b {
			at := i*p.W + j
			if o.Down {
				at = j*p.W + i
			}
			px := src[at*each : at*each+each]
			if o.BitRows {
				for _, k := range o.Planes {
					for _, c := range offs {
						put(px[c] >> k & 1)
					}
				}
			} else {
				for i, c := range offs {
					planes := o.Planes
					if i < len(o.Each) {
						planes = o.Each[i]
					}
					for _, k := range planes {
						put(px[c] >> k & 1)
					}
				}
			}
			if len(out) >= total {
				return out
			}
		}
	}
	return out
}

// Embed is the opposite of Extract, for tests and for trying things out.
func (p *Picture) Embed(o Bits, data []byte) {
	i := 0
	a, b := p.H, p.W
	if o.Down {
		a, b = b, a
	}
	for y := range a {
		for x := range b {
			at := y*p.W + x
			if o.Down {
				at = x*p.W + y
			}
			for _, c := range o.Channels {
				for _, k := range o.Planes {
					if i/8 >= len(data) {
						return
					}
					bit := data[i/8] >> (7 - i%8) & 1
					if o.LowFirst {
						bit = data[i/8] >> (i % 8) & 1
					}
					q := &p.Pix[at*4+strings.IndexRune("rgba", c)]
					*q = *q&^(1<<k) | bit<<k
					i++
				}
			}
		}
	}
}

type lsbHit struct {
	f     Finding
	score float64
}

// SearchLSB tries the usual ways of hiding data in the low bits.
func (p *Picture) SearchLSB() []Finding {
	chans := []string{"rgb", "bgr", "r", "g", "b"}
	if p.Alpha {
		chans = append(chans, "rgba", "abgr", "a", "argb", "bgra")
	}
	if p.Grey {
		chans = []string{"r"}
	}
	if p.Index != nil {
		chans = append([]string{"i"}, chans...)
	}
	var hits []lsbHit
	lows := []bool{false}
	if p.Low != nil {
		lows = []bool{true, false}
	}
	for _, low := range lows {
		for _, c := range chans {
			for _, planes := range [][]int{{0}, {1, 0}, {0, 1}, {1}, {2}, {7}, {3, 2, 1, 0}, {2, 1, 0}} {
				for _, down := range []bool{false, true} {
					for _, first := range []bool{false, true} {
						o := Bits{Channels: c, Planes: planes, Down: down, LowFirst: first, Low: low}
						if len(planes) == 1 && planes[0] == 0 && !down || len(planes) == 1 && planes[0] == 0 && c == "rgb" {
							hits = append(hits, p.whole(o)...)
						} else {
							hits = append(hits, p.start(o, p.Extract(o, 4096), p.W*p.H*len(c)*len(planes)/8)...)
						}
					}
				}
			}
		}
	}
	slices.SortStableFunc(hits, func(a, b lsbHit) int { return cmp.Compare(b.score, a.score) })
	var out []Finding
	seen := map[string]bool{}
	for _, h := range hits {
		key := h.f.Text
		if key == "" {
			key = h.f.Title + string(h.f.Data[:min(len(h.f.Data), 64)])
		}
		if key = key[:min(len(key), 40)]; seen[key] {
			continue
		}
		seen[key] = true
		if out = append(out, h.f); len(out) == 8 {
			break
		}
	}
	return out
}

// start looks at the beginning of some bits: a file, a text, or a length and
// then one of those.
func (p *Picture) start(o Bits, b []byte, all int) (hits []lsbHit) {
	for _, off := range []int{0, 1, 2, 4, 8} {
		if off >= len(b) {
			break
		}
		if kind, ext := KindOf(b[off:]); kind != "" && (ext != "jpg" && ext != "gz" && ext != "mp3" || off == 0 || off == 4) {
			full := p.Extract(o, 0)[off:]
			n := ends(full)
			if h := Carve(full, 0); len(h) > 0 && h[0].At == 0 {
				n = h[0].Len
			}
			hits = append(hits, lsbHit{Finding{Title: "A " + kind + " in the low bits", Look: true, Rows: [][2]string{{"Where", o.String()}, {"Size", Size(n)}}, Data: full[:n], Name: "low-bits." + ext}, 1e6 - float64(off)})
			return
		}
	}
	for _, off := range []int{0, 2, 4, 8} {
		if off >= len(b) {
			break
		}
		n := 0
		for off+n < len(b) && (printable(b[off+n]) || b[off+n] >= 0xc2) {
			n++
		}
		t := b[off : off+n]
		size := 0
		if off == 2 || off == 4 { // a length in front makes even a short text certain
			var lens []int64
			if off == 2 {
				lens = []int64{int64(binary.BigEndian.Uint16(b)), int64(binary.LittleEndian.Uint16(b))}
			} else {
				x, y := int64(binary.BigEndian.Uint32(b)), int64(binary.LittleEndian.Uint32(b))
				lens = []int64{x, y, x / 8 * int64(1-min(x%8, 1)), y / 8 * int64(1-min(y%8, 1))}
			}
			for _, l := range lens {
				if l >= int64(12-2*off) && l <= int64(n) {
					size, n = int(l), int(l)
					t = t[:n]
					break
				}
			}
		}
		ended := off+n < len(b) && b[off+n] == 0
		if n >= 4 && size > 0 && worded(t) || n >= 10-btoi(ended)*3+min(off, 1)*4 && worded(t) {
			if n >= 4000 {
				full := p.Extract(o, 0)[off:]
				for n < len(full) && (printable(full[n]) || full[n] >= 0xc2) {
					n++
				}
				t = full[:n]
			}
			hits = append(hits, lsbHit{Finding{Title: "Text in the low bits", Look: true, Rows: [][2]string{{"Where", o.String()}, {"Length", fmt.Sprintf("%d letters", n)}}, Text: string(t)}, float64(n) + 1000*float64(btoi(size > 0)) - float64(off) - 5*float64(len(o.Planes))})
			return
		}
	}
	return
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// whole looks through all of the bits for texts and files that start anywhere.
func (p *Picture) whole(o Bits) (hits []lsbHit) {
	b := p.Extract(o, 0)
	if hits = p.start(o, b[:min(len(b), 4096)], len(b)); len(hits) > 0 {
		return
	}
	from := 0
	for i := 0; i <= len(b); i++ {
		if i < len(b) && printable(b[i]) {
			continue
		}
		if i-from >= 24 && worded(b[from:i]) {
			hits = append(hits, lsbHit{Finding{Title: "Text in the low bits", Look: true, Rows: [][2]string{{"Where", o.String()}, {"Starts At", fmt.Sprintf("byte %d", from)}}, Text: string(b[from:i])}, float64(i - from)})
		}
		from = i + 1
	}
	for _, h := range Carve(b, 0) {
		if h.Ext == "jpg" && h.Len < 200 || h.Ext == "mp3" || h.Ext == "gz" && h.Len < 30 {
			continue
		}
		hits = append(hits, lsbHit{Finding{Title: "A " + h.Kind + " in the low bits", Look: true, Rows: [][2]string{{"Where", o.String()}, {"Starts At", fmt.Sprintf("byte %d", h.At)}, {"Size", Size(h.Len)}}, Data: b[h.At : h.At+h.Len], Name: "low-bits." + h.Ext}, 1e5})
	}
	return
}

// SearchSamples does the same for the low bytes of a recording: four to a
// sample, of which channels are used. raw is every byte of the samples in order,
// because some programs use the lowest bit of each byte.
func SearchSamples(low []byte, channels int, raw []byte) []Finding {
	lang.Load()
	p := &Picture{W: len(low) / 4, H: 1, Pix: low}
	q := &Picture{W: len(raw), H: 1, Index: raw}
	var hits []lsbHit
	try := func(p *Picture, c string, size int) {
		for _, planes := range [][]int{{0}, {1, 0}, {0, 1}, {1}, {2, 1, 0}, {3, 2, 1, 0}} {
			for _, first := range []bool{false, true} {
				o := Bits{Channels: c, Planes: planes, LowFirst: first}
				if len(planes) == 1 && planes[0] == 0 {
					hits = append(hits, p.whole(o)...)
				} else {
					hits = append(hits, p.start(o, p.Extract(o, 4096), size)...)
				}
			}
		}
	}
	all := "rgba"[:min(channels, 4)]
	try(p, all, p.W*len(all))
	if channels > 1 {
		try(p, "r", p.W)
		try(p, "g", p.W)
	}
	if len(raw) > 0 {
		try(q, "i", q.W)
	}
	slices.SortStableFunc(hits, func(a, b lsbHit) int { return cmp.Compare(b.score, a.score) })
	var out []Finding
	seen := map[string]bool{}
	names := strings.NewReplacer("of RGBA", "of every channel", "of RGB", "of every channel", "of RG", "of both channels", "of R", "of the left channel", "of G", "of the right channel", "of PALETTE", "of every byte", "of palette", "of every byte")
	if channels == 1 {
		names = strings.NewReplacer("of R", "of each sample", "of PALETTE", "of every byte", "of palette", "of every byte")
	}
	for _, h := range hits {
		key := h.f.Text + h.f.Name
		if key = key[:min(len(key), 40)]; seen[key] {
			continue
		}
		seen[key] = true
		if t := h.f.Text; t != "" && len(t) < 24 && h.score < 500 && english(t) < -.15 {
			continue // sound is full of short runs that look like letters
		}
		h.f.Rows[0][1] = names.Replace(h.f.Rows[0][1])
		if out = append(out, h.f); len(out) == 5 {
			break
		}
	}
	return out
}
