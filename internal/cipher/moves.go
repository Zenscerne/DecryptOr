package cipher

import (
	"fmt"
	"slices"
	"strings"
)

// MyszkowskiOrder is columnar, except that columns with the same key letter are
// read together, row by row.
func MyszkowskiOrder(n int, key []uint8) Order {
	k := len(key)
	o := make(Order, 0, n)
	for c := range uint8(26) {
		var cols []int
		for i, x := range key {
			if x == c {
				cols = append(cols, i)
			}
		}
		if len(cols) == 0 {
			continue
		}
		for r := 0; r < n; r += k {
			for _, i := range cols {
				if r+i < n {
					o = append(o, r+i)
				}
			}
		}
	}
	return o
}

// AmscoOrder fills columns with one and two letters in turn.
func AmscoOrder(n int, cols []int, first int) Order {
	k := len(cols)
	cells := make([][]int, k)
	size, at := first, 0
	for r := 0; at < n; r++ {
		if r > 0 && k%2 == 0 { // rows start differently, so cells alternate downwards too
			size = 3 - size
		}
		for c := 0; c < k && at < n; c++ {
			for range size {
				if at < n {
					cells[c] = append(cells[c], at)
					at++
				}
			}
			size = 3 - size
		}
	}
	o := make(Order, 0, n)
	for _, c := range cols {
		o = append(o, cells[c]...)
	}
	return o
}

// RedefenceOrder is the rail fence with the rails read in another order.
func RedefenceOrder(n int, rails []int) Order {
	k := len(rails)
	cycle := 2*k - 2
	o := make(Order, 0, n)
	for _, r := range rails {
		for i := range n {
			x := i % cycle
			if min(x, cycle-x) == r {
				o = append(o, i)
			}
		}
	}
	return o
}

// SkipOrder takes every step-th letter, going round and round.
func SkipOrder(n, step, start int) Order {
	o := make(Order, n)
	for i := range o {
		o[i] = (start + i*step) % n
	}
	return o
}

func gcd(a, b int) int {
	for b != 0 {
		a, b = b, a%b
	}
	return a
}

// Routes are the basic paths through a block of letters. After the name come
// letters for how the block is turned: t swaps rows and columns, h and v mirror
// it, r walks the path backwards.
var Routes = []string{"spiral", "snake", "diagonal", "zigzag"}

// RouteOrder writes n letters in rows of cols and reads them along a route.
func RouteOrder(n, cols int, route, turn string) Order {
	rows := (n + cols - 1) / cols
	h, w := rows, cols
	flip := strings.Contains(turn, "t")
	if flip {
		h, w = w, h
	}
	o := make(Order, 0, n)
	visit := func(r, c int) {
		if strings.Contains(turn, "h") {
			c = w - 1 - c
		}
		if strings.Contains(turn, "v") {
			r = h - 1 - r
		}
		if flip {
			r, c = c, r
		}
		if i := r*cols + c; i < n {
			o = append(o, i)
		}
	}
	switch route {
	case "spiral":
		top, left, bottom, right := 0, 0, h-1, w-1
		for top <= bottom && left <= right {
			for c := left; c <= right; c++ {
				visit(top, c)
			}
			for r := top + 1; r <= bottom; r++ {
				visit(r, right)
			}
			for c := right - 1; c >= left && top < bottom; c-- {
				visit(bottom, c)
			}
			for r := bottom - 1; r > top && left < right; r-- {
				visit(r, left)
			}
			top, left, bottom, right = top+1, left+1, bottom-1, right-1
		}
	case "snake":
		for r := range h {
			for c := range w {
				if r%2 == 1 {
					c = w - 1 - c
				}
				visit(r, c)
			}
		}
	case "diagonal", "zigzag":
		for d := range h + w - 1 {
			for i := range h {
				r := i
				if route == "zigzag" && d%2 == 1 {
					r = h - 1 - i
				}
				if c := d - r; c >= 0 && c < w {
					visit(r, c)
				}
			}
		}
	}
	if strings.Contains(turn, "r") {
		slices.Reverse(o)
	}
	return o
}

// Turns lists every way to turn a route.
var Turns = func() (t []string) {
	for m := range 16 {
		s := ""
		for i, c := range "thvr" {
			if m>>i&1 == 1 {
				s += string(c)
			}
		}
		t = append(t, s)
	}
	return
}()

func parseRoute(key string, n int) (Order, error) {
	bad := fmt.Errorf("a route key is a number of columns and a path (%s), e.g. 6 spiral", strings.Join(Routes, ", "))
	f := strings.Fields(strings.ToLower(key))
	if len(f) < 2 {
		return nil, bad
	}
	c := ints(f[0])
	name, turn, _ := strings.Cut(f[1], "-")
	if len(c) != 1 || c[0] < 1 || !slices.Contains(Routes, name) || strings.Trim(turn, "thvr") != "" {
		return nil, bad
	}
	return RouteOrder(n, c[0], name, turn), nil
}

// GrilleOrder is a turning grille of the given side. holes says, for each cell
// of the top left quarter, in which of the four turns it is cut out.
func GrilleOrder(side int, holes []uint8) Order {
	h := side / 2
	o := make(Order, 0, side*side)
	for turn := range 4 {
		var cells []int
		for i, q := range holes {
			r, c := i/h, i%h
			for range (int(q) + turn) % 4 {
				r, c = c, side-1-r
			}
			cells = append(cells, r*side+c)
		}
		slices.Sort(cells)
		o = append(o, cells...)
	}
	return o
}

// grilleText applies a grille to each full block. The cipher text is the filled
// square, so here the order works the other way round.
func grilleText(l []uint8, key string, enc bool) (string, error) {
	var holes []uint8
	for _, c := range key {
		if c >= '0' && c <= '3' {
			holes = append(holes, uint8(c-'0'))
		}
	}
	side := map[int]int{4: 4, 9: 6, 16: 8}[len(holes)]
	if side == 0 {
		return "", fmt.Errorf("a grille key has one digit from 0 to 3 for each cell of a quarter: 4 digits for a 4x4 grille, 9 for 6x6")
	}
	o := GrilleOrder(side, holes)
	b := side * side
	if enc {
		for len(l)%b != 0 {
			l = append(l, 23)
		}
	} else if len(l)%b != 0 {
		return "", fmt.Errorf("a %dx%d grille needs a multiple of %d letters", side, side, b)
	}
	var out []uint8
	for s := 0; s < len(l); s += b {
		if enc {
			out = append(out, o.Undo(l[s:s+b])...)
		} else {
			out = append(out, o.Do(l[s:s+b])...)
		}
	}
	return Text(out), nil
}

// wordOrder reads a column key: a word, or an order such as 3-1-2.
func wordOrder(key string) ([]int, error) {
	if k := Letters(key); len(k) > 0 {
		return KeyColumns(k), nil
	}
	n := ints(strings.ReplaceAll(key, "-", " "))
	if len(n) == 1 { // 41325
		n = nil
		for _, c := range strings.TrimSpace(key) {
			n = append(n, int(c-'0'))
		}
	}
	cols := make([]int, len(n))
	seen := make([]bool, len(n))
	for i, v := range n {
		if v < 1 || v > len(n) || seen[v-1] {
			return nil, fmt.Errorf("that key should be a word, or an order such as 3-1-2")
		}
		seen[v-1] = true
		cols[i] = v - 1
	}
	return cols, nil
}

// inverse turns "column i is read v-th" into a reading order, and back.
func inverse(p []int) []int {
	out := make([]int, len(p))
	for i, v := range p {
		out[v] = i
	}
	return out
}
