package stego

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"encoding/binary"
	"fmt"
	"io"
	"strings"
	"unicode/utf8"
)

// Hidden is a file found inside another.
type Hidden struct {
	At, Len   int
	Kind, Ext string
	End       bool // where it ends is known
}

type signature struct {
	magic, kind, ext string
	check            func(b []byte) (n int, ok bool) // its length, or 0 when it isn't known
}

var signatures = []signature{
	{"\x89PNG\r\n\x1a\n", "PNG picture", "png", func(b []byte) (int, bool) { l, end := pngChunks(b); return end, len(l) > 1 && l[0].kind == "IHDR" }},
	{"\xff\xd8\xff", "JPEG picture", "jpg", jpegEnd},
	{"GIF8", "GIF picture", "gif", gifEnd},
	{"PK\x03\x04", "ZIP archive", "zip", zipEnd},
	{"Rar!\x1a\x07", "RAR archive", "rar", nil},
	{"7z\xbc\xaf\x27\x1c", "7-Zip archive", "7z", func(b []byte) (int, bool) {
		if len(b) < 32 {
			return 0, false
		}
		n := 32 + binary.LittleEndian.Uint64(b[12:]) + binary.LittleEndian.Uint64(b[20:])
		return int(min(n, uint64(len(b)))), n < 1<<40
	}},
	{"%PDF-", "PDF", "pdf", func(b []byte) (int, bool) {
		if i := bytes.LastIndex(b, []byte("%%EOF")); i > 0 {
			return i + 5, true
		}
		return 0, true
	}},
	{"\x1f\x8b\x08", "gzip file", "gz", func(b []byte) (int, bool) {
		r := bytes.NewReader(b)
		z, err := gzip.NewReader(r)
		if err != nil {
			return 0, false
		}
		z.Multistream(false)
		n, err := io.Copy(io.Discard, io.LimitReader(z, 64<<20))
		return len(b) - r.Len(), err == nil && n > 0
	}},
	{"BZh", "bzip2 file", "bz2", func(b []byte) (int, bool) {
		return 0, len(b) > 10 && b[3] >= '1' && b[3] <= '9' && string(b[4:10]) == "1AY&SY"
	}},
	{"\xfd7zXZ\x00", "XZ file", "xz", nil},
	{"OggS\x00\x02", "Ogg sound", "ogg", oggEnd},
	{"fLaC\x00\x00\x00\x22", "FLAC sound", "flac", nil},
	{"ID3", "MP3 sound", "mp3", func(b []byte) (int, bool) {
		return 0, len(b) > 10 && b[3] >= 2 && b[3] <= 4 && b[4] < 10 && (b[6]|b[7]|b[8]|b[9])&0x80 == 0
	}},
	{"RIFF", "RIFF file", "riff", func(b []byte) (int, bool) {
		if len(b) < 12 {
			return 0, false
		}
		n := int(binary.LittleEndian.Uint32(b[4:])) + 8
		k := string(b[8:12])
		return min(n, len(b)), k == "WAVE" || k == "WEBP" || k == "AVI "
	}},
	{"MThd\x00\x00\x00\x06", "MIDI music", "mid", nil},
	{"SQLite format 3\x00", "SQLite database", "sqlite", nil},
	{"\x7fELF", "Linux program", "elf", func(b []byte) (int, bool) { return 0, len(b) > 20 && b[4] < 3 && b[5] < 3 && b[6] == 1 }},
}

// jpegEnd finds where a JPEG stops. One without a size or without a picture is only
// two bytes that look like the start of one.
func jpegEnd(b []byte) (int, bool) {
	p := 2
	size, scan := false, false
	for p+4 <= len(b) {
		if b[p] != 0xff {
			return 0, false
		}
		m := b[p+1]
		switch {
		case m == 0xff:
			p++
			continue
		case m == 0xd9:
			return p + 2, size && scan
		case m < 0xc0 || m >= 0xd0 && m <= 0xd8 && m != 0xd8:
			return 0, false
		}
		n := int(binary.BigEndian.Uint16(b[p+2:]))
		if n < 2 {
			return 0, false
		}
		if m >= 0xc0 && m <= 0xcf && m != 0xc4 && m != 0xc8 && m != 0xcc && p+9 < len(b) {
			parts := int(b[p+9])
			size = n == 8+3*parts && parts > 0 && parts < 5 && b[p+7]|b[p+8] != 0
		}
		p += 2 + n
		if m == 0xda {
			scan = true
			for p+1 < len(b) && !(b[p] == 0xff && b[p+1] != 0 && (b[p+1] < 0xd0 || b[p+1] > 0xd7)) {
				p++
			}
		}
	}
	return len(b), size && p > 100 && p >= len(b)-2
}

