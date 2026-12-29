// Package stego looks for things hidden in pictures and recordings.
package stego

import (
	"bytes"
	"compress/zlib"
	"encoding/binary"
	"errors"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/draw"
	"image/gif"
	"image/jpeg"
	"image/png"
	"io"

	"golang.org/x/image/bmp"
	"golang.org/x/image/tiff"
	"golang.org/x/image/webp"
)

// Picture is an image with the exact numbers of its file.
type Picture struct {
	Format string
	W, H   int
	Pix    []byte // red, green, blue and alpha, as they are in the file
	Low    []byte // the lower halves of 16-bit colours, laid out like Pix
	Index  []byte // the number of each pixel's colour, when there is a palette
	Alpha  bool
	Grey   bool
	Notes  []Finding // what had to be repaired to open it
}

// Finding is something worth telling about a file.
type Finding struct {
	Title string      `json:"title"`
	Note  string      `json:"note,omitempty"`
	Rows  [][2]string `json:"rows,omitempty"`
	Text  string      `json:"text,omitempty"`
	Data  []byte      `json:"data,omitempty"`
	Name  string      `json:"name,omitempty"`  // for saving Data
	Look  bool        `json:"look,omitempty"`  // stands out: unlikely to be there by chance
	Place [2]float64  `json:"place,omitempty"` // latitude and longitude
}

const maxPixels = 120e6

// Open reads a picture. PNGs with wrong sizes or checksums are repaired first.
func Open(b []byte) (*Picture, error) {
	p := &Picture{}
	var img image.Image
	var err error
	switch {
	case bytes.HasPrefix(b, pngMagic):
		p.Format = "PNG"
		fixed, notes := repairPNG(b)
		p.Notes = notes
		if err = tooBig(png.DecodeConfig(bytes.NewReader(fixed))); err == nil {
			img, err = png.Decode(bytes.NewReader(fixed))
		}
	case bytes.HasPrefix(b, []byte("GIF8")):
		p.Format = "GIF"
		if err = tooBig(gif.DecodeConfig(bytes.NewReader(b))); err == nil {
			img, err = gif.Decode(bytes.NewReader(b))
		}
	case len(b) > 3 && b[0] == 0xff && b[1] == 0xd8:
		p.Format = "JPEG"
		if err = tooBig(jpeg.DecodeConfig(bytes.NewReader(b))); err == nil {
			img, err = jpeg.Decode(bytes.NewReader(b))
		}
	case bytes.HasPrefix(b, []byte("BM")):
		p.Format = "BMP"
		if err = tooBig(bmp.DecodeConfig(bytes.NewReader(b))); err == nil {
			img, err = bmp.Decode(bytes.NewReader(b))
		}
	case len(b) > 12 && string(b[:4]) == "RIFF" && string(b[8:12]) == "WEBP":
		p.Format = "WebP"
		if err = tooBig(webp.DecodeConfig(bytes.NewReader(b))); err == nil {
			img, err = webp.Decode(bytes.NewReader(b))
		}
	case bytes.HasPrefix(b, []byte("II*\x00")), bytes.HasPrefix(b, []byte("MM\x00*")):
		p.Format = "TIFF"
		if err = tooBig(tiff.DecodeConfig(bytes.NewReader(b))); err == nil {
			img, err = tiff.Decode(bytes.NewReader(b))
		}
	case len(b) > 2 && b[0] == 'P' && b[1] >= '1' && b[1] <= '6':
		p.Format = "PNM"
		img, err = readPNM(b)
	default:
		return nil, errors.New("not a kind of picture I can read here")
	}
	if err != nil {
		return nil, fmt.Errorf("the %s couldn't be read: %w", p.Format, err)
	}
	p.take(img)
	return p, nil
}

func tooBig(c image.Config, err error) error {
	if err != nil {
		return err
	}
	if c.Width <= 0 || c.Height <= 0 || float64(c.Width)*float64(c.Height) > maxPixels {
		return fmt.Errorf("it is %d by %d pixels, which is too big", c.Width, c.Height)
	}
	return nil
}

