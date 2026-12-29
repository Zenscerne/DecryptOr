package stego

import (
	"bytes"
	_ "embed"
	"errors"
	"math/big"
	"slices"
	"strings"
	"sync"
)

// gifshuffle hides a message in the order of a GIF's colours. The method, the
// ICE cipher and the letter codes are from gifshuffle 2.0 by Matthew Kwan, which
// is in the public domain.

//go:embed data_huff.txt
var huffText string

var huffCodes = sync.OnceValue(func() map[string]byte {
	m := map[string]byte{}
	for i, c := range strings.Fields(huffText) {
		m[c] = byte(i)
	}
	return m
})

// GIFColours returns the colours a GIF shares between its frames.
func GIFColours(b []byte) ([][3]byte, error) {
	if len(b) < 13 || !bytes.HasPrefix(b, []byte("GIF8")) {
		return nil, errors.New("not a GIF")
	}
	if b[10]&0x80 == 0 {
		return nil, errors.New("this GIF has no shared colours, so nothing can be hidden in their order")
	}
	n := 2 << (b[10] & 7)
	if len(b) < 13+3*n {
		return nil, errors.New("the GIF is cut short")
	}
	out := make([][3]byte, n)
	for i := range out {
		copy(out[i][:], b[13+3*i:])
	}
	return out, nil
}

// Shuffled is one way of reading the order of the colours.
type Shuffled struct {
	Data       []byte
	Compressed bool
	Version1   bool
	LeftOver   int // bits that didn't make a whole letter; more than two means it was read wrongly
}

// GIFShuffle reads the order of the colours, with an optional password.
func GIFShuffle(b []byte, password string) ([]Shuffled, error) {
	all, err := GIFColours(b)
	if err != nil {
		return nil, err
	}
	var cols [][3]byte
	for _, c := range all {
		if !slices.Contains(cols, c) {
			cols = append(cols, c)
		}
	}
	var out []Shuffled
	versions := []bool{false}
	var key *iceKey
	if password != "" {
		key = iceFrom(password)
		versions = []bool{false, true} // version 1 sorted the colours as they are
	}
	for _, v1 := range versions {
		bits := orderBits(cols, key, v1)
		if len(bits) == 0 {
			return nil, errors.New("the colours are in their usual order")
		}
		if key != nil {
			bits = key.decrypt(bits)
		}
		out = append(out, plainBits(bits, v1), huffBits(bits, v1))
	}
	return out, nil
}

// orderBits turns the order into a number, and that into bits, lowest first.
// The highest one only marks the end.
func orderBits(cols [][3]byte, key *iceKey, v1 bool) []byte {
	type col struct {
		pos  int
		sort [8]byte
	}
	list := make([]col, len(cols))
	for i, c := range cols {
		list[i].pos = i
		copy(list[i].sort[:], c[:])
		if key != nil && !v1 {
			list[i].sort = key.encrypt(list[i].sort)
		}
	}
	slices.SortFunc(list, func(a, b col) int { return bytes.Compare(a.sort[:], b.sort[:]) })
	n := new(big.Int)
	for i := 0; i < len(list)-1; i++ {
		p := list[i].pos
		n.Mul(n, big.NewInt(int64(len(list)-i)))
		n.Add(n, big.NewInt(int64(p)))
		for j := i + 1; j < len(list); j++ {
			if list[j].pos > p {
				list[j].pos--
			}
		}
	}
	if n.BitLen() < 2 {
		return nil
	}
	out := make([]byte, n.BitLen()-1)
	for i := range out {
		out[i] = byte(n.Bit(i))
	}
	return out
}

func plainBits(bits []byte, v1 bool) Shuffled {
	s := Shuffled{Version1: v1, LeftOver: len(bits) % 8}
	for i := 0; i+8 <= len(bits); i += 8 {
		v := byte(0)
		for _, b := range bits[i : i+8] {
			v = v<<1 | b
		}
		s.Data = append(s.Data, v)
	}
	return s
}

func huffBits(bits []byte, v1 bool) Shuffled {
	s := Shuffled{Compressed: true, Version1: v1}
	codes := huffCodes()
	var cur []byte
	for _, b := range bits {
		cur = append(cur, '0'+b)
		if v, ok := codes[string(cur)]; ok {
			s.Data = append(s.Data, v)
			cur = cur[:0]
		}
	}
	s.LeftOver = len(cur)
	return s
}

// ---- ICE ----

type iceKey struct {
	sched [][3]uint32
	iv    [8]byte
}

