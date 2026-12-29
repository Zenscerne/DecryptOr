package cipher

import (
	"fmt"
	"strings"
)

// ---- ciphers built on more than one square ----

// PairKind is a way of swapping pairs of letters through two 5x5 squares.
type PairKind int

const (
	TwoSquare  PairKind = iota // squares one above the other
	TwoSquareH                 // squares side by side
	FourSquare                 // plain squares in the other two corners
)

// UnPair decrypts pairs into out. A pair is found in a and b.
func UnPair(kind PairKind, ct, out []uint8, a, b *Grid) {
	for i := 0; i+1 < len(ct); i += 2 {
		p, q := a.Pos[ct[i]], b.Pos[ct[i+1]]
		if kind == TwoSquareH {
			p, q = b.Pos[ct[i]], a.Pos[ct[i+1]]
		}
		pr, pc, qr, qc := coord[p][0], coord[p][1], coord[q][0], coord[q][1]
		switch kind {
		case TwoSquare: // same column: unchanged
			out[i], out[i+1] = a.Cell[pr*5+qc], b.Cell[qr*5+pc]
		case TwoSquareH: // same row: swapped over
			out[i], out[i+1] = a.Cell[pr*5+qc], b.Cell[qr*5+pc]
		case FourSquare:
			out[i], out[i+1] = plainGrid.Cell[pr*5+qc], plainGrid.Cell[qr*5+pc]
		}
	}
}

var plainGrid = NewGrid(nil)

func doPair(kind PairKind, pt []uint8, a, b *Grid) []uint8 {
	pt = append([]uint8(nil), pt...)
	if len(pt)%2 == 1 {
		pt = append(pt, 23)
	}
	for i := range pt {
		if pt[i] == 9 {
			pt[i] = 8
		}
	}
	out := make([]uint8, len(pt))
	switch kind {
	case TwoSquare: // undoes itself
		UnPair(kind, pt, out, a, b)
		return out
	case TwoSquareH:
		for i := 0; i < len(pt); i += 2 {
			p, q := a.Pos[pt[i]], b.Pos[pt[i+1]]
			out[i], out[i+1] = b.Cell[p/5*5+q%5], a.Cell[q/5*5+p%5]
		}
		return out
	}
	for i := 0; i < len(pt); i += 2 {
		p, q := plainGrid.Pos[pt[i]], plainGrid.Pos[pt[i+1]]
		out[i], out[i+1] = a.Cell[p/5*5+q%5], b.Cell[q/5*5+p%5]
	}
	return out
}

// ---- trifid ----

// Cube is a 3x3x3 arrangement of A to Z and one extra symbol, number 26.
type Cube struct {
	Cell, Pos [27]uint8
}

func NewCube(key []uint8) *Cube {
	c := &Cube{}
	n := 0
	var used [27]bool
	for _, l := range append(append([]uint8(nil), key...), identity26[:]...) {
		if !used[l] {
			used[l] = true
			c.Cell[n] = l
			n++
		}
	}
	c.Index()
	return c
}

var identity26 = func() (a [27]uint8) {
	for i := range a {
		a[i] = uint8(i)
	}
	return
}()

func (c *Cube) Index() {
	for i, l := range c.Cell {
		c.Pos[l] = uint8(i)
	}
}

var digits3 = func() (t [27][3]uint8) {
	for i := range uint8(27) {
		t[i] = [3]uint8{i / 9, i / 3 % 3, i % 3}
	}
	return
}()

// Trifid works on blocks of period letters, or the whole text for 0.
func (c *Cube) Trifid(in, out []uint8, period int, enc bool) {
	if period <= 0 {
		period = max(1, len(in))
	}
	for s := 0; s < len(in); s += period {
		block := in[s:min(s+period, len(in))]
		m := len(block)
		if enc {
			d := func(i int) uint8 { return digits3[c.Pos[block[i%m]]][i/m] }
			for i := range m {
				out[s+i] = c.Cell[d(3*i)*9+d(3*i+1)*3+d(3*i+2)]
			}
			continue
		}
		d := func(i int) uint8 { return digits3[c.Pos[block[i/3]]][i%3] }
		for i := range m {
			out[s+i] = c.Cell[d(i)*9+d(i+m)*3+d(i+2*m)]
		}
	}
}

