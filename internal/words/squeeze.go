package words

import (
	"bytes"
	"cmp"
	"encoding/binary"
	"errors"
	"math"
	"math/bits"
	"runtime"
	"slices"
	"sync"
)

// The stored index is coded bit by bit, each bit costing less the better it was
// guessed. The guesses come from what is already known about the edge: which
// letters follow it, and how common the phrases past it are.
//
// Runs are written after everything they lead to, and backwards. Most edges
// lead to the newest run that nothing leads to yet, so that needs no address.
// Only runs shared by several edges are pointed at, by how often that happens.

type chance uint32 // two guesses of 16 bits, one that learns fast and one slowly

const evens chance = 1<<31 | 1<<15

// zero is how likely a 0 is, out of 4096.
func (p chance) zero() uint32 { return (uint32(p>>16)+uint32(p&0xffff))>>5 + 1 }

func (p chance) after(bit uint32) chance {
	fast, slow := uint32(p>>16), uint32(p&0xffff)
	if bit == 0 {
		return chance((fast+(65500-fast)>>4)<<16 | (slow + (65500-slow)>>7))
	}
	return chance((fast-fast>>4)<<16 | (slow - slow>>7))
}

// coder writes when write is set, and reads otherwise.
type coder struct {
	out   []byte
	low   uint64
	in    []byte
	at    int
	code  uint32
	wide  uint32
	write bool
}

func newReader(in []byte) *coder {
	c := &coder{in: in, wide: math.MaxUint32}
	for range 4 {
		c.code = c.code<<8 | c.next()
	}
	return c
}

func newWriter() *coder { return &coder{write: true, wide: math.MaxUint32} }

func (c *coder) next() uint32 {
	if c.at++; c.at <= len(c.in) {
		return uint32(c.in[c.at-1])
	}
	return 0
}

// put writes a bit of which 0 has a chance of zero in 4096.
func (c *coder) put(zero, bit uint32) {
	part := c.wide >> 12 * zero
	if bit == 0 {
		c.wide = part
	} else {
		if c.low += uint64(part); c.low>>32 != 0 { // carry into what was written
			for i := len(c.out) - 1; ; i-- {
				if c.out[i]++; c.out[i] != 0 {
					break
				}
			}
			c.low &= math.MaxUint32
		}
		c.wide -= part
	}
	for c.wide < 1<<24 {
		c.out = append(c.out, byte(c.low>>24))
		c.low, c.wide = c.low<<8&math.MaxUint32, c.wide<<8
	}
}

func (c *coder) finish() []byte {
	return binary.BigEndian.AppendUint32(c.out, uint32(c.low))
}

func (c *coder) bit(p *chance, bit uint32) uint32 {
	bit = c.step(p.zero(), bit)
	*p = p.after(bit)
	return bit
}

func (c *coder) step(zero, bit uint32) uint32 {
	if c.write {
		c.put(zero, bit)
		return bit
	}
	part := c.wide >> 12 * zero
	if c.code < part {
		c.wide, bit = part, 0
	} else {
		c.code, c.wide, bit = c.code-part, c.wide-part, 1
	}
	for c.wide < 1<<24 {
		c.code, c.wide = c.code<<8|c.next(), c.wide<<8
	}
	return bit
}

// twice is tree with two sets of guesses. The surer of the two counts for more.
func (c *coder) twice(p, q []chance, n int, v uint32) uint32 {
	at := uint32(1)
	for i := n - 1; i >= 0; i-- {
		a, b := int32(p[at].zero()), int32(q[at].zero())
		x, y := max(a-2048, 2048-a)+64, max(b-2048, 2048-b)+64
		x, y = x*x>>8, y*y>>8
		bit := c.step(uint32((a*x+b*y)/(x+y)), v>>i&1)
		p[at], q[at] = p[at].after(bit), q[at].after(bit)
		at = at<<1 | bit
	}
	return at - 1<<n
}

