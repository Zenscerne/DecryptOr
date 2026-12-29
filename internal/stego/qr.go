package stego

import (
	"cmp"
	"slices"
	"strings"
	"unicode/utf8"
)

// QR is a code as squares: 0 is light, 1 is dark and 2 isn't known.
type QR struct {
	Size  int
	Cells []byte
}

// QRResult is one way a damaged code could read.
type QRResult struct {
	Text     string `json:"text"`
	Level    string `json:"level"` // how much of it can be repaired: L, M, Q or H
	Mask     int    `json:"mask"`
	Fixed    int    `json:"fixed"`   // bytes that were wrong
	Missing  int    `json:"missing"` // bytes that weren't known
	Partial  bool   `json:"partial"` // some of it couldn't be recovered; those bytes are shown as ?
	Cells    []byte `json:"cells,omitempty"`
	Mirrored bool   `json:"mirrored,omitempty"`
}

var (
	qrEach = [4][40]int{
		{7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30},
		{10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28},
		{13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30},
		{17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30}}
	qrBlocks = [4][40]int{
		{1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25},
		{1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49},
		{1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68},
		{1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81}}
)

// skeleton returns the squares every code of a size has in common, with 2 for
// the rest. The places for the format are 3.
func skeleton(n int) []byte {
	v := (n - 17) / 4
	g := make([]byte, n*n)
	for i := range g {
		g[i] = 2
	}
	set := func(x, y int, c byte) {
		if x >= 0 && y >= 0 && x < n && y < n {
			g[y*n+x] = c
		}
	}
	for i := range n {
		set(6, i, byte(1-i%2))
		set(i, 6, byte(1-i%2))
	}
	for _, c := range [][2]int{{3, 3}, {n - 4, 3}, {3, n - 4}} {
		for dy := -4; dy <= 4; dy++ {
			for dx := -4; dx <= 4; dx++ {
				d := max(max(dx, -dx), max(dy, -dy))
				set(c[0]+dx, c[1]+dy, byte(btoi(d != 2 && d != 4)))
			}
		}
	}
	if v >= 2 {
		k := v/7 + 2
		step := (v*4 + k*2 + 1) / (k*2 - 2) * 2
		if v == 32 {
			step = 26
		}
		at := []int{6}
		for i := k - 2; i >= 0; i-- {
			at = append(at, n-7-i*step)
		}
		for i, y := range at {
			for j, x := range at {
				if i == 0 && j == 0 || i == 0 && j == k-1 || i == k-1 && j == 0 {
					continue
				}
				for dy := -2; dy <= 2; dy++ {
					for dx := -2; dx <= 2; dx++ {
						set(x+dx, y+dy, byte(btoi(max(max(dx, -dx), max(dy, -dy)) != 1)))
					}
				}
			}
		}
	}
	for i := range 9 {
		if i != 6 {
			set(8, i, 3)
			set(i, 8, 3)
		}
		if i < 8 {
			set(n-1-i, 8, 3)
			set(8, n-1-i, 3)
		}
	}
	set(8, n-8, 1)
	if v >= 7 {
		r := v
		for range 12 {
			r = r<<1 ^ (r>>11)*0x1f25
		}
		b := v<<12 | r
		for i := range 18 {
			set(n-11+i%3, i/3, byte(b>>i&1))
			set(i/3, n-11+i%3, byte(b>>i&1))
		}
	}
	return g
}

func formatBits(level, mask int) int {
	d := [4]int{1, 0, 3, 2}[level]<<3 | mask
	r := d
	for range 10 {
		r = r<<1 ^ (r>>9)*0x537
	}
	return (d<<10 | r) ^ 0x5412
}

// formatCells lists where each of the 15 bits is written, twice.
func formatCells(n int) (a, b [15]int) {
	at := func(x, y int) int { return y*n + x }
	for i := range 6 {
		a[i] = at(8, i)
	}
	a[6], a[7], a[8] = at(8, 7), at(8, 8), at(7, 8)
	for i := 9; i < 15; i++ {
		a[i] = at(14-i, 8)
	}
	for i := range 8 {
		b[i] = at(n-1-i, 8)
	}
	for i := 8; i < 15; i++ {
		b[i] = at(8, n-15+i)
	}
	return
}

