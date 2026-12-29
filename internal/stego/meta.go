package stego

import (
	"bytes"
	"compress/zlib"
	"encoding/base64"
	"encoding/binary"
	"encoding/xml"
	"fmt"
	"io"
	"math"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// Metadata reads everything a file says about itself.
func Metadata(b []byte) []Finding {
	m := &meta{}
	switch {
	case bytes.HasPrefix(b, pngMagic):
		m.png(b)
	case len(b) > 3 && b[0] == 0xff && b[1] == 0xd8:
		m.jpeg(b)
	case bytes.HasPrefix(b, []byte("GIF8")):
		m.gif(b)
	case bytes.HasPrefix(b, []byte("II*\x00")), bytes.HasPrefix(b, []byte("MM\x00*")):
		m.exif(b)
	case len(b) > 12 && (string(b[:4]) == "RIFF" || string(b[:4]) == "FORM"):
		m.riff(b)
	case bytes.HasPrefix(b, []byte("ID3")), len(b) > 1 && b[0] == 0xff && b[1]&0xe0 == 0xe0:
		m.mp3(b)
	case bytes.HasPrefix(b, []byte("fLaC")):
		m.flac(b)
	case bytes.HasPrefix(b, []byte("OggS")):
		m.ogg(b)
	case len(b) > 12 && string(b[4:8]) == "ftyp":
		m.mp4(b, 0)
	case bytes.HasPrefix(b, []byte("%PDF")):
		m.pdf(b)
	case bytes.HasPrefix(b, []byte("PK\x03\x04")):
		m.add("Files in the archive", listing(b, "zip")...)
	case bytes.HasPrefix(b, []byte("BM")) && len(b) > 54:
		m.add("BMP", [2]string{"Bits per Pixel", strconv.Itoa(int(binary.LittleEndian.Uint16(b[28:])))})
	}
	return m.out
}

type meta struct{ out []Finding }

func (m *meta) add(title string, rows ...[2]string) {
	kept := rows[:0:0]
	for _, r := range rows {
		if r[1] = strings.TrimSpace(strings.Trim(r[1], "\x00")); r[1] != "" {
			kept = append(kept, r)
		}
	}
	if len(kept) == 0 {
		return
	}
	for i := range m.out {
		if m.out[i].Title == title && m.out[i].Text == "" && m.out[i].Data == nil {
			m.out[i].Rows = append(m.out[i].Rows, kept...)
			return
		}
	}
	m.out = append(m.out, Finding{Title: title, Rows: kept})
}

// comment is for words a person wrote, which are the most likely to matter.
func (m *meta) comment(title, text string) {
	if text = strings.TrimSpace(strings.Trim(text, "\x00")); text != "" {
		m.out = append(m.out, Finding{Title: title, Text: text, Look: true})
	}
}

func latin(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	r := make([]rune, len(b))
	for i, c := range b {
		r[i] = rune(c)
	}
	return string(r)
}

func wide(b []byte, order binary.ByteOrder) string {
	if len(b) >= 2 && b[0] == 0xff && b[1] == 0xfe {
		order, b = binary.LittleEndian, b[2:]
	} else if len(b) >= 2 && b[0] == 0xfe && b[1] == 0xff {
		order, b = binary.BigEndian, b[2:]
	}
	u := make([]uint16, len(b)/2)
	for i := range u {
		u[i] = order.Uint16(b[2*i:])
	}
	return string(utf16.Decode(u))
}

func unzlib(b []byte) []byte {
	z, err := zlib.NewReader(bytes.NewReader(b))
	if err != nil {
		return nil
	}
	out, _ := io.ReadAll(io.LimitReader(z, 16<<20))
	return out
}

// ---- pictures ----

func (m *meta) png(b []byte) {
	list, _ := pngChunks(b)
	usual := map[string]bool{"IHDR": true, "PLTE": true, "IDAT": true, "IEND": true, "tRNS": true, "gAMA": true, "cHRM": true, "sRGB": true, "iCCP": true, "bKGD": true, "sBIT": true, "hIST": true, "acTL": true, "fcTL": true, "fdAT": true}
	frames := 0
	for _, c := range list {
		d := c.data
		switch c.kind {
		case "IHDR":
			if len(d) == 13 {
				m.add("PNG", [2]string{"Size", fmt.Sprintf("%d by %d", binary.BigEndian.Uint32(d), binary.BigEndian.Uint32(d[4:]))},
					[2]string{"Colours", fmt.Sprintf("%s, %d bits each", map[byte]string{0: "grey", 2: "RGB", 3: "palette", 4: "grey with transparency", 6: "RGB with transparency"}[d[9]], d[8])})
			}
		case "tEXt":
			k, v, _ := bytes.Cut(d, []byte{0})
			m.text(latin(k), latin(v))
		case "zTXt":
			if k, v, ok := bytes.Cut(d, []byte{0}); ok && len(v) > 1 {
				m.text(latin(k), latin(unzlib(v[1:])))
			}
		case "iTXt":
			if k, v, ok := bytes.Cut(d, []byte{0}); ok && len(v) > 2 {
				zipped := v[0] == 1
				_, v, _ = bytes.Cut(v[2:], []byte{0})
				_, v, _ = bytes.Cut(v, []byte{0})
				if zipped {
					v = unzlib(v)
				}
				m.text(string(k), string(v))
			}
		case "eXIf":
			m.exif(d)
		case "tIME":
			if len(d) == 7 {
				m.add("PNG", [2]string{"Changed", fmt.Sprintf("%04d-%02d-%02d %02d:%02d:%02d", binary.BigEndian.Uint16(d), d[2], d[3], d[4], d[5], d[6])})
			}
		case "pHYs":
			if len(d) == 9 && d[8] == 1 {
				m.add("PNG", [2]string{"Resolution", fmt.Sprintf("%.0f by %.0f dots per inch", float64(binary.BigEndian.Uint32(d))*.0254, float64(binary.BigEndian.Uint32(d[4:]))*.0254)})
			}
		case "fcTL":
			frames++
		default:
			if !usual[c.kind] {
				f := Finding{Title: "An unusual part called " + c.kind, Look: true, Rows: [][2]string{{"Size", Size(len(d))}}, Data: d, Name: c.kind + ".bin"}
				if plain(d) {
					f.Text, f.Data = string(d), nil
				}
				m.out = append(m.out, f)
			}
		}
	}
	if frames > 1 {
		m.add("PNG", [2]string{"Frames", strconv.Itoa(frames)})
	}
}

func (m *meta) text(k, v string) {
	switch {
	case strings.HasPrefix(k, "XML:com.adobe.xmp"):
		m.xmp([]byte(v))
	case strings.HasPrefix(k, "Raw profile type"):
		var hex []byte
		for _, f := range strings.Fields(v)[min(2, len(strings.Fields(v))):] {
			hex = append(hex, f...)
		}
		raw := make([]byte, len(hex)/2)
		for i := range raw {
			x, _ := strconv.ParseUint(string(hex[2*i:2*i+2]), 16, 8)
			raw[i] = byte(x)
		}
		if i := bytes.Index(raw, []byte("Exif\x00\x00")); i >= 0 {
			m.exif(raw[i+6:])
		} else if bytes.Contains(raw, []byte("8BIM")) {
			m.iptc(raw)
		} else if plain(raw) {
			m.xmp(raw)
		}
	case k == "Software" || strings.HasPrefix(k, "date:"):
		m.add("PNG", [2]string{k, v})
	default:
		if k == "" {
			k = "Text"
		}
		m.comment("Text: "+k, v)
	}
}

func (m *meta) jpeg(b []byte) {
	for p := 2; p+4 <= len(b); {
		if b[p] != 0xff {
			return
		}
		k := b[p+1]
		if k == 0xff {
			p++
			continue
		}
		if k == 0xda || k == 0xd9 {
			return
		}
		n := int(binary.BigEndian.Uint16(b[p+2:]))
		if n < 2 || p+2+n > len(b) {
			return
		}
		d := b[p+4 : p+2+n]
		p += 2 + n
		switch {
		case k == 0xfe:
			m.comment("Comment", latin(d))
		case k == 0xe0 && bytes.HasPrefix(d, []byte("JF")):
		case k == 0xe1 && bytes.HasPrefix(d, []byte("Exif\x00")) && len(d) > 6:
			m.exif(d[6:])
		case k == 0xe1 && bytes.HasPrefix(d, []byte("http://ns.adobe.com/xap/1.0/\x00")):
			m.xmp(d[29:])
		case k == 0xe1 && bytes.HasPrefix(d, []byte("http://ns.adobe.com/xmp/extension/")):
		case k == 0xe2 && (bytes.HasPrefix(d, []byte("ICC_PROFILE")) || bytes.HasPrefix(d, []byte("MPF"))):
		case k == 0xed:
			m.iptc(d)
		case k == 0xee && bytes.HasPrefix(d, []byte("Adobe")):
		case k >= 0xe0 && k <= 0xef:
			if len(d) < 4 {
				continue
			}
			f := Finding{Title: fmt.Sprintf("An unusual part (APP%d)", k-0xe0), Rows: [][2]string{{"Size", Size(len(d))}}, Data: d, Name: fmt.Sprintf("app%d.bin", k-0xe0)}
			if plain(bytes.Trim(d, "\x00")) {
				f.Text, f.Data, f.Look = string(bytes.Trim(d, "\x00")), nil, true
			}
			m.out = append(m.out, f)
		case k == 0xc0 || k == 0xc1 || k == 0xc2:
			if len(d) >= 6 {
				m.add("JPEG", [2]string{"Size", fmt.Sprintf("%d by %d", binary.BigEndian.Uint16(d[3:]), binary.BigEndian.Uint16(d[1:]))}, [2]string{"Kind", map[bool]string{true: "progressive", false: "baseline"}[k == 0xc2]})
			}
		}
	}
}

func (m *meta) gif(b []byte) {
	if len(b) < 14 {
		return
	}
	p := 13
	if b[10]&0x80 != 0 {
		p += 3 * (2 << (b[10] & 7))
	}
	blocks := func() (d []byte) {
		for p < len(b) && b[p] != 0 {
			d = append(d, b[p+1:min(p+1+int(b[p]), len(b))]...)
			p += int(b[p]) + 1
		}
		p++
		return
	}
	var delays []int
	frames := 0
	for p+1 < len(b) && b[p] != 0x3b {
		switch b[p] {
		case 0x21:
			k := b[p+1]
			p += 2
			switch d := blocks(); {
			case k == 0xfe:
				m.comment("Comment", latin(d))
			case k == 0x01 && len(d) > 12:
				m.comment("Text drawn on the picture", latin(d[12:]))
			case k == 0xf9 && len(d) >= 4:
				delays = append(delays, int(binary.LittleEndian.Uint16(d[1:])))
			case k == 0xff && len(d) >= 11 && string(d[:8]) == "XMP Data":
				if i := bytes.LastIndex(d, []byte("<?xpacket")); i > 0 {
					m.xmp(d[11:i])
				}
			case k == 0xff && len(d) > 11 && string(d[:11]) != "NETSCAPE2.0" && string(d[:11]) != "ANIMEXTS1.0":
				m.out = append(m.out, Finding{Title: "An unusual part called " + latin(d[:11]), Data: d[11:], Name: "gif-part.bin", Rows: [][2]string{{"Size", Size(len(d) - 11)}}})
			}
		case 0x2c:
			if p+10 > len(b) {
				return
			}
			frames++
			f := b[p+9]
			p += 10
			if f&0x80 != 0 {
				p += 3 * (2 << (f & 7))
			}
			p++
			blocks()
		default:
			p = len(b)
		}
	}
	m.add("GIF", [2]string{"Size", fmt.Sprintf("%d by %d", binary.LittleEndian.Uint16(b[6:]), binary.LittleEndian.Uint16(b[8:]))}, [2]string{"Frames", strconv.Itoa(frames)})
	odd := false
	var s []string
	for _, d := range delays {
		odd = odd || d != delays[0]
		s = append(s, strconv.Itoa(d))
	}
	if odd && len(delays) > 2 { // a message can be hidden in how long each frame stays
		m.out = append(m.out, Finding{Title: "The frames stay for different times", Text: strings.Join(s, " "), Note: "In hundredths of a second", Look: true})
	}
}

func (m *meta) iptc(d []byte) {
	names := map[byte]string{5: "Title", 25: "Keyword", 40: "Instructions", 55: "Created", 80: "Author", 85: "Author's Title", 90: "City", 95: "State", 101: "Country", 105: "Headline", 110: "Credit", 115: "Source", 116: "Copyright", 120: "Caption", 122: "Caption Writer"}
	for i := 0; i+5 < len(d); i++ {
		if d[i] == 0x1c && d[i+1] == 2 {
			n := int(binary.BigEndian.Uint16(d[i+3:]))
			if n > 0x7fff || i+5+n > len(d) {
				continue
			}
			if k := names[d[i+2]]; k != "" {
				m.add("IPTC", [2]string{k, latin(d[i+5 : i+5+n])})
			}
			i += 4 + n
		}
	}
}

func (m *meta) xmp(b []byte) {
	d := xml.NewDecoder(bytes.NewReader(b))
	d.Strict = false
	var path []string
	var rows [][2]string
	dull := map[string]bool{"about": true, "parseType": true, "lang": true, "xmptk": true}
	for {
		t, err := d.Token()
		if err != nil {
			break
		}
		switch t := t.(type) {
		case xml.StartElement:
			path = append(path, t.Name.Local)
			for _, a := range t.Attr {
				if a.Name.Space != "xmlns" && a.Name.Local != "xmlns" && !dull[a.Name.Local] {
					rows = append(rows, [2]string{a.Name.Local, a.Value})
				}
			}
		case xml.EndElement:
			if len(path) > 0 {
				path = path[:len(path)-1]
			}
		case xml.CharData:
			if s := strings.TrimSpace(string(t)); s != "" {
				name := ""
				for i := len(path) - 1; i >= 0; i-- {
					if n := path[i]; n != "li" && n != "Alt" && n != "Seq" && n != "Bag" && n != "Description" {
						name = n
						break
					}
				}
				rows = append(rows, [2]string{name, s})
			}
		case xml.Comment:
			m.comment("A comment in the XMP", string(t))
		}
	}
	if len(rows) > 80 {
		rows = rows[:80]
	}
	m.add("XMP", rows...)
}

// ---- EXIF ----

var exifNames = map[uint16]string{
	0x100: "Width", 0x101: "Height", 0x10d: "Document Name", 0x10e: "Description", 0x10f: "Camera Maker", 0x110: "Camera", 0x112: "Orientation", 0x131: "Software", 0x132: "Changed", 0x13b: "Artist", 0x13c: "Computer",
	0x4746: "Rating", 0x8298: "Copyright", 0x829a: "Exposure", 0x829d: "Aperture", 0x8822: "Exposure Program", 0x8827: "ISO", 0x9003: "Taken", 0x9004: "Digitised", 0x9010: "Time Zone", 0x9011: "Time Zone Taken", 0x9204: "Exposure Bias", 0x9207: "Metering", 0x9208: "Light", 0x9209: "Flash", 0x920a: "Focal Length",
	0x9286: "User Comment", 0x9290: "Fraction of a Second", 0x9291: "Fraction Taken", 0x9c9b: "Title (Windows)", 0x9c9c: "Comment (Windows)", 0x9c9d: "Author (Windows)", 0x9c9e: "Keywords (Windows)", 0x9c9f: "Subject (Windows)",
	0xa002: "Picture Width", 0xa003: "Picture Height", 0xa004: "Related Sound", 0xa420: "Picture ID", 0xa430: "Owner", 0xa431: "Camera Serial Number", 0xa432: "Lens Range", 0xa433: "Lens Maker", 0xa434: "Lens", 0xa435: "Lens Serial Number", 0xa436: "Picture Title", 0xa437: "Photographer", 0xa438: "Picture Editor",
}

func (m *meta) exif(b []byte) {
	if len(b) < 8 {
		return
	}
	var o binary.ByteOrder = binary.LittleEndian
	if b[0] == 'M' {
		o = binary.BigEndian
	}
	size := [...]int{0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4}
	type entry struct {
		tag, kind uint16
		n         int
		d         []byte
	}
	seen := map[int]bool{}
	read := func(at int) (list []entry, next int) {
		if at < 8 || at+2 > len(b) || seen[at] {
			return
		}
		seen[at] = true
		n := int(o.Uint16(b[at:]))
		for i := range n {
			p := at + 2 + 12*i
			if p+12 > len(b) {
				return
			}
			e := entry{tag: o.Uint16(b[p:]), kind: o.Uint16(b[p+2:]), n: int(o.Uint32(b[p+4:]))}
			if int(e.kind) >= len(size) || e.n < 0 || e.n > len(b) {
				continue
			}
			l := e.n * size[e.kind]
			q := p + 8
			if l > 4 {
				q = int(o.Uint32(b[p+8:]))
			}
			if q < 0 || q+l > len(b) || q+l < q {
				continue
			}
			e.d = b[q : q+l]
			list = append(list, e)
		}
		if p := at + 2 + 12*n; p+4 <= len(b) {
			next = int(o.Uint32(b[p:]))
		}
		return
	}
	num := func(e entry, i int) float64 {
		s := size[e.kind]
		if (i+1)*s > len(e.d) || s == 0 {
			return 0
		}
		d := e.d[i*s:]
		switch e.kind {
		case 1, 7:
			return float64(d[0])
		case 3:
			return float64(o.Uint16(d))
		case 4, 13:
			return float64(o.Uint32(d))
		case 5:
			return float64(o.Uint32(d)) / float64(max(o.Uint32(d[4:]), 1))
		case 9:
			return float64(int32(o.Uint32(d)))
		case 10:
			q := int32(o.Uint32(d[4:]))
			if q == 0 {
				q = 1
			}
			return float64(int32(o.Uint32(d))) / float64(q)
		}
		return 0
	}
	value := func(e entry) string {
		switch {
		case e.tag >= 0x9c9b && e.tag <= 0x9c9f:
			return strings.TrimRight(wide(e.d, binary.LittleEndian), "\x00")
		case e.tag == 0x9286 && len(e.d) > 8:
			switch kind := string(bytes.TrimRight(e.d[:8], "\x00 ")); kind {
			case "UNICODE":
				return strings.TrimRight(wide(e.d[8:], o), "\x00")
			case "ASCII", "":
				return latin(bytes.TrimRight(e.d[8:], "\x00"))
			}
			return latin(e.d)
		case e.kind == 2:
			return latin(bytes.TrimRight(e.d, "\x00"))
		case e.tag == 0x829a:
			if v := num(e, 0); v > 0 && v < 0.5 {
				return fmt.Sprintf("1/%.0f s", 1/v)
			}
			return fmt.Sprintf("%g s", num(e, 0))
		case e.tag == 0x829d:
			return fmt.Sprintf("f/%.1f", num(e, 0))
		case e.tag == 0x920a:
			return fmt.Sprintf("%.1f mm", num(e, 0))
		case e.kind == 7 || e.kind == 1 && e.n > 8:
			if plain(bytes.TrimRight(e.d, "\x00")) {
				return string(bytes.TrimRight(e.d, "\x00"))
			}
			return Size(len(e.d))
		}
		var s []string
		for i := range min(e.n, 8) {
			s = append(s, strconv.FormatFloat(math.Round(num(e, i)*10000)/10000, 'f', -1, 64))
		}
		return strings.Join(s, ", ")
	}
	var rows [][2]string
	written := map[uint16]bool{0x10e: true, 0x9286: true, 0x9c9b: true, 0x9c9c: true, 0x9c9e: true, 0x9c9f: true, 0xa436: true}
	var walk func(at int, title string) int
	walk = func(at int, title string) int {
		list, next := read(at)
		for _, e := range list {
			switch e.tag {
			case 0x8769, 0xa005:
				walk(int(num(e, 0)), title)
				continue
			case 0x8825:
				g, _ := read(int(num(e, 0)))
				m.gps(func(tag uint16) ([]float64, string) {
					for _, x := range g {
						if x.tag == tag {
							var v []float64
							for i := range min(x.n, 3) {
								v = append(v, num(x, i))
							}
							return v, latin(bytes.Trim(x.d, "\x00"))
						}
					}
					return nil, ""
				})
				continue
			case 0x927c:
				rows = append(rows, [2]string{"Camera's Own Notes", Size(len(e.d))})
				continue
			}
			name := exifNames[e.tag]
			v := value(e)
			if written[e.tag] {
				m.comment(name, v)
				continue
			}
			if name == "" {
				if e.kind != 2 || len(v) < 3 {
					continue // only text is worth showing without a name
				}
				name = fmt.Sprintf("Tag %04X", e.tag)
			}
			rows = append(rows, [2]string{name, v})
		}
		return next
	}
	next := walk(int(o.Uint32(b[4:])), "EXIF")
	m.add("EXIF", rows...)
	if list, _ := read(next); len(list) > 0 {
		at, n := 0, 0
		for _, e := range list {
			if e.tag == 0x201 {
				at = int(num(e, 0))
			} else if e.tag == 0x202 {
				n = int(num(e, 0))
			}
		}
		if n > 100 && at > 0 && at+n <= len(b) {
			m.out = append(m.out, Finding{Title: "Thumbnail", Note: "Editing a picture doesn't always change its thumbnail.", Data: b[at : at+n], Name: "thumbnail.jpg"})
		}
	}
}

func (m *meta) gps(tag func(uint16) ([]float64, string)) {
	deg := func(v, ref uint16) (float64, bool) {
		x, _ := tag(v)
		_, r := tag(ref)
		if len(x) < 3 {
			return 0, false
		}
		d := x[0] + x[1]/60 + x[2]/3600
		if r == "S" || r == "W" {
			d = -d
		}
		return d, d != 0
	}
	lat, ok1 := deg(2, 1)
	lon, ok2 := deg(4, 3)
	if !ok1 || !ok2 {
		return
	}
	f := Finding{Title: "Where it was taken", Look: true, Place: [2]float64{lat, lon}, Rows: [][2]string{{"Position", fmt.Sprintf("%.6f, %.6f", lat, lon)}}}
	if v, _ := tag(6); len(v) > 0 {
		f.Rows = append(f.Rows, [2]string{"Height", fmt.Sprintf("%.1f m", v[0])})
	}
	if _, d := tag(29); d != "" {
		f.Rows = append(f.Rows, [2]string{"Date", d})
	}
	m.out = append(m.out, f)
}

// ---- sound ----

func (m *meta) riff(b []byte) {
	big := string(b[:4]) == "FORM"
	var o binary.ByteOrder = binary.LittleEndian
	if big {
		o = binary.BigEndian
	}
	names := map[string]string{"INAM": "Title", "IART": "Artist", "IPRD": "Album", "ICMT": "Comment", "ICRD": "Created", "IGNR": "Genre", "ISFT": "Software", "ICOP": "Copyright", "IENG": "Engineer", "IKEY": "Keywords", "ISBJ": "Subject", "ISRC": "Source", "ITRK": "Track", "ITCH": "Technician"}
	usual := map[string]bool{"fmt ": true, "data": true, "fact": true, "VP8 ": true, "VP8L": true, "VP8X": true, "ALPH": true, "ANIM": true, "ANMF": true, "ICCP": true, "PEAK": true, "COMM": true, "SSND": true, "FVER": true, "JUNK": true, "PAD ": true, "FLLR": true, "INST": true, "MARK": true, "smpl": true, "hdrl": true, "movi": true, "idx1": true}
	for p := 12; p+8 <= len(b); {
		k, n := string(b[p:p+4]), int(o.Uint32(b[p+4:]))
		if n < 0 || p+8 > len(b) {
			return
		}
		d := b[p+8 : min(p+8+n, len(b))]
		p += 8 + n + n&1
		switch {
		case k == "LIST" && len(d) > 4 && string(d[:4]) == "INFO":
			for q := 4; q+8 <= len(d); {
				l := int(o.Uint32(d[q+4:]))
				if l < 0 || q+8+l > len(d) {
					break
				}
				name := names[string(d[q:q+4])]
				if name == "" {
					name = string(d[q : q+4])
				}
				if name == "Comment" {
					m.comment("Comment", latin(d[q+8:q+8+l]))
				} else {
					m.add("Tags", [2]string{name, latin(d[q+8 : q+8+l])})
				}
				q += 8 + l + l&1
			}
		case strings.EqualFold(k, "id3 "):
			m.id3(d)
		case k == "EXIF":
			m.exif(bytes.TrimPrefix(d, []byte("Exif\x00\x00")))
		case k == "XMP " || k == "_PMX":
			m.xmp(d)
		case k == "bext" && len(d) >= 338:
			m.comment("Description", latin(bytes.TrimRight(d[:256], "\x00")))
			m.add("Tags", [2]string{"Made With", latin(bytes.TrimRight(d[256:288], "\x00"))}, [2]string{"Made On", latin(bytes.TrimRight(d[320:338], "\x00"))})
		case k == "NAME" || k == "AUTH" || k == "(c) " || k == "ANNO":
			if k == "ANNO" {
				m.comment("Comment", latin(d))
			} else {
				m.add("Tags", [2]string{map[string]string{"NAME": "Title", "AUTH": "Artist", "(c) ": "Copyright"}[k], latin(d)})
			}
		case k == "cue ":
			m.add("Tags", [2]string{"Marks", strconv.Itoa((len(d) - 4) / 24)})
		case k == "LIST":
		case !usual[k] && len(d) > 0:
			f := Finding{Title: "An unusual part called " + strings.TrimSpace(latin([]byte(k))), Rows: [][2]string{{"Size", Size(len(d))}}, Data: d, Name: "part.bin", Look: true}
			if plain(bytes.TrimRight(d, "\x00")) {
				f.Text, f.Data = string(bytes.TrimRight(d, "\x00")), nil
			}
			m.out = append(m.out, f)
		}
	}
}

func (m *meta) mp3(b []byte) {
	if bytes.HasPrefix(b, []byte("ID3")) {
		m.id3(b)
	}
	if len(b) > 128 && string(b[len(b)-128:len(b)-125]) == "TAG" {
		t := b[len(b)-128:]
		s := func(a, z int) string { return strings.TrimSpace(latin(bytes.TrimRight(t[a:z], "\x00"))) }
		m.add("Old Tags (ID3v1)", [2]string{"Title", s(3, 33)}, [2]string{"Artist", s(33, 63)}, [2]string{"Album", s(63, 93)}, [2]string{"Year", s(93, 97)}, [2]string{"Comment", s(97, 125)})
	}
	if i := bytes.LastIndex(b, []byte("APETAGEX")); i >= 0 {
		if j := bytes.Index(b, []byte("APETAGEX")); j < i {
			i = j
			n := int(binary.LittleEndian.Uint32(b[i+16:]))
			p := i + 32
			for range min(n, 200) {
				if p+8 > len(b) {
					break
				}
				l := int(binary.LittleEndian.Uint32(b[p:]))
				z := bytes.IndexByte(b[p+8:], 0)
				if z < 0 || l < 0 || p+9+z+l > len(b) {
					break
				}
				if v := b[p+9+z : p+9+z+l]; plain(v) {
					m.add("APE Tags", [2]string{string(b[p+8 : p+8+z]), string(v)})
				}
				p += 9 + z + l
			}
		}
	}
}

func (m *meta) id3(b []byte) {
	if len(b) < 10 || string(b[:3]) != "ID3" {
		return
	}
	v := b[3]
	size := int(b[6])<<21 | int(b[7])<<14 | int(b[8])<<7 | int(b[9])
	d := b[10:min(10+size, len(b))]
	if b[5]&0x80 != 0 && v < 4 {
		d = bytes.ReplaceAll(d, []byte{0xff, 0}, []byte{0xff})
	}
	if b[5]&0x40 != 0 && len(d) > 4 && v >= 3 {
		n := int(binary.BigEndian.Uint32(d))
		if v == 3 {
			n += 4
		}
		d = d[min(max(n, 0), len(d)):]
	}
	words := func(e byte, t []byte) string {
		switch e {
		case 1, 2:
			return strings.TrimRight(wide(t, binary.BigEndian), "\x00")
		case 3:
			return strings.TrimRight(string(t), "\x00")
		}
		return strings.TrimRight(latin(t), "\x00")
	}
	cut := func(e byte, t []byte) (string, []byte) { // text up to its end mark
		if e == 1 || e == 2 {
			for i := 0; i+1 < len(t); i += 2 {
				if t[i] == 0 && t[i+1] == 0 {
					return words(e, t[:i]), t[i+2:]
				}
			}
			return words(e, t), nil
		}
		a, r, _ := bytes.Cut(t, []byte{0})
		return words(e, a), r
	}
	names := map[string]string{"TIT2": "Title", "TT2": "Title", "TPE1": "Artist", "TP1": "Artist", "TALB": "Album", "TAL": "Album", "TYER": "Year", "TYE": "Year", "TDRC": "Year", "TCON": "Genre", "TCO": "Genre", "TCOM": "Composer", "TPE2": "Album Artist", "TRCK": "Track", "TRK": "Track", "TPOS": "Disc", "TSSE": "Software", "TENC": "Encoded By", "TCOP": "Copyright", "TPUB": "Publisher", "TBPM": "Beats per Minute", "TKEY": "Key", "TEXT": "Words By", "TIT1": "Group", "TIT3": "Subtitle", "TSRC": "ISRC", "TOPE": "Original Artist", "TOAL": "Original Album"}
	h, idn := 10, 4
	if v == 2 {
		h, idn = 6, 3
	}
	for p := 0; p+h <= len(d) && d[p] != 0; {
		id := string(d[p : p+idn])
		var n int
		switch v {
		case 2:
			n = int(d[p+3])<<16 | int(d[p+4])<<8 | int(d[p+5])
		case 4:
			n = int(d[p+4])<<21 | int(d[p+5])<<14 | int(d[p+6])<<7 | int(d[p+7])
		default:
			n = int(binary.BigEndian.Uint32(d[p+4:]))
		}
		if n <= 0 || p+h+n > len(d) {
			break
		}
		x := d[p+h : p+h+n]
		p += h + n
		switch {
		case id == "TXXX" || id == "TXX":
			k, r := cut(x[0], x[1:])
			m.add("Tags", [2]string{k, words(x[0], r)})
		case id[0] == 'T':
			k := names[id]
			if k == "" {
				k = id
			}
			m.add("Tags", [2]string{k, strings.ReplaceAll(words(x[0], x[1:]), "\x00", ", ")})
		case (id == "COMM" || id == "COM" || id == "USLT" || id == "ULT") && len(x) > 4:
			k, r := cut(x[0], x[4:])
			title := map[bool]string{true: "Comment", false: "Lyrics"}[id[0] == 'C']
			if strings.HasPrefix(k, "iTun") {
				continue
			}
			if k != "" {
				title += ": " + k
			}
			m.comment(title, words(x[0], r))
		case id == "APIC" && len(x) > 3:
			mime, r, _ := bytes.Cut(x[1:], []byte{0})
			if len(r) > 1 {
				k, pic := cut(x[0], r[1:])
				m.picture(string(mime), k, pic)
			}
		case id == "PIC" && len(x) > 6:
			k, pic := cut(x[0], x[5:])
			m.picture("image/"+strings.ToLower(string(x[1:4])), k, pic)
		case id == "WXXX" && len(x) > 1:
			_, r := cut(x[0], x[1:])
			m.comment("Link", latin(r))
		case id[0] == 'W':
			m.comment("Link", latin(x))
		default:
			f := Finding{Title: "An unusual tag called " + id, Look: true, Rows: [][2]string{{"Size", Size(len(x))}}, Data: x, Name: id + ".bin"}
			if t := bytes.Trim(x, "\x00"); plain(t) {
				f.Text, f.Data = string(t), nil
			}
			m.out = append(m.out, f)
		}
	}
}

func (m *meta) picture(mime, about string, b []byte) {
	ext := "jpg"
	if _, e := KindOf(b); e != "" {
		ext = e
	}
	f := Finding{Title: "Cover picture", Data: b, Name: "cover." + ext, Look: true}
	if about != "" {
		f.Rows = [][2]string{{"Description", about}}
	}
	m.out = append(m.out, f)
}

func (m *meta) vorbis(d []byte) {
	next := func() []byte {
		if len(d) < 4 {
			d = nil
			return nil
		}
		n := int(binary.LittleEndian.Uint32(d))
		if n < 0 || n > len(d)-4 {
			d = nil
			return nil
		}
		x := d[4 : 4+n]
		d = d[4+n:]
		return x
	}
	m.add("Tags", [2]string{"Encoder", string(next())})
	if len(d) < 4 {
		return
	}
	n := int(binary.LittleEndian.Uint32(d))
	d = d[4:]
	for range min(n, 500) {
		k, v, ok := strings.Cut(string(next()), "=")
		if !ok {
			continue
		}
		switch u := strings.ToUpper(k); u {
		case "METADATA_BLOCK_PICTURE":
			if raw, err := base64.StdEncoding.DecodeString(v); err == nil {
				m.flacPicture(raw)
			}
		case "COMMENT", "DESCRIPTION", "LYRICS":
			m.comment(u[:1]+strings.ToLower(u[1:]), v)
		default:
			m.add("Tags", [2]string{u[:min(1, len(u))] + strings.ToLower(u[min(1, len(u)):]), v})
		}
	}
}

func (m *meta) flacPicture(d []byte) {
	if len(d) < 32 {
		return
	}
	be := func(p int) int {
		if p+4 > len(d) || p < 0 {
			return 0
		}
		return int(binary.BigEndian.Uint32(d[p:]))
	}
	a := be(4)
	if a < 0 || 12+a > len(d) {
		return
	}
	k := be(8 + a)
	q := 12 + a + k + 16
	if k < 0 || q+4 > len(d) {
		return
	}
	if n := be(q); n > 0 && q+4+n <= len(d) {
		m.picture(string(d[8:8+a]), string(d[12+a:12+a+k]), d[q+4:q+4+n])
	}
}

func (m *meta) flac(b []byte) {
	for p := 4; p+4 <= len(b); {
		k, n := b[p], int(b[p+1])<<16|int(b[p+2])<<8|int(b[p+3])
		if p+4+n > len(b) {
			return
		}
		switch d := b[p+4 : p+4+n]; k & 0x7f {
		case 4:
			m.vorbis(d)
		case 6:
			m.flacPicture(d)
		case 2:
			m.out = append(m.out, Finding{Title: "An unusual part for " + latin(d[:min(4, len(d))]), Look: true, Data: d, Name: "application.bin"})
		}
		if p += 4 + n; k&0x80 != 0 {
			return
		}
	}
}

func (m *meta) ogg(b []byte) {
	// The second packet holds the tags. It can go on over several pages.
	var packets [][]byte
	var cur []byte
	for p := 0; p+27 <= len(b) && string(b[p:p+4]) == "OggS" && len(packets) < 3; {
		n := int(b[p+26])
		q := p + 27 + n
		if q > len(b) {
			break
		}
		for _, s := range b[p+27 : q] {
			if q+int(s) > len(b) {
				return
			}
			cur = append(cur, b[q:q+int(s)]...)
			q += int(s)
			if s < 255 {
				packets = append(packets, cur)
				cur = nil
			}
		}
		p = q
	}
	for _, k := range packets {
		switch {
		case bytes.HasPrefix(k, []byte("\x03vorbis")):
			m.vorbis(k[7:])
		case bytes.HasPrefix(k, []byte("OpusTags")):
			m.vorbis(k[8:])
		case bytes.HasPrefix(k, []byte("\x84\x00\x00")) && len(k) > 4:
			m.vorbis(k[4:])
		}
	}
}

func (m *meta) mp4(b []byte, depth int) {
	names := map[string]string{"\xa9nam": "Title", "\xa9ART": "Artist", "\xa9alb": "Album", "\xa9day": "Year", "\xa9gen": "Genre", "\xa9too": "Software", "\xa9wrt": "Composer", "aART": "Album Artist", "cprt": "Copyright", "\xa9xyz": "Position", "desc": "Description"}
	for p := 0; p+8 <= len(b); {
		n, k := int(binary.BigEndian.Uint32(b[p:])), string(b[p+4:p+8])
		if n == 1 && p+16 <= len(b) {
			n = int(binary.BigEndian.Uint64(b[p+8:]))
		} else if n == 0 {
			n = len(b) - p
		}
		if n < 8 || p+n > len(b) {
			return
		}
		d := b[p+8 : p+n]
		p += n
		switch k {
		case "moov", "udta", "ilst", "trak", "mdia":
			if depth < 6 {
				m.mp4(d, depth+1)
			}
		case "meta":
			if depth < 6 && len(d) > 4 {
				m.mp4(d[4:], depth+1)
			}
		case "\xa9cmt", "\xa9lyr":
			if len(d) > 16 {
				m.comment(map[string]string{"\xa9cmt": "Comment", "\xa9lyr": "Lyrics"}[k], string(d[16:]))
			}
		case "covr":
			if len(d) > 16 {
				m.picture("", "", d[16:])
			}
		case "----":
			var parts []string
			for q := 0; q+12 <= len(d); {
				l := int(binary.BigEndian.Uint32(d[q:]))
				if l < 12 || q+l > len(d) {
					break
				}
				s := d[q+12 : q+l]
				if string(d[q+4:q+8]) == "data" && len(s) >= 4 {
					s = s[4:]
				}
				if string(d[q+4:q+8]) != "mean" && plain(s) {
					parts = append(parts, string(s))
				}
				q += l
			}
			if len(parts) == 2 {
				m.add("Tags", [2]string{parts[0], parts[1]})
			}
		default:
			if t := names[k]; t != "" && len(d) > 16 {
				m.add("Tags", [2]string{t, latin(d[16:])})
			}
		}
	}
}

func (m *meta) pdf(b []byte) {
	for _, k := range []string{"Title", "Author", "Subject", "Keywords", "Creator", "Producer", "CreationDate", "ModDate"} {
		at := 0
		last := ""
		for {
			i := bytes.Index(b[at:], []byte("/"+k))
			if i < 0 {
				break
			}
			at += i + len(k) + 1
			d := bytes.TrimLeft(b[at:min(at+2000, len(b))], " \r\n")
			if len(d) < 2 {
				break
			}
			if d[0] == '(' {
				var s []byte
				deep := 0
				for j := 1; j < len(d); j++ {
					if d[j] == '\\' && j+1 < len(d) {
						j++
						s = append(s, d[j])
						continue
					}
					if d[j] == '(' {
						deep++
					}
					if d[j] == ')' {
						if deep == 0 {
							break
						}
						deep--
					}
					s = append(s, d[j])
				}
				if len(s) > 1 && s[0] == 0xfe && s[1] == 0xff {
					last = wide(s, binary.BigEndian)
				} else {
					last = latin(s)
				}
			}
		}
		m.add("PDF", [2]string{k, last})
	}
	for at := 0; ; {
		i := bytes.Index(b[at:], []byte("<x:xmpmeta"))
		if i < 0 {
			break
		}
		at += i
		j := bytes.Index(b[at:], []byte("</x:xmpmeta>"))
		if j < 0 {
			break
		}
		m.xmp(b[at : at+j+12])
		at += j
	}
}