// tree codes a number of n bits, highest bit first. p has 1<<n chances.
func (c *coder) tree(p []chance, n int, v uint32) uint32 {
	at := uint32(1)
	if c.write {
		for i := n - 1; i >= 0; i-- {
			at = at<<1 | c.bit(&p[at], v>>i&1)
		}
		return at - 1<<n
	}
	code, wide := c.code, c.wide // the same as bit, with everything close at hand
	p = p[:1<<n]
	for int(at) < len(p) {
		q := p[at]
		fast, slow := uint32(q>>16), uint32(q&0xffff)
		part := wide >> 12 * ((fast+slow)>>5 + 1)
		if code < part {
			wide = part
			p[at] = chance((fast+(65500-fast)>>4)<<16 | (slow + (65500-slow)>>7))
			at <<= 1
		} else {
			code, wide = code-part, wide-part
			p[at] = chance((fast-fast>>4)<<16 | (slow - slow>>7))
			at = at<<1 | 1
		}
		for wide < 1<<24 {
			b := uint32(0)
			if c.at < len(c.in) {
				b = uint32(c.in[c.at])
			}
			c.at++
			code, wide = code<<8|b, wide<<8
		}
	}
	c.code, c.wide = code, wide
	return at - 1<<n
}

// number codes a number of any size: how many bits it has, then those bits.
func (c *coder) number(p []chance, v uint32) uint32 {
	n := int(c.tree(p, 5, uint32(bits.Len32(v))))
	if n < 2 {
		return uint32(n)
	}
	const known = 4 // how many of the top bits are worth guessing
	k := min(n-1, known)
	low := n - 1 - k
	top := c.tree(p[32+n<<known:], k, v>>low&(1<<k-1)) | 1<<k
	for i := low - 1; i >= 0; i-- {
		half := evens
		top = top<<1 | c.bit(&half, v>>i&1)
	}
	return top
}

const numberSize = 32 + 32<<4

func chances(n int) []chance {
	p := make([]chance, n)
	for i := range p {
		p[i] = evens
	}
	return p
}

// How an edge goes on.
const (
	stops  = iota // it doesn't
	newest        // to the newest run that nothing leads to
	shared        // to a run that something else leads to as well
)

const runLimit = 64 // more edges than there are symbols

// shape codes the letters of an index and how they follow each other. While
// reading, the slices of x are empty but have room. shares is how often each run
// is pointed at by an address. done is told how far it is.
func (x *index) shape(c *coder, shares []uint32, done func(edges int)) error {
	kinds, first, syms := chances(64*4*4), chances(3*64*4*2), chances(64*64*64*2)
	flags, times, ranks := chances(4), chances(numberSize), chances(numberSize)
	// How often each run is shared comes first, because the most shared get the
	// shortest addresses.
	runs, edges := len(shares), len(x.edges)
	was := uint32(0)
	many := 0
	for i, n := range shares {
		some := c.bit(&flags[was], uint32(btoi(n > 0)))
		if some == 1 {
			shares[i] = c.number(times, n)
			many++
		}
		was = was<<1&2 | some
	}
	order := make([]uint32, 0, many)
	for i, n := range shares {
		if n > 0 {
			order = append(order, uint32(i))
		}
	}
	slices.SortFunc(order, func(a, b uint32) int {
		if n := cmp.Compare(shares[b], shares[a]); n != 0 {
			return n
		}
		return cmp.Compare(a, b)
	})
	var rank, runOf []uint32
	if c.write {
		rank, runOf = make([]uint32, runs), make([]uint32, edges)
		for r, run := range order {
			rank[run] = uint32(r)
		}
		run := uint32(0)
		for i := range edges {
			runOf[i] = run
			if x.edges[i].sym&lastEdge != 0 {
				run++
			}
		}
	}
	starts := shares  // which isn't needed any more, and has room for one per run
	var free []uint32 // where the runs that nothing leads to yet start
	var sym8 [runLimit]uint8
	var to32 [runLimit]uint32
	at := 0
	for r := range runs {
		n, stop := 0, at
		if c.write {
			for x.edges[stop].sym&lastEdge == 0 {
				stop++
			}
		}
		prev, prevKind := uint32(63), uint32(3)
		for more := uint32(1); more == 1; n++ {
			if n == runLimit || at+n >= edges {
				return errDamaged
			}
			var kind, sym uint32
			to := uint32(noTarget)
			if c.write {
				i := stop - n
				sym, to = uint32(x.edges[i].sym&^lastEdge), x.edges[i].target
				more = uint32(btoi(i > at))
				switch {
				case to == noTarget:
				case len(free) > 0 && free[len(free)-1] == to:
					kind = newest
				default:
					kind = shared
				}
			}
			kind = c.tree(kinds[(prev*4+prevKind)*4:], 2, kind)
			next, after, others := uint32(63), prev, uint32(0)
			switch kind {
			case stops:
			case newest:
				if len(free) == 0 {
					return errDamaged
				}
				to = free[len(free)-1]
				free = free[:len(free)-1]
			case shared:
				v := uint32(0)
				if c.write {
					v = rank[runOf[to]]
				}
				v = c.number(ranks, v)
				if int(v) >= len(order) || int(order[v]) >= r {
					return errDamaged
				}
				to = starts[order[v]]
			default:
				return errDamaged
			}
			if kind != stops {
				// The letters that follow say much about this one.
				s := x.edges[to].sym
				next, others = uint32(s&^lastEdge), uint32(1-s>>7)
				if prev == 63 {
					after = 62
					if t := x.edges[to].target; t != noTarget {
						after = uint32(x.edges[t].sym &^ lastEdge)
					}
				}
			}
			if sym = c.tree(syms[((next*64+after)*2+uint32(btoi(prev == 63)))*64:], 6, sym); sym >= symbols {
				return errDamaged
			}
			more = c.bit(&first[((kind*64+sym)*4+uint32(min(n, 3)))*2+others], more)
			sym8[n], to32[n] = uint8(sym), to
			prev, prevKind = sym, kind
		}
		if !c.write {
			for i := range n {
				x.edges[at+i].sym, x.edges[at+i].target = sym8[n-1-i], to32[n-1-i]
			}
			x.edges[at+n-1].sym |= lastEdge
		}
		starts[r], free = uint32(at), append(free, uint32(at))
		if at += n; r&0xffff == 0 {
			done(at)
		}
	}
	if at != edges || len(free) != 1 {
		return errDamaged
	}
	x.root = free[0]
	done(at)
	return nil
}

