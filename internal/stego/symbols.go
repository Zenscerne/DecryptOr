package stego

import (
	"cmp"
	_ "embed"
	"fmt"
	"math"
	"slices"
	"strings"
	"sync"
	"unicode"

	"decryptor/internal/lang"
)

// Reading symbols off a picture. The shapes are found and sorted into groups
// that look alike. If they fit an alphabet that is known, they are read with it.
// If they don't, every group gets a letter of its own, and what comes out can be
// solved as a substitution.

//go:embed symbols.txt
var symbolText string

const grain = 48 // shapes are measured on a grid of this many steps

type outline struct {
	id   int // of a known shape
	pts  [][2]uint8
	near [(grain + 1) * (grain + 1)]uint8 // distance to the nearest point, in quarter steps
	// Dots and other small parts matter more than their size says: in pigpen
	// they are all that sets half of the letters apart.
	parts int
	dots  [][2]float64
}

func (o *outline) split() {
	n := len(o.pts)
	seen := make([]bool, n)
	for i := range o.pts {
		if seen[i] {
			continue
		}
		seen[i] = true
		list := []int{i}
		for k := 0; k < len(list); k++ {
			a := o.pts[list[k]]
			for j, b := range o.pts {
				if !seen[j] && max(int(a[0])-int(b[0]), int(b[0])-int(a[0])) <= 3 && max(int(a[1])-int(b[1]), int(b[1])-int(a[1])) <= 3 {
					seen[j] = true
					list = append(list, j)
				}
			}
		}
		o.parts++
		x0, y0, x1, y1 := 255, 255, 0, 0
		for _, k := range list {
			x, y := int(o.pts[k][0]), int(o.pts[k][1])
			x0, y0, x1, y1 = min(x0, x), min(y0, y), max(x1, x), max(y1, y)
		}
		if x1-x0 < grain/4 && y1-y0 < grain/4 {
			o.dots = append(o.dots, [2]float64{float64(x0+x1) / 2, float64(y0+y1) / 2})
		}
	}
}

func newOutline(pts [][2]uint8) *outline {
	o := &outline{pts: pts}
	const n = grain + 1
	var d [n * n]int
	for i := range d {
		d[i] = 1 << 20
	}
	for _, p := range pts {
		d[int(p[1])*n+int(p[0])] = 0
	}
	// Two sweeps with steps of 4 and 6 are close to the true distances.
	at := func(x, y int) int {
		if x < 0 || y < 0 || x >= n || y >= n {
			return 1 << 20
		}
		return d[y*n+x]
	}
	for y := range n {
		for x := range n {
			d[y*n+x] = min(d[y*n+x], at(x-1, y)+4, at(x, y-1)+4, at(x-1, y-1)+6, at(x+1, y-1)+6)
		}
	}
	for y := n - 1; y >= 0; y-- {
		for x := n - 1; x >= 0; x-- {
			d[y*n+x] = min(d[y*n+x], at(x+1, y)+4, at(x, y+1)+4, at(x+1, y+1)+6, at(x-1, y+1)+6)
			o.near[y*n+x] = uint8(min(d[y*n+x], 255))
		}
	}
	o.split()
	return o
}

// apart is 0 for the same shape. Shapes a person would call different are
// usually above 0.06.
func apart(a, b *outline) float64 {
	one := func(p, q *outline) float64 {
		sum, far := 0, 0
		var hist [256]int
		for _, x := range p.pts {
			v := int(q.near[int(x[1])*(grain+1)+int(x[0])])
			sum += v
			hist[v]++
		}
		for v, left := 255, len(p.pts)/20; v >= 0; v-- { // how far the worst twentieth is
			if left -= hist[v]; left < 0 {
				far = v
				break
			}
		}
		return float64(sum)/float64(len(p.pts)) + float64(far)*.35
	}
	d := (one(a, b) + one(b, a)) / (2 * 4 * grain)
	d += .05 * float64(min(max(a.parts-b.parts, b.parts-a.parts), 2))
	if len(a.dots) != len(b.dots) {
		d += .03
	}
	if len(a.dots) > 0 && len(b.dots) > 0 {
		far := 0.0
		for _, p := range a.dots {
			best := math.Inf(1)
			for _, q := range b.dots {
				best = math.Min(best, math.Hypot(p[0]-q[0], p[1]-q[1]))
			}
			far += best
		}
		d += .3 * far / float64(len(a.dots)) / grain
	}
	return d
}

// known counts the different shapes in all of the alphabets, which share many.
var known int

// apart remembers how far the symbol is from each known shape, because the same
// symbols are read in many ways.
func (g *Glyph) apart(t *outline) float64 {
	if g.far == nil {
		g.far = make([]float32, known)
	}
	if g.far[t.id] == 0 {
		g.far[t.id] = float32(apart(g.shape, t)) + 1
	}
	return float64(g.far[t.id] - 1)
}

type symbolSet struct {
	name    string
	letters []string
	shapes  []*outline
}

