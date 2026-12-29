package crack

import (
	"fmt"
	"math"
	"slices"
	"sort"
	"strings"
	"sync"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// ---- transposition ----

// orders tries a list of letter orders and offers the best few. key is only
// called for those.
func (b *board) orders(name string, n int, prior float64, order func(i int) cipher.Order, key func(i int) string) {
	type hit struct {
		i int
		s float64
	}
	var mu sync.Mutex
	var hits []hit
	const block = 64
	var jobs []func()
	limit := min(len(b.ct), 400)
	for from := 0; from < n; from += block {
		jobs = append(jobs, func() {
			var mine []hit
			buf := make([]uint8, len(b.ct))
			for i := from; i < min(from+block, n); i++ {
				o := order(i)
				if len(o) != len(b.ct) {
					continue
				}
				for j, at := range o {
					buf[at] = b.ct[j]
				}
				mine = append(mine, hit{i, lang.Quick(buf[:limit])})
			}
			sort.Slice(mine, func(i, j int) bool { return mine[i].s > mine[j].s })
			mu.Lock()
			hits = append(hits, mine[:min(4, len(mine))]...)
			mu.Unlock()
		})
	}
	parallel(jobs, b.stop)
	sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
	for _, h := range hits[:min(8, len(hits))] {
		b.put(name, key(h.i), order(h.i).Undo(b.ct), prior-math.Log10(float64(n)))
	}
}

// showOrder writes a reading order the way the ciphers take it: 3-1-2.
func showOrder(cols []int) string {
	s := make([]string, len(cols))
	for i, c := range cols {
		s[i] = fmt.Sprint(c + 1)
	}
	return strings.Join(s, "-")
}

func permutations(k int) [][]int {
	var out [][]int
	p := make([]int, k)
	for i := range p {
		p[i] = i
	}
	var rec func(i int)
	rec = func(i int) {
		if i == k {
			out = append(out, slices.Clone(p))
			return
		}
		for j := i; j < k; j++ {
			p[i], p[j] = p[j], p[i]
			rec(i + 1)
			p[i], p[j] = p[j], p[i]
		}
	}
	rec(0)
	return out
}

var perms = func() (t [8][][]int) {
	for k := 2; k <= 6; k++ {
		t[k] = permutations(k)
	}
	return
}()

// smallOrders covers the ciphers with few enough keys to try them all.
func smallOrders(b *board) {
	n := len(b.ct)
	type entry struct {
		name, key string
		o         func() cipher.Order
	}
	var list []entry
	for k := 2; k <= min(6, n/2); k++ {
		for _, p := range perms[k] {
			list = append(list, entry{"columnar", showOrder(p), func() cipher.Order { return cipher.ColumnOrder(n, p) }})
			if k >= 3 {
				list = append(list, entry{"redefence", showOrder(p), func() cipher.Order { return cipher.RedefenceOrder(n, p) }})
			}
			if k >= 3 {
				inv := make([]int, k)
				for i, v := range p {
					inv[v] = i
				}
				for first := 1; first <= 2; first++ {
					key := showOrder(inv)
					if first == 2 {
						key += " 2"
					}
					list = append(list, entry{"amsco", key, func() cipher.Order { return cipher.AmscoOrder(n, p, first) }})
				}
			}
		}
	}
	for cols := 2; cols <= min(n/2, 40); cols++ {
		for _, r := range cipher.Routes {
			for _, t := range cipher.Turns {
				key := fmt.Sprintf("%d %s", cols, r)
				if t != "" {
					key += "-" + t
				}
				list = append(list, entry{"route", key, func() cipher.Order { return cipher.RouteOrder(n, cols, r, t) }})
			}
		}
	}
	for step := 2; step < min(n-1, 200); step++ {
		list = append(list, entry{"skip", fmt.Sprint(step), func() cipher.Order {
			a, c := step, n
			for c != 0 {
				a, c = c, a%c
			}
			if a != 1 {
				return nil
			}
			return cipher.SkipOrder(n, step, 0)
		}})
	}
	type hit struct {
		i int
		s float64
	}
	var mu sync.Mutex
	var hits []hit
	const block = 100
	var jobs []func()
	limit := min(n, 150)
	for from := 0; from < len(list); from += block {
		jobs = append(jobs, func() {
			buf := make([]uint8, n)
			best := hit{-1, math.Inf(-1)}
			var second hit
			for i := from; i < min(from+block, len(list)); i++ {
				o := list[i].o()
				if len(o) != n {
					continue
				}
				for j, at := range o {
					buf[at] = b.ct[j]
				}
				if s := lang.Quick(buf[:limit]); s > best.s {
					second, best = best, hit{i, s}
				}
			}
			mu.Lock()
			hits = append(hits, best, second)
			mu.Unlock()
		})
	}
	parallel(jobs, b.stop)
	sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
	for _, h := range hits[:min(10, len(hits))] {
		if h.i >= 0 {
			e := list[h.i]
			b.put(e.name, e.key, e.o().Undo(b.ct), log10share(e.name)-math.Log10(float64(len(list))/3))
		}
	}
}

// columnar finds the order of the columns by annealing: swaps, moved runs of
// columns and rotations, judged by how well the letters across join up.
func columnar(from, to, rounds int) func(*board) {
	return func(b *board) {
		n := len(b.ct)
		var jobs []func()
		for round := range rounds {
			for k := from; k <= min(to, n/3); k++ {
				if k <= 6 && round > 0 {
					continue
				}
				jobs = append(jobs, func() { b.annealColumns(k, uint64(round*100+k), 2500*k) })
			}
		}
		parallel(jobs, b.certain)
	}
}

func (b *board) annealColumns(k int, seed uint64, steps int) {
	n := min(len(b.ct), max(120, 10*k)/k*k) // enough rows to be sure
	if len(b.ct) < 700 {
		n = len(b.ct)
	}
	full := len(b.ct)
	r := rng(seed*0x9E3779B97F4A7C15 | 1)
	cols := make([]int, k)
	for i := range cols {
		cols[i] = i
	}
	for i := k - 1; i > 0; i-- {
		j := r.below(i + 1)
		cols[i], cols[j] = cols[j], cols[i]
	}
	buf := make([]uint8, full)
	table := lang.Cost(3)
	rows, long := full/k, full%k
	fill := func(cols []int) int {
		at := 0
		for _, c := range cols {
			h := rows
			if c < long {
				h++
			}
			for i, p := at, c; i < at+h; i, p = i+1, p+k {
				buf[p] = b.ct[i]
			}
			at += h
		}
		x := (int(buf[0])*26+int(buf[1]))*26 + int(buf[2])
		s := 0
		for _, c := range buf[3:n] {
			x = x*26 + int(c)
			s += int(table[x])
			x -= x / lang.A3 * lang.A3
		}
		return s
	}
	cur := fill(cols)
	best, bestCols := cur, slices.Clone(cols)
	try := make([]int, k)
	hot := lang.PerUnit * (0.9 + 0.013*float64(n))
	cool := math.Pow(0.04, 1/float64(steps))
	for range steps {
		copy(try, cols)
		switch r.below(4) {
		case 0:
			i, j := r.below(k), r.below(k)
			try[i], try[j] = try[j], try[i]
		case 1: // move a run of the reading order
			i, l := r.below(k), 1+r.below(max(1, k/2))
			rotate(try, i, l, 1+r.below(k-1))
		case 2: // move one column to another place in the row
			i, j := r.below(k), r.below(k)
			for x, c := range try {
				switch {
				case c == i:
					try[x] = j
				case i < c && c <= j:
					try[x] = c - 1
				case j <= c && c < i:
					try[x] = c + 1
				}
			}
		default: // slide every column sideways
			d := 1 + r.below(k-1)
			for x := range try {
				try[x] = (try[x] + d) % k
			}
		}
		v := fill(try)
		if float64(v-cur) <= r.allowed(hot) {
			cur = v
			cols, try = try, cols
			if v < best {
				best = v
				copy(bestCols, cols)
			}
		}
		hot *= cool
	}
	// Settle: any swap or move that still helps.
	for better := true; better; {
		better = false
		for i := range k {
			for j := range k {
				if i == j {
					continue
				}
				copy(try, bestCols)
				try[i], try[j] = try[j], try[i]
				if v := fill(try); v < best {
					best, better = v, true
					copy(bestCols, try)
				}
				copy(try, bestCols)
				c := try[i]
				try = append(try[:i], try[i+1:]...)
				try = slices.Insert(try, j, c)
				if v := fill(try); v < best {
					best, better = v, true
					copy(bestCols, try)
				}
			}
		}
	}
	// Starting a column late gives nearly the same text, so compare them all.
	low := math.MaxInt
	costs := make([]int, k)
	for d := range k {
		for x := range try {
			try[x] = (bestCols[x] + d) % k
		}
		costs[d] = fill(try)
		low = min(low, costs[d])
	}
	for d := range k {
		if costs[d] < low+12*lang.PerUnit {
			for x := range try {
				try[x] = (bestCols[x] + d) % k
			}
			fill(try)
			b.put("columnar", showOrder(try), buf, log10share("columnar")-logFact(k)-1.3)
		}
	}
}

func rotate(p []int, i, l, by int) {
	k := len(p)
	run := make([]int, 0, l)
	rest := make([]int, 0, k)
	for x := range k {
		if (x-i+k)%k < l {
			continue
		}
		rest = append(rest, p[x])
	}
	for x := range l {
		run = append(run, p[(i+x)%k])
	}
	at := (i + by) % (len(rest) + 1)
	copy(p, slices.Insert(rest, at, run...))
}

// wordColumns tries words as column keys, plain and Myszkowski.
func wordColumns(limit int) func(*board) {
	return func(b *board) {
		n := len(b.ct)
		var list []int
		for i := range min(limit, len(lang.Words)) {
			if l := len(lang.Words[i].Letters); l >= 4 && l <= 20 && l*2 <= n {
				list = append(list, i)
			}
		}
		word := func(i int) []uint8 { return lang.Words[list[i]].Letters }
		name := func(i int) string { return cipher.Text(word(i)) }
		b.orders("myszkowski", len(list), log10share("myszkowski"), func(i int) cipher.Order {
			w := word(i)
			var seen uint32
			for _, c := range w {
				if seen>>c&1 == 1 {
					return cipher.MyszkowskiOrder(n, w)
				}
				seen |= 1 << c
			}
			return nil // without repeats it's plain columnar
		}, name)
	}
}

// doubleColumnar looks for one word used twice, or two common words.
func doubleColumnar(from, to int) func(*board) {
	return func(b *board) { b.doubleColumnar(from, to) }
}

func (b *board) doubleColumnar(from, to int) {
	n := len(b.ct)
	var list []int
	for i := from; i < min(to, len(lang.Words)); i++ {
		if l := len(lang.Words[i].Letters); l >= 4 && l <= 12 && l*3 <= n {
			list = append(list, i)
		}
	}
	b.orders("double-columnar", len(list), log10share("double-columnar")-0.3, func(i int) cipher.Order {
		o := cipher.ColumnOrder(n, cipher.KeyColumns(lang.Words[list[i]].Letters))
		two := make(cipher.Order, n)
		for x, at := range o {
			two[x] = o[at]
		}
		return two
	}, func(i int) string { w := cipher.Text(lang.Words[list[i]].Letters); return w + " " + w })
}

// grille tries every turning grille of 4x4, and climbs for 6x6.
func grille(b *board) {
	n := len(b.ct)
	show := func(h []uint8) string {
		s := ""
		for _, x := range h {
			s += fmt.Sprint(x)
		}
		return s
	}
	run := func(side int, h []uint8, buf []uint8) []uint8 {
		o := cipher.GrilleOrder(side, h)
		for s := 0; s < n; s += side * side {
			for i, at := range o {
				buf[s+i] = b.ct[s+at]
			}
		}
		return buf
	}
	if n%16 == 0 {
		type hit struct {
			h []uint8
			s float64
		}
		var hits []hit
		buf := make([]uint8, n)
		for m := range 256 {
			h := []uint8{uint8(m & 3), uint8(m >> 2 & 3), uint8(m >> 4 & 3), uint8(m >> 6)}
			hits = append(hits, hit{h, lang.Quick(run(4, h, buf))})
		}
		sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
		for _, h := range hits[:4] {
			b.put("grille", show(h.h), run(4, h.h, buf), log10share("grille")-math.Log10(256))
		}
	}
	if n%36 != 0 {
		return
	}
	var jobs []func()
	for seed := range 400 {
		jobs = append(jobs, func() {
			r := rng(uint64(seed+1) * 0x9E3779B97F4A7C15)
			buf := make([]uint8, n)
			h := make([]uint8, 9)
			for i := range h {
				h[i] = uint8(r.below(4))
			}
			best := lang.Quick(run(6, h, buf))
			for better := true; better; {
				better = false
				for i := range 9 {
					for j := range i + 1 { // one cell, or two at once
						a, c := h[i], h[j]
						keepA, keepC := a, c
						for v := range uint8(16) {
							h[j], h[i] = v>>2, v&3
							if s := lang.Quick(run(6, h, buf)); s > best {
								best, keepA, keepC, better = s, h[i], h[j], true
							}
						}
						h[j], h[i] = keepC, keepA
					}
				}
			}
			for range 4 { // the grille may have started a turn or more later
				b.put("grille", show(h), run(6, h, buf), log10share("grille")-9*math.Log10(4))
				for i := range h {
					h[i] = (h[i] + 1) % 4
				}
			}
		})
	}
	parallel(jobs, b.certain)
}
