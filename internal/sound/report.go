package sound

import (
	"fmt"
	"math"
	"runtime/debug"
	"strings"

	"decryptor/internal/stego"
)

// look runs everything over one channel.
func look(x []float32, rate int, where string) (out []stego.Finding) {
	add := func(s *Signal) {
		if s == nil {
			return
		}
		f := stego.Finding{Title: s.Kind, Rows: s.Rows, Text: s.Text, Look: !s.Plain}
		if where != "" {
			f.Rows = append([][2]string{{"Channel", where}}, f.Rows...)
		}
		if s.Raw != "" && s.Raw != strings.ReplaceAll(s.Text, " ", "") {
			f.Rows = append(f.Rows, [2]string{"Code", s.Raw})
		}
		if s.Picture != nil {
			f.Data, f.Name = s.Picture, "sstv.png"
		} else if s.Data != nil {
			f.Data, f.Name = s.Data, "modem.bin"
		}
		out = append(out, f)
	}
	full, most := x, rate
	x, rate = thin(x, rate, 11000) // nearly everything is made for a telephone or a small radio
	tv := SSTV(x, rate)
	for i := range tv {
		add(&tv[i])
	}
	if len(tv) > 0 {
		return
	}
	d := DTMF(x, rate)
	add(d)
	if p := packets(x, rate); len(p) > 0 {
		for i := range p {
			add(&p[i])
		}
		return
	}
	if d == nil {
		wide, more := thin(full, most, 20000)
		list := beepsOf(wide, more)
		named := name(list)
		if named != nil && named.Score > 2 {
			add(named)
			return
		}
		m := Modem(x, rate)
		k := Morse(wide, more)
		if len(k) == 0 && most > more {
			for _, f := range peaks(full, most, 3) {
				if f > float64(more)*.4 { // too high for what is left
					k = Morse(full, most)
					break
				}
			}
		}
		switch {
		case len(k) > 0 && (m == nil || m.Data != nil || k[0].Score > m.Score+.4):
			for i := range k {
				add(&k[i])
			}
		case m != nil && (named == nil || m.Score > named.Score):
			add(m)
		default:
			if p := psk31(x, rate); p != nil {
				add(p)
			} else {
				add(named)
			}
		}
	}
	return
}

// high is how much of the sound is above what people hear, and where.
func high(x []float32, rate int) (share, loudest float64) {
	if rate < 38000 || len(x) < 4096 {
		return
	}
	s := spectrum(x, 4096)
	from := 17500 * 4096 / rate
	all, up, top := 0.0, 0.0, 0.0
	for i, v := range s[4:] {
		if i += 4; i >= from {
			if up += v; v > top {
				top, loudest = v, float64(i)*float64(rate)/4096
			}
		}
		all += v
	}
	floor := up / float64(len(s)-from)
	if top < 12*floor || up/all < 1e-7 {
		return 0, 0
	}
	return up / all, loudest
}

// Report looks for messages in every channel, and in what sets the first two
// apart.
func Report(data [][]float32, rate int) (out []stego.Finding) {
	defer debug.SetGCPercent(debug.SetGCPercent(30)) // a browser gives little room
	if len(data) == 0 || len(data[0]) == 0 || rate <= 0 {
		return nil
	}
	if len(data) == 1 {
		out = look(data[0], rate, "")
	} else {
		l, r := data[0], data[1]
		same, turned, power, off := true, true, 0.0, 0.0
		diff := make([]float32, len(l))
		for i := range l {
			d, s := l[i]-r[i], l[i]+r[i]
			same, turned = same && math.Abs(float64(d)) < 1e-6, turned && math.Abs(float64(s)) < 1e-4
			power += float64(l[i])*float64(l[i]) + float64(r[i])*float64(r[i])
			off += float64(d) * float64(d) / 2
			diff[i] = d
		}
		switch {
		case same:
			out = append(look(l, rate, ""), stego.Finding{Title: "Left and right are the same"})
		case turned:
			out = append(look(l, rate, ""), stego.Finding{Title: "Right is left turned upside down", Note: "Played together as one channel they cancel out to silence.", Look: true})
		default:
			seen := map[string]bool{}
			parts := [][]float32{l, r, diff}
			names := []string{"left", "right", "left minus right"}
			for c := 2; c < len(data); c++ {
				parts, names = append(parts, data[c]), append(names, fmt.Sprint(c+1))
			}
			for i, x := range parts {
				for _, f := range look(x, rate, names[i]) {
					if key := f.Title + f.Text; f.Text == "" && i > 1 || !seen[key] {
						if f.Data != nil && i == 2 && len(out) > 0 {
							continue // the same picture again
						}
						seen[key] = true
						out = append(out, f)
					}
				}
			}
			share := off / math.Max(power, 1e-12)
			note := "They are different recordings, or something was added to one of them."
			if share < .02 {
				note = "They are almost the same. What is left when one is taken from the other may be the message."
			}
			out = append(out, stego.Finding{Title: "Left and right differ", Note: note, Look: share < .02, Rows: [][2]string{{"Difference", fmt.Sprintf("%.3g%% of the sound", share*100)}}})
		}
	}
	for i, x := range data[:min(len(data), 2)] {
		if share, f := high(x, rate); share > 0 {
			out = append(out, stego.Finding{Title: "Something too high to hear", Look: true, Note: "Hear It Lower plays it slowed down.", Rows: [][2]string{{"Loudest At", fmt.Sprintf("%.1f kHz", f/1000)}}})
			if i == 0 {
				break
			}
		}
	}
	return out
}

// LowBits looks for data in the lowest bits of the samples.
func (s *Sound) LowBits() []stego.Finding {
	if s.Raw == nil {
		return nil
	}
	return stego.SearchSamples(s.lanes(), len(s.Raw), s.Bytes)
}

// lanes puts the low bytes of up to four channels side by side.
func (s *Sound) lanes() []byte {
	n := len(s.Raw[0])
	out := make([]byte, 4*n)
	for c, r := range s.Raw[:min(len(s.Raw), 4)] {
		for i, v := range r {
			out[4*i+c] = byte(v)
		}
	}
	return out
}

// Extract reads the lowest bits the way they are asked for. Channels are r for
// the first and g for the second.
func (s *Sound) Extract(o stego.Bits, limit int) []byte {
	if s.Raw == nil {
		return nil
	}
	if o.Channels == "bytes" {
		o.Channels = "i"
		return (&stego.Picture{W: len(s.Bytes), H: 1, Index: s.Bytes}).Extract(o, limit)
	}
	return (&stego.Picture{W: len(s.Raw[0]), H: 1, Pix: s.lanes()}).Extract(o, limit)
}