var symbolSets = sync.OnceValue(func() []symbolSet {
	var out []symbolSet
	seen := map[string]*outline{}
	shape := func(pts [][2]uint8) *outline {
		k := fmt.Sprint(pts)
		if seen[k] == nil {
			seen[k] = newOutline(pts)
			seen[k].id = known
			known++
		}
		return seen[k]
	}
	for _, l := range strings.Split(strings.TrimSpace(symbolText), "\n") {
		k, v, _ := strings.Cut(l, " ")
		if k == "=" {
			out = append(out, symbolSet{name: v})
			continue
		}
		pts := make([][2]uint8, len(v)/2)
		for i := range pts {
			pts[i] = [2]uint8{v[2*i] - 33, v[2*i+1] - 33}
		}
		s := &out[len(out)-1]
		k = strings.ReplaceAll(k, "_", " ") // a letter that also ends a word
		s.letters, s.shapes = append(s.letters, k), append(s.shapes, shape(pts))
	}
	// These are drawn wide by some and narrow by others.
	for _, g := range galactic(out) {
		for i, o := range slices.Clone(g.shapes) {
			for _, by := range []float64{.62, .8, 1.25} {
				g.letters, g.shapes = append(g.letters, g.letters[i]), append(g.shapes, shape(stretch(o.pts, by)))
			}
		}
	}
	return out
})

// Glyph is one symbol in the picture.
type Glyph struct {
	X     int  `json:"x"`
	Y     int  `json:"y"`
	W     int  `json:"w"`
	H     int  `json:"h"`
	Row   int  `json:"row"`
	Group int  `json:"group"`
	Space bool `json:"space"` // a gap between words comes before it

	shape  *outline
	colour [3]float64
	fill   float64 // how much of its box is ink
	parts  []box
	far    []float32 // from the known shapes, plus one
}

// Reading is one way to read the symbols.
type Reading struct {
	Name    string   `json:"name"`
	Order   string   `json:"order,omitempty"`
	Text    string   `json:"text"`
	Letters []string `json:"letters"` // what each group stands for
	Fit     float64  `json:"fit"`     // from 0 to 1, how much the shapes look like the alphabet
	Score   float64  `json:"score"`
	Sure    bool     `json:"sure,omitempty"` // worth telling someone who didn't ask
}

// sure says whether a reading is more than chance. Ordinary writing and pictures
// of other things stay below 0 when there are many symbols, but a few can look
// like anything.
func (r *Reading) sure() bool {
	if r.Name == "Morse code" {
		dots, dashes := strings.Count(r.Text, "."), strings.Count(r.Text, "-")
		return min(dots, dashes) >= 2 && dots+dashes >= 8 && strings.Count(r.Text, " ") >= 3
	}
	n := 0
	for _, c := range r.Text {
		if unicode.IsLetter(c) || unicode.IsDigit(c) {
			n++
		}
	}
	return r.kinds() > 2 && (n > 4 && r.Score > .62 || n >= 12 && r.Score > .28)
}

// kinds is how many different letters it has.
func (r *Reading) kinds() int {
	seen := map[rune]bool{}
	for _, c := range r.Text {
		if unicode.IsLetter(c) || unicode.IsDigit(c) {
			seen[c] = true
		}
	}
	return len(seen)
}

// Symbols is what was found in a picture.
type Symbols struct {
	Glyphs   []Glyph   `json:"glyphs"`
	Groups   []int     `json:"groups"` // for each group, the glyph that shows it best
	Counts   []int     `json:"counts"`
	Readings []Reading `json:"readings"`
	Text     string    `json:"text"` // with a letter for each group
	Join     float64   `json:"join"`
	Alike    float64   `json:"alike"`

	gaps []float32 // how different each two symbols are, plus one
}

// SymbolOptions are for when the picture isn't understood at the first try.
// Zero means that it is worked out.
type SymbolOptions struct {
	Join  float64 `json:"join"`  // how wide a gap inside a symbol can be, in heights of a symbol
	Alike float64 `json:"alike"` // how different two drawings of the same symbol can be
}

type box struct {
	x0, y0, x1, y1, n int // the edges are inside
	sx, sy            int
}

func (b box) w() int { return b.x1 - b.x0 + 1 }
func (b box) h() int { return b.y1 - b.y0 + 1 }
func (b *box) add(c box) {
	b.x0, b.y0, b.x1, b.y1, b.n = min(b.x0, c.x0), min(b.y0, c.y0), max(b.x1, c.x1), max(b.y1, c.y1), b.n+c.n
	b.sx, b.sy = b.sx+c.sx, b.sy+c.sy
}
func (b box) cx() float64 { return float64(b.sx) / float64(b.n) }
func (b box) cy() float64 { return float64(b.sy) / float64(b.n) }

// ink marks everything that isn't the background.
func (p *Picture) ink() ([]bool, [3]float64) {
	n := p.W * p.H
	// The background is the most common colour, counting the edge for more.
	count := map[[3]uint8]int{}
	at := func(i int) [3]uint8 {
		q := p.Pix[4*i:]
		a := int(q[3])
		f := func(v uint8) uint8 { return uint8((int(v)*a+255*(255-a))/255) &^ 15 }
		return [3]uint8{f(q[0]), f(q[1]), f(q[2])}
	}
	step := max(1, n/400_000)
	for i := 0; i < n; i += step {
		count[at(i)]++
	}
	for x := range p.W {
		count[at(x)] += 3
		count[at(n-1-x)] += 3
	}
	var back [3]uint8
	most := -1
	for c, k := range count {
		if k > most || k == most && slices.Compare(c[:], back[:]) > 0 {
			back, most = c, k
		}
	}
	dist := make([]uint8, n)
	var hist [256]int
	b := [3]float64{float64(back[0]) + 8, float64(back[1]) + 8, float64(back[2]) + 8}
	for i := range n {
		q := p.Pix[4*i:]
		a := float64(q[3]) / 255
		d := 0.0
		for k := range 3 {
			v := float64(q[k])*a + 255*(1-a) - b[k]
			d += v * v
		}
		dist[i] = uint8(math.Sqrt(d / 3))
		hist[dist[i]]++
	}
	cut := otsu(hist[:], n)
	cut = min(max(cut, 24), 110)
	out := make([]bool, n)
	for i, d := range dist {
		out[i] = int(d) > cut
	}
	return out, b
}