func masked(m, x, y int) bool {
	switch m {
	case 0:
		return (x+y)%2 == 0
	case 1:
		return y%2 == 0
	case 2:
		return x%3 == 0
	case 3:
		return (x+y)%3 == 0
	case 4:
		return (x/3+y/2)%2 == 0
	case 5:
		return x*y%2+x*y%3 == 0
	case 6:
		return (x*y%2+x*y%3)%2 == 0
	}
	return ((x+y)%2+x*y%3)%2 == 0
}

// path lists the squares that hold data, in reading order.
func path(n int, sk []byte) []int {
	var out []int
	up := true
	for r := n - 1; r > 0; r -= 2 {
		if r == 6 {
			r--
		}
		for i := range n {
			y := i
			if up {
				y = n - 1 - i
			}
			for x := r; x > r-2; x-- {
				if sk[y*n+x] == 2 {
					out = append(out, y*n+x)
				}
			}
		}
		up = !up
	}
	return out
}

// Repair reads a code with unknown or wrong squares. The best reading is first.
func (q QR) Repair() []QRResult {
	n := q.Size
	if n < 21 || n > 177 || (n-17)%4 != 0 || len(q.Cells) != n*n {
		return nil
	}
	out := q.repair()
	if len(out) == 0 || out[0].Partial {
		m := QR{n, make([]byte, n*n)}
		for i, c := range q.Cells {
			m.Cells[i%n*n+i/n] = c
		}
		if other := m.repair(); len(other) > 0 && !other[0].Partial {
			for i := range other {
				other[i].Mirrored = true
			}
			return other
		}
	}
	return out
}

func (q QR) repair() (out []QRResult) {
	n, v := q.Size, (q.Size-17)/4-1
	sk := skeleton(n)
	cells := path(n, sk)
	a, b := formatCells(n)
	type cand struct{ level, mask, off, seen int }
	var list []cand
	for l := range 4 {
		for m := range 8 {
			c := cand{level: l, mask: m}
			f := formatBits(l, m)
			for i := range 15 {
				for _, at := range [2]int{a[i], b[i]} {
					if x := q.Cells[at]; x < 2 {
						c.seen++
						c.off += btoi(int(x) != f>>i&1)
					}
				}
			}
			list = append(list, c)
		}
	}
	slices.SortStableFunc(list, func(a, b cand) int { return cmp.Compare(a.off, b.off) })
	for rank, c := range list {
		raw := make([]byte, len(cells)/8)
		lost := make([]bool, len(raw))
		for i := range len(raw) * 8 {
			x := q.Cells[cells[i]]
			if x == 2 {
				lost[i/8] = true
			} else if masked(c.mask, cells[i]%n, cells[i]/n) {
				x ^= 1
			}
			raw[i/8] = raw[i/8]<<1 | x&1
		}
		r, sure := unblock(raw, lost, v, c.level)
		if r == nil {
			continue
		}
		r.Level, r.Mask = "LMQH"[c.level:c.level+1], c.mask
		if !r.Partial && sure {
			r.Cells = q.redraw(sk, cells, r.Cells, c.level, c.mask)
			return []QRResult{*r}
		}
		if rank < 2 && c.off*4 < max(c.seen, 1) || !r.Partial { // otherwise it would only be noise
			if r.Partial {
				r.Cells = nil
			} else {
				r.Cells = q.redraw(sk, cells, r.Cells, c.level, c.mask)
			}
			out = append(out, *r)
		}
	}
	slices.SortStableFunc(out, func(a, b QRResult) int { return cmp.Compare(btoi(a.Partial), btoi(b.Partial)) })
	return out
}

// redraw gives the whole code without the damage.
func (q QR) redraw(sk []byte, cells []int, raw []byte, level, mask int) []byte {
	n := q.Size
	g := slices.Clone(sk)
	for i, at := range cells {
		x := byte(0)
		if i/8 < len(raw) {
			x = raw[i/8] >> (7 - i%8) & 1
		}
		if masked(mask, at%n, at/n) {
			x ^= 1
		}
		g[at] = x
	}
	a, b := formatCells(n)
	f := formatBits(level, mask)
	for i := range 15 {
		g[a[i]], g[b[i]] = byte(f>>i&1), byte(f>>i&1)
	}
	return g
}