// weights codes how common the phrase that ends at each edge is, by how common
// the ones after it are. It fills in best at the start of each run. upTo waits
// until that many edges are known and says how many there are, or 0 to stop.
func (x *index) weights(c *coder, upTo func(edge int) int) {
	some, term := chances(3*64*64*2), chances(3*256*256)
	ready, from, was := 0, 0, uint32(1)
	best := uint8(0)
	for i := range x.edges {
		if i >= ready {
			if ready = upTo(i + 1); ready == 0 {
				return
			}
		}
		kind, common := uint32(stops), uint32(0)
		if t := x.edges[i].target; t != noTarget {
			kind, common = newest, uint32(x.edges[t].best)
			if x.edges[t].sym&lastEdge == 0 {
				kind = shared // stands for several here
			}
		}
		v := uint32(x.edges[i].term)
		if kind == stops || c.bit(&some[((kind*64+uint32(x.edges[i].sym&^lastEdge))*64+common>>2)*2+was], uint32(btoi(v > 0))) == 1 {
			v = c.tree(term[(kind*256+common)*256:], 8, v)
			was = 1
		} else {
			v, was = 0, 0
		}
		x.edges[i].term = uint8(v)
		best = max(best, uint8(v), uint8(common))
		if x.edges[i].sym&lastEdge != 0 {
			x.edges[from].best = best
			best, from, was = 0, i+1, 1
		}
	}
}

var errDamaged = errors.New("damaged word index")

func btoi(b bool) int {
	if b {
		return 1
	}
	return 0
}

