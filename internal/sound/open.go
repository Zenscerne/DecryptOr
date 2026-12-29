// Package sound looks for messages in recordings.
package sound

import (
	"bytes"
	"encoding/binary"
	"errors"
	"math"
)

// Sound is a recording. Data has the channels one after another.
type Sound struct {
	Format string
	Rate   int
	Bits   int
	Data   [][]float32
	Raw    [][]int32 // the exact numbers, when the format keeps them
	Bytes  []byte    // the samples as they are in a WAV file
}

const maxSamples = 200e6

// Open reads WAV, AIFF and FLAC, the formats that keep every bit.
func Open(b []byte) (*Sound, error) {
	switch {
	case len(b) > 12 && (string(b[:4]) == "RIFF" || string(b[:4]) == "RF64") && string(b[8:12]) == "WAVE":
		return openWAV(b)
	case len(b) > 12 && string(b[:4]) == "FORM" && (string(b[8:12]) == "AIFF" || string(b[8:12]) == "AIFC"):
		return openAIFF(b)
	case bytes.HasPrefix(b, []byte("fLaC")):
		return openFLAC(b)
	}
	return nil, errors.New("not a WAV, AIFF or FLAC file")
}

func (s *Sound) fromRaw() {
	k := float32(1 / math.Pow(2, float64(s.Bits-1)))
	s.Data = make([][]float32, len(s.Raw))
	for c, r := range s.Raw {
		s.Data[c] = make([]float32, len(r))
		for i, v := range r {
			s.Data[c][i] = float32(v) * k
		}
	}
}

func openWAV(b []byte) (*Sound, error) {
	o := binary.LittleEndian
	s := &Sound{Format: "WAV"}
	kind, ch, block := 0, 0, 0
	for p := 12; p+8 <= len(b); {
		k, n := string(b[p:p+4]), int(o.Uint32(b[p+4:]))
		d := b[p+8 : min(max(p+8+n, p+8), len(b))]
		if k == "fmt " && len(d) >= 16 {
			kind, ch, s.Rate, block, s.Bits = int(o.Uint16(d)), int(o.Uint16(d[2:])), int(o.Uint32(d[4:])), int(o.Uint16(d[12:])), int(o.Uint16(d[14:]))
			if kind == 0xfffe && len(d) >= 26 {
				kind = int(o.Uint16(d[24:]))
			}
		}
		if k == "data" {
			if n == 0 || n == 0xffffffff {
				d = b[p+8:]
			}
			if ch == 0 || ch > 32 || block == 0 || s.Rate <= 0 {
				return nil, errors.New("the WAV file is damaged")
			}
			s.Bytes = d
			w := block / ch
			if len(d)/max(w, 1) > maxSamples {
				return nil, errors.New("the recording is too long")
			}
			frames := len(d) / block
			switch {
			case kind == 1 && w >= 1 && w <= 4:
				s.Bits = w * 8
				s.Raw = make([][]int32, ch)
				for c := range s.Raw {
					s.Raw[c] = make([]int32, frames)
					for i := range frames {
						q := d[i*block+c*w:]
						switch w {
						case 1:
							s.Raw[c][i] = int32(q[0]) - 128
						case 2:
							s.Raw[c][i] = int32(int16(o.Uint16(q)))
						case 3:
							s.Raw[c][i] = int32(uint32(q[0])<<8|uint32(q[1])<<16|uint32(q[2])<<24) >> 8
						case 4:
							s.Raw[c][i] = int32(o.Uint32(q))
						}
					}
				}
				s.fromRaw()
			case kind == 3 && (w == 4 || w == 8):
				s.Data = make([][]float32, ch)
				for c := range s.Data {
					s.Data[c] = make([]float32, frames)
					for i := range frames {
						if q := d[i*block+c*w:]; w == 4 {
							s.Data[c][i] = math.Float32frombits(o.Uint32(q))
						} else {
							s.Data[c][i] = float32(math.Float64frombits(o.Uint64(q)))
						}
					}
				}
			case (kind == 6 || kind == 7) && w == 1:
				s.Data = make([][]float32, ch)
				for c := range s.Data {
					s.Data[c] = make([]float32, frames)
					for i := range frames {
						s.Data[c][i] = law(d[i*block+c], kind == 6)
					}
				}
			default:
				return nil, errors.New("this kind of WAV can't be read here")
			}
			return s, nil
		}
		p += 8 + n + n&1
		if n < 0 {
			break
		}
	}
	return nil, errors.New("the WAV file has no sound in it")
}