func (p *Picture) take(img image.Image) {
	r := img.Bounds()
	p.W, p.H = r.Dx(), r.Dy()
	p.Pix = make([]byte, 4*p.W*p.H)
	set := func(i int, r, g, b, a uint8) { p.Pix[i], p.Pix[i+1], p.Pix[i+2], p.Pix[i+3] = r, g, b, a }
	low := func() {
		p.Low = make([]byte, len(p.Pix))
	}
	i := 0
	switch m := img.(type) {
	case *image.NRGBA:
		for y := range p.H {
			copy(p.Pix[4*p.W*y:], m.Pix[y*m.Stride:y*m.Stride+4*p.W])
		}
	case *image.Gray:
		p.Grey = true
		for y := range p.H {
			for _, v := range m.Pix[y*m.Stride : y*m.Stride+p.W] {
				set(i, v, v, v, 255)
				i += 4
			}
		}
	case *image.Paletted:
		p.Index = make([]byte, p.W*p.H)
		var pal [256][4]uint8
		for k, c := range m.Palette {
			n := color.NRGBAModel.Convert(c).(color.NRGBA)
			pal[k] = [4]uint8{n.R, n.G, n.B, n.A}
		}
		for y := range p.H {
			for x, v := range m.Pix[y*m.Stride : y*m.Stride+p.W] {
				p.Index[y*p.W+x] = v
				copy(p.Pix[i:], pal[v][:])
				i += 4
			}
		}
	case *image.RGBA64, *image.NRGBA64, *image.Gray16:
		low()
		_, p.Grey = img.(*image.Gray16)
		for y := range p.H {
			for x := range p.W {
				var c color.NRGBA64
				switch m := m.(type) {
				case *image.NRGBA64:
					c = m.NRGBA64At(r.Min.X+x, r.Min.Y+y)
				case *image.RGBA64: // opaque, or it would be NRGBA64
					q := m.RGBA64At(r.Min.X+x, r.Min.Y+y)
					c = color.NRGBA64{R: q.R, G: q.G, B: q.B, A: q.A}
				case *image.Gray16:
					v := m.Gray16At(r.Min.X+x, r.Min.Y+y).Y
					c = color.NRGBA64{R: v, G: v, B: v, A: 0xffff}
				}
				set(i, uint8(c.R>>8), uint8(c.G>>8), uint8(c.B>>8), uint8(c.A>>8))
				p.Low[i], p.Low[i+1], p.Low[i+2], p.Low[i+3] = uint8(c.R), uint8(c.G), uint8(c.B), uint8(c.A)
				i += 4
			}
		}
	case *image.RGBA: // from decoders whose pictures are opaque
		for y := range p.H {
			copy(p.Pix[4*p.W*y:], m.Pix[y*m.Stride:y*m.Stride+4*p.W])
		}
	default:
		n := image.NewNRGBA(image.Rect(0, 0, p.W, p.H))
		draw.Draw(n, n.Rect, img, r.Min, draw.Src)
		p.Pix = n.Pix
	}
	for i := 3; i < len(p.Pix); i += 4 {
		if p.Pix[i] != 255 {
			p.Alpha = true
			break
		}
	}
}

func readPNM(b []byte) (image.Image, error) {
	pos, kind := 2, b[1]-'0'
	next := func() (int, error) {
		for pos < len(b) {
			if b[pos] == '#' {
				for pos < len(b) && b[pos] != '\n' {
					pos++
				}
			} else if b[pos] > ' ' {
				break
			}
			pos++
		}
		v, n := 0, 0
		for pos < len(b) && b[pos] >= '0' && b[pos] <= '9' && n < 9 {
			v = v*10 + int(b[pos]-'0')
			pos++
			n++
			if kind == 1 && n == 1 && v < 2 {
				break
			}
		}
		if n == 0 {
			return 0, io.ErrUnexpectedEOF
		}
		return v, nil
	}
	k := kind
	kind = 0
	w, e1 := next()
	h, e2 := next()
	top := 1
	var e3 error
	if k != 1 && k != 4 {
		top, e3 = next()
	}
	kind = k
	if e1 != nil || e2 != nil || e3 != nil || w <= 0 || h <= 0 || float64(w)*float64(h) > maxPixels || top <= 0 || top > 65535 {
		return nil, errors.New("the header makes no sense")
	}
	m := image.NewNRGBA(image.Rect(0, 0, w, h))
	if k >= 4 {
		pos++
	}
	each := 1
	if k == 3 || k == 6 {
		each = 3
	}
	for i := range w * h {
		var c [3]int
		for j := range each {
			v := 0
			switch {
			case k <= 3:
				var err error
				if v, err = next(); err != nil {
					return m, nil
				}
			case k == 4:
				at := pos + i/w*((w+7)/8) + i%w/8
				if at >= len(b) {
					return m, nil
				}
				v = int(b[at] >> (7 - i%w%8) & 1)
			case top > 255:
				if pos+1 >= len(b) {
					return m, nil
				}
				v = int(b[pos])<<8 | int(b[pos+1])
				pos += 2
			default:
				if pos >= len(b) {
					return m, nil
				}
				v = int(b[pos])
				pos++
			}
			if k == 1 || k == 4 {
				v = 1 - v
			}
			if top != 255 {
				v = v * 255 / top
			}
			c[j] = v
		}
		if each == 1 {
			c[1], c[2] = c[0], c[0]
		}
		copy(m.Pix[4*i:], []byte{byte(c[0]), byte(c[1]), byte(c[2]), 255})
	}
	return m, nil
}