// Letters27 also reads the 27th symbol, usually written + or a full stop.
func Letters27(s string) []uint8 {
	var out []uint8
	for i := range len(s) {
		if c := s[i] | 0x20; c >= 'a' && c <= 'z' {
			out = append(out, c-'a')
		} else if s[i] == '+' || s[i] == '.' || s[i] == '#' {
			out = append(out, 26)
		}
	}
	return out
}

func text27(l []uint8) string {
	b := make([]byte, len(l))
	for i, c := range l {
		b[i] = "ABCDEFGHIJKLMNOPQRSTUVWXYZ+"[c]
	}
	return string(b)
}

// ---- ADFGX and ADFGVX ----

const set36 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"

// squareOf builds a keyed square: 25 letters, or 36 with digits.
func squareOf(key string, size int) string {
	set := set36
	if size == 25 {
		set = "ABCDEFGHIKLMNOPQRSTUVWXYZ"
		key = strings.ReplaceAll(strings.ToUpper(key), "J", "I")
	}
	out := ""
	for _, c := range strings.ToUpper(key) + set {
		if strings.ContainsRune(set, c) && !strings.ContainsRune(out, c) {
			out += string(c)
		}
	}
	return out
}

func adfg(name, text string, keys []string, enc bool) (string, error) {
	if len(keys) != 2 {
		return "", fmt.Errorf("%s takes two keys: one for the square and one for the columns, e.g. SECRET PRIVACY", name)
	}
	heads, size := "ADFGX", 25
	if name == "adfgvx" {
		heads, size = "ADFGVX", 36
	}
	square, side := squareOf(keys[0], size), len(heads)
	cols, err := wordOrder(keys[1])
	if err != nil || len(cols) == 0 {
		return "", fmt.Errorf("%s: the second key should be a word, or an order such as 3-1-2", name)
	}
	if enc {
		var marks []uint8
		for _, c := range strings.ToUpper(text) {
			if size == 25 && c == 'J' {
				c = 'I'
			}
			if i := strings.IndexRune(square, c); i >= 0 {
				marks = append(marks, heads[i/side], heads[i%side])
			}
		}
		return string(ColumnOrder(len(marks), cols).Do(marks)), nil
	}
	var marks []uint8
	for _, c := range strings.ToUpper(text) {
		if strings.ContainsRune(heads, c) {
			marks = append(marks, uint8(c))
		}
	}
	marks = ColumnOrder(len(marks), cols).Undo(marks)
	var b strings.Builder
	for i := 0; i+1 < len(marks); i += 2 {
		b.WriteByte(square[strings.IndexByte(heads, marks[i])*side+strings.IndexByte(heads, marks[i+1])])
	}
	return b.String(), nil
}

// ---- nihilist substitution ----

func nihilist(text string, keys []string, enc bool) (string, error) {
	if len(keys) != 2 || len(Letters(keys[1])) == 0 {
		return "", fmt.Errorf("nihilist takes two keys: one for the square and one to add, e.g. ZEBRAS RUSSIAN")
	}
	g, add := NewGrid(Letters(keys[0])), Letters(keys[1])
	num := func(c uint8) int { p := int(g.Pos[c]); return p/5*10 + p%5 + 11 }
	if enc {
		var out []string
		for i, c := range Letters(text) {
			out = append(out, fmt.Sprint(num(c)+num(add[i%len(add)])))
		}
		return strings.Join(out, " "), nil
	}
	var b strings.Builder
	for i, v := range NihilistNumbers(text) {
		v -= num(add[i%len(add)])
		r, c := v/10-1, v%10-1
		if r < 0 || r > 4 || c < 0 || c > 4 {
			return "", fmt.Errorf("that key doesn't fit these numbers")
		}
		b.WriteByte(g.Cell[r*5+c] + 'A')
	}
	return b.String(), nil
}