func law(v byte, a bool) float32 {
	if a {
		v ^= 0x55
		e, m := int(v>>4&7), int(v&15)
		x := m<<4 + 8
		if e > 0 {
			x = (x + 0x100) << (e - 1)
		}
		if v&0x80 == 0 {
			x = -x
		}
		return float32(x) / 32768
	}
	v = ^v
	x := (int(v&15)<<3+0x84)<<(v>>4&7) - 0x84
	if v&0x80 != 0 {
		x = -x
	}
	return float32(x) / 32768
}

func openAIFF(b []byte) (*Sound, error) {
	o := binary.BigEndian
	s := &Sound{Format: "AIFF"}
	ch, little := 0, false
	for p := 12; p+8 <= len(b); {
		k, n := string(b[p:p+4]), int(o.Uint32(b[p+4:]))
		if n < 0 {
			break
		}
		d := b[p+8 : min(p+8+n, len(b))]
		p += 8 + n + n&1
		if k == "COMM" && len(d) >= 18 {
			ch, s.Bits = int(o.Uint16(d)), int(o.Uint16(d[6:]))
			s.Rate = int(math.Ldexp(float64(o.Uint64(d[10:])), int(o.Uint16(d[8:])&0x7fff)-16383-63))
			if len(d) >= 22 {
				switch string(d[18:22]) {
				case "NONE", "twos":
				case "sowt":
					little = true
				default:
					return nil, errors.New("this kind of AIFF can't be read here")
				}
			}
		}
		if k == "SSND" && len(d) > 8 && ch > 0 && ch < 33 {
			d = d[8:]
			w := (s.Bits + 7) / 8
			if w < 1 || w > 4 {
				break
			}
			frames := len(d) / (w * ch)
			s.Bits = w * 8
			s.Raw = make([][]int32, ch)
			for c := range s.Raw {
				s.Raw[c] = make([]int32, frames)
				for i := range frames {
					q := d[(i*ch+c)*w:]
					v := uint32(0)
					for j := range w {
						if little {
							v |= uint32(q[j]) << (8 * j)
						} else {
							v = v<<8 | uint32(q[j])
						}
					}
					s.Raw[c][i] = int32(v<<(32-8*w)) >> (32 - 8*w)
				}
			}
			s.fromRaw()
			return s, nil
		}
	}
	return nil, errors.New("the AIFF file has no sound in it")
}

// ---- FLAC ----

type bitsIn struct {
	b    []byte
	pos  int
	acc  uint64
	n    int
	over bool
}

func (r *bitsIn) take(k int) uint64 {
	if k == 0 {
		return 0
	}
	for r.n < k {
		c := uint64(0)
		if r.pos < len(r.b) {
			c = uint64(r.b[r.pos])
		} else {
			r.over = true
		}
		r.pos++
		r.acc = r.acc<<8 | c
		r.n += 8
	}
	r.n -= k
	v := r.acc >> r.n & (1<<k - 1)
	return v
}

func (r *bitsIn) signed(k int) int64 {
	v := int64(r.take(k))
	if k > 0 && v>>(k-1) != 0 {
		v -= 1 << k
	}
	return v
}

func (r *bitsIn) unary() (n int) {
	for r.take(1) == 0 && !r.over {
		n++
	}
	return
}

var errFLAC = errors.New("the FLAC file is damaged")

