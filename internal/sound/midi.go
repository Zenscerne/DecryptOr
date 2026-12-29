package sound

import (
	"encoding/binary"
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// Note is one note of a MIDI file, with times in seconds.
type Note struct {
	Track int     `json:"track"`
	Ch    int     `json:"ch"`
	At    float64 `json:"at"`
	Long  float64 `json:"long"`
	Key   int     `json:"key"`
	Force int     `json:"force"`
}

// Song is what a MIDI file holds.
type Song struct {
	Notes  []Note      `json:"notes"`
	Tracks []string    `json:"tracks"`
	Words  [][2]string `json:"words"` // the kind of text, and the text
	Length float64     `json:"length"`
}

// MIDI reads a MIDI file.
func MIDI(b []byte) (*Song, error) {
	if len(b) < 14 || string(b[:4]) != "MThd" {
		return nil, errors.New("not a MIDI file")
	}
	div := int(binary.BigEndian.Uint16(b[12:]))
	type event struct {
		at    int
		track int
		order int
		b     []byte
	}
	var evs []event
	s := &Song{}
	words := map[byte]string{1: "Text", 2: "Copyright", 3: "Track Name", 4: "Instrument", 5: "Lyrics", 6: "Marker", 7: "Cue", 8: "Program", 9: "Device"}
	track := 0
	for p := 8 + int(binary.BigEndian.Uint32(b[4:])); p+8 <= len(b); {
		n := int(binary.BigEndian.Uint32(b[p+4:]))
		d := b[p+8 : min(max(p+8+n, p+8), len(b))]
		k := string(b[p : p+4])
		if n < 0 {
			break
		}
		p += 8 + n
		if k != "MTrk" {
			s.Words = append(s.Words, [2]string{"An unusual part called " + k, fmt.Sprintf("%d bytes", len(d))})
			continue
		}
		s.Tracks = append(s.Tracks, "")
		i, at, run := 0, 0, byte(0)
		num := func() (v int) {
			for i < len(d) {
				c := d[i]
				i++
				if v = v<<7 | int(c&127); c < 128 {
					break
				}
			}
			return
		}
		for i < len(d) {
			at += num()
			if i >= len(d) {
				break
			}
			c := d[i]
			if c >= 0x80 {
				i++
				if c < 0xf0 {
					run = c
				}
			} else {
				c = run
			}
			switch {
			case c == 0xff && i < len(d):
				kind := d[i]
				i++
				l := num()
				t := d[i:min(i+l, len(d))]
				i += len(t)
				if kind == 0x51 && len(t) == 3 {
					evs = append(evs, event{at, -1, len(evs), t})
				} else if w := words[kind]; w != "" && len(strings.TrimSpace(string(t))) > 0 {
					txt := string(t)
					if !utf8.ValidString(txt) {
						r := make([]rune, len(t))
						for j, c := range t {
							r[j] = rune(c)
						}
						txt = string(r)
					}
					if kind == 3 {
						s.Tracks[track] = txt
					}
					if k := len(s.Words); kind == 5 && k > 0 && s.Words[k-1][0] == w {
						s.Words[k-1][1] += txt
					} else {
						s.Words = append(s.Words, [2]string{w, txt})
					}
				}
			case c == 0xf0 || c == 0xf7:
				l := num()
				i = min(i+l, len(d))
			case c >= 0x80:
				l := 2
				if c>>4 == 0xc || c>>4 == 0xd {
					l = 1
				}
				if i+l > len(d) {
					i = len(d)
					break
				}
				if c>>4 == 8 || c>>4 == 9 {
					evs = append(evs, event{at, track, len(evs), []byte{c, d[i], d[i+1]}})
				}
				i += l
			default:
				i = len(d)
			}
		}
		track++
	}
	slices.SortStableFunc(evs, func(a, b event) int { return a.at - b.at })
	tempo, now, last := 500000.0, 0.0, 0
	on := map[[3]int][]int{}
	for _, e := range evs {
		if div&0x8000 != 0 {
			now += float64(e.at-last) / float64((256-div>>8)*max(div&255, 1))
		} else {
			now += float64(e.at-last) * tempo / 1e6 / float64(max(div, 1))
		}
		last = e.at
		if e.track < 0 {
			tempo = float64(int(e.b[0])<<16 | int(e.b[1])<<8 | int(e.b[2]))
			continue
		}
		k := [3]int{e.track, int(e.b[0] & 15), int(e.b[1])}
		if e.b[0]>>4 == 9 && e.b[2] > 0 {
			on[k] = append(on[k], len(s.Notes))
			s.Notes = append(s.Notes, Note{e.track, k[1], now, 0, k[2], int(e.b[2])})
		} else if l := on[k]; len(l) > 0 {
			s.Notes[l[0]].Long = now - s.Notes[l[0]].At
			on[k] = l[1:]
		}
	}
	s.Length = now
	if len(s.Notes) == 0 && len(s.Words) == 0 {
		return nil, errors.New("the MIDI file is empty")
	}
	return s, nil
}