// unblock puts the bytes back in order, repairs them and reads the message.
// sure is false when the repair used up everything, so that nothing is left to
// check it with.
func unblock(raw []byte, lost []bool, v, level int) (*QRResult, bool) {
	ec, blocks := qrEach[level][v], qrBlocks[level][v]
	total := len(raw)
	short, longs := total/blocks, total%blocks
	size := make([]int, blocks) // of the data in each
	where := make([][]int, blocks)
	for i := range size {
		size[i] = short - ec + btoi(i >= blocks-longs)
	}
	k := 0
	for i := range short - ec + 1 {
		for j := range blocks {
			if i < size[j] {
				where[j] = append(where[j], k)
				k++
			}
		}
	}
	for range ec {
		for j := range blocks {
			where[j] = append(where[j], k)
			k++
		}
	}
	var order []int
	for j := range blocks {
		order = append(order, where[j][:size[j]]...)
	}
	res := &QRResult{}
	for _, l := range lost {
		res.Missing += btoi(l)
	}
	raw, lost = slices.Clone(raw), slices.Clone(lost)
	done := make([]bool, blocks)
	sure, left := true, blocks
	for round := 0; round < 3 && left > 0; round++ {
		for j := range blocks {
			if done[j] {
				continue
			}
			w := make([]byte, len(where[j]))
			var gaps []int
			for i, at := range where[j] {
				w[i] = raw[at]
				if lost[at] {
					gaps = append(gaps, i)
				}
			}
			fixed, ok := reedSolomon(w, ec, gaps)
			if !ok {
				continue
			}
			for i, at := range where[j] {
				raw[at], lost[at] = w[i], false
			}
			res.Fixed += fixed
			if len(gaps)+2*fixed >= ec-1 {
				sure = false
			}
			done[j] = true
			left--
		}
		if left > 0 { // the filling after the message is known, which can be enough
			data := make([]byte, len(order))
			known := make([]bool, len(order))
			for i, at := range order {
				data[i], known[i] = raw[at], !lost[at]
			}
			end := messageEnd(data, known, v+1)
			more := false
			for i, pad := end, byte(0xec); end > 0 && i < len(order); i, pad = i+1, pad^0xec^0x11 {
				if at := order[i]; lost[at] || raw[at] != pad {
					raw[at], lost[at], more = pad, false, true
				}
			}
			if !more {
				break
			}
		}
	}
	data, known := make([]byte, len(order)), make([]bool, len(order))
	some := 0
	for i, at := range order {
		data[i], known[i] = raw[at], !lost[at]
		some += btoi(known[i])
	}
	text, good := message(data, known, v+1)
	if left > 0 {
		res.Partial, res.Text = true, text
		if some*3 < len(order) || strings.Trim(text, "?") == "" {
			return nil, false
		}
		return res, false
	}
	if !good {
		if !sure {
			return nil, false
		}
	}
	res.Text, res.Cells = text, raw
	return res, sure && good
}

type bitsIn struct {
	b     []byte
	known []bool
	at    int
	lost  bool // the last number had unknown bits
}

func (r *bitsIn) take(n int) (v int) {
	r.lost = false
	for range n {
		v <<= 1
		if i := r.at / 8; i < len(r.b) {
			v |= int(r.b[i] >> (7 - r.at%8) & 1)
			r.lost = r.lost || !r.known[i]
		}
		r.at++
	}
	return
}

func countBits(mode, v int) int {
	k := btoi(v > 9) + btoi(v > 26)
	switch mode {
	case 1:
		return 10 + 2*k
	case 2:
		return 9 + 2*k
	case 4:
		return 8 + 8*btoi(k > 0)
	case 8:
		return 8 + 2*k
	}
	return 0
}

// messageEnd is the byte where the filling starts, or 0 when that isn't known.
func messageEnd(b []byte, known []bool, v int) int {
	r := &bitsIn{b: b, known: known}
	for r.at < len(b)*8-4 {
		m := r.take(4)
		if r.lost {
			return 0
		}
		if m == 0 {
			return (r.at + 7) / 8
		}
		c := countBits(m, v)
		if c == 0 {
			return 0
		}
		n := r.take(c)
		if r.lost {
			return 0
		}
		r.at += map[int]int{1: n/3*10 + []int{0, 4, 7}[n%3], 2: n/2*11 + n%2*6, 4: n * 8, 8: n * 13}[m]
		if r.at > len(b)*8 {
			return 0
		}
		if r.at+4 <= len(b)*8 && !known[r.at/8] { // the end mark itself is missing; one part is by far the most common
			return (r.at + 4 + 7) / 8
		}
	}
	return 0
}

