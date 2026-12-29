package stego

import (
	"errors"
)

// JPEG is what a JPEG file holds before it is turned into pixels. The numbers
// in Blocks are exactly those in the file, which is where OutGuess hides things.
type JPEG struct {
	W, H        int
	Progressive bool
	Comps       []jpegComp
	order       []*[64]int16 // blocks in the order they were read, without the padding
}

type jpegComp struct {
	id, h, v int
	bw, bh   int // blocks across and down, including the padding
	rw, rh   int // without it
	Blocks   [][64]int16
	dc, ac   int
}

type huffTable struct {
	quick  [512]uint16 // length<<8 | value, for codes of up to 9 bits
	max    [18]int32
	delta  [18]int32
	values []byte
	ok     bool
}

var zigzag = [64]int{0, 1, 8, 16, 9, 2, 3, 10, 17, 24, 32, 25, 18, 11, 4, 5, 12, 19, 26, 33, 40, 48, 41, 34, 27, 20, 13, 6, 7, 14, 21, 28,
	35, 42, 49, 56, 57, 50, 43, 36, 29, 22, 15, 23, 30, 37, 44, 51, 58, 59, 52, 45, 38, 31, 39, 46, 53, 60, 61, 54, 47, 55, 62, 63}

func newHuff(counts, values []byte) *huffTable {
	t := &huffTable{values: values, ok: true}
	code, k := int32(0), int32(0)
	for l := 1; l <= 16; l++ {
		t.delta[l] = k - code
		for range counts[l-1] {
			if l <= 9 && int(k) < len(values) {
				base := code << (9 - l)
				for i := range int32(1) << (9 - l) {
					if base+i < 512 {
						t.quick[base+i] = uint16(l)<<8 | uint16(values[k])
					}
				}
			}
			code++
			k++
		}
		t.max[l] = code<<(16-l) - 1
		code <<= 1
	}
	t.max[17] = 1 << 30
	return t
}

var errJPEG = errors.New("the JPEG data is damaged")

type bitReader struct {
	b    []byte
	pos  int
	acc  uint32
	n    int
	over int // bits read past the end
}

func (r *bitReader) fill() {
	for r.n <= 24 {
		c := uint32(0)
		if r.pos < len(r.b) {
			c = uint32(r.b[r.pos])
			if c == 0xff {
				if r.pos+1 < len(r.b) && r.b[r.pos+1] == 0 {
					r.pos += 2
				} else { // a marker: the data ends here
					c = 0
					r.over += 8
				}
			} else {
				r.pos++
			}
		} else {
			r.over += 8
		}
		r.acc |= c << (24 - r.n)
		r.n += 8
	}
}

func (r *bitReader) take(n int) int {
	if n == 0 {
		return 0
	}
	if r.n < n {
		r.fill()
	}
	v := r.acc >> (32 - n)
	r.acc <<= n
	r.n -= n
	return int(v)
}

func (r *bitReader) huff(t *huffTable) (int, error) {
	if r.n < 16 {
		r.fill()
	}
	if q := t.quick[r.acc>>23]; q != 0 {
		l := int(q >> 8)
		r.acc <<= l
		r.n -= l
		return int(q & 255), nil
	}
	top := int32(r.acc >> 16)
	for l := 10; l <= 16; l++ {
		if top <= t.max[l] {
			i := top>>(16-l) + t.delta[l]
			if i < 0 || int(i) >= len(t.values) {
				return 0, errJPEG
			}
			r.acc <<= l
			r.n -= l
			return int(t.values[i]), nil
		}
	}
	return 0, errJPEG
}

func extend(v, n int) int {
	if n > 0 && v < 1<<(n-1) {
		return v - 1<<n + 1
	}
	return v
}

