// Package squash reads the LZMA files that hold the program's larger data.
// They are made by tools/pack.py.
package squash

import (
	"encoding/binary"
	"errors"
)

var errDamaged = errors.New("damaged data file")

const (
	states   = 12
	topValue = 1 << 24
	half     = 1 << 10
)

type prob = uint16

type lengths struct {
	choice, choice2 prob
	low, mid        [16][8]prob
	high            [256]prob
}

type reader struct {
	in          []byte
	at          int
	wide, code  uint32
	isMatch     [states][16]prob
	isRep       [states]prob
	isRepG0     [states]prob
	isRepG1     [states]prob
	isRepG2     [states]prob
	isRep0Long  [states][16]prob
	slots       [4][64]prob
	spec        [128]prob
	align       [16]prob
	match, rept lengths
	literal     []prob
}

func (r *reader) fill() {
	r.wide <<= 8
	r.code <<= 8
	if r.at < len(r.in) {
		r.code |= uint32(r.in[r.at])
	}
	r.at++
}

func (r *reader) bit(p *prob) uint32 {
	v := uint32(*p)
	part := r.wide >> 11 * v
	if r.code < part {
		r.wide = part
		*p = prob(v + (2048-v)>>5)
		if r.wide < topValue {
			r.fill()
		}
		return 0
	}
	r.wide -= part
	r.code -= part
	*p = prob(v - v>>5)
	if r.wide < topValue {
		r.fill()
	}
	return 1
}

func (r *reader) tree(p []prob) int {
	m := 1
	for m < len(p) {
		m = m<<1 | int(r.bit(&p[m]))
	}
	return m - len(p)
}

func (r *reader) length(l *lengths, pos int) int {
	if r.bit(&l.choice) == 0 {
		return r.tree(l.low[pos][:])
	}
	if r.bit(&l.choice2) == 0 {
		return 8 + r.tree(l.mid[pos][:])
	}
	return 16 + r.tree(l.high[:])
}

// Size is how much a file holds.
func Size(b []byte) int {
	if len(b) < 18 {
		return 0
	}
	return int(binary.LittleEndian.Uint64(b[5:]))
}

// Open unpacks a file.
func Open(b []byte) ([]byte, error) {
	n := Size(b)
	if n < 1 || n > 1<<30 {
		return nil, errDamaged
	}
	out := make([]byte, n)
	return out, Into(out, b, func(int) {})
}

// Into unpacks a file into out, which must have the right size. done is told
// now and then how much of it is ready.
func Into(out, b []byte, done func(n int)) error {
	if len(b) < 18 || len(out) != Size(b) || b[0] >= 9*5*5 {
		return errDamaged
	}
	d := int(b[0])
	lc, lp, pb := d%9, d/9%5, d/45
	r := &reader{in: b[13:], wide: 1<<32 - 1, literal: make([]prob, 0x300<<(lc+lp))}
	r.reset()
	for range 5 {
		r.code = r.code<<8 | uint32(r.in[r.at])
		r.at++
	}
	posMask, litMask := 1<<pb-1, 1<<lp-1
	at, state := 0, 0
	rep := [4]int{1, 1, 1, 1}
	next := 0
	for at < len(out) {
		if at >= next {
			if r.at > len(r.in)+8 {
				return errDamaged
			}
			done(at)
			next = at + 1<<18
		}
		pos := at & posMask
		if r.bit(&r.isMatch[state][pos]) == 0 {
			prev := 0
			if at > 0 {
				prev = int(out[at-1])
			}
			p := r.literal[0x300*((at&litMask)<<lc+prev>>(8-lc)):][:0x300]
			m := 1
			if state >= 7 {
				if rep[0] > at {
					return errDamaged
				}
				like := int(out[at-rep[0]])
				for m < 0x100 {
					want := like >> 7 & 1
					like <<= 1
					got := int(r.bit(&p[(1+want)<<8+m]))
					m = m<<1 | got
					if got != want {
						break
					}
				}
			}
			for m < 0x100 {
				m = m<<1 | int(r.bit(&p[m]))
			}
			out[at] = byte(m)
			at++
			switch {
			case state < 4:
				state = 0
			case state < 10:
				state -= 3
			default:
				state -= 6
			}
			continue
		}
		n := 0
		if r.bit(&r.isRep[state]) == 0 {
			rep[3], rep[2], rep[1] = rep[2], rep[1], rep[0]
			n = r.length(&r.match, pos)
			state = 7 + 3*btoi(state >= 7)
			{
				slot := r.tree(r.slots[min(n, 3)][:])
				far := slot
				if slot >= 4 {
					more := slot>>1 - 1
					far = (2 | slot&1) << more
					if slot < 14 {
						m, tree := 1, r.spec[far-slot:]
						for i := range more {
							v := int(r.bit(&tree[m]))
							m = m<<1 | v
							far |= v << i
						}
					} else {
						top := 0
						for range more - 4 {
							r.wide >>= 1
							v := 0
							if r.code >= r.wide {
								r.code -= r.wide
								v = 1
							}
							top = top<<1 | v
							if r.wide < topValue {
								r.fill()
							}
						}
						far += top << 4
						m := 1
						for i := range 4 {
							v := int(r.bit(&r.align[m]))
							m = m<<1 | v
							far |= v << i
						}
					}
				}
				rep[0] = far + 1
			}
		} else {
			if r.bit(&r.isRepG0[state]) == 0 {
				if r.bit(&r.isRep0Long[state][pos]) == 0 {
					if rep[0] > at {
						return errDamaged
					}
					out[at] = out[at-rep[0]]
					at++
					state = 9 + 2*btoi(state >= 7)
					continue
				}
			} else if r.bit(&r.isRepG1[state]) == 0 {
				rep[0], rep[1] = rep[1], rep[0]
			} else if r.bit(&r.isRepG2[state]) == 0 {
				rep[0], rep[1], rep[2] = rep[2], rep[0], rep[1]
			} else {
				rep[0], rep[1], rep[2], rep[3] = rep[3], rep[0], rep[1], rep[2]
			}
			n = r.length(&r.rept, pos)
			state = 8 + 3*btoi(state >= 7)
		}
		n += 2
		if rep[0] > at || at+n > len(out) {
			return errDamaged
		}
		if from := at - rep[0]; rep[0] >= n {
			copy(out[at:at+n], out[from:from+n])
		} else { // it overlaps itself
			for i := range n {
				out[at+i] = out[from+i]
			}
		}
		at += n
	}
	if r.at > len(r.in)+8 {
		return errDamaged
	}
	done(at)
	return nil
}

func (r *reader) reset() {
	set := func(p []prob) {
		for i := range p {
			p[i] = half
		}
	}
	for i := range states {
		set(r.isMatch[i][:])
		set(r.isRep0Long[i][:])
	}
	for _, p := range [][]prob{r.isRep[:], r.isRepG0[:], r.isRepG1[:], r.isRepG2[:], r.spec[:], r.align[:], r.literal} {
		set(p)
	}
	for i := range r.slots {
		set(r.slots[i][:])
	}
	for _, l := range []*lengths{&r.match, &r.rept} {
		l.choice, l.choice2 = half, half
		for i := range l.low {
			set(l.low[i][:])
			set(l.mid[i][:])
		}
		set(l.high[:])
	}
}

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}