const qrLetters = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:"

// message reads the text. good is false when it isn't laid out like one.
func message(b []byte, known []bool, v int) (string, bool) {
	var out []byte
	r := &bitsIn{b: b, known: known}
	good := true
	for r.at <= len(b)*8-4 {
		m := r.take(4)
		if r.lost && len(out) == 0 { // most likely bytes
			r.take(countBits(4, v))
			for r.at+8 <= len(b)*8 {
				c := r.take(8)
				if r.lost {
					c = '?'
				}
				out = append(out, byte(c))
			}
			return readable(out), false
		}
		if m == 0 || r.lost {
			break
		}
		switch m {
		case 7:
			if c := r.take(8); c >= 0xc0 {
				r.take(16)
			} else if c >= 0x80 {
				r.take(8)
			}
			continue
		case 3:
			r.take(16)
			continue
		case 5:
			continue
		case 9:
			r.take(8)
			continue
		}
		c := countBits(m, v)
		if c == 0 {
			return readable(out), false
		}
		n := r.take(c)
		if r.lost {
			n = 1 << 14
			good = false
		}
		var part []byte
		put := func(s string) {
			if r.lost {
				s = strings.Repeat("?", len(s))
			}
			part = append(part, s...)
		}
		for n > 0 && r.at < len(b)*8 {
			switch m {
			case 1:
				k := min(n, 3)
				x := r.take([]int{0, 4, 7, 10}[k])
				s := ""
				for range k {
					s = string(rune('0'+x%10)) + s
					x /= 10
				}
				good = good && (x == 0 || r.lost)
				put(s)
				n -= k
			case 2:
				k := min(n, 2)
				x := r.take([]int{0, 6, 11}[k])
				if x >= 45*45 && k == 2 || x >= 45 && k == 1 {
					good = good && r.lost
					x = 0
				}
				if k == 2 {
					put(qrLetters[x/45:x/45+1] + qrLetters[x%45:x%45+1])
				} else {
					put(qrLetters[x : x+1])
				}
				n -= k
			case 4:
				x := byte(r.take(8))
				if r.lost {
					x = '?'
				}
				part = append(part, x)
				n--
			case 8:
				r.take(13)
				part = append(part, "\u25a1"...) // the table for these letters is big, and they are rare
				n--
			}
		}
		good = good && n == 0
		out = append(out, part...)
	}
	return readable(out), good && len(out) > 0
}

func readable(b []byte) string {
	if utf8.Valid(b) {
		return string(b)
	}
	return latin(b)
}

// ---- Reed-Solomon ----

var gfExp, gfLog = func() (e [512]byte, l [256]int) {
	x := 1
	for i := range 255 {
		e[i], e[i+255] = byte(x), byte(x)
		l[x] = i
		if x <<= 1; x > 255 {
			x ^= 0x11d
		}
	}
	return
}()

func gfMul(a, b byte) byte {
	if a == 0 || b == 0 {
		return 0
	}
	return gfExp[gfLog[a]+gfLog[b]]
}

func gfInv(a byte) byte { return gfExp[255-gfLog[a]] }