// ---- PNGs that were tampered with ----

var pngMagic = []byte("\x89PNG\r\n\x1a\n")

type pngChunk struct {
	kind string
	data []byte
	crc  bool
	at   int
}

func pngChunks(b []byte) (list []pngChunk, end int) {
	for p := 8; p+12 <= len(b); {
		n := int(binary.BigEndian.Uint32(b[p:]))
		if n < 0 || p+12+n > len(b) {
			if k := string(b[p+4 : p+8]); k == "IDAT" { // cut short
				list = append(list, pngChunk{k, b[p+8:], false, p})
				return list, len(b)
			}
			return list, p
		}
		sum := crc32.ChecksumIEEE(b[p+4 : p+8+n])
		c := pngChunk{string(b[p+4 : p+8]), b[p+8 : p+8+n], sum == binary.BigEndian.Uint32(b[p+8+n:]), p}
		list = append(list, c)
		p += 12 + n
		if c.kind == "IEND" {
			return list, p
		}
	}
	return list, len(b)
}

func putChunk(w *bytes.Buffer, kind string, data []byte) {
	binary.Write(w, binary.BigEndian, uint32(len(data)))
	n := w.Len()
	w.WriteString(kind)
	w.Write(data)
	binary.Write(w, binary.BigEndian, crc32.ChecksumIEEE(w.Bytes()[n:]))
}

func repairPNG(b []byte) ([]byte, []Finding) {
	list, _ := pngChunks(b)
	if len(list) == 0 || list[0].kind != "IHDR" || len(list[0].data) != 13 {
		return b, nil
	}
	var notes []Finding
	head := bytes.Clone(list[0].data)
	w, h := binary.BigEndian.Uint32(head), binary.BigEndian.Uint32(head[4:])
	change := false
	say := func(title, note string) { notes = append(notes, Finding{Title: title, Note: note, Look: true}) }
	if !list[0].crc {
		want := binary.BigEndian.Uint32(b[list[0].at+8+13:])
		if nw, nh, ok := sizeFromCRC(head, want, w, h); ok {
			binary.BigEndian.PutUint32(head, nw)
			binary.BigEndian.PutUint32(head[4:], nh)
			say("The size was changed", fmt.Sprintf("The file says %d by %d, but its checksum only fits %d by %d. It is shown at that size.", w, h, nw, nh))
			w, h = nw, nh
		} else {
			say("The checksum of the size is wrong", "Something in the first part of the file was changed.")
		}
		change = true
	}
	var data []byte
	for _, c := range list {
		if c.kind == "IDAT" {
			data = append(data, c.data...)
		}
		if !c.crc && c.kind != "IHDR" {
			say("A checksum is wrong", "The part called "+c.kind+" was changed after the file was made.")
			change = true
		}
	}
	// Pixels below the edge: more data than the height needs.
	depth, kind, interlaced := int(head[8]), head[9], head[12] != 0
	each := map[byte]int{0: 1, 2: 3, 3: 1, 4: 2, 6: 4}[kind]
	row := (int(w)*each*depth+7)/8 + 1
	if z, err := zlib.NewReader(bytes.NewReader(data)); err == nil && each > 0 && !interlaced && w > 0 && float64(w)*float64(h) < maxPixels {
		n, _ := io.Copy(io.Discard, io.LimitReader(z, int64(maxPixels*4)))
		if rows := int(n) / row; rows > int(h) && int(n)%row == 0 {
			say("There is more below the edge", fmt.Sprintf("The file says it is %d pixels tall but holds %d rows. All of them are shown.", h, rows))
			binary.BigEndian.PutUint32(head[4:], uint32(rows))
			change = true
		} else if rows < int(h) && rows > 0 {
			say("Rows are missing", fmt.Sprintf("The file says it is %d pixels tall but only holds %d rows.", h, rows))
			binary.BigEndian.PutUint32(head[4:], uint32(rows))
			change = true
		} else if extra := int(n) - row*int(h); extra > 0 {
			say("Extra data after the last row", fmt.Sprintf("%d bytes are left over inside the picture's data.", extra))
		}
	}
	if !change {
		return b, notes
	}
	var out bytes.Buffer
	out.Write(pngMagic)
	putChunk(&out, "IHDR", head)
	for _, c := range list[1:] {
		if c.kind != "IEND" && c.kind != "IDAT" && len(c.kind) == 4 && (c.kind == "PLTE" || c.kind == "tRNS") {
			putChunk(&out, c.kind, c.data)
		}
	}
	// Written again, so that wrong checksums inside don't matter either.
	if z, err := zlib.NewReader(bytes.NewReader(data)); err == nil {
		raw, _ := io.ReadAll(io.LimitReader(z, int64(maxPixels*8)))
		var again bytes.Buffer
		zw, _ := zlib.NewWriterLevel(&again, zlib.BestSpeed)
		zw.Write(raw)
		zw.Close()
		data = again.Bytes()
	}
	putChunk(&out, "IDAT", data)
	putChunk(&out, "IEND", nil)
	return out.Bytes(), notes
}