// respell copies the graph in the order squeeze needs. A run is only shared when
// an address would take more room than writing it again.
func (x *index) respell() (*index, []uint32) {
	n := len(x.edges)
	leads := make([]uint32, n) // how many edges lead to the run that starts here
	for _, e := range x.edges {
		if t := e.target; t != noTarget {
			leads[t]++
		}
	}
	const edgeBits, addressBits = 7, 23.5
	address := func(t uint32) float32 { return float32(addressBits - math.Log2(float64(leads[t]))) }
	spelled := make([]float32, n) // what a run and everything after it takes
	from := 0
	sum := float32(0)
	for i := range n {
		sum += edgeBits
		if t := x.edges[i].target; t != noTarget {
			if leads[t] == 1 {
				sum += spelled[t]
			} else {
				sum += min(spelled[t], address(t))
			}
		}
		if x.edges[i].sym&lastEdge != 0 {
			spelled[from], from, sum = sum, i+1, 0
		}
	}
	y := &index{size: x.size, total: x.total}
	var shares, runAt []uint32
	copied := map[uint32]uint32{} // the number of the new run, for shared ones
	var write func(at uint32) uint32
	write = func(at uint32) uint32 {
		var to [64]uint32
		k := 0
		for i := at; ; i++ {
			to[k] = noTarget
			if t := x.edges[i].target; t != noTarget {
				again := leads[t] > 1 && spelled[t] > address(t)
				if run, ok := copied[t]; ok && again {
					shares[run]++
					to[k] = runAt[run]
				} else {
					run := write(t)
					if again {
						copied[t] = run
					}
					to[k] = runAt[run]
				}
			}
			k++
			if x.edges[i].sym&lastEdge != 0 {
				break
			}
		}
		run := uint32(len(shares))
		shares, runAt = append(shares, 0), append(runAt, uint32(len(y.edges)))
		for i, e := range x.edges[at : int(at)+k] {
			e.target = to[i]
			y.edges = append(y.edges, e)
		}
		return run
	}
	run := write(x.root)
	y.root = runAt[run]
	return y, shares
}

func (x *index) store() []byte {
	y, shares := x.respell()
	n := len(y.edges)
	a, b := newWriter(), newWriter()
	if err := y.shape(a, shares, func(int) {}); err != nil {
		panic(err) // the coder and the graph disagree
	}
	y.weights(b, func(int) int { return n })
	letters, weights := a.finish(), b.finish()
	var out []byte
	for _, v := range []uint64{uint64(n), uint64(len(shares)), uint64(x.size), math.Float64bits(x.total), uint64(len(letters))} {
		out = binary.LittleEndian.AppendUint64(out, v)
	}
	return append(append(out, letters...), weights...)
}

// Join puts packed indexes behind each other, in the order of their phrases.
// They are read side by side, one on each processor core.
func Join(parts ...[]byte) []byte {
	out := binary.LittleEndian.AppendUint64(nil, uint64(len(parts)))
	for _, p := range parts {
		out = binary.LittleEndian.AppendUint64(out, uint64(len(p)))
	}
	return append(out, bytes.Join(parts, nil)...)
}

func unpack(data []byte) (*index, error) {
	word := func(b []byte, i int) uint64 {
		if len(b) < 8*(i+1) {
			return math.MaxUint64
		}
		return binary.LittleEndian.Uint64(b[8*i:])
	}
	many := word(data, 0)
	if many < 1 || many > 64 || uint64(len(data)) < 8*(many+1) {
		return nil, errDamaged
	}
	type part struct {
		x             *index
		at            int // where its edges go
		shares        int
		letters, rest []byte
		err           error
	}
	parts := make([]part, many)
	rest, edges := data[8*(many+1):], 0
	for i := range parts {
		n := word(data, i+1)
		if n < front || n > uint64(len(rest)) {
			return nil, errDamaged
		}
		b := rest[:n]
		rest = rest[n:]
		size, runs, cut := word(b, 0), word(b, 1), word(b, 4)
		if size < 1 || size > 1<<28 || runs < 1 || runs > size || cut > n-front {
			return nil, errDamaged
		}
		parts[i] = part{x: &index{size: int(word(b, 2)), total: math.Float64frombits(word(b, 3))}, at: edges, shares: int(runs), letters: b[front : front+cut], rest: b[front+cut:]}
		edges += int(size)
	}
	if edges > 1<<30 {
		return nil, errDamaged
	}
	const spare = 1 << 14 // for the runs that join the parts
	x := &index{total: parts[0].x.total, edges: make([]edge, edges, edges+spare), ahead: make([]uint32, edges, edges+spare)}
	var all sync.WaitGroup
	turn := make(chan struct{}, runtime.GOMAXPROCS(0)) // no more at once than there are cores
	for i := range parts {
		p, to := &parts[i], edges
		if i+1 < len(parts) {
			to = parts[i+1].at
		}
		x.size += p.x.size
		p.x.edges, p.x.ahead = x.edges[p.at:to], x.ahead[p.at:to]
		all.Add(1)
		go func() {
			defer all.Done()
			turn <- struct{}{}
			defer func() { <-turn }()
			if p.err = p.x.read(p.letters, p.rest, p.shares); p.err == nil {
				p.x.finish()
				x.move(p.at, to)
				p.x.root += uint32(p.at)
			}
		}()
	}
	all.Wait()
	for i, p := range parts {
		if p.err != nil {
			return nil, p.err
		}
		if x.top = max(x.top, p.x.top); i == 0 {
			x.root = p.x.root
			continue
		}
		var err error
		if x.root, err = x.merge(x.root, p.x.root, 0); err != nil {
			return nil, err
		}
	}
	return x, nil
}