func openFLAC(b []byte) (*Sound, error) {
	s := &Sound{Format: "FLAC"}
	p := 4
	for {
		if p+4 > len(b) {
			return nil, errFLAC
		}
		last, kind, n := b[p]&0x80 != 0, b[p]&0x7f, int(b[p+1])<<16|int(b[p+2])<<8|int(b[p+3])
		p += 4
		if p+n > len(b) {
			return nil, errFLAC
		}
		if kind == 0 && n >= 18 {
			v := binary.BigEndian.Uint64(b[p+10:])
			s.Rate, s.Bits = int(v>>44), int(v>>36&31)+1
			s.Raw = make([][]int32, int(v>>41&7)+1)
			if v&(1<<36-1) > maxSamples {
				return nil, errors.New("the recording is too long")
			}
		}
		p += n
		if last {
			break
		}
	}
	if s.Rate == 0 || len(s.Raw) == 0 {
		return nil, errFLAC
	}
	r := &bitsIn{b: b, pos: p}
	for r.pos < len(b)-10 {
		if r.take(14) != 0x3ffe {
			break
		}
		r.take(2)
		bs, sr, ca, sz := r.take(4), r.take(4), int(r.take(4)), r.take(3)
		r.take(1)
		first := byte(r.take(8)) // the frame's number, written like a UTF-8 letter
		for m := byte(0x40); first&0x80 != 0 && first&m != 0; m >>= 1 {
			r.take(8)
		}
		size := 0
		switch {
		case bs == 1:
			size = 192
		case bs >= 2 && bs <= 5:
			size = 576 << (bs - 2)
		case bs == 6:
			size = int(r.take(8)) + 1
		case bs == 7:
			size = int(r.take(16)) + 1
		case bs >= 8:
			size = 256 << (bs - 8)
		}
		if sr == 12 {
			r.take(8)
		} else if sr == 13 || sr == 14 {
			r.take(16)
		}
		r.take(8)
		bits := s.Bits
		if sz > 0 {
			bits = [...]int{0, 8, 12, 0, 16, 20, 24, 32}[sz]
		}
		ch := ca + 1
		if ca >= 8 {
			ch = 2
		}
		if size == 0 || ch != len(s.Raw) || ca > 10 {
			break
		}
		sub := make([][]int64, ch)
		for c := range sub {
			w := bits
			if ca == 8 && c == 1 || ca == 9 && c == 0 || ca == 10 && c == 1 {
				w++
			}
			x, err := flacPart(r, size, w)
			if err != nil {
				if len(s.Raw[0]) > 0 {
					s.fromRaw()
					return s, nil
				}
				return nil, err
			}
			sub[c] = x
		}
		for i := range size {
			switch ca {
			case 8:
				sub[1][i] = sub[0][i] - sub[1][i]
			case 9:
				sub[0][i] += sub[1][i]
			case 10:
				m, d := sub[0][i]<<1|sub[1][i]&1, sub[1][i]
				sub[0][i], sub[1][i] = (m+d)>>1, (m-d)>>1
			}
		}
		for c := range sub {
			for _, v := range sub[c] {
				s.Raw[c] = append(s.Raw[c], int32(v))
			}
		}
		r.n -= r.n % 8
		r.take(16)
	}
	if len(s.Raw[0]) == 0 {
		return nil, errFLAC
	}
	s.fromRaw()
	return s, nil
}

func flacPart(r *bitsIn, size, w int) ([]int64, error) {
	r.take(1)
	kind := int(r.take(6))
	waste := 0
	if r.take(1) == 1 {
		waste = r.unary() + 1
		w -= waste
	}
	x := make([]int64, size)
	order := 0
	var coef []int64
	shift := 0
	switch {
	case kind == 0:
		v := r.signed(w)
		for i := range x {
			x[i] = v << waste
		}
		return x, nil
	case kind == 1:
		for i := range x {
			x[i] = r.signed(w) << waste
		}
		return x, nil
	case kind >= 8 && kind <= 12:
		order = kind - 8
		coef = [][]int64{{}, {1}, {2, -1}, {3, -3, 1}, {4, -6, 4, -1}}[order]
	case kind >= 32:
		order = kind - 31
	default:
		return nil, errFLAC
	}
	if order > size || w < 1 {
		return nil, errFLAC
	}
	for i := range order {
		x[i] = r.signed(w)
	}
	if kind >= 32 {
		prec := int(r.take(4)) + 1
		shift = int(r.signed(5))
		if shift < 0 {
			return nil, errFLAC
		}
		for range order {
			coef = append(coef, r.signed(prec))
		}
	}
	wide := 4 + int(r.take(2))
	if wide > 5 {
		return nil, errFLAC
	}
	parts := 1 << r.take(4)
	at := order
	for p := range parts {
		n := size / parts
		if p == 0 {
			n -= order
		}
		k := int(r.take(wide))
		if at+n > size || n < 0 || r.over {
			return nil, errFLAC
		}
		if k == 1<<wide-1 {
			raw := int(r.take(5))
			for range n {
				x[at] = r.signed(raw)
				at++
			}
			continue
		}
		for range n {
			v := uint64(r.unary())<<k | r.take(k)
			x[at] = int64(v>>1) ^ -int64(v&1)
			at++
		}
	}
	for i := order; i < size; i++ {
		s := int64(0)
		for j, c := range coef {
			s += c * x[i-1-j]
		}
		x[i] += s >> shift
	}
	if waste > 0 {
		for i := range x {
			x[i] <<= waste
		}
	}
	return x, nil
}
