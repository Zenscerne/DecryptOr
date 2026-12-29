package crack

import (
	"math"
	"math/bits"
	"sort"
	"sync"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// rng is a small fast generator. Searches are seeded the same way every time,
// so the same message always gives the same answer.
type rng uint64

func (r *rng) next() uint64 {
	x := uint64(*r)
	x ^= x << 13
	x ^= x >> 7
	x ^= x << 17
	*r = rng(x)
	return x
}

func (r *rng) below(n int) int {
	hi, _ := bits.Mul64(r.next(), uint64(n))
	return int(hi)
}

// unit is between 0 and 1.
func (r *rng) unit() float64 { return float64(r.next()>>11) / (1 << 53) }

// logTable holds -ln of evenly spread random numbers, to keep logarithms out of
// the inner loops.
var logTable = func() (t [4096]float64) {
	for i := range t {
		t[i] = -math.Log((float64(i) + 0.5) / 4096)
	}
	return
}()

// allowed is how much worse a change may be at this temperature.
func (r *rng) allowed(temp float64) float64 { return temp * logTable[r.next()>>52] }

// factorial, as a log10.
func logFact(n int) float64 {
	v, _ := math.Lgamma(float64(n) + 1)
	return v / math.Ln10
}

// attack is one way of breaking a kind of cipher without its key.
type attack struct {
	name string // the identifier's name for the cipher
	// runs at each level of effort: 0 costs milliseconds, 1 tenths of a second,
	// 2 a second or more. nil where there is nothing more to try.
	runs [3]func(*board)
}

func (b *board) done() bool { return b.stop() || b.top() >= stopAt }

// certain ends a search partway through.
func (b *board) certain() bool { return b.stop() || b.top() >= beyondDoubt }

// put offers the letters found by a cipher that doesn't keep the layout.
func (b *board) put(name, key string, letters []uint8, keyLogP float64) {
	l := append([]uint8(nil), letters...)
	b.offer(Result{Cipher: name, Key: key, letters: l, finish: func() string { return b.convert(name, key, l) }}, keyLogP)
}

func (b *board) convert(name, key string, l []uint8) string {
	steps, err := cipher.ParseChain(name + " " + key)
	if err == nil {
		if t, err := steps[0].Run(b.text); err == nil {
			return t
		}
	}
	return cipher.Text(l)
}

// ---- trying every word as the key ----

// words tries dictionary words as keys. dec decrypts the opening of the text;
// the best few are then decrypted in full and scored properly.
func (b *board) words(name, extra string, limit int, prior float64, dec func(key, out []uint8) []uint8) {
	type hit struct {
		w int
		s float64
	}
	limit = min(limit, len(lang.Words))
	const block = 1000
	var mu sync.Mutex
	var hits []hit
	var jobs []func()
	n := min(len(b.ct), 60)
	for from := 0; from < limit; from += block {
		jobs = append(jobs, func() {
			buf := make([]uint8, len(b.ct)+4)
			var mine []hit
			for i := from; i < min(from+block, limit); i++ {
				w := lang.Words[i].Letters
				if len(w) < 3 {
					continue
				}
				p := dec(w, buf)
				p = p[:min(n, len(p))]
				if len(p) < 4 {
					continue
				}
				mine = append(mine, hit{i, lang.Quick(p) / float64(len(p)-3) * float64(n)})
			}
			sort.Slice(mine, func(i, j int) bool { return mine[i].s > mine[j].s })
			mu.Lock()
			hits = append(hits, mine[:min(4, len(mine))]...)
			mu.Unlock()
		})
	}
	parallel(jobs, b.stop)
	sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
	buf := make([]uint8, len(b.ct)+4)
	for _, h := range hits[:min(12, len(hits))] {
		w := lang.Words[h.w].Letters
		b.put(name, cipher.Text(w)+extra, dec(w, buf), prior+lang.Key(w))
	}
}

// ---- simple substitution ----

// mono solves a text where each symbol always stands for the same letter.
// syms are numbers below 26. report gets the letter for each symbol.
type mono struct {
	*board
	syms   []uint8
	used   int
	report func(key [26]uint8, letters []uint8, keyLogP float64)
	mu     sync.Mutex
	top3   map[[26]uint8]float64

	bestKey [26]uint8
	best    float64
	agreed  bool // two rounds ended at the same best key
}

func (m *mono) apply(key *[26]uint8, out []uint8) []uint8 {
	for i, c := range m.syms {
		out[i] = key[c]
	}
	return out[:len(m.syms)]
}

// cost is how unlikely the text is under a key, in lang's units.
func cost4(table []uint8, syms []uint8, key *[26]uint8) int {
	if len(syms) < 4 {
		return 0
	}
	x := (int(key[syms[0]])*26+int(key[syms[1]]))*26 + int(key[syms[2]])
	s := 0
	for _, c := range syms[3:] {
		x = x*26 + int(key[c])
		s += int(table[x])
		x -= x / lang.A3 * lang.A3
	}
	return s
}

// round is one annealing run from a start by letter counts.
func (m *mono) round(seed uint64, steps int) {
	r := rng(seed*0x9E3779B97F4A7C15 | 1)
	table := lang.Cost(3)
	syms := m.syms[:min(400, len(m.syms))]
	key := m.byCounts()
	for range int(seed % 5) {
		i, j := r.below(26), r.below(26)
		key[i], key[j] = key[j], key[i]
	}
	cur := cost4(table, syms, &key)
	best, bestKey := cur, key
	hot := float64(lang.PerUnit) * (0.8 + 0.006*float64(len(syms)))
	cool := math.Pow(0.08, 1/float64(steps))
	for range steps {
		i, j := r.below(m.used), r.below(26)
		if i == j {
			continue
		}
		key[i], key[j] = key[j], key[i]
		v := cost4(table, syms, &key)
		if float64(v-cur) <= r.allowed(hot) {
			if cur = v; v < best {
				best, bestKey = v, key
			}
		} else {
			key[i], key[j] = key[j], key[i]
		}
		hot *= cool
	}
	m.offerKey(bestKey)
}

var byFrequency = func() (o [26]uint8) {
	for i, c := range "ETAOINSHRDLCUMWFGYPBVKJXQZ" {
		o[i] = uint8(c - 'A')
	}
	return
}()

func (m *mono) byCounts() (key [26]uint8) {
	var n [26]int
	for _, c := range m.syms {
		n[c]++
	}
	order := make([]int, 26)
	for i := range order {
		order[i] = i
	}
	sort.SliceStable(order, func(i, j int) bool { return n[order[i]] > n[order[j]] })
	for i, s := range order {
		key[s] = byFrequency[i]
	}
	return
}

func (m *mono) score(key *[26]uint8, buf []uint8) float64 { return m.plain(m.apply(key, buf)) }

// offerKey improves a key by whole-word scoring and reports it.
func (m *mono) offerKey(key [26]uint8) {
	buf := make([]uint8, len(m.syms))
	best := m.score(&key, buf)
	m.mu.Lock()
	for k, v := range m.top3 { // the same place twice needs no second climb
		if k == key || v > best+15 {
			m.agreed = m.agreed || k == key && best >= m.best
			m.mu.Unlock()
			return
		}
	}
	m.top3[key] = best
	m.mu.Unlock()
	if len(m.syms) <= 250 {
		for better := true; better && !m.stop(); {
			better = false
			for i := range m.used {
				for j := range 26 {
					if i == j || j < i && j < m.used {
						continue
					}
					key[i], key[j] = key[j], key[i]
					if v := m.score(&key, buf); v > best {
						best, better = v, true
					} else {
						key[i], key[j] = key[j], key[i]
					}
				}
			}
		}
	}
	m.mu.Lock()
	if key == m.bestKey {
		m.agreed = true
	} else if best > m.best {
		m.best, m.bestKey, m.agreed = best, key, false
	}
	m.mu.Unlock()
	m.report(key, m.apply(&key, buf), logFact(26-m.used)-logFact(26))
}

// solve runs rounds until the answer is beyond doubt or found repeatedly.
func (m *mono) solve(rounds, steps int) {
	m.top3, m.best = map[[26]uint8]float64{}, math.Inf(-1)
	settled := func() bool {
		m.mu.Lock()
		defer m.mu.Unlock()
		return m.stop() || m.agreed && m.top() >= stopAt
	}
	if m.breaks != nil && len(m.breaks) > 1 && len(m.syms) <= 220 {
		m.fitWords()
		if m.certain() {
			return
		}
	}
	var jobs []func()
	for i := range rounds {
		jobs = append(jobs, func() { m.round(uint64(i+1), steps) })
	}
	parallel(jobs, settled)
}

// fitWords reads a text whose word lengths show by fitting whole words, longest
// first, so that the letters agree.
func (m *mono) fitWords() {
	type slot struct {
		word []uint8
		n    int
		of   []lang.Word
	}
	index := map[string]int{}
	var slots []slot
	m.eachWord(func(x, y int) {
		w := m.syms[x:y]
		if i, ok := index[string(w)]; ok {
			slots[i].n++
		} else {
			index[string(w)] = len(slots)
			slots = append(slots, slot{word: w, n: 1})
		}
	})
	shapes := wordShapeIndex()
	for i := range slots {
		slots[i].of = shapes[shapeOf(slots[i].word)]
	}
	// Words with few candidates for their length say the most.
	sort.SliceStable(slots, func(i, j int) bool {
		a, b := &slots[i], &slots[j]
		return float64(len(a.word))*3-math.Log2(float64(len(a.of)+1)) > float64(len(b.word))*3-math.Log2(float64(len(b.of)+1))
	})
	if len(slots) > 24 {
		slots = slots[:24]
	}
	type state struct {
		key  [26]uint8 // letter plus one, or 0
		used uint32
		s    float64
	}
	beam := []state{{}}
	for _, sl := range slots {
		if m.stop() {
			return
		}
		var next []state
		gap := (-2.2 - 1.25*float64(len(sl.word))) * float64(sl.n)
		for _, st := range beam {
			full := true
			for _, c := range sl.word {
				full = full && st.key[c] != 0
			}
			if full {
				w := make([]uint8, len(sl.word))
				for i, c := range sl.word {
					w[i] = st.key[c] - 1
				}
				st.s += math.Max(gap, lang.WordGiven(w)*float64(sl.n))
				next = append(next, st)
				continue
			}
			skipped := st
			skipped.s += gap
			next = append(next, skipped)
			for _, w := range sl.of {
				t := st
				ok := true
				for i, c := range sl.word {
					p := w.Letters[i]
					if t.key[c] == p+1 {
						continue
					}
					if t.key[c] != 0 || t.used>>p&1 == 1 {
						ok = false
						break
					}
					t.key[c] = p + 1
					t.used |= 1 << p
				}
				if ok {
					t.s += lang.WordGiven(w.Letters) * float64(sl.n)
					next = append(next, t)
				}
			}
		}
		sort.Slice(next, func(i, j int) bool { return next[i].s > next[j].s })
		beam = next[:min(400, len(next))]
	}
	start := m.byCounts()
	for _, st := range beam[:min(4, len(beam))] {
		var key [26]uint8
		var taken [26]bool
		for c := range key {
			if st.key[c] != 0 {
				key[c] = st.key[c] - 1
				taken[key[c]] = true
			}
		}
		for c := range key { // letters no word settled keep their place by count
			if st.key[c] == 0 {
				p := start[c]
				for i := 0; taken[p]; i++ {
					p = byFrequency[i]
				}
				key[c], taken[p] = p, true
			}
		}
		m.offerKey(key)
	}
}

// shapeOf describes a word by which letters repeat: PEOPLE is 012034.
func shapeOf(w []uint8) string {
	var seen [256]uint8
	var b [32]byte
	next := uint8(1)
	for i, c := range w[:min(len(w), 32)] {
		if seen[c] == 0 {
			seen[c] = next
			next++
		}
		b[i] = seen[c]
	}
	return string(b[:min(len(w), 32)])
}

var wordShapeIndex = sync.OnceValue(func() map[string][]lang.Word {
	m := map[string][]lang.Word{}
	for _, w := range lang.Words[:min(40_000, len(lang.Words))] {
		k := shapeOf(w.Letters)
		m[k] = append(m[k], w)
	}
	return m
})

func substitution(rounds, steps int) func(*board) {
	return func(b *board) {
		m := &mono{board: b, syms: b.ct, used: 26}
		// Put the letters that occur first, so swaps never waste time on others.
		var has [26]bool
		for _, c := range b.ct {
			has[c] = true
		}
		var to, from [26]uint8
		n := uint8(0)
		for _, want := range []bool{true, false} {
			for c := range uint8(26) {
				if has[c] == want {
					to[c], from[n] = n, c
					n++
				}
			}
			if want {
				m.used = int(n)
			}
		}
		m.syms = make([]uint8, len(b.ct))
		for i, c := range b.ct {
			m.syms[i] = to[c]
		}
		m.report = func(key [26]uint8, l []uint8, keyLogP float64) {
			var abc [26]uint8 // abc[plain] = cipher letter
			for s, p := range key {
				abc[p] = from[s]
			}
			b.monoResult(cipher.Text(abc[:]), l, keyLogP)
		}
		m.solve(rounds, steps)
	}
}

// substitutionWords tries alphabets built from a keyword, in both directions.
func substitutionWords(limit int) func(*board) {
	return func(b *board) {
		type hit struct {
			w   int
			inv bool
			s   float64
		}
		var mu sync.Mutex
		var hits []hit
		var jobs []func()
		ct := b.ct[:min(len(b.ct), 80)]
		for from := 0; from < limit; from += 1000 {
			jobs = append(jobs, func() {
				var mine [2]hit
				mine[0].s, mine[1].s = math.Inf(-1), math.Inf(-1)
				buf := make([]uint8, len(ct))
				for w := from; w < min(from+1000, len(lang.Words)); w++ {
					var abc, pos [26]uint8
					var used uint32
					n := uint8(0)
					for _, c := range lang.Words[w].Letters {
						if used>>c&1 == 0 {
							used |= 1 << c
							abc[n], pos[c] = c, n
							n++
						}
					}
					if n < 3 {
						continue
					}
					for c := range uint8(26) {
						if used>>c&1 == 0 {
							abc[n], pos[c] = c, n
							n++
						}
					}
					for d, m := range [2]*[26]uint8{&pos, &abc} {
						for i, c := range ct {
							buf[i] = m[c]
						}
						if s := lang.Quick(buf); s > mine[d].s {
							mine[d] = hit{w, d == 1, s}
						}
					}
				}
				mu.Lock()
				hits = append(hits, mine[:]...)
				mu.Unlock()
			})
		}
		parallel(jobs, b.stop)
		sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
		for _, h := range hits[:min(5, len(hits))] {
			w := lang.Words[h.w].Letters
			a, err := cipher.NewAlphabet(cipher.Text(w))
			if err != nil {
				continue
			}
			key, m := cipher.Text(w), a.Pos
			if h.inv {
				key, m = cipher.Text(a.Pos[:]), a.Letter
			}
			l := make([]uint8, len(b.ct))
			for i, c := range b.ct {
				l[i] = m[c]
			}
			b.monoResult(key, l, lang.Key(w)-0.3)
		}
	}
}

func (b *board) monoResult(abc string, l []uint8, keyLogP float64) {
	l = append([]uint8(nil), l...)
	b.offer(Result{Cipher: "substitution", Key: abc, letters: l, finish: func() string { return b.convert("substitution", abc, l) }}, keyLogP+log10share("substitution"))
}