// reedSolomon repairs w in place. gaps are the places known to be missing. It
// returns how many others were wrong.
func reedSolomon(w []byte, ec int, gaps []int) (int, bool) {
	n := len(w)
	if len(gaps) > ec {
		return 0, false
	}
	for _, g := range gaps {
		w[g] = 0
	}
	syn := make([]byte, ec)
	bad := false
	for i := range syn {
		for _, c := range w {
			syn[i] = gfMul(syn[i], gfExp[i]) ^ c
		}
		bad = bad || syn[i] != 0
	}
	if !bad {
		return 0, true
	}
	// The locator starts with the gaps, and Berlekamp-Massey adds the errors.
	loc := []byte{1} // lowest power first
	for _, g := range gaps {
		x := gfExp[(n-1-g)%255]
		next := make([]byte, len(loc)+1)
		for i, c := range loc {
			next[i] ^= c
			next[i+1] ^= gfMul(c, x)
		}
		loc = next
	}
	old := slices.Clone(loc)
	l := len(gaps)
	for r := len(gaps); r < ec; r++ {
		var d byte
		for i, c := range loc {
			if i <= r {
				d ^= gfMul(c, syn[r-i])
			}
		}
		old = append([]byte{0}, old...)
		if d == 0 {
			continue
		}
		next := make([]byte, max(len(loc), len(old)))
		copy(next, loc)
		for i, c := range old {
			next[i] ^= gfMul(c, d)
		}
		if 2*l <= r+len(gaps) {
			l = r + 1 + len(gaps) - l
			inv := gfInv(d)
			old = old[:0]
			for _, c := range loc {
				old = append(old, gfMul(c, inv))
			}
		}
		loc = next
	}
	for len(loc) > 0 && loc[len(loc)-1] == 0 {
		loc = loc[:len(loc)-1]
	}
	count := len(loc) - 1
	if errs := count - len(gaps); errs < 0 || 2*errs+len(gaps) > ec {
		return 0, false
	}
	at := func(p []byte, x byte) (v byte) {
		for i := len(p) - 1; i >= 0; i-- {
			v = gfMul(v, x) ^ p[i]
		}
		return
	}
	val := make([]byte, ec)
	for i := range val {
		for j, c := range loc {
			if j <= i {
				val[i] ^= gfMul(c, syn[i-j])
			}
		}
	}
	der := make([]byte, len(loc))
	for i := 1; i < len(loc); i += 2 {
		der[i-1] = loc[i]
	}
	found := 0
	for i := range n {
		p := n - 1 - i
		x := gfExp[(255-p%255)%255]
		if at(loc, x) != 0 {
			continue
		}
		d := at(der, x)
		if d == 0 {
			return 0, false
		}
		w[i] ^= gfMul(gfMul(at(val, x), gfInv(d)), gfExp[p%255])
		found++
	}
	if found != count {
		return 0, false
	}
	return count - len(gaps), true
}

// ---- from a picture ----