// ReadJPEG reads the coefficients. Data that breaks off gives what came before.
func ReadJPEG(b []byte) (*JPEG, error) {
	if len(b) < 4 || b[0] != 0xff || b[1] != 0xd8 {
		return nil, errors.New("not a JPEG")
	}
	j := &JPEG{}
	var dcT, acT [4]*huffTable
	restart := 0
	for p := 2; p+4 <= len(b); {
		if b[p] != 0xff {
			p++
			continue
		}
		m := b[p+1]
		if m == 0xff || m == 0 || m >= 0xd0 && m <= 0xd8 {
			p++
			if m != 0xff {
				p++
			}
			continue
		}
		if m == 0xd9 {
			break
		}
		n := int(b[p+2])<<8 | int(b[p+3])
		if n < 2 || p+2+n > len(b) {
			break
		}
		seg := b[p+4 : p+2+n]
		p += 2 + n
		switch m {
		case 0xc4:
			for len(seg) >= 17 {
				total := 0
				for _, c := range seg[1:17] {
					total += int(c)
				}
				if len(seg) < 17+total || seg[0]&15 > 3 {
					return nil, errJPEG
				}
				t := newHuff(seg[1:17], seg[17:17+total])
				if seg[0]>>4 == 0 {
					dcT[seg[0]&15] = t
				} else {
					acT[seg[0]&15] = t
				}
				seg = seg[17+total:]
			}
		case 0xc0, 0xc1, 0xc2:
			if len(seg) < 6 || len(j.Comps) > 0 {
				return nil, errJPEG
			}
			j.Progressive = m == 0xc2
			j.H, j.W = int(seg[1])<<8|int(seg[2]), int(seg[3])<<8|int(seg[4])
			nc := int(seg[5])
			if len(seg) < 6+3*nc || nc == 0 || nc > 4 || j.W == 0 || j.H == 0 || j.W*j.H > 200e6 {
				return nil, errJPEG
			}
			hm, vm := 1, 1
			for i := range nc {
				c := jpegComp{id: int(seg[6+3*i]), h: int(seg[7+3*i] >> 4), v: int(seg[7+3*i] & 15)}
				if c.h == 0 || c.v == 0 || c.h > 4 || c.v > 4 {
					return nil, errJPEG
				}
				hm, vm = max(hm, c.h), max(vm, c.v)
				j.Comps = append(j.Comps, c)
			}
			for i := range j.Comps {
				c := &j.Comps[i]
				c.bw, c.bh = (j.W+8*hm-1)/(8*hm)*c.h, (j.H+8*vm-1)/(8*vm)*c.v
				c.Blocks = make([][64]int16, c.bw*c.bh)
				c.rw = (j.W*c.h + hm*8 - 1) / (hm * 8)
				c.rh = (j.H*c.v + vm*8 - 1) / (vm * 8)
			}
		case 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf:
			return nil, errors.New("this kind of JPEG (lossless or arithmetic) isn't supported")
		case 0xdd:
			if len(seg) >= 2 {
				restart = int(seg[0])<<8 | int(seg[1])
			}
		case 0xda:
			if len(j.Comps) == 0 || len(seg) < 1 || len(seg) < 4+2*int(seg[0]) {
				return nil, errJPEG
			}
			used, err := j.scan(seg, b[p:], restart, dcT, acT)
			p += used
			if err != nil {
				if len(j.order) > 0 {
					return j, nil
				}
				return nil, err
			}
		}
	}
	if len(j.Comps) == 0 {
		return nil, errJPEG
	}
	return j, nil
}