// NihilistNumbers reads the numbers of a Nihilist message. Unspaced digits are
// read in pairs.
func NihilistNumbers(s string) []int {
	n := ints(s)
	if len(n) == 1 && len(strings.TrimSpace(s))%2 == 0 {
		n = nil
		d := strings.TrimSpace(s)
		for i := 0; i+1 < len(d); i += 2 {
			v := int(d[i]-'0')*10 + int(d[i+1]-'0')
			if v < 22 { // hundreds are often written without the 1
				v += 100
			}
			n = append(n, v)
		}
	}
	return n
}

// ---- phillips ----

// phillipsSquares are the eight squares made by moving rows down.
func phillipsSquares(key []uint8) (s [8]*Grid) {
	g := NewGrid(key)
	rows := []int{0, 1, 2, 3, 4}
	at := 0
	for i := range s {
		if i > 0 {
			rows[at], rows[at+1] = rows[at+1], rows[at]
			if at++; at == 4 {
				at = 0
			}
		}
		s[i] = &Grid{}
		for r, from := range rows {
			copy(s[i].Cell[r*5:], g.Cell[from*5:from*5+5])
		}
		s[i].Index()
	}
	return
}

// Phillips takes five letters at a time through each square, moving one cell
// down and to the right.
func Phillips(in []uint8, key []uint8, enc bool) []uint8 {
	s := phillipsSquares(key)
	out := make([]uint8, len(in))
	step := uint8(4)
	if enc {
		step = 1
	}
	for i, c := range in {
		g := s[i/5%8]
		p := g.Pos[c]
		out[i] = g.Cell[(p/5+step)%5*5+(p%5+step)%5]
	}
	return out
}

// ---- hill ----

func modInverse(a int) int {
	for x := 1; x < 26; x += 2 {
		if a*x%26 == 1 {
			return x
		}
	}
	return 0
}

// HillInverse inverts an n by n matrix mod 26, or returns nil.
func HillInverse(m []int) []int {
	mod := func(v int) int { return (v%26 + 26) % 26 }
	if len(m) == 4 {
		d := modInverse(mod(m[0]*m[3] - m[1]*m[2]))
		if d == 0 {
			return nil
		}
		return []int{mod(d * m[3]), mod(-d * m[1]), mod(-d * m[2]), mod(d * m[0])}
	}
	c := func(a, b, x, y int) int { return m[a]*m[b] - m[x]*m[y] }
	d := modInverse(mod(m[0]*c(4, 8, 5, 7) - m[1]*c(3, 8, 5, 6) + m[2]*c(3, 7, 4, 6)))
	if d == 0 {
		return nil
	}
	adj := []int{c(4, 8, 5, 7), c(2, 7, 1, 8), c(1, 5, 2, 4), c(5, 6, 3, 8), c(0, 8, 2, 6), c(2, 3, 0, 5), c(3, 7, 4, 6), c(1, 6, 0, 7), c(0, 4, 1, 3)}
	for i := range adj {
		adj[i] = mod(d * mod(adj[i]))
	}
	return adj
}

// HillApply multiplies each block of letters by the matrix.
func HillApply(m []int, in []uint8) []uint8 {
	n := 2
	if len(m) == 9 {
		n = 3
	}
	out := make([]uint8, len(in)/n*n)
	for s := range len(in) / n {
		for r := range n {
			v := 0
			for c := range n {
				v += m[r*n+c] * int(in[s*n+c])
			}
			out[s*n+r] = uint8(v % 26)
		}
	}
	return out
}

func hill(text, key string, enc bool) (string, error) {
	m := ints(key)
	if len(m) == 0 {
		for _, c := range Letters(key) {
			m = append(m, int(c))
		}
	}
	bad := fmt.Errorf("a hill key is 4 or 9 letters or numbers whose matrix can be inverted, e.g. HILL")
	if len(m) != 4 && len(m) != 9 {
		return "", bad
	}
	for i := range m {
		m[i] = (m[i]%26 + 26) % 26
	}
	inv := HillInverse(m)
	if inv == nil {
		return "", bad
	}
	n := 2
	if len(m) == 9 {
		n = 3
	}
	l := Letters(text)
	if !enc {
		return Text(HillApply(inv, l)), nil
	}
	for len(l)%n != 0 {
		l = append(l, 23)
	}
	return Text(HillApply(m, l)), nil
}