// move says that the edges from one place to another were read as if they were
// first, so that they lead to the right ones now.
func (x *index) move(from, to int) {
	for i := range x.edges[from:to] {
		if e := &x.edges[from+i]; e.target != noTarget {
			e.target += uint32(from)
		}
	}
}

// run is all of the edges that start somewhere.
func (x *index) run(at uint32) []edge {
	end := at
	for x.edges[end].sym&lastEdge == 0 {
		end++
	}
	return x.edges[at : end+1]
}

const front = 5 * 8 // the numbers before each part

func (x *index) read(letters, rest []byte, shares int) error {
	// The weights are read by another thread, a little behind the letters.
	ready, read := make(chan int, 1024), make(chan struct{})
	go func() {
		defer close(read)
		x.weights(newReader(rest), func(edge int) int {
			for at := range ready {
				if at >= edge {
					return at
				}
			}
			return 0
		})
	}()
	err := x.shape(newReader(letters), make([]uint32, shares), func(at int) { ready <- at })
	close(ready)
	<-read
	return err
}

// merge makes one run of two. The parts only have the beginning of the phrase
// where they were cut in common, so there is little to do.
func (x *index) merge(a, b uint32, depth int) (uint32, error) {
	if depth > 250 {
		return 0, errDamaged
	}
	var run []edge
	for i := a; ; i++ {
		run = append(run, edge{sym: x.edges[i].sym &^ lastEdge, term: x.edges[i].term, target: x.edges[i].target})
		if x.edges[i].sym&lastEdge != 0 {
			break
		}
	}
	for i := b; ; i++ {
		e := edge{sym: x.edges[i].sym &^ lastEdge, term: x.edges[i].term, target: x.edges[i].target}
		if k := slices.IndexFunc(run, func(o edge) bool { return o.sym == e.sym }); k < 0 {
			run = append(run, e)
		} else {
			o := &run[k]
			o.term = max(o.term, e.term)
			switch {
			case o.target == noTarget:
				o.target = e.target
			case e.target != noTarget:
				var err error
				if o.target, err = x.merge(o.target, e.target, depth+1); err != nil {
					return 0, err
				}
			}
		}
		if x.edges[i].sym&lastEdge != 0 {
			break
		}
	}
	if len(x.edges)+len(run) > cap(x.edges) {
		return 0, errDamaged
	}
	at := len(x.edges)
	n := at + len(run)
	x.edges, x.ahead = x.edges[:n], x.ahead[:n]
	ahead, far := uint32(0), uint8(0)
	for i, e := range run {
		k := at + i
		x.edges[k].sym, x.edges[k].term, x.edges[k].target, x.edges[k].best = e.sym, e.term, e.target, e.term
		long := uint8(btoi(e.sym != space))
		ahead |= bitOf(1 << e.sym)
		if e.target != noTarget {
			ahead |= x.ahead[e.target] & aheadSet
			long = uint8(min(255, int(long)+int(x.far(e.target))))
			for j := e.target; ; j++ {
				x.edges[k].best = max(x.edges[k].best, x.edges[j].best)
				if x.edges[j].sym&lastEdge != 0 {
					break
				}
			}
		}
		far = max(far, long)
	}
	x.ahead[at] = ahead | farBits(far)
	x.edges[n-1].sym |= lastEdge
	return uint32(at), nil
}
