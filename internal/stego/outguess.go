package stego

import (
	"crypto/md5"
	"errors"
	"sync"
)

// OutGuess hides a message in the lowest bits of a JPEG's coefficients, at
// places picked by a key. This reads what versions 0.2 to 0.4 wrote. It follows
// OutGuess by Niels Provos and others (BSD licence, see NOTICE).

// DefaultKey is what OutGuess uses when it isn't given a key.
const DefaultKey = "Default key"

type arc4 struct {
	s    [256]byte
	i, j byte
}

func newArc4(kind, key string) *arc4 {
	a := &arc4{}
	for i := range a.s {
		a.s[i] = byte(i)
	}
	d := md5.Sum([]byte(kind + key))
	a.stir(d[:])
	return a
}

func (a *arc4) stir(d []byte) {
	a.i--
	for n := range 256 {
		a.i++
		si := a.s[a.i]
		a.j += si + d[n%len(d)]
		a.s[a.i], a.s[a.j] = a.s[a.j], si
	}
}

func (a *arc4) next() byte {
	a.i++
	si := a.s[a.i]
	a.j += si
	sj := a.s[a.j]
	a.s[a.i], a.s[a.j] = sj, si
	return a.s[si+sj]
}

func (a *arc4) word() uint32 {
	return uint32(a.next())<<24 | uint32(a.next())<<16 | uint32(a.next())<<8 | uint32(a.next())
}

// usable collects the bits OutGuess could have changed.
func (j *JPEG) usable() []byte {
	var out []byte
	for _, b := range j.order {
		for _, v := range b {
			if v&1 != v {
				out = append(out, byte(v&1))
			}
		}
	}
	return out
}

var golay = sync.OnceValue(func() *[2048]uint32 {
	var t [2048]uint32
	for a := range 23 {
		t[syndrome(1<<a)] = 1 << a
		for b := range a {
			t[syndrome(1<<a|1<<b)] = 1<<a | 1<<b
			for c := range b {
				e := uint32(1<<a | 1<<b | 1<<c)
				t[syndrome(e)] = e
			}
		}
	}
	return &t
})

func syndrome(p uint32) uint32 {
	for b := 22; b >= 11; b-- {
		if p&(1<<b) != 0 {
			p ^= 0xc75 << (b - 11)
		}
	}
	return p
}

func ungolay(b []byte) ([]byte, bool) {
	t := golay()
	want := len(b) * 12 / 23
	var in, out uint64
	inN, outN, i := 0, 0, 0
	data := make([]byte, 0, want+2)
	for i < len(b) && len(data) < want {
		for inN < 23 {
			if i < len(b) {
				in |= uint64(b[i]) << inN
			} else { // the original reads on past the end here; those bits are padding
				in |= 0
			}
			i++
			inN += 8
		}
		w := uint32(in & 0x7fffff)
		out |= uint64((w^t[syndrome(w)])>>11) << outN
		outN += 12
		in >>= 23
		inN -= 23
		for outN >= 8 && len(data) < want {
			data = append(data, byte(out))
			out >>= 8
			outN -= 8
		}
	}
	if len(data) == 0 {
		return nil, false
	}
	n := int(data[len(data)-1])
	if n > 2 || len(data) < n+1 {
		return nil, false
	}
	for k := n; k >= 0; k-- {
		if int(data[len(data)-1-n+k]) != k {
			return nil, false
		}
	}
	return data[:len(data)-n-1], true
}

// OutGuess extracts the message hidden with this key. corrected is for messages
// that were hidden with error correction (-e).
func OutGuess(j *JPEG, key string, corrected bool) ([]byte, error) {
	if j.Progressive {
		return nil, errors.New("OutGuess doesn't write progressive JPEGs, so nothing is hidden this way")
	}
	bits := j.usable()
	n := len(bits)
	seeds, crypt := newArc4("Seeding", key), newArc4("Encryption", key)
	skip := uint32(32)
	at := int(seeds.word() % skip)
	read := func() (v byte, ok bool) {
		for w := range 8 {
			if at >= n {
				return 0, false
			}
			v |= bits[at] << w
			at += int(seeds.word()%skip) + 1
		}
		return v, true
	}
	headLen := 4
	if corrected {
		headLen = (6*8/12*23 + 7) / 8
	}
	head := make([]byte, headLen)
	short := errors.New("nothing is hidden with this key")
	for i := range head {
		v, ok := read()
		if !ok {
			return nil, short
		}
		head[i] = v ^ crypt.next()
	}
	if corrected {
		var ok bool
		if head, ok = ungolay(head); !ok || len(head) != 4 {
			return nil, short
		}
	}
	size := int(head[2]) | int(head[3])<<8
	if size == 0 || size > (n+7)/8 {
		return nil, short
	}
	seeds.stir(head[:2])
	out := make([]byte, 0, size)
	crypt = newArc4("Encryption", key) // the message starts the key stream again
	for left := size; left > 0; left-- {
		rest := n - at
		adj := float32(2)
		if rest <= n/32 {
			adj = 2 - float32(n/32-rest)/float32(n/32)
		}
		skip = uint32(int64(float32(adj*float32(rest)) / float32(8*left)))
		if skip == 0 {
			return nil, short
		}
		v, ok := read()
		if !ok {
			return nil, short
		}
		out = append(out, v^crypt.next())
	}
	if corrected {
		dec, ok := ungolay(out)
		if !ok {
			return nil, short
		}
		out = dec
	}
	return out, nil
}
