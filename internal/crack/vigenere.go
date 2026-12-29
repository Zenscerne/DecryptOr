package crack

import (
	"math"
	"sort"
	"sync"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// solver attacks the Vigenere family: every cipher where one key letter acts on
// one text letter.
type solver struct {
	*board
	opt      Options
	abc      *cipher.Alphabet
	pos      []uint8 // ciphertext positions in abc
	alphabet string  // abc spelled out, unless it is A to Z

	modes   []cipher.Mode
	pattern []int8 // key letters already known
	lens    []int  // key lengths to try, likeliest first
	classic int
}

func newSolver(b *board, opt Options) *solver {
	s := &solver{board: b, opt: opt, abc: opt.Alphabet, pos: make([]uint8, len(b.ct))}
	if s.abc == nil {
		s.abc = cipher.Standard
	}
	if a := s.abc.String(); a != cipher.Standard.String() {
		s.alphabet = a
	}
	for i, c := range b.ct {
		s.pos[i] = s.abc.Pos[c]
	}
	return s
}

// prepare works out what every pass needs.
func (s *solver) prepare(modes []cipher.Mode) {
	s.modes = modes
	s.pattern = parsePattern(s.opt.KeyPattern)
	s.credit = known(s.pattern) + s.cribCredit()
	s.lens = s.keyLengths(s.pattern)
	s.rankLengths(s.lens)
	for _, m := range modes {
		if m == cipher.Vigenere || m == cipher.VariantBeaufort {
			s.classic++
		}
	}
}

func (s *solver) vigenere(modes []cipher.Mode) {
	s.prepare(modes)
	long := longSolver(s.board, s.opt, modes)
	for p := range 4 {
		if s.pass(p); s.stop() || !s.opt.Deep && s.top() >= stopAt {
			return
		}
		if long != nil && p < 2 {
			if long.pass(p); s.stop() || !s.opt.Deep && s.top() >= stopAt {
				return
			}
		}
	}
}

// pass searches for keys. A narrow search finds most of them almost at once;
// only messages that resist it are worth a wider one.
func (s *solver) pass(pass int) {
	opt, n := s.opt, len(s.ct)
	if n == 0 {
		return
	}
	widths := []int{min(150, 100_000/n), 1500, 500_000 / n, 5_000_000 / n}
	if pass == 3 && !opt.Deep || pass > 0 && widths[pass] <= widths[pass-1] {
		return
	}
	certain := func() bool { return s.stop() || !opt.Deep && s.top() >= beyondDoubt }
	var words, jobs []func()
	if pass == 0 && opt.longer == 0 {
		for _, m := range s.modes {
			for _, h := range opt.Keys {
				if k, err := cipher.ModeKey(h, m); err == nil {
					s.add(m, k, true)
				}
			}
			if s.pattern == nil && opt.KeyLen == 0 && m != cipher.Gronsfeld {
				words = append(words, func() { s.dictionary(m) })
			}
		}
		if n < 80 {
			parallel(words, certain)
			words = nil
			if certain() {
				return
			}
		}
	}
	for _, L := range s.lens {
		for _, m := range s.modes {
			for _, fixed := range s.constraints(m, L, s.pattern) {
				for _, english := range []bool{true, false} {
					// With random keys these repeat work done elsewhere: Variant
					// Beaufort is Vigenere with the key letters negated, and
					// reversing the Porta tables only renames the keys.
					if !english && s.pattern == nil && (m == cipher.VariantBeaufort && s.classic > 1 || m == cipher.PortaReverse) {
						continue
					}
					if english && m == cipher.Gronsfeld {
						continue // digits don't spell anything
					}
					jobs = append(jobs, func() { s.columns(m, L, english, fixed, widths[pass]) })
				}
			}
			if pass == 1 && s.breaks != nil && m != cipher.Autokey && m < cipher.Gronsfeld && n <= 150 {
				for _, fixed := range s.shapeStarts(m, L, s.pattern) {
					jobs = append(jobs, func() { s.wordShapes(m, L, fixed) })
				}
			}
		}
	}
	parallel(append(jobs, words...), certain)
	s.refine(s.pattern, 3+9*min(pass, 1))
	// A Vigenere key that never goes past J was probably typed as digits.
	if len(opt.Ciphers) == 0 {
		for _, r := range s.ranked()[:min(1, len(s.best))] {
			if r.Cipher == "vigenere" && len(r.key) >= 4 && lang.Rank(r.key) < 0 {
				s.add(cipher.Gronsfeld, r.key, true)
			}
		}
	}
}

// rankLengths puts the most likely key lengths first. With the right length,
// each column was shifted by one key letter, so its letters repeat the way
// English letters do.
func (s *solver) rankLengths(lens []int) {
	if len(s.ct) < 40 {
		return
	}
	fit := map[int]float64{}
	for _, L := range lens {
		same, pairs := 0.0, 0.0
		for j := range L {
			var c [26]float64
			n := 0.0
			for i := j; i < len(s.ct); i += L {
				c[s.ct[i]]++
				n++
			}
			for _, x := range c {
				same += x * (x - 1)
			}
			pairs += n * (n - 1)
		}
		if pairs > 0 {
			fit[L] = (same - pairs/26) / math.Sqrt(pairs*2/26)
		}
	}
	sort.SliceStable(lens, func(i, j int) bool { return fit[lens[i]]-0.1*float64(lens[i]) > fit[lens[j]]-0.1*float64(lens[j]) })
}

// refine tries every one-letter change to the leading keys under the full
// score. The searches rank by letters; only here do whole words get a say.
func (s *solver) refine(pattern []int8, leaders int) {
	if len(s.ct) > 300 {
		return // long texts leave no doubt about single letters
	}
	done := map[string]bool{}
	for range 4 {
		var jobs []func()
		n := 0
		for _, r := range s.ranked() {
			if r.key == nil {
				continue
			}
			if n++; n > leaders {
				break
			}
			if done[string(r.letters)] {
				continue
			}
			done[string(r.letters)] = true
			jobs = append(jobs, func() {
				key := append([]uint8(nil), r.key...)
				for j, old := range key {
					if len(pattern) == len(key) && pattern[j] >= 0 {
						continue
					}
					for k := uint8(0); k < keySpan(r.mode); k++ {
						key[j] = k
						s.add(r.mode, append([]uint8(nil), key...), false)
					}
					key[j] = old
				}
			})
		}
		if len(jobs) == 0 {
			return
		}
		parallel(jobs, s.stop)
	}
}

func (s *solver) keyLengths(pattern []int8) []int {
	if pattern != nil {
		return []int{len(pattern)}
	}
	if s.opt.KeyLen > 0 {
		return []int{s.opt.KeyLen}
	}
	var out []int
	for L := s.opt.longer + 1; L <= s.opt.MaxKey && L <= len(s.ct); L++ {
		out = append(out, L)
	}
	return out
}

// parsePattern turns "RAN??" into letters with -1 for unknowns.
func parsePattern(p string) []int8 {
	var out []int8
	for i := 0; i < len(p); i++ {
		if p[i] == '?' || p[i] == '_' || p[i] == '.' {
			out = append(out, -1)
		} else if c := p[i] | 0x20; c >= 'a' && c <= 'z' {
			out = append(out, int8(c-'a'))
		}
	}
	return out
}

// known is the letter-model value of the given parts of a key.
func known(pattern []int8) float64 {
	var t float64
	var run []uint8
	for i := 0; i <= len(pattern); i++ {
		if i < len(pattern) && pattern[i] >= 0 {
			run = append(run, uint8(pattern[i]))
			continue
		}
		seg := lang.Segment(run)
		t -= math.Max(seg, lang.Chars(run))
		run = run[:0]
	}
	return t
}

func (s *solver) cribCredit() float64 {
	if len(s.crib) == 0 {
		return 0
	}
	seg := lang.Segment(s.crib)
	return math.Max(0, -math.Max(seg, lang.Chars(s.crib))-math.Log10(float64(len(s.ct))))
}

func blank(L int, pattern []int8) []int8 {
	f := make([]int8, L)
	for i := range f {
		f[i] = -1
	}
	copy(f, pattern)
	return f
}

// pin works out the key letters needed to put the crib at one position. It
// returns nil if that contradicts itself or the pattern.
func (s *solver) pin(m cipher.Mode, L int, pattern []int8, at int) []int8 {
	f := blank(L, pattern)
	for i, p := range s.crib {
		q, ok := s.keyLetter(m, at+i, p)
		if !ok {
			return nil
		}
		k := int8(q)
		if j := (at + i) % L; f[j] < 0 {
			f[j] = k
		} else if f[j] != k {
			return nil
		}
	}
	return f
}

// constraints lists the partly known keys to search. Without a crib there is
// just one. A crib gives one for each position it could sit at.
func (s *solver) constraints(m cipher.Mode, L int, pattern []int8) [][]int8 {
	if len(s.crib) == 0 || m == cipher.Autokey {
		return [][]int8{blank(L, pattern)}
	}
	// The open search comes along too: it often wins outright, and its results
	// are still checked for the crib.
	out := [][]int8{blank(L, pattern)}
	for at := 0; at+len(s.crib) <= len(s.ct); at++ {
		if f := s.pin(m, L, pattern, at); f != nil {
			out = append(out, f)
		}
	}
	return out
}

// shapeStarts is the same for the word-shape search, where a crib that is a
// whole word can only sit in a slot of its own length.
func (s *solver) shapeStarts(m cipher.Mode, L int, pattern []int8) [][]int8 {
	out := [][]int8{blank(L, pattern)}
	if len(s.crib) > 0 {
		s.eachWord(func(a, b int) {
			if b-a == len(s.crib) {
				if f := s.pin(m, L, pattern, a); f != nil {
					out = append(out, f)
				}
			}
		})
	}
	return out
}

// keyLetter returns the key letter that turns ciphertext letter i into p.
func (s *solver) keyLetter(m cipher.Mode, i int, p uint8) (uint8, bool) {
	k, ok := m.KeyFor(int(s.pos[i]), int(s.abc.Pos[p]))
	return s.abc.Letter[k], ok
}

// add scores a key and records it.
func (s *solver) add(m cipher.Mode, key []uint8, hint bool) {
	if m != cipher.Autokey {
		key = primitive(key)
	}
	k := s.keyScore(m, key)
	if hint && !math.IsInf(k, -1) {
		k = math.Max(k, -2)
	}
	s.offer(Result{
		Cipher: m.String(), Key: cipher.ShowKey(key, m), Alphabet: s.alphabet,
		letters: cipher.DecryptLetters(s.ct, key, m, s.abc),
		key:     key, mode: m,
		finish: func() string {
			return cipher.Overlay(s.text, cipher.DecryptLetters(cipher.Letters(s.text), key, m, s.abc))
		},
	}, k)
}

func (s *solver) keyScore(m cipher.Mode, key []uint8) float64 {
	L := float64(len(key))
	switch m {
	case cipher.Gronsfeld:
		for _, k := range key {
			if k > 9 {
				return math.Inf(-1)
			}
		}
		return -L - math.Log10(30)
	case cipher.Porta, cipher.PortaReverse: // pairs of key letters are the same key
		return math.Max(lang.Key(key), math.Log10(0.15)-L*math.Log10(13)-math.Log10(30))
	}
	return lang.Key(key)
}

// primitive reduces ABCABC to ABC.
func primitive(k []uint8) []uint8 {
next:
	for d := 1; d <= len(k)/2; d++ {
		if len(k)%d != 0 {
			continue
		}
		for i := d; i < len(k); i++ {
			if k[i] != k[i-d] {
				continue next
			}
		}
		return k[:d]
	}
	return k
}

// shortText is how many letters are so few that several keys give real words, and
// the most that can be done is to list the likeliest.
const shortText = 15

// dictionary tries every word as the key. The opening letters are enough to
// throw out nearly all of them.
func (s *solver) dictionary(m cipher.Mode) {
	n := min(len(s.pos), 300)
	var table [26 * 26]uint8 // plaintext letter for each ciphertext position and key letter
	for x := range 26 {
		for k := range 26 {
			table[x*26+k] = s.abc.Letter[m.Combine(x, int(s.abc.Pos[k]))]
		}
	}
	decrypt := func(p, key []uint8, to int) {
		for i, j := 0, 0; i < to; i++ {
			k := key[j]
			if m == cipher.Autokey && i >= len(key) {
				k = p[i-len(key)]
			} else if j++; j == len(key) {
				j = 0
			}
			p[i] = table[int(s.pos[i])*26+int(k)]
		}
	}
	type hit struct {
		i int32
		s float32
	}
	hits := make([]hit, 0, len(lang.Words))
	buf := make([]uint8, n)
	look := min(n, 16)
	for i, w := range lang.Words {
		if len(w.Letters) <= len(s.pos) {
			decrypt(buf, w.Letters, look)
			hits = append(hits, hit{int32(i), float32(lang.Quick(buf[:look]) + rankCost[i>>6])})
		}
	}
	keep := 3000
	if len(s.ct) <= shortText {
		keep = 60_000 // letters say little here, so whole words decide
	}
	if s.opt.Deep || len(s.crib) > 0 {
		keep = 20_000
	}
	best := func(k int) {
		if len(hits) > k {
			// A histogram finds the cut without sorting everything.
			var hist [1024]int
			slot := func(v float32) int { return min(1023, int(-v*10)) }
			for _, h := range hits {
				hist[slot(h.s)]++
			}
			cut, t := 0, 0
			for ; cut < 1023 && t+hist[cut] < k; cut++ {
				t += hist[cut]
			}
			kept := hits[:0]
			for _, h := range hits {
				if slot(h.s) <= cut {
					kept = append(kept, h)
				}
			}
			hits = kept
		}
	}
	best(keep)
	if n > look {
		for i, h := range hits {
			decrypt(buf, lang.Words[h.i].Letters, n)
			hits[i].s = float32(lang.Quick(buf) + rankCost[h.i>>6])
		}
	}
	sort.Slice(hits, func(a, b int) bool { return hits[a].s > hits[b].s })
	for i, h := range hits[:min(keep/20, len(hits))] {
		if i >= 40 && float64(h.s)+s.base < s.top()-8 {
			break
		}
		s.add(m, lang.Words[h.i].Letters, false)
	}
}

// rankCost is the price of an unusual word, by blocks of 64 words.
var rankCost = func() (t [4096]float64) {
	for i := range t {
		t[i] = -math.Log10(float64(i)*64 + 1500)
	}
	return
}()

const nStates = lang.A3

// scratch is the working memory of one columns search, reused between them.
type scratch struct {
	cost    [nStates]int32
	seen    [nStates]uint32 // the step cost was last set in
	step    uint32
	touched []int32
	states  []int32
	costs   []int32
	back    []uint8
	letters []uint8
	ctx     []int32
}

var scratches = sync.Pool{New: func() any { return new(scratch) }}

// columns finds the best key of length L outright, without random restarts.
//
// Write the ciphertext in rows of L letters. Choosing key letter j fixes the
// plaintext in the whole of column j, and the score of column j depends only on
// key letters j-3..j. So the best key is a shortest path through states made of
// the last three key letters (the Viterbi algorithm). Only the most promising
// states are kept, up to width. The joins between rows are left out here and
// settled afterwards by polish.
func (s *solver) columns(m cipher.Mode, L int, english bool, fixed []int8, width int) {
	if L > len(s.ct) {
		return
	}
	n := min(len(s.ct), max(150, 14*L)) // enough to be sure of the key
	base := s.base * float64(n) / float64(len(s.ct))
	width = max(60, min(nStates, width))
	w := scratches.Get().(*scratch)
	defer scratches.Put(w)

	// letters holds the plaintext of column j under key letter k at [j][k][row].
	rows := (n + L - 1) / L
	if need := L * 26 * rows; cap(w.letters) < need {
		w.letters = make([]uint8, need)
	}
	if need := L * nStates; cap(w.back) < need {
		w.back = make([]uint8, need)
	}
	if cap(w.ctx) < rows {
		w.ctx = make([]int32, rows)
	}
	letters, back, ctx := w.letters[:L*26*rows], w.back[:L*nStates], w.ctx[:rows]
	for j := range L {
		for k := range 26 {
			q := int(s.abc.Pos[k])
			at := (j*26 + k) * rows
			for i := j; i < n; i += L {
				p := s.abc.Letter[m.Combine(int(s.pos[i]), q)]
				if m == cipher.Autokey {
					q = int(s.abc.Pos[p])
				}
				letters[at] = p
				at++
			}
		}
	}

	w.states, w.costs = append(w.states[:0], 0), append(w.costs[:0], 0)
	for j := range L {
		w.step++
		w.touched = w.touched[:0]
		table := lang.Cost(min(j, 3))
		height := (n - j + L - 1) / L
		column := func(j, k int) []uint8 { return letters[(j*26+k)*rows:][:height] }
		from, to, by := 0, int(keySpan(m)), 1
		if !english && (m == cipher.Porta || m == cipher.PortaReverse) {
			by = 2 // Porta key letters work in pairs, AB, CD and so on
		}
		if fixed[j] >= 0 {
			from, to = int(fixed[j]), int(fixed[j])+1
		}
		for si, st := range w.states {
			base := w.costs[si]
			k1, k2, k3 := int(st%26), int(st/26%26), int(st/676) // most recent first
			switch {
			case j >= 3:
				a, b, c := column(j-3, k3), column(j-2, k2), column(j-1, k1)
				for r := range ctx[:height] {
					ctx[r] = ((int32(a[r])*26+int32(b[r]))*26 + int32(c[r])) * 26
				}
			case j == 2:
				b, c := column(0, k2), column(1, k1)
				for r := range ctx[:height] {
					ctx[r] = (int32(b[r])*26 + int32(c[r])) * 26
				}
			case j == 1:
				for r, c := range column(0, k1) {
					ctx[r] = int32(c) * 26
				}
			default:
				clear(ctx)
			}
			next := st % lang.A2 * 26
			row := ctx[:height]
			for k := from; k < to; k += by {
				v := base
				if english {
					v += int32(table[int(st)*26+k])
				}
				for r, p := range column(j, k) {
					v += int32(table[row[r]+int32(p)])
				}
				t := next + int32(k)
				if w.seen[t] != w.step {
					w.seen[t] = w.step
					w.touched = append(w.touched, t)
				} else if v >= w.cost[t] {
					continue
				}
				w.cost[t] = v
				back[j*nStates+int(t)] = uint8(k3)
			}
		}
		w.prune(width)
	}

	// Several endings, so near misses and joins get a fair look.
	order := make([]int, len(w.states))
	for i := range order {
		order[i] = i
	}
	sort.Slice(order, func(a, b int) bool { return w.costs[order[a]] < w.costs[order[b]] })
	ends, polished := 8, 1
	if width > 200 {
		ends, polished = 24, 8
	}
	if L == 1 {
		ends = 26
	}
	if s.opt.Deep {
		ends = 200
	}
	price := base + modeCost(m)
	if !english {
		price -= float64(L)*math.Log10(float64(keySpan(m))) + 2
	}
	for i, o := range order[:min(ends, len(order))] {
		// Words can lift a score well above what letters alone suggest, but
		// not without limit.
		if i > 0 && price-float64(w.costs[o])/lang.PerUnit < math.Min(s.top(), 20)-12 {
			break
		}
		st := w.states[o]
		key := make([]uint8, L)
		for j := L - 1; j >= 0; j-- {
			key[j] = uint8(st % 26)
			st = st/26 + int32(back[j*nStates+int(st)])*lang.A2
		}
		if i < polished {
			s.polish(m, key, english, fixed)
		}
		s.add(m, key, false)
	}
}

func modeCost(m cipher.Mode) float64 { return math.Log10(share[m.String()]) }

// keySpan is how many key letters the cipher really has.
func keySpan(m cipher.Mode) uint8 {
	if m == cipher.Gronsfeld {
		return 10
	}
	return 26
}

// prune moves the cheapest states into the list for the next step.
func (w *scratch) prune(width int) {
	low := int32(math.MaxInt32)
	for _, t := range w.touched {
		low = min(low, w.cost[t])
	}
	cut := int32(math.MaxInt32)
	if len(w.touched) > width {
		var hist [2048]int32
		for _, t := range w.touched {
			hist[min(2047, w.cost[t]-low)]++
		}
		c, total := int32(0), int32(0)
		for ; c < 2047 && total+hist[c] < int32(width); c++ {
			total += hist[c]
		}
		cut = low + c
	}
	w.states, w.costs = w.states[:0], w.costs[:0]
	for _, t := range w.touched {
		if w.cost[t] <= cut {
			w.states, w.costs = append(w.states, t), append(w.costs, w.cost[t])
		}
	}
}

// polish changes one key letter at a time while that helps, now counting the
// joins between rows that columns had to ignore.
func (s *solver) polish(m cipher.Mode, key []uint8, english bool, fixed []int8) {
	ct := s.ct
	if len(ct) > 400 && len(ct) > 20*len(key) {
		ct = ct[:max(400, 20*len(key))]
	}
	score := func() float64 {
		v := lang.Chars(cipher.DecryptLetters(ct, key, m, s.abc))
		if english {
			v += lang.Chars(key)
		}
		return v
	}
	best := score()
	for range 4 {
		improved := false
		for j := range key {
			if fixed[j] >= 0 {
				continue
			}
			keep := key[j]
			for k := uint8(0); k < keySpan(m); k++ {
				key[j] = k
				if v := score(); v > best {
					best, keep, improved = v, k, true
				}
			}
			key[j] = keep
		}
		if !improved {
			return
		}
	}
}

// wordShapes uses visible word lengths. It guesses real words for the opening
// slots, which fixes key letters, which in turn predict the words that follow.
func (s *solver) wordShapes(m cipher.Mode, L int, fixed []int8) {
	if 4*L > 3*len(s.ct) {
		return // almost nothing left over to check a guess against
	}
	width, vocab := 400, 20_000
	if s.opt.Deep {
		width, vocab = 4000, 60_000
	}
	type state struct {
		key []int8 // -1 = not known yet
		s   float64
	}
	type step struct {
		parent, word int // word -1: the key already decided this word
		s            float64
	}
	beam := []state{{fixed, 0}}
	byLen := lang.ByLength(vocab)
	byScore := func(x []step) { sort.Slice(x, func(i, j int) bool { return x[i].s > x[j].s }) }

	s.eachWord(func(a, b int) {
		words := byLen[b-a]
		// Key letters each word would need, worked out once for the whole beam.
		keys := make([][]int8, len(words))
		for i, w := range words {
			keys[i] = make([]int8, b-a)
			for x, p := range w.Letters {
				k, _ := s.keyLetter(m, a+x, p)
				keys[i][x] = int8(k)
			}
		}
		var steps []step
		trial := make([]int8, L)
		floor := math.Inf(-1)
		for pi, st := range beam {
			full := true
			for i := a; i < b; i++ {
				full = full && st.key[i%L] >= 0
			}
			if full {
				p := make([]uint8, b-a)
				for i := range p {
					k := s.abc.Pos[st.key[(a+i)%L]]
					p[i] = s.abc.Letter[m.Combine(int(s.pos[a+i]), int(k))]
				}
				steps = append(steps, step{pi, -1, st.s + lang.WordGiven(p)})
				continue
			}
			copy(trial, st.key)
		word:
			for i, ks := range keys {
				v := st.s + words[i].LogP
				if v <= floor {
					break // words are ordered by how common they are
				}
				for x, k := range ks {
					if h := st.key[(a+x)%L]; h >= 0 && h != k {
						continue word
					}
				}
				// New key letters should read like a key too.
				ok := true
				for x, k := range ks {
					j := (a + x) % L
					if trial[j] < 0 {
						trial[j] = k
						v += keyStep(trial, j)
					} else if trial[j] != k {
						ok = false // word longer than the key, and clashing
						break
					}
				}
				for x := range ks {
					j := (a + x) % L
					trial[j] = st.key[j]
				}
				if ok && v > floor {
					steps = append(steps, step{pi, i, v})
				}
			}
			if len(steps) > 20*width {
				byScore(steps)
				steps = steps[:width]
				floor = steps[width-1].s
			}
		}
		byScore(steps)
		next := make([]state, min(width, len(steps)))
		for i := range next {
			st := steps[i]
			key := beam[st.parent].key
			if st.word >= 0 {
				key = append([]int8(nil), key...)
				for x, k := range keys[st.word] {
					key[(a+x)%L] = k
				}
			}
			next[i] = state{key, st.s}
		}
		beam = next
	})
	for _, st := range beam[:min(60, len(beam))] {
		k := make([]uint8, L)
		for i, v := range st.key {
			k[i] = uint8(v)
		}
		s.add(m, k, false)
	}
}

// keyStep is the letter-model cost of key[j] given the letters before it.
func keyStep(key []int8, j int) float64 {
	x, c := 0, 0
	for i := max(0, j-3); i <= j; i++ {
		if key[i] < 0 {
			x, c = 0, 0
			continue
		}
		x = x*26 + int(key[i])
		c++
	}
	switch c {
	case 1:
		return float64(lang.P1[x])
	case 2:
		return float64(lang.P2[x])
	case 3:
		return float64(lang.P3[x])
	}
	return float64(lang.P4[x])
}