func otsu(hist []int, n int) int {
	sum, all, back := 0, 0, 0
	for i, c := range hist {
		sum += i * c
	}
	best, cut := -1.0, 0
	for t, c := range hist {
		all += c
		back += t * c
		if all == 0 || all == n {
			continue
		}
		m := float64(back)/float64(all) - float64(sum-back)/float64(n-all)
		if s := float64(all) * float64(n-all) * m * m; s > best {
			best, cut = s, t
		}
	}
	return cut
}

// pieces finds the connected parts of the ink.
func pieces(ink []bool, w, h int) []box {
	seen := make([]bool, len(ink))
	var out []box
	var stack []int
	for i, on := range ink {
		if !on || seen[i] {
			continue
		}
		b := box{x0: w, y0: h, x1: -1, y1: -1}
		seen[i] = true
		stack = append(stack[:0], i)
		for len(stack) > 0 {
			k := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			x, y := k%w, k/w
			b.x0, b.y0, b.x1, b.y1 = min(b.x0, x), min(b.y0, y), max(b.x1, x), max(b.y1, y)
			b.n, b.sx, b.sy = b.n+1, b.sx+x, b.sy+y
			for dy := -1; dy <= 1; dy++ {
				for dx := -1; dx <= 1; dx++ {
					nx, ny := x+dx, y+dy
					if nx >= 0 && ny >= 0 && nx < w && ny < h && ink[ny*w+nx] && !seen[ny*w+nx] {
						seen[ny*w+nx] = true
						stack = append(stack, ny*w+nx)
					}
				}
			}
		}
		out = append(out, b)
	}
	return out
}

func median(v []float64) float64 {
	if len(v) == 0 {
		return 0
	}
	v = slices.Clone(v)
	slices.Sort(v)
	return v[len(v)/2]
}

// ReadSymbols finds the symbols in a picture and tries to read them.
func (p *Picture) ReadSymbols(o SymbolOptions) *Symbols {
	lang.Load()
	if p.W*p.H > 16e6 {
		return &Symbols{}
	}
	ink, back := p.ink()
	parts := pieces(ink, p.W, p.H)
	kept := parts[:0]
	tall := 0.0
	{
		var hs []float64
		for _, b := range parts {
			if b.w() > p.W*3/4 && b.h() > p.H*3/4 && b.n*3 < b.w()*b.h() {
				continue // a frame around everything
			}
			if b.n < 3 {
				continue
			}
			kept = append(kept, b)
			hs = append(hs, float64(max(b.w(), b.h())))
		}
		slices.Sort(hs)
		if len(hs) == 0 {
			return &Symbols{}
		}
		tall = hs[len(hs)*3/4]
	}
	parts = slices.DeleteFunc(kept, func(b box) bool { return float64(max(b.w(), b.h())) < tall/14 }) // specks
	if len(parts) == 0 || len(parts) > 6000 {
		return &Symbols{}
	}
	if o.Join == 0 && o.Alike == 0 {
		if s := readDots(parts); s != nil {
			return s
		}
	}
	type way struct { // how the pieces are put together
		join float64
		fits *symbolSet
	}
	joins := []way{{.04, nil}, {.14, nil}, {.28, nil}, {.45, nil}}
	if o.Join > 0 {
		joins = []way{{o.Join, nil}}
	}
	var best *Symbols
	top := math.Inf(-1)
	if o.Join == 0 {
		for _, g := range loose(symbolSets()) {
			joins = append(joins, way{.2, g}) // by what fits the letters of an alphabet
		}
	}
	for _, j := range joins {
		glyphs := p.glyphs(ink, back, parts, tall, j.join, j.fits)
		if len(glyphs) == 0 || len(glyphs) > 1500 {
			continue
		}
		alikes := []float64{0, .02, .035, .055, .08}
		if o.Alike > 0 {
			alikes = []float64{o.Alike}
		}
		tried := map[int]bool{}
		gaps := make([]float32, len(glyphs)*len(glyphs))
		for i, a := range alikes {
			s := &Symbols{Join: j.join, Glyphs: slices.Clone(glyphs), gaps: gaps}
			s.sort(a)
			if tried[len(s.Groups)] {
				continue
			}
			tried[len(s.Groups)] = true
			s.read(p)
			v := s.worth() + .1*float64(btoi(i == 0))
			if v > top {
				best, top = s, v
			}
		}
	}
	if best == nil {
		return &Symbols{}
	}
	return best
}

// worth compares ways of cutting up the same picture.
func (s *Symbols) worth() float64 {
	v := 0.0
	if len(s.Readings) > 0 && s.Readings[0].Score > .3 && s.Readings[0].kinds() > 2 {
		v = s.Readings[0].Score * 3
	}
	var ws []float64
	for _, g := range s.Glyphs {
		ws = append(ws, float64(g.W))
	}
	m := median(ws)
	off := 0.0
	for _, w := range ws {
		off += math.Min(math.Abs(w-m)/m, 1.5)
	}
	return v - off/float64(len(ws)) - .6*float64(len(s.Groups))/float64(len(s.Glyphs))
}