var (
	iceMod = [4][4]uint32{{333, 313, 505, 369}, {379, 375, 319, 391}, {361, 445, 451, 397}, {397, 425, 395, 505}}
	iceXor = [4][4]uint32{{0x83, 0x85, 0x9b, 0xcd}, {0xcc, 0xa7, 0xad, 0x41}, {0x4b, 0x2e, 0xd4, 0x33}, {0xea, 0xcb, 0x2e, 0x04}}
	icePos = [32]uint32{0x1, 0x80, 0x400, 0x2000, 0x80000, 0x200000, 0x1000000, 0x40000000, 0x8, 0x20, 0x100, 0x4000, 0x10000, 0x800000, 0x4000000, 0x20000000,
		0x4, 0x10, 0x200, 0x8000, 0x20000, 0x400000, 0x8000000, 0x10000000, 0x2, 0x40, 0x800, 0x1000, 0x40000, 0x100000, 0x2000000, 0x80000000}
	iceRot = [16]int{0, 1, 2, 3, 2, 1, 3, 0, 1, 3, 2, 0, 3, 1, 0, 2}
)

var iceBoxes = sync.OnceValue(func() *[4][1024]uint32 {
	mul := func(a, b, m uint32) (r uint32) {
		for ; b > 0; b >>= 1 {
			if b&1 == 1 {
				r ^= a
			}
			if a <<= 1; a >= 256 {
				a ^= m
			}
		}
		return
	}
	var t [4][1024]uint32
	for i := range uint32(1024) {
		col, row := i>>1&0xff, i&1|i&0x200>>8
		for k := range 4 {
			b, m := col^iceXor[k][row], iceMod[k][row]
			x := mul(b, b, m)
			x = mul(b, x, m)
			x = mul(x, x, m)
			x = mul(b, x, m) << (24 - 8*k)
			for p := range 32 {
				if x>>p&1 == 1 {
					t[k][i] |= icePos[p]
				}
			}
		}
	}
	return &t
})

func iceFrom(password string) *iceKey {
	level := min(max((len(password)*7+63)/64, 1), 128)
	buf := make([]byte, 1032)
	for i, k := 0, 0; k < len(password) && i <= 8184; i, k = i+7, k+1 {
		c := password[k] & 0x7f
		switch at, bit := i/8, i&7; bit {
		case 0:
			buf[at] = c << 1
		case 1:
			buf[at] |= c
		default:
			buf[at] |= c >> (bit - 1)
			buf[at+1] = c << (9 - bit)
		}
	}
	k := &iceKey{sched: make([][3]uint32, level*16)}
	for i := range level {
		var kb [4]uint16
		for j := range 4 {
			kb[3-j] = uint16(buf[i*8+j*2])<<8 | uint16(buf[i*8+j*2+1])
		}
		build := func(n int, rot []int) {
			for r, kr := range rot {
				for j := range 15 {
					for q := range 4 {
						c := &kb[(kr+q)&3]
						bit := *c & 1
						sk := &k.sched[n+r][j%3]
						*sk = *sk<<1 | uint32(bit)
						*c = *c>>1 | (bit^1)<<15
					}
				}
			}
		}
		build(i*8, iceRot[:8])
		build(level*16-8-i*8, iceRot[8:])
	}
	k.iv = k.encrypt([8]byte(buf[:8]))
	return k
}

func (k *iceKey) encrypt(p [8]byte) (c [8]byte) {
	t := iceBoxes()
	f := func(p uint32, s [3]uint32) uint32 {
		tl := p>>16&0x3ff | (p>>14|p<<18)&0xffc00
		tr := p&0x3ff | p<<2&0xffc00
		al := s[2] & (tl ^ tr)
		ar := al ^ tr ^ s[1]
		al ^= tl ^ s[0]
		return t[0][al>>10] | t[1][al&0x3ff] | t[2][ar>>10] | t[3][ar&0x3ff]
	}
	l := uint32(p[0])<<24 | uint32(p[1])<<16 | uint32(p[2])<<8 | uint32(p[3])
	r := uint32(p[4])<<24 | uint32(p[5])<<16 | uint32(p[6])<<8 | uint32(p[7])
	for i := 0; i < len(k.sched); i += 2 {
		l ^= f(r, k.sched[i])
		r ^= f(l, k.sched[i+1])
	}
	for i := range 4 {
		c[i], c[4+i] = byte(r>>(24-8*i)), byte(l>>(24-8*i))
	}
	return
}

func (k *iceKey) decrypt(bits []byte) []byte {
	iv := k.iv
	out := make([]byte, len(bits))
	for i, b := range bits {
		c := k.encrypt(iv)
		out[i] = b ^ c[0]>>7
		for j := range iv {
			iv[j] <<= 1
			if j < 7 {
				iv[j] |= iv[j+1] >> 7
			}
		}
		iv[7] |= b
	}
	return out
}