// sizeFromCRC finds the width and height that give the stored checksum, trying
// a change of one of them before a change of both.
func sizeFromCRC(head []byte, want, w, h uint32) (uint32, uint32, bool) {
	b := append([]byte("IHDR"), head...)
	try := func(w, h uint32) bool {
		binary.BigEndian.PutUint32(b[4:], w)
		binary.BigEndian.PutUint32(b[8:], h)
		return crc32.ChecksumIEEE(b) == want
	}
	for v := uint32(1); v < 1<<16; v++ {
		if try(w, v) {
			return w, v, true
		}
		if try(v, h) {
			return v, h, true
		}
	}
	for x := uint32(1); x <= 4096; x++ {
		for y := uint32(1); y <= 4096; y++ {
			if try(x, y) {
				return x, y, true
			}
		}
	}
	return 0, 0, false
}

// Frame draws one frame of an animated GIF, on top of those before it. It also
// returns how many there are.
func Frame(b []byte, n int) (*Picture, int, error) {
	if err := tooBig(gif.DecodeConfig(bytes.NewReader(b))); err != nil {
		return nil, 0, err
	}
	g, err := gif.DecodeAll(bytes.NewReader(b))
	if g == nil || len(g.Image) == 0 {
		return nil, 0, err
	}
	n = min(max(n, 0), len(g.Image)-1)
	r := image.Rect(0, 0, max(g.Config.Width, g.Image[0].Rect.Max.X), max(g.Config.Height, g.Image[0].Rect.Max.Y))
	full := image.NewRGBA(r)
	var before *image.RGBA
	for i, m := range g.Image[:n+1] {
		if g.Disposal[i] == gif.DisposalPrevious {
			before = image.NewRGBA(r)
			copy(before.Pix, full.Pix)
		}
		draw.Draw(full, m.Rect, m, m.Rect.Min, draw.Over)
		if i == n {
			break
		}
		switch g.Disposal[i] {
		case gif.DisposalBackground:
			draw.Draw(full, m.Rect, image.Transparent, image.Point{}, draw.Src)
		case gif.DisposalPrevious:
			full = before
		}
	}
	p := &Picture{Format: "GIF"}
	out := image.NewNRGBA(r)
	draw.Draw(out, r, full, image.Point{}, draw.Src)
	p.take(out)
	return p, len(g.Image), nil
}

// PNG writes pixels as a file.
func PNG(pix []byte, w, h int) ([]byte, error) {
	if w <= 0 || h <= 0 || len(pix) != 4*w*h {
		return nil, errors.New("the picture has the wrong size")
	}
	var b bytes.Buffer
	err := png.Encode(&b, &image.NRGBA{Pix: pix, Stride: 4 * w, Rect: image.Rect(0, 0, w, h)})
	return b.Bytes(), err
}