// glyphs puts the parts together into symbols, row by row.
func (p *Picture) glyphs(ink []bool, back [3]float64, parts []box, tall, join float64, fits *symbolSet) (out []Glyph) {
	// Rows: parts whose heights overlap, or almost.
	byY := slices.Clone(parts)
	slices.SortFunc(byY, func(a, b box) int { return cmp.Compare(a.y0, b.y0) })
	type row struct {
		y0, y1 int
		parts  []box
	}
	var rows []row
	for _, b := range byY {
		if n := len(rows); n > 0 && (float64(b.y0) <= float64(rows[n-1].y1)-.15*float64(min(b.h(), rows[n-1].y1-rows[n-1].y0+1)) || float64(b.y0-rows[n-1].y1) < join*tall*.8) {
			rows[n-1].y1 = max(rows[n-1].y1, b.y1)
			rows[n-1].parts = append(rows[n-1].parts, b)
			continue
		}
		rows = append(rows, row{b.y0, b.y1, []box{b}})
	}
	for ri, r := range rows {
		slices.SortFunc(r.parts, func(a, b box) int { return cmp.Compare(a.x0, b.x0) })
		first := len(out)
		var gaps, steps []float64
		var cur Glyph
		var b box
		var starts map[int]bool
		if fits != nil {
			starts = p.cut(r.parts, ink, back, tall, fits)
		}
		flush := func() {
			cur.X, cur.Y, cur.W, cur.H, cur.Row = b.x0, b.y0, b.w(), b.h(), ri
			out = append(out, cur)
		}
		for i, q := range r.parts {
			if i > 0 && (fits == nil && float64(q.x0-b.x1-1) < join*tall || fits != nil && !starts[i]) {
				b.add(q)
				cur.parts = append(cur.parts, q)
				continue
			}
			if i > 0 {
				gaps = append(gaps, float64(q.x0-b.x1-1))
				flush()
			}
			b, cur = q, Glyph{parts: []box{q}}
		}
		flush()
		if len(gaps) > 1 {
			for i := first + 1; i < len(out); i++ {
				steps = append(steps, float64(2*out[i].X+out[i].W-2*out[i-1].X-out[i-1].W)/2)
			}
			m, ms := median(gaps), median(steps)
			for i, g := range gaps {
				if g > 1.9*m && g-m > .3*tall && steps[i] > 1.3*ms {
					out[first+i+1].Space = true
				}
			}
		}
	}
	symbolSets()
	for i := range out {
		p.measure(&out[i], ink, back)
		out[i].far = make([]float32, known) // shared by the copies of this symbol
	}
	return out
}

func galactic(sets []symbolSet) []*symbolSet {
	return slices.DeleteFunc(loose(sets), func(s *symbolSet) bool { return s.name == "Quadoo" })
}

// loose are the alphabets whose letters are made of pieces that stand as far
// apart as the letters themselves do.
func loose(sets []symbolSet) (out []*symbolSet) {
	for i := range sets {
		if strings.HasPrefix(sets[i].name, "Standard Galactic") || sets[i].name == "Quadoo" {
			out = append(out, &sets[i])
		}
	}
	return
}

// stretch makes a shape wider or narrower, and as big as the others again.
func stretch(pts [][2]uint8, by float64) [][2]uint8 {
	x0, y0, x1, y1 := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, p := range pts {
		x, y := float64(p[0])*by, float64(p[1])
		x0, x1, y0, y1 = min(x0, x), max(x1, x), min(y0, y), max(y1, y)
	}
	side := max(x1-x0, y1-y0, 1)
	seen := map[[2]uint8]bool{}
	var out [][2]uint8
	for _, p := range pts {
		q := [2]uint8{uint8(math.Round(((float64(p[0])*by-(x0+x1)/2)/side + .5) * grain)), uint8(math.Round(((float64(p[1])-(y0+y1)/2)/side + .5) * grain))}
		if !seen[q] {
			seen[q] = true
			out = append(out, q)
		}
	}
	return out
}