// FindQR reads the squares of a code that isn't turned or bent, as in a
// screenshot. size is the number of squares along a side, or 0 to work it out.
func (p *Picture) FindQR(size int) (QR, bool) {
	n := p.W * p.H
	grey := make([]byte, n)
	var hist [256]int
	for i := range n {
		q := p.Pix[4*i:]
		a := int(q[3])
		v := (int(q[0])*30+int(q[1])*59+int(q[2])*11)/100*a/255 + 255 - a
		grey[i] = byte(v)
		hist[byte(v)]++
	}
	// Otsu's method, for the best place to divide dark from light.
	sum, all := 0, 0
	for i, c := range hist {
		sum += i * c
	}
	best, cut, back := -1.0, 128, 0
	for t, c := range hist {
		all += c
		back += t * c
		if all == 0 || all == n {
			continue
		}
		m1, m2 := float64(back)/float64(all), float64(sum-back)/float64(n-all)
		if s := float64(all) * float64(n-all) * (m1 - m2) * (m1 - m2); s > best {
			best, cut = s, t
		}
	}
	if best <= 0 {
		return QR{}, false
	}
	at := func(x, y int) bool { return int(grey[y*p.W+x]) <= cut }
	light := btoi(at(0, 0)) + btoi(at(p.W-1, 0)) + btoi(at(0, p.H-1)) + btoi(at(p.W-1, p.H-1))
	flip := light >= 4 // a light code on a dark background, or one without an edge
	dark := func(x, y int) bool { return at(x, y) != flip }
	x0, y0, x1, y1 := p.W, p.H, -1, -1
	for y := range p.H {
		for x := range p.W {
			if dark(x, y) {
				x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
			}
		}
	}
	w, h := x1-x0+1, y1-y0+1
	if w < 21 || h < 21 || size == 0 && min(w, h)*4 < max(w, h)*3 {
		return QR{}, false
	}
	if side := max(w, h); size == 0 && float64(min(w, h)) < .97*float64(side) { // a whole edge is missing
		w, h = side, side
	}
	if size == 0 {
		// Edges between squares fall on the lines of the right grid.
		var ex, ey [][2]int
		for y := y0; y <= min(y1, p.H-1); y += max(1, h/200) {
			for x := x0 + 1; x <= x1; x++ {
				if dark(x, y) != dark(x-1, y) {
					ex = append(ex, [2]int{x - x0, y})
				}
			}
		}
		for x := x0; x <= min(x1, p.W-1); x += max(1, w/200) {
			for y := y0 + 1; y <= y1; y++ {
				if dark(x, y) != dark(x, y-1) {
					ey = append(ey, [2]int{y - y0, x})
				}
			}
		}
		if len(ex) < 50 || len(ey) < 50 {
			return QR{}, false
		}
		low := 1e9
		for s := 21; s <= 177 && s*2 <= w*3; s += 4 {
			off := 0.0
			for k, es := range [2][][2]int{ex, ey} {
				unit := float64([2]int{w, h}[k]) / float64(s)
				for _, e := range es {
					f := float64(e[0]) / unit
					d := f - float64(int(f+.5))
					off += d * d
				}
			}
			off = off/float64(len(ex)+len(ey)) + .0002*float64(s) // many small squares fit anything
			if off < low {
				low, size = off, s
			}
		}
		if low > .075 {
			return QR{}, false
		}
	}
	q := QR{size, make([]byte, size*size)}
	for r := range size {
		for c := range size {
			xa, xb := x0+c*w/size, x0+(c+1)*w/size
			ya, yb := y0+r*h/size, y0+(r+1)*h/size
			ix, iy := (xb-xa)/4, (yb-ya)/4
			d, all, colour := 0, 0, 0
			for y := ya + iy; y < max(yb-iy, ya+iy+1); y++ {
				for x := xa + ix; x < max(xb-ix, xa+ix+1); x++ {
					if x >= p.W || y >= p.H {
						continue
					}
					all++
					d += btoi(dark(x, y))
					px := p.Pix[4*(y*p.W+x):]
					hi, lo := max(px[0], px[1], px[2]), min(px[0], px[1], px[2])
					mid := grey[y*p.W+x]
					colour += btoi(hi-lo > 70 || mid > 90 && mid < 165)
				}
			}
			switch {
			case all == 0 || colour*2 > all || d*4 > all && d*4 < all*3:
				q.Cells[r*size+c] = 2
			case d*2 >= all:
				q.Cells[r*size+c] = 1
			}
		}
	}
	unknown := 0
	for _, c := range q.Cells {
		unknown += btoi(c == 2)
	}
	if unknown*2 > len(q.Cells) { // it is just drawn in colour
		for r := range size {
			for c := range size {
				x, y := x0+(2*c+1)*w/(2*size), y0+(2*r+1)*h/(2*size)
				if x < p.W && y < p.H {
					q.Cells[r*size+c] = byte(btoi(dark(x, y)))
				}
			}
		}
	}
	// How much of the fixed pattern is there says whether this is a code at all.
	sk := skeleton(size)
	fit, fixed := 0, 0
	for i, s := range sk {
		if s < 2 && q.Cells[i] < 2 {
			fixed++
			fit += btoi(s == q.Cells[i])
		}
	}
	return q, fixed > 0 && fit*100 >= fixed*72
}

// Blobs marks large areas of one colour as unknown. Codes are made to avoid
// them, so they are usually where something was painted over.
func (q QR) Blobs(least int) (QR, bool) {
	n := q.Size
	sk := skeleton(n)
	out := QR{n, slices.Clone(q.Cells)}
	any := false
	for y := 0; y+least <= n; y++ {
		for x := 0; x+least <= n; x++ {
			c, same, free := q.Cells[y*n+x], true, 0
			for j := 0; j < least && same; j++ {
				for i := range least {
					k := (y+j)*n + x + i
					if q.Cells[k] != c {
						same = false
						break
					}
					free += btoi(sk[k] >= 2 || sk[k] != c)
				}
			}
			if !same || c == 2 || free < least*least/2 {
				continue
			}
			any = true
			for j := range least {
				for i := range least {
					out.Cells[(y+j)*n+x+i] = 2
				}
			}
		}
	}
	return out, any
}

// ReadQR finds and repairs a code in a picture, trying the likely kinds of damage.
func (p *Picture) ReadQR(size int) (QR, []QRResult) {
	q, ok := p.FindQR(size)
	if !ok {
		return q, nil
	}
	first := q.Repair()
	if len(first) > 0 && !first[0].Partial {
		return q, first
	}
	for _, least := range []int{6, 5, 4} {
		if b, any := q.Blobs(least); any {
			if r := b.Repair(); len(r) > 0 && !r[0].Partial {
				return b, r
			}
		}
	}
	return q, first
}
