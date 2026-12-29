package stego

import (
	"bytes"
	"fmt"
	"strings"

	"decryptor/internal/lang"
)

// Picture report: everything that can be found without a password.
func (p *Picture) Report(b []byte) []Finding {
	out := append([]Finding{}, p.Notes...)
	out = append(out, Around(b)...)
	for _, k := range Keyed(b, "") {
		if k.Look {
			out = append(out, k)
		}
	}
	if p.Format != "JPEG" && p.Format != "WebP" { // these don't keep the low bits
		out = append(out, p.SearchLSB()...)
	}
	return out
}

// Around looks at the file and not at what it shows.
func Around(b []byte) []Finding {
	out := Metadata(b)
	for _, f := range Inside(b) {
		known := false
		for _, m := range out {
			known = known || m.Data != nil && bytes.HasPrefix(f.Data, m.Data)
		}
		if !known {
			out = append(out, f)
		}
	}
	return out
}

// Keyed opens what gifshuffle and OutGuess hid. An empty key stands for no
// password. What doesn't look like a message has Look false.
func Keyed(b []byte, key string) (out []Finding) {
	lang.Load()
	put := func(tool, how string, data []byte) {
		f := Finding{Title: "Hidden with " + tool, Rows: [][2]string{{"Settings", how}}}
		if key != "" {
			f.Rows = append(f.Rows, [2]string{"Password", key})
		}
		if t := bytes.TrimRight(data, "\x00\r\n"); plain(t) && len(t) > 1 {
			f.Text, f.Look = string(t), true
		} else {
			f.Data, f.Name = data, "hidden.bin"
			if kind, ext := KindOf(data); kind != "" {
				f.Look, f.Name = true, "hidden."+ext
				f.Rows = append(f.Rows, [2]string{"Kind", kind})
			}
			f.Rows = append(f.Rows, [2]string{"Size", Size(len(data))})
		}
		for _, o := range out {
			if o.Text != "" && o.Text == f.Text {
				return
			}
		}
		out = append(out, f)
	}
	if bytes.HasPrefix(b, []byte("GIF8")) {
		list, err := GIFShuffle(b, key)
		if err != nil {
			return nil
		}
		for _, s := range list {
			var how []string
			if s.Compressed {
				how = append(how, "compressed")
			}
			if s.Version1 {
				how = append(how, "version 1")
			}
			if len(how) == 0 {
				how = []string{"usual"}
			}
			if len(s.Data) > 0 {
				put("gifshuffle", strings.Join(how, ", "), s.Data)
				f := &out[len(out)-1]
				// A letter or two can be chance, and the compression turns any order
				// of colours into common letters.
				if s.LeftOver > 2 || len(s.Data) < 4 && key == "" || s.Compressed && f.Text != "" && english(f.Text) < -.12 {
					f.Look = false
				}
			}
		}
	}
	if len(b) > 3 && b[0] == 0xff && b[1] == 0xd8 {
		j, err := ReadJPEG(b)
		if err != nil {
			return nil
		}
		if key == "" {
			key = DefaultKey
		}
		for _, ecc := range []bool{false, true} {
			if d, err := OutGuess(j, key, ecc); err == nil {
				put("OutGuess", map[bool]string{false: "usual", true: "with error correction"}[ecc], d)
			}
		}
	}
	return out
}

func (f Finding) String() string {
	var s strings.Builder
	s.WriteString(f.Title)
	if f.Note != "" {
		s.WriteString("\n  " + f.Note)
	}
	for _, r := range f.Rows {
		fmt.Fprintf(&s, "\n  %-22s %s", r[0], r[1])
	}
	if f.Text != "" {
		s.WriteString("\n  " + strings.ReplaceAll(f.Text, "\n", "\n  "))
	}
	return s.String()
}