// cut divides a row where the pieces between the cuts look most like letters.
// It gives the numbers of the parts that start one.
func (p *Picture) cut(parts []box, ink []bool, back [3]float64, tall float64, set *symbolSet) map[int]bool {
	const most = 5
	widest, step := .6*tall, .03 // how far apart the pieces of a letter are, and what that costs
	if set.name == "Quadoo" {
		widest, step = 1.1*tall, .01 // the H is two sides of a square
	}
	type atom struct {
		box
		from, to int // which parts it is made of
	}
	var atoms []atom
	for i, q := range parts {
		if n := len(atoms); n > 0 && q.x0 <= atoms[n-1].x1 {
			atoms[n-1].add(q)
			atoms[n-1].to = i + 1
			continue
		}
		atoms = append(atoms, atom{q, i, i + 1})
	}
	cost, prev := make([]float64, len(atoms)+1), make([]int, len(atoms)+1)
	for end := 1; end <= len(atoms); end++ {
		cost[end] = math.Inf(1)
		var b box
		wide := 0.0
		for at := end - 1; at >= max(0, end-most); at-- {
			if at == end-1 {
				b = atoms[at].box
			} else {
				wide = max(wide, float64(b.x0-atoms[at].x1-1))
				b.add(atoms[at].box)
			}
			if at < end-1 && (float64(b.w()) > 1.5*tall || wide > widest) {
				break
			}
			g := Glyph{X: b.x0, Y: b.y0, W: b.w(), H: b.h(), parts: parts[atoms[at].from:atoms[end-1].to]}
			p.measure(&g, ink, back)
			off := math.Inf(1)
			for _, t := range set.shapes {
				off = min(off, apart(g.shape, t))
			}
			if float64(max(b.w(), b.h())) < .45*tall {
				off += .2 // too small for a letter
			}
			parts := float64(end - at)
			if set.name == "Quadoo" {
				parts = 1
				if b.w()*4 < b.h() {
					off += .07 // more likely half of an H than a 1
				}
				if at > 0 && float64(b.x0-atoms[at-1].x1) < .07*tall {
					off += .2 // lines that nearly touch belong together
				}
			}
			if c := cost[at] + parts*off + .02 + step*wide/tall; c < cost[end] {
				cost[end], prev[end] = c, at
			}
		}
	}
	starts := map[int]bool{}
	for i := len(atoms); i > 0; i = prev[i] {
		starts[atoms[prev[i]].from] = true
	}
	return starts
}

// measure works out what a symbol looks like: the middle of its strokes, how
// full it is, and its colour.
func (p *Picture) measure(g *Glyph, ink []bool, back [3]float64) {
	const n = 64
	side := float64(max(g.W, g.H))
	var m [n * n]bool
	ox, oy := (side-float64(g.W))/2, (side-float64(g.H))/2
	scale := side / (n - 8)
	for y := range n {
		for x := range n {
			sx, sy := (float64(x)-3.5)*scale-ox-.5, (float64(y)-3.5)*scale-oy-.5
			v := 0.0
			for k := range 4 { // smoothly, so that small drawings don't get steps
				px, py := int(math.Floor(sx))+k&1, int(math.Floor(sy))+k>>1
				if px < 0 || py < 0 || px >= g.W || py >= g.H || !ink[(g.Y+py)*p.W+g.X+px] {
					continue
				}
				v += (1 - math.Abs(sx-float64(px))) * (1 - math.Abs(sy-float64(py)))
			}
			m[y*n+x] = v >= .5
		}
	}
	if scale > 1.6 { // when shrinking, any ink counts, or thin lines would vanish
		for y := range g.H {
			for x := range g.W {
				if ink[(g.Y+y)*p.W+g.X+x] {
					m[int((float64(y)+.5+oy)/scale+3.5)*n+int((float64(x)+.5+ox)/scale+3.5)] = true
				}
			}
		}
	}
	thin(m[:], n)
	var pts [][2]uint8
	x0, y0, x1, y1 := n, n, 0, 0
	for i, on := range m {
		if on {
			x0, x1, y0, y1 = min(x0, i%n), max(x1, i%n), min(y0, i/n), max(y1, i/n)
		}
	}
	span := float64(max(x1-x0, y1-y0, 1))
	seen := map[[2]uint8]bool{}
	for i, on := range m {
		if !on {
			continue
		}
		q := [2]uint8{uint8(math.Round(((float64(i%n)-float64(x0+x1)/2)/span + .5) * grain)), uint8(math.Round(((float64(i/n)-float64(y0+y1)/2)/span + .5) * grain))}
		if !seen[q] {
			seen[q] = true
			pts = append(pts, q)
		}
	}
	if span < n/3 { // a blob: its middle says nothing, so a dot stays a dot
		pts = [][2]uint8{{grain / 2, grain / 2}}
	}
	g.shape = newOutline(pts)
	k := 0.0
	for y := range g.H {
		for x := range g.W {
			if i := (g.Y+y)*p.W + g.X + x; ink[i] {
				k++
				for c := range 3 {
					a := float64(p.Pix[4*i+3]) / 255
					g.colour[c] += float64(p.Pix[4*i+c])*a + back[c]*(1-a)
				}
			}
		}
	}
	for c := range 3 {
		g.colour[c] /= k
	}
	g.fill = k / float64(g.W*g.H)
}

// thin wears a shape down to lines (Guo and Hall's method, which doesn't lose
// thin slanting lines).
func thin(m []bool, n int) {
	for {
		changed := false
		for pass := range 2 {
			var gone []int
			for y := 1; y < n-1; y++ {
				for x := 1; x < n-1; x++ {
					i := y*n + x
					if !m[i] {
						continue
					}
					p2, p3, p4, p5, p6, p7, p8, p9 := m[i-n], m[i-n+1], m[i+1], m[i+n+1], m[i+n], m[i+n-1], m[i-1], m[i-n-1]
					c := btoi(!p2 && (p3 || p4)) + btoi(!p4 && (p5 || p6)) + btoi(!p6 && (p7 || p8)) + btoi(!p8 && (p9 || p2))
					k := min(btoi(p9 || p2)+btoi(p3 || p4)+btoi(p5 || p6)+btoi(p7 || p8), btoi(p2 || p3)+btoi(p4 || p5)+btoi(p6 || p7)+btoi(p8 || p9))
					stop := (p6 || p7 || !p9) && p8
					if pass == 1 {
						stop = (p2 || p3 || !p5) && p4
					}
					if c == 1 && k >= 2 && k <= 3 && !stop {
						gone = append(gone, i)
					}
				}
			}
			for _, i := range gone {
				m[i] = false
			}
			changed = changed || len(gone) > 0
		}
		if !changed {
			return
		}
	}
}

