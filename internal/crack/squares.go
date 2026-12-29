package crack

import (
	"fmt"
	"math"
	"sort"
	"strings"
	"sync"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// ---- ciphers built on keyed squares ----

// squares anneals one or two 5x5 grids. dec decrypts with them; it may return
// fewer letters than it was given, as when Playfair's fillers come out.
type squares struct {
	*board
	name  string
	extra string
	grids int
	prior float64
	dec   func(g []*cipher.Grid, out []uint8) []uint8
	limit int     // letters used while searching
	heat  float64 // how freely to wander, about 1
}

func gridKey(g *cipher.Grid) string {
	b := make([]byte, 25)
	for i, c := range g.Cell {
		b[i] = c + 'A'
	}
	return string(b)
}

func (s *squares) run(rounds, steps int) {
	var jobs []func()
	for i := range rounds {
		jobs = append(jobs, func() { s.round(uint64(i+1), steps) })
	}
	parallel(jobs, s.certain)
}

func (s *squares) round(seed uint64, steps int) {
	r := rng(seed*0x9E3779B97F4A7C15 | 1)
	g := make([]*cipher.Grid, s.grids)
	best := make([]cipher.Grid, s.grids)
	for i := range g {
		g[i] = cipher.NewGrid(nil)
		for x := 24; x > 0; x-- {
			y := r.below(x + 1)
			g[i].Cell[x], g[i].Cell[y] = g[i].Cell[y], g[i].Cell[x]
		}
		g[i].Index()
	}
	buf := make([]uint8, len(s.ct)+8)
	score := func() float64 { return lang.Quick(s.dec(g, buf)) }
	keep := func() {
		for i := range g {
			best[i] = *g[i]
		}
	}
	cur := score()
	top := cur
	keep()
	n := float64(min(len(s.ct), s.limit))
	hot := (0.8 + 0.0125*n) * s.heat
	drop := 0.4 * hot / float64(steps)
	for range steps {
		x := g[r.below(s.grids)]
		old := *x
		change(x, &r)
		v := score()
		if cur-v <= r.allowed(hot) {
			if cur = v; v > top {
				top = v
				keep()
			}
		} else {
			*x = old
		}
		hot -= drop
	}
	// Settle by swaps.
	for i := range g {
		*g[i] = best[i]
	}
	for better := true; better; {
		better = false
		for _, x := range g {
			for a := range 24 {
				for c := a + 1; c < 25; c++ {
					swapCells(x, a, c)
					if v := score(); v > top {
						top, better = v, true
					} else {
						swapCells(x, a, c)
					}
				}
			}
		}
	}
	var key []string
	for _, x := range g {
		key = append(key, gridKey(x))
	}
	s.put(s.name, strings.Join(key, " ")+s.extra, s.dec(g, buf), s.prior-float64(s.grids)*(logFact(25)-1.4))
}

func swapCells(g *cipher.Grid, a, c int) {
	x, y := g.Cell[a], g.Cell[c]
	g.Cell[a], g.Cell[c] = y, x
	g.Pos[x], g.Pos[y] = uint8(c), uint8(a)
	g.Pos[9] = g.Pos[8]
}

// change makes one random move: mostly two letters, now and then two rows,
// two columns or the whole square.
func change(g *cipher.Grid, r *rng) {
	k := r.below(50)
	switch {
	case k >= 5:
		swapCells(g, r.below(25), r.below(25))
	case k == 0:
		a, c := r.below(5), r.below(5)
		for i := range 5 {
			swapCells(g, a*5+i, c*5+i)
		}
	case k == 1:
		a, c := r.below(5), r.below(5)
		for i := range 5 {
			swapCells(g, i*5+a, i*5+c)
		}
	case k == 2:
		for i := range 12 {
			swapCells(g, i, 24-i)
		}
	case k == 3:
		for i := range 10 {
			swapCells(g, i, (4-i/5)*5+i%5)
		}
	default:
		for i := range 5 {
			swapCells(g, i*5, i*5+4)
			swapCells(g, i*5+1, i*5+3)
		}
	}
}

func playfairWords(limit int) func(*board) {
	return func(b *board) {
		if len(b.ct)%2 == 1 {
			return
		}
		b.words("playfair", "", limit, log10share("playfair"), func(w, out []uint8) []uint8 {
			g := cipher.NewGrid(w)
			raw := out[:len(b.ct)]
			g.UnPlayfair(b.ct, raw)
			return cipher.AppendWithoutFillers(raw[:0], raw)
		})
	}
}

func playfair(rounds, steps int) func(*board) {
	return func(b *board) {
		if len(b.ct)%2 == 1 || len(b.ct) < 50 {
			return
		}
		ct := b.ct[:min(len(b.ct), 400)]
		s := &squares{board: b, name: "playfair", grids: 1, prior: log10share("playfair"), limit: 400, heat: 0.9}
		s.dec = func(g []*cipher.Grid, out []uint8) []uint8 {
			out = out[:len(ct)]
			g[0].UnPlayfair(ct, out)
			return cipher.AppendWithoutFillers(out[:0], out)
		}
		s.run(rounds, steps)
	}
}

func bifidWords(limit int) func(*board) {
	return func(b *board) {
		for _, p := range bifidPeriods(b, 13) {
			b.words("bifid", period(p), limit, log10share("bifid")-1, func(w, out []uint8) []uint8 {
				out = out[:len(b.ct)]
				cipher.NewGrid(w).UnBifid(b.ct, out, p)
				return out
			})
			if b.done() {
				return
			}
		}
	}
}

func period(p int) string {
	if p == 0 {
		return ""
	}
	return fmt.Sprintf(" period %d", p)
}

// bifidPeriods ranks block lengths. With the right one, letters half a block
// apart come in uneven pairs.
func bifidPeriods(b *board, most int) []int {
	type fit struct {
		p int
		s float64
	}
	fits := []fit{{0, 1.5}}
	n := len(b.ct)
	for p := 3; p <= 20 && p < n; p++ {
		pairs := map[int]int{}
		total := 0
		for s := 0; s+p <= n; s += p {
			for i := range p / 2 {
				pairs[int(b.ct[s+i])*26+int(b.ct[s+i+p/2])]++
				total++
			}
		}
		same := 0
		for _, c := range pairs {
			same += c * (c - 1)
		}
		if total > 1 {
			want := float64(total*(total-1)) / 600
			fits = append(fits, fit{p, (float64(same) - want) / math.Sqrt(2*want+1)})
		}
	}
	sort.SliceStable(fits, func(i, j int) bool { return fits[i].s > fits[j].s })
	var out []int
	for _, f := range fits[:min(most, len(fits))] {
		out = append(out, f.p)
	}
	return out
}

func bifid(rounds, steps, periods int) func(*board) {
	return func(b *board) {
		if len(b.ct) < 100 {
			return
		}
		ct := b.ct[:min(len(b.ct), 500)]
		for _, p := range bifidPeriods(b, periods) {
			s := &squares{board: b, name: "bifid", extra: period(p), grids: 1, prior: log10share("bifid") - 1.3, limit: 500, heat: 0.8}
			if p == 0 {
				ct = b.ct
			}
			s.dec = func(g []*cipher.Grid, out []uint8) []uint8 {
				out = out[:len(ct)]
				g[0].UnBifid(ct, out, p)
				return out
			}
			s.run(rounds, steps)
			if b.done() {
				return
			}
		}
	}
}

func pairs(name string, kind cipher.PairKind, rounds, steps, least int) func(*board) {
	return func(b *board) {
		if len(b.ct)%2 == 1 || len(b.ct) < least {
			return
		}
		ct := b.ct[:min(len(b.ct), 600)]
		s := &squares{board: b, name: name, grids: 2, prior: log10share(name), limit: 600, heat: 0.55}
		s.dec = func(g []*cipher.Grid, out []uint8) []uint8 {
			out = out[:len(ct)]
			cipher.UnPair(kind, ct, out, g[0], g[1])
			return out
		}
		s.run(rounds, steps)
	}
}

func pairWords(b *board) {
	if len(b.ct)%2 == 1 || len(b.ct) < 30 {
		return
	}
	// Two keywords are too many to try together. In a four-square each square
	// can be judged alone by the letters it gives; for the others, try pairs of
	// very common key words.
	words, rows := lang.Words[:4000], rowOf()
	type hit struct {
		w int
		s float64
	}
	var side [2][]hit
	for k := range side {
		for i, w := range words {
			if len(w.Letters) < 4 {
				continue
			}
			g := cipher.NewGrid(w.Letters)
			s := 0.0
			for j := k; j < len(b.ct); j += 2 { // rows and columns of common letters
				p := g.Pos[b.ct[j]]
				s += rows[p/5]
			}
			side[k] = append(side[k], hit{i, s})
		}
		sort.Slice(side[k], func(i, j int) bool { return side[k][i].s > side[k][j].s })
		side[k] = side[k][:min(300, len(side[k]))]
	}
	type both struct {
		a, c int
		s    float64
	}
	var mu sync.Mutex
	var best []both
	var jobs []func()
	n := min(len(b.ct), 80)
	for _, x := range side[0] {
		jobs = append(jobs, func() {
			g := cipher.NewGrid(words[x.w].Letters)
			buf := make([]uint8, n)
			top := both{s: math.Inf(-1)}
			for _, y := range side[1] {
				cipher.UnPair(cipher.FourSquare, b.ct[:n], buf, g, cipher.NewGrid(words[y.w].Letters))
				if s := lang.Quick(buf); s > top.s {
					top = both{x.w, y.w, s}
				}
			}
			mu.Lock()
			best = append(best, top)
			mu.Unlock()
		})
	}
	parallel(jobs, b.certain)
	sort.Slice(best, func(i, j int) bool { return best[i].s > best[j].s })
	buf := make([]uint8, len(b.ct))
	for _, x := range best[:min(5, len(best))] {
		w, v := words[x.a].Letters, words[x.c].Letters
		cipher.UnPair(cipher.FourSquare, b.ct, buf, cipher.NewGrid(w), cipher.NewGrid(v))
		b.put("four-square", cipher.Text(w)+" "+cipher.Text(v), buf, log10share("four-square")+lang.Key(w)+lang.Key(v))
	}
}

// How often English letters fall in each row of the plain square.
var rowOf = sync.OnceValue(func() (t [5]float64) {
	g := cipher.NewGrid(nil)
	for c := range 26 {
		t[g.Pos[c]/5] += math.Pow(10, float64(lang.LetterLogP(uint8(c))))
	}
	for i := range t {
		t[i] = math.Log10(t[i])
	}
	return
})

func trifidWords(limit int) func(*board) {
	return func(b *board) {
		ct := cipher.Letters27(b.text)
		if len(ct) > len(b.ct) && ct[len(ct)-1] == 26 && len(ct)-len(b.ct) == 1 {
			ct = ct[:len(ct)-1] // just a full stop
		}
		for _, p := range []int{5, 0, 7, 10, 6, 8, 9} {
			b.words("trifid", period(p), limit, log10share("trifid")-0.8, func(w, out []uint8) []uint8 {
				if len(out) < len(ct) {
					out = make([]uint8, len(ct))
				}
				out = out[:len(ct)]
				cipher.NewCube(w).Trifid(ct, out, p, false)
				for i, c := range out {
					if c == 26 {
						out[i] = 23
					}
				}
				return out
			})
			if b.done() {
				return
			}
		}
	}
}

func phillipsWords(limit int) func(*board) {
	return func(b *board) {
		b.words("phillips", "", limit, log10share("phillips"), func(w, out []uint8) []uint8 {
			return append(out[:0], cipher.Phillips(b.ct[:min(len(b.ct), cap(out))], w, false)...)
		})
	}
}

// ---- hill ----

// hill finds the decrypting matrix a row at a time: each row makes every second
// or third letter of the plaintext by itself, so it can be judged by letter
// counts before the rows are put together.
func hill(size int) func(*board) {
	return func(b *board) {
		n := len(b.ct)
		if n%size != 0 || n < 8*size {
			return
		}
		var logp [26]float64
		for c := range logp {
			logp[c] = float64(lang.LetterLogP(uint8(c)))
		}
		type row struct {
			m [3]int
			s float64
		}
		var rows []row
		total := 1
		for range size {
			total *= 26
		}
		used := min(n, 600)
		for v := 1; v < total; v++ {
			r := row{m: [3]int{v / 676 % 26, v / 26 % 26, v % 26}}
			if size == 2 {
				r.m = [3]int{v / 26, v % 26, 0}
			}
			for i := 0; i < used; i += size {
				x := r.m[0]*int(b.ct[i]) + r.m[1]*int(b.ct[i+1])
				if size == 3 {
					x += r.m[2] * int(b.ct[i+2])
				}
				r.s += logp[x%26]
			}
			rows = append(rows, r)
		}
		sort.Slice(rows, func(i, j int) bool { return rows[i].s > rows[j].s })
		rows = rows[:min(map[int]int{2: 60, 3: 45}[size], len(rows))]
		type hit struct {
			m []int
			s float64
		}
		var best []hit
		buf := make([]uint8, used)
		// The plaintext columns for each row are worked out once.
		cols := make([][]uint8, len(rows))
		for k, r := range rows {
			for i := 0; i < used; i += size {
				x := r.m[0]*int(b.ct[i]) + r.m[1]*int(b.ct[i+1])
				if size == 3 {
					x += r.m[2] * int(b.ct[i+2])
				}
				cols[k] = append(cols[k], uint8(x%26))
			}
		}
		pick := make([]int, size)
		var rec func(at int)
		rec = func(at int) {
			if at == size {
				s := lang.Quick(buf)
				if len(best) < 6 || s > best[len(best)-1].s {
					var m []int
					for _, k := range pick {
						m = append(m, rows[k].m[:size]...)
					}
					best = append(best, hit{m, s})
					sort.Slice(best, func(i, j int) bool { return best[i].s > best[j].s })
					best = best[:min(6, len(best))]
				}
				return
			}
			for k := range rows {
				pick[at] = k
				for i, c := range cols[k] {
					buf[i*size+at] = c
				}
				rec(at + 1)
			}
		}
		rec(0)
		for _, h := range best {
			inv := cipher.HillInverse(h.m)
			if inv == nil {
				continue
			}
			key := make([]uint8, len(inv))
			for i, v := range inv {
				key[i] = uint8(v)
			}
			p := cipher.HillApply(h.m, b.ct)
			for len(p) > size && p[len(p)-1] == 23 && p[len(p)-2] == 23 {
				p = p[:len(p)-1] // padding
			}
			b.put("hill", cipher.Text(key), p, log10share("hill")+max(-float64(size*size)*math.Log10(26), lang.Key(key)))
		}
	}
}
