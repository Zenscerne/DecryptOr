package cipher

import (
	"fmt"
	"sort"
)

// ---- one alphabet ----

// Map sends each ciphertext letter to its plaintext letter.
type Map [26]uint8

func (m *Map) Apply(ct []uint8) []uint8 {
	out := make([]uint8, len(ct))
	for i, c := range ct {
		out[i] = m[c]
	}
	return out
}

func (m *Map) Inverse() Map {
	var r Map
	for c, p := range m {
		r[p] = uint8(c)
	}
	return r
}

// CaesarMap undoes a shift of n.
func CaesarMap(n int) Map { return AffineMap(1, n) }

func AtbashMap() Map { return AffineMap(25, 25) }

// AffineMap undoes C = a*P + b. a must be odd and not 13.
func AffineMap(a, b int) Map {
	var m Map
	for p := range 26 {
		m[((a*p+b)%26+26)%26] = uint8(p)
	}
	return m
}

// AlphabetMap undoes a substitution whose cipher alphabet, written under A-Z, is a.
func AlphabetMap(a *Alphabet) Map { return Map(a.Pos) }

// ---- transposition ----

// Order is a transposition: ciphertext letter i was plaintext letter Order[i].
type Order []int

func (o Order) Undo(ct []uint8) []uint8 {
	out := make([]uint8, len(ct))
	for i, at := range o {
		out[at] = ct[i]
	}
	return out
}

func (o Order) Do(pt []uint8) []uint8 {
	out := make([]uint8, len(pt))
	for i, at := range o {
		out[i] = pt[at]
	}
	return out
}

func ReverseOrder(n int) Order {
	o := make(Order, n)
	for i := range o {
		o[i] = n - 1 - i
	}
	return o
}

// RailOrder is the rail fence. offset starts the zigzag partway along.
func RailOrder(n, rails, offset int) Order {
	o := make(Order, 0, n)
	cycle := 2*rails - 2
	for r := range rails {
		for i := range n {
			x := (i + offset) % cycle
			if min(x, cycle-x) == r {
				o = append(o, i)
			}
		}
	}
	return o
}

// ColumnOrder writes rows across len(cols) columns and reads whole columns:
// first cols[0], then cols[1], and so on.
func ColumnOrder(n int, cols []int) Order {
	o := make(Order, 0, n)
	for _, c := range cols {
		for i := c; i < n; i += len(cols) {
			o = append(o, i)
		}
	}
	return o
}

// KeyColumns turns a keyword into a reading order: alphabetical, ties left to right.
func KeyColumns(key []uint8) []int {
	c := make([]int, len(key))
	for i := range c {
		c[i] = i
	}
	sort.SliceStable(c, func(i, j int) bool { return key[c[i]] < key[c[j]] })
	return c
}

// ---- 5x5 squares ----

// Grid is a 5x5 square of letters, with J sharing I's cell.
type Grid struct {
	Cell [25]uint8
	Pos  [26]uint8
}

func NewGrid(key []uint8) *Grid {
	g := &Grid{}
	var used [26]bool
	used[9] = true
	n := 0
	put := func(c uint8) {
		if c == 9 {
			c = 8
		}
		if !used[c] {
			used[c] = true
			g.Cell[n] = c
			n++
		}
	}
	for _, c := range key {
		put(c)
	}
	for c := range uint8(26) {
		put(c)
	}
	g.Index()
	return g
}

// Index rebuilds Pos after Cell has been changed.
func (g *Grid) Index() {
	for i, c := range g.Cell {
		g.Pos[c] = uint8(i)
	}
	g.Pos[9] = g.Pos[8]
}

// A Playfair pair moves the same way whatever letters are in the grid, so the
// moves are worked out once: pairMoves[dir][a*25+b] is where cells a, b go.
var pairMoves = func() (t [2][625][2]uint8) {
	for d, step := range [2]int{1, 4} {
		for a := range 25 {
			for b := range 25 {
				ra, ca, rb, cb := a/5, a%5, b/5, b%5
				switch {
				case ra == rb:
					ca, cb = (ca+step)%5, (cb+step)%5
				case ca == cb:
					ra, rb = (ra+step)%5, (rb+step)%5
				default:
					ca, cb = cb, ca
				}
				t[d][a*25+b] = [2]uint8{uint8(ra*5 + ca), uint8(rb*5 + cb)}
			}
		}
	}
	return
}()

func (g *Grid) playfair(in, out []uint8, dir int) {
	t := &pairMoves[dir]
	for i := 0; i+1 < len(in) && i+1 < len(out); i += 2 {
		m := t[int(g.Pos[in[i]])*25+int(g.Pos[in[i+1]])]
		out[i], out[i+1] = g.Cell[m[0]], g.Cell[m[1]]
	}
}

// UnPlayfair decrypts into out, which must be as long as ct.
func (g *Grid) UnPlayfair(ct, out []uint8) { g.playfair(ct, out, 1) }

func (g *Grid) DoPlayfair(pt []uint8) []uint8 {
	const x, q = 23, 16
	var pairs []uint8
	for i := 0; i < len(pt); {
		a, b := pt[i], uint8(x)
		if a == 9 {
			a = 8
		}
		i++
		if i < len(pt) {
			if n := pt[i]; g.Pos[n] != g.Pos[a] {
				b = n
				i++
			}
		}
		if a == b {
			b = q
		}
		pairs = append(pairs, a, b)
	}
	out := make([]uint8, len(pairs))
	g.playfair(pairs, out, 0)
	return out
}

// StripFillers removes the X that Playfair puts between doubled letters and at
// the end.
func StripFillers(p []uint8) []uint8 {
	return AppendWithoutFillers(make([]uint8, 0, len(p)), p)
}

// AppendWithoutFillers is StripFillers into a buffer that can be reused.
func AppendWithoutFillers(out, p []uint8) []uint8 {
	const x = 23
	for i, c := range p {
		if c == x && i%2 == 1 && (i == len(p)-1 || p[i-1] == p[i+1]) {
			continue
		}
		out = append(out, c)
	}
	return out
}

// UnBifid decrypts into out. period 0 means the whole text at once.
func (g *Grid) UnBifid(ct, out []uint8, period int) {
	n := len(ct)
	if period <= 0 {
		period = n
	}
	// digit i of a block is the row (even i) or column (odd i) of letter i/2.
	digit := func(block []uint8, i int) uint8 {
		return coord[g.Pos[block[i>>1]]][i&1]
	}
	for s := 0; s < n; s += period {
		block := ct[s:min(s+period, n)]
		m := len(block)
		for i := range block {
			out[s+i] = g.Cell[digit(block, i)*5+digit(block, i+m)]
		}
	}
}

// coord splits a cell number into row and column.
var coord = func() (t [25][2]uint8) {
	for i := range uint8(25) {
		t[i] = [2]uint8{i / 5, i % 5}
	}
	return
}()

func (g *Grid) DoBifid(pt []uint8, period int) []uint8 {
	n := len(pt)
	if period <= 0 {
		period = n
	}
	out := make([]uint8, n)
	for s := 0; s < n; s += period {
		m := min(period, n-s)
		digit := func(i int) uint8 {
			if i < m {
				return g.Pos[pt[s+i]] / 5
			}
			return g.Pos[pt[s+i-m]] % 5
		}
		for i := range m {
			out[s+i] = g.Cell[digit(2*i)*5+digit(2*i+1)]
		}
	}
	return out
}

func checkAffine(a int) error {
	if a%2 == 0 || a%13 == 0 {
		return fmt.Errorf("the affine multiplier must be odd and not 13, or letters collide")
	}
	return nil
}