func gifEnd(b []byte) (int, bool) {
	if len(b) < 14 || (b[4] != '7' && b[4] != '9') || b[5] != 'a' {
		return 0, false
	}
	p := 13
	if b[10]&0x80 != 0 {
		p += 3 * (2 << (b[10] & 7))
	}
	blocks := func() {
		for p < len(b) && b[p] != 0 {
			p += int(b[p]) + 1
		}
		p++
	}
	for p < len(b) {
		switch b[p] {
		case 0x3b:
			return p + 1, true
		case 0x21:
			p += 2
			blocks()
		case 0x2c:
			if p+10 > len(b) {
				return len(b), true
			}
			f := b[p+9]
			p += 10
			if f&0x80 != 0 {
				p += 3 * (2 << (f & 7))
			}
			p++
			blocks()
		default:
			return p, p > 13
		}
	}
	return len(b), true
}

func zipEnd(b []byte) (int, bool) {
	if len(b) < 30 || b[5] != 0 || b[4] > 63 {
		return 0, false
	}
	for i := len(b) - 22; i >= 0; i-- {
		if b[i] == 'P' && b[i+1] == 'K' && b[i+2] == 5 && b[i+3] == 6 {
			n := i + 22 + int(binary.LittleEndian.Uint16(b[i+20:]))
			return min(n, len(b)), true
		}
	}
	return 0, true
}

func oggEnd(b []byte) (int, bool) {
	p := 0
	for p+27 <= len(b) && string(b[p:p+4]) == "OggS" {
		n := int(b[p+26])
		if p+27+n > len(b) {
			break
		}
		size := 27 + n
		for _, s := range b[p+27 : p+27+n] {
			size += int(s)
		}
		p += size
	}
	return min(p, len(b)), p > 0
}

// Carve finds files after the first byte. from is where to start looking.
func Carve(b []byte, from int) (out []Hidden) {
	for p := from; p < len(b)-3; {
		next, sig := len(b), -1
		for i, s := range signatures {
			limit := min(next+len(s.magic), len(b))
			if k := bytes.Index(b[p:limit], []byte(s.magic)); k >= 0 && p+k < next {
				next, sig = p+k, i
			}
		}
		if sig < 0 {
			break
		}
		s := signatures[sig]
		n, ok := 0, true
		if s.check != nil {
			n, ok = s.check(b[next:])
		}
		if !ok {
			p = next + 1
			continue
		}
		h := Hidden{At: next, Len: n, Kind: s.kind, Ext: s.ext, End: n > 0}
		if n == 0 {
			h.Len = len(b) - next
		}
		if s.ext == "riff" {
			h.Kind, h.Ext = map[string]string{"WAVE": "WAV sound", "WEBP": "WebP picture", "AVI ": "AVI video"}[string(b[next+8:next+12])], map[string]string{"WAVE": "wav", "WEBP": "webp", "AVI ": "avi"}[string(b[next+8:next+12])]
		}
		out = append(out, h)
		p = next + max(n, 1)
	}
	return out
}

// KindOf names a file by how it starts.
func KindOf(b []byte) (kind, ext string) {
	for _, s := range signatures {
		if bytes.HasPrefix(b, []byte(s.magic)) {
			if s.check != nil {
				if _, ok := s.check(b); !ok {
					continue
				}
			}
			if s.ext == "riff" {
				h := Carve(b, 0)
				if len(h) > 0 {
					return h[0].Kind, h[0].Ext
				}
			}
			return s.kind, s.ext
		}
	}
	return "", ""
}

// ends finds where a file of a known kind stops, or its length.
func ends(b []byte) int {
	switch {
	case bytes.HasPrefix(b, pngMagic):
		if l, n := pngChunks(b); len(l) > 0 && l[len(l)-1].kind == "IEND" {
			return n
		}
	case len(b) > 3 && b[0] == 0xff && b[1] == 0xd8:
		if n, ok := jpegEnd(b); ok {
			return n
		}
	case bytes.HasPrefix(b, []byte("GIF8")):
		if n, ok := gifEnd(b); ok {
			return n
		}
	case bytes.HasPrefix(b, []byte("RIFF")) && len(b) > 12:
		n := 8 + int(binary.LittleEndian.Uint32(b[4:]))
		return min(n+n&1, len(b))
	case bytes.HasPrefix(b, []byte("BM")) && len(b) > 6:
		if n := int(binary.LittleEndian.Uint32(b[2:])); n > 54 && n < len(b) {
			return n
		}
	case bytes.HasPrefix(b, []byte("OggS")):
		if n, ok := oggEnd(b); ok {
			return n
		}
	}
	return len(b)
}