func (j *JPEG) scan(head, data []byte, restart int, dcT, acT [4]*huffTable) (int, error) {
	n := int(head[0])
	var comps []*jpegComp
	for i := range n {
		found := false
		for k := range j.Comps {
			if c := &j.Comps[k]; c.id == int(head[1+2*i]) {
				c.dc, c.ac = int(head[2+2*i]>>4)&3, int(head[2+2*i]&3)
				comps = append(comps, c)
				found = true
				break
			}
		}
		if !found {
			return 0, errJPEG
		}
	}
	ss, se, ah, al := int(head[1+2*n]), int(head[2+2*n]), int(head[3+2*n]>>4), int(head[3+2*n]&15)
	if !j.Progressive {
		ss, se, ah, al = 0, 63, 0, 0
	}
	if ss > se || se > 63 || al > 13 {
		return 0, errJPEG
	}
	r := &bitReader{b: data}
	pred := make([]int, n)
	eob := 0
	block := func(ci int, c *jpegComp, b *[64]int16) error {
		k := ss
		if ss == 0 {
			t := dcT[c.dc]
			if ah > 0 {
				if r.take(1) == 1 {
					b[0] |= 1 << al
				}
			} else {
				if t == nil {
					return errJPEG
				}
				s, err := r.huff(t)
				if err != nil || s > 15 {
					return errJPEG
				}
				pred[ci] += extend(r.take(s), s)
				b[0] = int16(pred[ci] << al)
			}
			k = 1
			if j.Progressive {
				return nil
			}
		}
		t := acT[c.ac]
		if t == nil {
			return errJPEG
		}
		if ah == 0 {
			if eob > 0 {
				eob--
				return nil
			}
			for ; k <= se; k++ {
				rs, err := r.huff(t)
				if err != nil {
					return err
				}
				run, s := rs>>4, rs&15
				if s == 0 {
					if run == 15 {
						k += 15
						continue
					}
					if j.Progressive && run > 0 {
						eob = 1<<run + r.take(run) - 1
					}
					break
				}
				k += run
				if k > 63 {
					return errJPEG
				}
				b[zigzag[k]] = int16(extend(r.take(s), s) << al)
			}
			return nil
		}
		// Refinement: one more bit for each number that is already there.
		one := int16(1) << al
		fix := func(z int) {
			if r.take(1) == 1 && b[z]&one == 0 {
				if b[z] >= 0 {
					b[z] += one
				} else {
					b[z] -= one
				}
			}
		}
		if eob == 0 {
			for ; k <= se; k++ {
				rs, err := r.huff(t)
				if err != nil {
					return err
				}
				run, s, v := rs>>4, rs&15, int16(0)
				if s == 0 {
					if run < 15 {
						eob = 1<<run + r.take(run)
						break
					}
				} else if v = one; r.take(1) == 0 {
					v = -one
				}
				for ; k <= se; k++ {
					z := zigzag[k]
					if b[z] != 0 {
						fix(z)
					} else if run == 0 {
						break
					} else {
						run--
					}
				}
				if v != 0 && k <= 63 {
					b[zigzag[k]] = v
				}
			}
		}
		if eob > 0 {
			for ; k <= se; k++ {
				if z := zigzag[k]; b[z] != 0 {
					fix(z)
				}
			}
			eob--
		}
		return nil
	}
	hm, vm := 1, 1
	for i := range j.Comps {
		hm, vm = max(hm, j.Comps[i].h), max(vm, j.Comps[i].v)
	}
	across, down := (j.W+8*hm-1)/(8*hm), (j.H+8*vm-1)/(8*vm)
	if n == 1 { // blocks one after another, without the padding
		across, down = comps[0].rw, comps[0].rh
	}
	count := 0
	for my := range down {
		for mx := range across {
			if restart > 0 && count > 0 && count%restart == 0 {
				r.acc, r.n = 0, 0
				for r.pos+1 < len(data) && !(data[r.pos] == 0xff && data[r.pos+1] >= 0xd0 && data[r.pos+1] <= 0xd7) {
					r.pos++
				}
				r.pos += 2
				r.over = 0
				clear(pred)
				eob = 0
			}
			count++
			if r.over > 64 {
				return r.pos, errJPEG
			}
			for ci, c := range comps {
				if n == 1 {
					if err := block(0, c, &c.Blocks[my*c.bw+mx]); err != nil {
						return r.pos, err
					}
					j.order = append(j.order, &c.Blocks[my*c.bw+mx])
					continue
				}
				for y := range c.v {
					for x := range c.h {
						by, bx := my*c.v+y, mx*c.h+x
						b := &c.Blocks[by*c.bw+bx]
						if err := block(ci, c, b); err != nil {
							return r.pos, err
						}
						if by < c.rh && bx < c.rw {
							j.order = append(j.order, b)
						}
					}
				}
			}
		}
	}
	for r.pos+1 < len(data) && !(data[r.pos] == 0xff && data[r.pos+1] != 0 && (data[r.pos+1] < 0xd0 || data[r.pos+1] > 0xd7)) {
		r.pos++
	}
	return r.pos, nil
}