// differ compares two symbols from the same picture, where size and colour can
// matter as well as shape.
func differ(a, b *Glyph) float64 {
	d := apart(a.shape, b.shape)
	sa, sb := float64(max(a.W, a.H)), float64(max(b.W, b.H))
	if r := math.Abs(math.Log(sa / sb)); r > .25 {
		d += .12 * (r - .25)
	}
	c := 0.0
	for k := range 3 {
		c += (a.colour[k] - b.colour[k]) * (a.colour[k] - b.colour[k])
	}
	if c = math.Sqrt(c) / 441; c > .12 {
		d += .5 * (c - .12)
	}
	if f := math.Abs(a.fill - b.fill); f > .3 { // an outline and a filled shape
		d += .15 * (f - .2)
	}
	return d
}

// between is differ for two symbols by number, which it remembers.
func (s *Symbols) between(i, j int) float64 {
	k := min(i, j)*len(s.Glyphs) + max(i, j)
	if s.gaps[k] == 0 {
		s.gaps[k] = float32(differ(&s.Glyphs[i], &s.Glyphs[j])) + 1
	}
	return float64(s.gaps[k] - 1)
}

// sort puts symbols that look alike into groups.
func (s *Symbols) sort(alike float64) {
	n := len(s.Glyphs)
	group := func(limit float64) ([]int, []int) {
		var reps []int
		in := make([]int, n)
		for i := range s.Glyphs {
			best, at := limit, -1
			for k, r := range reps {
				if d := s.between(i, r); d < best {
					best, at = d, k
				}
			}
			if at < 0 {
				at = len(reps)
				reps = append(reps, i)
				if len(reps) > 200 {
					break
				}
			}
			in[i] = at
		}
		return in, reps
	}
	if alike == 0 {
		// The number of groups stays the same over the widest range of limits
		// when the groups are real.
		alike = .035
		run, most, last := 0, 0, -1
		for t := .016; t < .12; t *= 1.09 {
			_, reps := group(t)
			if len(reps) == last {
				run++
			} else {
				run, last = 1, len(reps)
			}
			if len(reps) > 1 && run > most {
				most, alike = run, t/math.Pow(1.09, float64(run-1)/2)
			}
		}
	}
	s.Alike = math.Round(alike*1000) / 1000
	in, reps := group(alike)
	// Again, against the most typical one of each group.
	for range 2 {
		for k := range reps {
			best := math.Inf(1)
			var mine []int
			for i, g := range in {
				if g == k {
					mine = append(mine, i)
				}
			}
			for _, a := range mine[:min(len(mine), 25)] {
				d := 0.0
				for _, b := range mine[:min(len(mine), 25)] {
					d += s.between(a, b)
				}
				if d < best {
					best, reps[k] = d, a
				}
			}
		}
		for i := range s.Glyphs {
			best := math.Inf(1)
			for k, r := range reps {
				if d := s.between(i, r); d < best {
					best, in[i] = d, k
				}
			}
		}
	}
	// In the order they come, without empty ones.
	num := map[int]int{}
	for i, g := range in {
		k, ok := num[g]
		if !ok {
			k = len(num)
			num[g] = k
			s.Groups, s.Counts = append(s.Groups, reps[g]), append(s.Counts, 0)
		}
		s.Glyphs[i].Group = k
		s.Counts[k]++
	}
	s.Text = s.spell(nil, nil)
}

const groupNames = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"

// GroupName is the letter a group is called by before it is read.
func GroupName(k int) string {
	if k < len(groupNames) {
		return groupNames[k : k+1]
	}
	return string(rune(0x391 + k - len(groupNames)))
}

// spell writes the symbols out. letters says what each group stands for.
func (s *Symbols) spell(letters []string, order []int) string {
	if len(order) == 0 {
		order = make([]int, len(s.Glyphs))
		for i := range order {
			order[i] = i
		}
	}
	var b strings.Builder
	for k, i := range order {
		g := s.Glyphs[i]
		if k > 0 {
			if prev := s.Glyphs[order[k-1]]; g.Row != prev.Row && order[k] > order[k-1] {
				b.WriteByte('\n')
			} else if g.Space {
				b.WriteByte(' ')
			}
		}
		if letters == nil {
			b.WriteString(GroupName(g.Group))
		} else {
			b.WriteString(letters[g.Group])
		}
	}
	return b.String()
}

// orders are the ways a page of symbols can be read.
func (s *Symbols) orders() (names []string, out [][]int) {
	n := len(s.Glyphs)
	plain := make([]int, n)
	for i := range plain {
		plain[i] = i
	}
	names, out = []string{""}, [][]int{plain}
	back := slices.Clone(plain)
	slices.Reverse(back)
	names, out = append(names, "backwards"), append(out, back)
	if s.Glyphs[n-1].Row > 0 {
		down := slices.Clone(plain)
		slices.SortStableFunc(down, func(a, b int) int {
			ga, gb := s.Glyphs[a], s.Glyphs[b]
			if d := (ga.X + ga.W/2) - (gb.X + gb.W/2); d > ga.W/2+gb.W/4 || -d > ga.W/2+gb.W/4 {
				return d
			}
			return cmp.Compare(ga.Row, gb.Row)
		})
		names, out = append(names, "down the columns"), append(out, down)
		snake := []int{}
		for i := 0; i < n; {
			j := i
			for j < n && s.Glyphs[j].Row == s.Glyphs[i].Row {
				j++
			}
			line := slices.Clone(plain[i:j])
			if s.Glyphs[i].Row%2 == 1 {
				slices.Reverse(line)
			}
			snake = append(snake, line...)
			i = j
		}
		names, out = append(names, "turning at the end of each row"), append(out, snake)
	}
	return
}