// Inside reports what is behind the end of a file, and files anywhere in it.
func Inside(b []byte) (out []Finding) {
	end := ends(b)
	if tail := b[end:]; len(bytes.Trim(tail, "\x00\r\n ")) > 0 {
		f := Finding{Title: "Data after the end of the file", Look: true, Rows: [][2]string{{"Starts At", fmt.Sprintf("byte %d", end)}, {"Size", Size(len(tail))}}, Data: tail, Name: "after-the-end.bin"}
		if kind, ext := KindOf(tail); kind != "" {
			f.Rows = append(f.Rows, [2]string{"Kind", kind})
			f.Name = "after-the-end." + ext
			f.Rows = append(f.Rows, listing(tail, ext)...)
		} else if t := bytes.TrimRight(tail, "\x00"); plain(t) {
			f.Text, f.Data = string(t), nil
		}
		out = append(out, f)
	}
	for i, h := range Carve(b[:end], 4) {
		if i == 20 {
			break
		}
		if h.Ext == "zip" && bytes.HasPrefix(b, []byte("PK")) {
			continue // the next file in the same archive
		}
		if h.Kind == "JPEG picture" && inJPEGHead(b, h.At) {
			continue // the thumbnail, which is shown with the metadata
		}
		data := b[h.At : h.At+h.Len]
		out = append(out, Finding{Title: "A " + h.Kind + " inside the file", Look: true, Data: data, Name: fmt.Sprintf("inside-%d.%s", h.At, h.Ext),
			Rows: append([][2]string{{"Starts At", fmt.Sprintf("byte %d", h.At)}, {"Size", Size(len(data))}}, listing(data, h.Ext)...)})
	}
	return out
}

// inJPEGHead is true inside the parts of a JPEG that come before the picture.
func inJPEGHead(b []byte, at int) bool {
	if len(b) < 4 || b[0] != 0xff || b[1] != 0xd8 {
		return false
	}
	for p := 2; p+4 <= len(b) && b[p] == 0xff; {
		n := int(binary.BigEndian.Uint16(b[p+2:]))
		if at < p+2+n {
			return b[p+1] == 0xe1 || b[p+1] == 0xed || b[p+1] == 0xe2 || b[p+1] == 0xe0
		}
		if b[p+1] == 0xda {
			return false
		}
		p += 2 + n
	}
	return false
}

func listing(b []byte, ext string) (rows [][2]string) {
	if ext != "zip" {
		return nil
	}
	z, err := zip.NewReader(bytes.NewReader(b), int64(len(b)))
	if err != nil {
		return nil
	}
	if z.Comment != "" {
		rows = append(rows, [2]string{"Comment", z.Comment})
	}
	for i, f := range z.File {
		if i == 30 {
			rows = append(rows, [2]string{"And", fmt.Sprintf("%d more", len(z.File)-30)})
			break
		}
		lock := ""
		if f.Flags&1 != 0 {
			lock = ", needs a password"
		}
		rows = append(rows, [2]string{f.Name, Size(int(f.UncompressedSize64)) + lock})
	}
	return rows
}

// Size writes a number of bytes the way people do.
func Size(n int) string {
	switch {
	case n == 1:
		return "1 byte"
	case n < 1000:
		return fmt.Sprintf("%d bytes", n)
	case n < 1e6:
		return fmt.Sprintf("%.1f KB", float64(n)/1000)
	}
	return fmt.Sprintf("%.1f MB", float64(n)/1e6)
}

func printable(c byte) bool { return c >= 32 && c < 127 || c == '\n' || c == '\t' || c == '\r' }

// plain is true for data that is text all the way through.
func plain(b []byte) bool {
	if len(b) == 0 || !utf8.Valid(b) {
		return false
	}
	for _, r := range string(b) {
		if r < 32 && !strings.ContainsRune("\n\r\t", r) || r == 127 || r == 0xfffd || r >= 0x80 && r < 0xa0 {
			return false
		}
	}
	return true
}

// Strings finds runs of text that are long and varied enough to mean something.
func Strings(b []byte, least int) (out []string) {
	from := 0
	for i := 0; i <= len(b); i++ {
		if i < len(b) && printable(b[i]) {
			continue
		}
		if i-from >= least && worded(b[from:i]) {
			out = append(out, strings.TrimSpace(string(b[from:i])))
			if len(out) == 400 {
				return out
			}
		}
		from = i + 1
	}
	return out
}

// worded is false for runs such as !!!!!! or random punctuation.
func worded(b []byte) bool {
	var seen [256]bool
	kinds, good := 0, 0
	for _, c := range b {
		if !seen[c] {
			seen[c] = true
			kinds++
		}
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || c == ' ' {
			good++
		}
	}
	if good*100 < len(b)*72 {
		return false
	}
	if len(bytes.Trim(b, "01 \r\n")) == 0 {
		return kinds >= 2
	}
	if len(b) >= 40 { // a pattern that repeats uses few letters, and one of them a lot
		var count [256]int
		top := 0
		for _, c := range b {
			count[c]++
			top = max(top, count[c])
		}
		return kinds >= 9 && top*3 < len(b)
	}
	return kinds >= min(5, 2+len(b)/4)
}