// english is how much better than random letters a text is, for each letter.
func english(text string) float64 {
	var l []uint8
	for _, c := range strings.ToUpper(text) {
		if c >= 'A' && c <= 'Z' {
			l = append(l, uint8(c-'A'))
		}
	}
	if len(l) == 0 {
		return -1
	}
	return max(lang.Segment(l), lang.Chars(l))/float64(len(l)) + 1.415
}

// read compares the groups with every alphabet that is known.
func (s *Symbols) read(p *Picture) {
	orderNames, orders := s.orders()
	n := float64(len(s.Glyphs))
	for _, set := range symbolSets() {
		k := len(s.Groups)
		cost := make([][]float64, k)
		for i, g := range s.Groups {
			cost[i] = make([]float64, len(set.shapes))
			for j, t := range set.shapes {
				cost[i][j] = s.Glyphs[g].apart(t)
			}
		}
		// Different groups stand for different letters, the common ones first.
		by := make([]int, k)
		for i := range by {
			by[i] = i
		}
		slices.SortStableFunc(by, func(a, b int) int { return cmp.Compare(s.Counts[b], s.Counts[a]) })
		pick := make([]int, k)
		used := map[int]int{}
		off := 0.0
		type pair struct {
			d    float64
			i, j int
		}
		var all []pair
		for i := range cost {
			for j, d := range cost[i] {
				all = append(all, pair{d, i, j})
			}
			pick[i] = -1
		}
		slices.SortFunc(all, func(a, b pair) int { return cmp.Compare(a.d, b.d) })
		for _, q := range all {
			if _, taken := used[q.j]; pick[q.i] < 0 && !taken {
				pick[q.i], used[q.j] = q.j, q.i
			}
		}
		// Swaps that make it look more like the alphabet as a whole.
		for again := true; again; {
			again = false
			for a := range k {
				for b := range a {
					if pick[a] >= 0 && pick[b] >= 0 && cost[a][pick[b]]+cost[b][pick[a]] < cost[a][pick[a]]+cost[b][pick[b]]-1e-9 {
						pick[a], pick[b] = pick[b], pick[a]
						again = true
					}
				}
			}
		}
		for i := range pick { // or the same letter twice, when nothing else is close
			best := 0
			for j, d := range cost[i] {
				if d < cost[i][best] {
					best = j
				}
			}
			if pick[i] < 0 || cost[i][pick[i]] > cost[i][best]+.03 {
				pick[i] = best
			}
			off += cost[i][pick[i]] * float64(s.Counts[i])
		}
		off /= n
		// Quadoo is made of single lines, which often stop short of each other.
		most := .1
		if set.name == "Quadoo" {
			most = .15
		}
		if off > most*1.1 {
			continue
		}
		letters := make([]string, k)
		for i, j := range pick {
			letters[i] = set.letters[j]
		}
		fit := max(0, 1-off/most)
		for oi, order := range orders {
			text := s.spell(letters, order)
			e := english(text)
			// Few symbols can look like anything, so words count for more then.
			score := fit - .5 + math.Min(e, .8)*math.Min(n/12, 1.2)
			if oi > 0 {
				score -= .12
			}
			s.Readings = append(s.Readings, Reading{Name: set.name, Order: orderNames[oi], Text: text, Letters: letters, Fit: math.Round(fit*100) / 100, Score: score})
		}
	}
	if r := s.flags(p); r != nil {
		s.Readings = append(s.Readings, *r)
	}
	slices.SortStableFunc(s.Readings, func(a, b Reading) int { return cmp.Compare(b.Score, a.Score) })
	seen := map[string]bool{}
	s.Readings = slices.DeleteFunc(s.Readings, func(r Reading) bool {
		k := r.Text + r.Name
		if r.Order == "" {
			k = r.Text
		}
		if seen[k] || r.Score < s.Readings[0].Score-1.2 {
			return true
		}
		seen[k] = true
		return false
	})
	s.Readings = s.Readings[:min(len(s.Readings), 12)]
	if len(s.Readings) > 0 {
		s.Readings[0].Sure = s.Readings[0].sure()
	}
}

// ---- signal flags, which are told apart by colour ----

// Each flag is a small grid: white, blue, red, yellow and black.
var flagRows = map[string]string{
	"A": "WWWBBB/WWWBBB/WWWBBB/WWWBBB/WWWBBB/WWWBBB", "B": "RRRRRR/RRRRRR/RRRRRR/RRRRRR/RRRRRR/RRRRRR", "C": "BBBBBB/WWWWWW/RRRRRR/RRRRRR/WWWWWW/BBBBBB",
	"D": "YYYYYY/BBBBBB/BBBBBB/BBBBBB/BBBBBB/YYYYYY", "E": "BBBBBB/BBBBBB/BBBBBB/RRRRRR/RRRRRR/RRRRRR", "F": "WWRRWW/WRRRRW/RRRRRR/RRRRRR/WRRRRW/WWRRWW",
	"G": "YBYBYB/YBYBYB/YBYBYB/YBYBYB/YBYBYB/YBYBYB", "H": "WWWRRR/WWWRRR/WWWRRR/WWWRRR/WWWRRR/WWWRRR", "I": "YYYYYY/YYKKYY/YKKKKY/YKKKKY/YYKKYY/YYYYYY",
	"J": "BBBBBB/BBBBBB/WWWWWW/WWWWWW/BBBBBB/BBBBBB", "K": "YYYBBB/YYYBBB/YYYBBB/YYYBBB/YYYBBB/YYYBBB", "L": "YYYKKK/YYYKKK/YYYKKK/KKKYYY/KKKYYY/KKKYYY",
	"M": "WBBBBW/BWBBWB/BBWWBB/BBWWBB/BWBBWB/WBBBBW", "N": "BBWBBW/BBWBBW/WWBWWB/BBWBBW/BBWBBW/WWBWWB", "O": "RRRRRR/YRRRRR/YYRRRR/YYYRRR/YYYYRR/YYYYYR",
	"P": "BBBBBB/BBBBBB/BBWWBB/BBWWBB/BBBBBB/BBBBBB", "Q": "YYYYYY/YYYYYY/YYYYYY/YYYYYY/YYYYYY/YYYYYY", "R": "RRYYRR/RRYYRR/YYYYYY/YYYYYY/RRYYRR/RRYYRR",
	"S": "WWWWWW/WWWWWW/WWBBWW/WWBBWW/WWWWWW/WWWWWW", "T": "RRWWBB/RRWWBB/RRWWBB/RRWWBB/RRWWBB/RRWWBB", "U": "RRRWWW/RRRWWW/RRRWWW/WWWRRR/WWWRRR/WWWRRR",
	"V": "RWWWWR/WRWWRW/WWRRWW/WWRRWW/WRWWRW/RWWWWR", "W": "BBBBBB/BWWWWB/BWRRWB/BWRRWB/BWWWWB/BBBBBB", "X": "WWBBWW/WWBBWW/BBBBBB/BBBBBB/WWBBWW/WWBBWW",
	"Y": "YYRRYY/YRRYYR/RRYYRR/RYYRRY/YYRRYY/YRRYYR", "Z": "YYYYYY/KYYYYB/KKYYBB/KKRRBB/KRRRRB/RRRRRR",
}

// flags reads naval signal flags.
func (s *Symbols) flags(p *Picture) *Reading {
	name := func(c [3]float64) byte {
		best, at := math.Inf(1), byte('?')
		for k, v := range map[byte][3]float64{'W': {250, 250, 250}, 'B': {20, 60, 160}, 'R': {215, 25, 35}, 'Y': {252, 215, 20}, 'K': {15, 15, 15}} {
			d := 0.0
			for i := range 3 {
				d += (c[i] - v[i]) * (c[i] - v[i])
			}
			if d < best {
				best, at = d, k
			}
		}
		return at
	}
	letters := make([]string, len(s.Glyphs))
	good, colours := 0.0, 0
	for k := range s.Glyphs {
		g := &s.Glyphs[k]
		if g.W < 9 || g.H < 9 || g.W > 3*g.H || g.H > 2*g.W {
			return nil
		}
		var grid [36]byte
		for i := range grid {
			votes := map[byte]int{}
			for a := range 9 {
				x := g.X + int((float64(i%6)+.2+.3*float64(a%3))/6*float64(g.W-2)+1)
				y := g.Y + int((float64(i/6)+.2+.3*float64(a/3))/6*float64(g.H-2)+1)
				q := p.Pix[4*(y*p.W+x):]
				votes[name([3]float64{float64(q[0]), float64(q[1]), float64(q[2])})]++
			}
			for _, c := range []byte("WBRYK") {
				if votes[c] > votes[grid[i]] {
					grid[i] = c
				}
			}
			colours += btoi(grid[i] == 'B' || grid[i] == 'R' || grid[i] == 'Y')
		}
		best, at := -1, ""
		for l, rows := range flagRows {
			same := 0
			for i, c := range strings.ReplaceAll(rows, "/", "") {
				same += btoi(byte(c) == grid[i])
			}
			if same > best || same == best && l < at {
				best, at = same, l
			}
		}
		letters[k] = at
		good += float64(best) / 36
	}
	good /= float64(len(s.Glyphs))
	if good < .72 || colours < len(s.Glyphs)*9 {
		return nil
	}
	// The shapes of flags are all the same, so the groups come from the letters.
	s.Groups, s.Counts = nil, nil
	var names []string
	for i, l := range letters {
		k := slices.Index(names, l)
		if k < 0 {
			k = len(names)
			names, s.Groups, s.Counts = append(names, l), append(s.Groups, i), append(s.Counts, 0)
		}
		s.Glyphs[i].Group = k
		s.Counts[k]++
	}
	s.Text, letters, s.Readings = s.spell(nil, nil), names, nil
	text := s.spell(letters, nil)
	return &Reading{Name: "Signal flags", Text: text, Letters: letters, Fit: math.Round(good*100) / 100, Score: good + math.Min(english(text), .8)}
}
