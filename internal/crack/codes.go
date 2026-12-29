package crack

import (
	"encoding/hex"
	"fmt"
	"math"
	"math/bits"
	"slices"
	"sort"
	"strings"
	"sync"
	"unicode"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// ---- ciphers that turn into a simple substitution once something is found ----

// letterChance is what n letters of plaintext cost by chance. Ciphers written
// in digits or a few letters are judged as if they were that many letters.
func letterChance(n int) float64 { return float64(n) * math.Log10(26) }

// asMono solves symbols 0 to 25 as a substitution. show builds the result.
func (b *board) asMono(syms []uint8, breaks []int, rounds, steps int, show func(key [26]uint8, l []uint8) Result, prior float64) {
	used := 0
	for _, c := range syms {
		used = max(used, int(c)+1)
	}
	m := &mono{board: b, syms: syms, used: used}
	inner := &board{text: b.text, ct: syms, breaks: breaks, crib: b.crib, credit: b.credit, base: letterChance(len(syms)), norm: b.norm, best: map[string]Result{}}
	inner.high.Store(math.Float64bits(math.Inf(-1)))
	inner.stop = b.stop
	m.board = inner
	m.report = func(key [26]uint8, l []uint8, keyLogP float64) {
		r := show(key, append([]uint8(nil), l...))
		r.letters = append([]uint8(nil), l...)
		inner.offer(r, prior+keyLogP)
	}
	m.solve(rounds, steps)
	for _, r := range inner.ranked()[:min(3, len(inner.best))] {
		b.record(string(r.letters), r)
	}
}

// compact renumbers symbols from 0 in order of appearance.
func compact(in []int) ([]uint8, []int) {
	at := map[int]int{}
	var from []int
	out := make([]uint8, len(in))
	for i, v := range in {
		k, ok := at[v]
		if !ok {
			k = len(from)
			at[v] = k
			from = append(from, v)
		}
		out[i] = uint8(k)
	}
	return out, from
}

func repeats(syms []int) float64 { // index of coincidence
	count := map[int]int{}
	for _, v := range syms {
		count[v]++
	}
	s := 0
	for _, c := range count {
		s += c * (c - 1)
	}
	n := len(syms)
	return float64(s) / float64(max(1, n*(n-1)))
}

// ---- ADFGX and ADFGVX ----

func adfgx(most, rounds int) func(*board) {
	return func(b *board) {
		heads := "ADFGX"
		text := strings.ToUpper(b.text)
		if strings.Contains(text, "V") {
			heads = "ADFGVX"
		}
		var marks []uint8
		for _, c := range text {
			if i := strings.IndexRune(heads, c); i >= 0 {
				marks = append(marks, uint8(i))
			} else if unicode.IsLetter(c) || unicode.IsDigit(c) {
				return
			}
		}
		n := len(marks)
		if n < 40 || n%2 == 1 {
			return
		}
		side := len(heads)
		name := strings.ToLower(heads)
		// The right column order makes the pairs repeat like letters do.
		type hit struct {
			cols []int
			ic   float64
		}
		pairsOf := func(cols []int, buf []uint8) float64 {
			at, k := 0, len(cols)
			for _, c := range cols {
				for p := c; p < n; p += k {
					buf[p] = marks[at]
					at++
				}
			}
			var count [36]int
			for i := 0; i < n; i += 2 {
				count[int(buf[i])*side+int(buf[i+1])]++
			}
			s := 0
			for _, c := range count {
				s += c * (c - 1)
			}
			return float64(s) / float64(n/2*(n/2-1))
		}
		var mu sync.Mutex
		var hits []hit
		var jobs []func()
		for k := 1; k <= most; k++ {
			tries := 1
			if k > 6 {
				tries = 12
			}
			for try := range tries {
				jobs = append(jobs, func() {
					buf := make([]uint8, n)
					var mine []hit
					note := func(cols []int, ic float64) {
						if len(mine) < 6 || ic > mine[len(mine)-1].ic {
							mine = append(mine, hit{slices.Clone(cols), ic})
							sort.SliceStable(mine, func(i, j int) bool { return mine[i].ic > mine[j].ic })
							mine = mine[:min(6, len(mine))]
						}
					}
					if k <= 6 {
						all := perms[k]
						if k == 1 {
							all = [][]int{{0}}
						}
						for _, p := range all {
							note(p, pairsOf(p, buf))
						}
					} else {
						r := rng(uint64(k*100+try+1) * 0x9E3779B97F4A7C15)
						cols := make([]int, k)
						for i := range cols {
							cols[i] = i
						}
						cur, temp := pairsOf(cols, buf), 0.012
						for range 6000 {
							i, j := r.below(k), r.below(k)
							cols[i], cols[j] = cols[j], cols[i]
							v := pairsOf(cols, buf)
							if cur-v <= r.allowed(temp) {
								cur = v
								note(cols, v)
							} else {
								cols[i], cols[j] = cols[j], cols[i]
							}
							temp *= 0.9992
						}
					}
					mu.Lock()
					hits = append(hits, mine...)
					mu.Unlock()
				})
			}
		}
		parallel(jobs, b.certain)
		score := func(h hit) float64 { return h.ic - 0.0012*float64(len(h.cols)) }
		sort.SliceStable(hits, func(i, j int) bool { return score(hits[i]) > score(hits[j]) })
		buf := make([]uint8, n)
		hits = hits[:min(rounds, len(hits))]
		for i := 0; i < len(hits); i++ {
			h := hits[i]
			before := b.top()
			pairsOf(h.cols, buf)
			var cells []int
			for i := 0; i < n; i += 2 {
				cells = append(cells, int(buf[i])*side+int(buf[i+1]))
			}
			syms, from := compact(cells)
			if len(from) > 26 {
				continue // digits in the message; too few letters to go on
			}
			b.asMono(syms, nil, 6, 5000, func(key [26]uint8, l []uint8) Result {
				square := []byte(strings.Repeat("?", side*side))
				for s, cell := range from {
					square[cell] = key[s] + 'A'
				}
				k := fillSquare(square, side*side) + " " + showOrder(h.cols)
				if len(h.cols) == 1 {
					k = fillSquare(square, side*side) + " 1"
				}
				return Result{Cipher: name, Key: k, finish: func() string { return cipher.Text(l) }}
			}, log10share(name)-logFact(len(h.cols))-1)
			if b.stop() || i > 0 && before >= stopAt && i == len(hits)-1 {
				return
			}
			if before < stopAt && b.top() >= stopAt {
				// Starting two columns late gives nearly the same text, so
				// compare those before settling.
				k := len(h.cols)
				hits = nil
				for d := 2; d < k; d += 2 {
					c := make([]int, k)
					for x := range c {
						c[x] = (h.cols[x] + d) % k
					}
					hits = append(hits, hit{c, h.ic})
				}
				i = -1
			}
		}
	}
}

// fillSquare puts the letters that never came up into the empty cells.
func fillSquare(sq []byte, size int) string {
	set := "ABCDEFGHIKLMNOPQRSTUVWXYZ"
	if size == 36 {
		set = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
	}
	for i, c := range sq {
		if c != '?' {
			continue
		}
		for _, x := range set {
			if !strings.ContainsRune(string(sq), x) {
				sq[i] = byte(x)
				break
			}
		}
	}
	return string(sq)
}

// ---- nihilist ----

func nihilist(b *board) {
	nums := cipher.NihilistNumbers(b.text)
	n := len(nums)
	if n < 20 || !justDigits(b.text) {
		return
	}
	for _, v := range nums {
		if v < 22 || v > 110 {
			return
		}
	}
	type fit struct {
		l    int
		keys []int
		ic   float64
	}
	var fits []fit
	cells := make([]int, n)
	for l := 1; l <= min(16, n/3); l++ {
		var options [][]int
		for c := range l {
			var ok []int
			for k := 11; k <= 55; k++ {
				if k%10 < 1 || k%10 > 5 {
					continue
				}
				good := true
				for i := c; i < n && good; i += l {
					v := nums[i] - k
					good = v >= 11 && v <= 55 && v%10 >= 1 && v%10 <= 5
				}
				if good {
					ok = append(ok, k)
				}
			}
			options = append(options, ok)
		}
		if slices.ContainsFunc(options, func(o []int) bool { return len(o) == 0 }) {
			continue
		}
		keys := make([]int, l)
		for c := range keys {
			keys[c] = options[c][0]
		}
		score := func() float64 {
			for i, v := range nums {
				cells[i] = v - keys[i%l]
			}
			return repeats(cells)
		}
		best := score()
		for range 4 { // where a column allows several keys, take what repeats most
			for c := range keys {
				keep := keys[c]
				for _, k := range options[c] {
					keys[c] = k
					if s := score(); s > best {
						best, keep = s, k
					}
				}
				keys[c] = keep
			}
		}
		fits = append(fits, fit{l, slices.Clone(keys), best})
	}
	sort.SliceStable(fits, func(i, j int) bool {
		return fits[i].ic-0.002*float64(fits[i].l) > fits[j].ic-0.002*float64(fits[j].l)
	})
	for _, f := range fits[:min(4, len(fits))] {
		for i, v := range nums {
			cells[i] = v - f.keys[i%f.l]
		}
		syms, from := compact(cells)
		if len(from) > 26 {
			continue
		}
		b.asMono(syms, nil, 8, 6000, func(key [26]uint8, l []uint8) Result {
			square := []byte(strings.Repeat("?", 25))
			for s, cell := range from {
				square[(cell/10-1)*5+cell%10-1] = key[s] + 'A'
			}
			sq := fillSquare(square, 25)
			word := ""
			for _, k := range f.keys {
				word += string(sq[(k/10-1)*5+k%10-1])
			}
			return Result{Cipher: "nihilist", Key: sq + " " + word, finish: func() string { return cipher.Text(l) }}
		}, log10share("nihilist")-float64(f.l)*0.4)
		if b.certain() {
			return
		}
	}
}

// justDigits is true for digits with nothing but separators between them.
func justDigits(s string) bool {
	return strings.IndexFunc(s, func(r rune) bool { return (r < '0' || r > '9') && !strings.ContainsRune(" \t\r\n,.-/|", r) }) < 0
}

// ---- checkerboard ----

func checkerboard(b *board) {
	d := cipher.Digits(b.text)
	if len(d) < 40 || !justDigits(b.text) {
		return
	}
	type fit struct {
		rows [2]int
		ic   float64
		code []int
	}
	var fits []fit
	for x := range 10 {
		for y := x + 1; y < 10; y++ {
			code, ok := cipher.Board{Rows: [2]int{x, y}}.Split(d, nil)
			if !ok {
				continue
			}
			if _, from := compact(code); len(from) > 26 {
				continue
			}
			// The right split repeats as much as English does, no more or less.
			fits = append(fits, fit{[2]int{x, y}, repeats(code), slices.Clone(code)})
		}
	}
	off := func(f fit) float64 { return math.Abs(f.ic - 0.066) }
	sort.SliceStable(fits, func(i, j int) bool { return off(fits[i]) < off(fits[j]) })
	for _, f := range fits[:min(12, len(fits))] {
		syms, from := compact(f.code)
		b.asMono(syms, nil, 4, 5000, func(key [26]uint8, l []uint8) Result {
			var at [30]byte
			for i := range at {
				at[i] = '?'
			}
			for s, c := range from {
				at[c] = key[s] + 'A'
			}
			var order []byte
			for i := range 10 {
				if i != f.rows[0] && i != f.rows[1] {
					order = append(order, at[i])
				}
			}
			order = append(order, at[10:]...)
			var letters []byte
			for _, c := range order[:26] {
				letters = append(letters, c)
			}
			k := fmt.Sprintf("%s %d%d", fillLetters(letters), f.rows[0], f.rows[1])
			return Result{Cipher: "checkerboard", Key: k, finish: func() string { return cipher.Text(l) }}
		}, log10share("checkerboard")-math.Log10(45)+float64(len(d))-letterChance(len(syms)))
		if b.certain() {
			return
		}
	}
}

func fillLetters(b []byte) string {
	for i, c := range b {
		if c == '?' {
			for x := byte('A'); x <= 'Z'; x++ {
				if !slices.Contains(b, x) {
					b[i] = x
					break
				}
			}
		}
	}
	return string(b)
}

// ---- symbols of any kind ----

// tokens splits a text that isn't made of letters into symbols that might each
// stand for one, and says where words start.
func tokens(text string) (syms []string, breaks []int) {
	t := strings.TrimSpace(text)
	clean := strings.NewReplacer("\ufe0e", "", "\ufe0f", "").Replace(t)
	digit := true
	for _, r := range clean {
		if !unicode.IsDigit(r) && !unicode.IsSpace(r) && !strings.ContainsRune("/|,-.", r) {
			digit = false
		}
	}
	if digit {
		if !strings.ContainsAny(clean, " ,-.\n/|") { // pairs of digits run together
			if len(clean)%2 == 0 {
				for i := 0; i < len(clean); i += 2 {
					syms = append(syms, clean[i:i+2])
				}
			}
			return syms, nil
		}
		for _, w := range strings.FieldsFunc(clean, func(r rune) bool { return r == '/' || r == '|' || r == '\n' }) {
			breaks = append(breaks, len(syms))
			syms = append(syms, strings.FieldsFunc(w, func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune(",-.", r) })...)
		}
	} else {
		for _, w := range strings.FieldsFunc(clean, func(r rune) bool { return unicode.IsSpace(r) || r == '/' || r == '|' }) {
			breaks = append(breaks, len(syms))
			syms = append(syms, strings.Split(w, "")...)
		}
	}
	if len(breaks) < 2 || len(breaks) == len(syms) {
		breaks = nil
	}
	return syms, breaks
}

func symbols26(text string) (syms []uint8, names []string, breaks []int) {
	t, breaks := tokens(text)
	at := map[string]int{}
	for _, s := range t {
		k, ok := at[s]
		if !ok {
			k = len(names)
			at[s] = k
			names = append(names, s)
		}
		syms = append(syms, uint8(k))
		if k >= 26 {
			return nil, nil, nil
		}
	}
	return
}

func symbolCipher(rounds, steps int) func(*board) {
	return func(b *board) {
		syms, names, breaks := symbols26(b.text)
		if len(syms) < 15 || len(names) < 6 {
			return
		}
		b.asMono(syms, breaks, rounds, steps, func(key [26]uint8, l []uint8) Result {
			var k []string
			for i, n := range names {
				k = append(k, n+"="+string(rune(key[i]+'A')))
			}
			sort.Strings(k)
			return Result{Cipher: "symbols", Key: strings.Join(k, " "), finish: func() string {
				var o strings.Builder
				for i, c := range l {
					if slices.Contains(breaks, i) && i > 0 {
						o.WriteByte(' ')
					}
					o.WriteByte(c + 'A')
				}
				return o.String()
			}}
		}, log10share("symbols"))
	}
}

// ---- Morse in disguise ----

// morseScore reads dots, dashes and gaps, and scores the letters. Impossible
// groups count against it.
func morseScore(m []uint8, buf []uint8) (float64, []uint8) {
	buf = buf[:0]
	code, n, bad, gaps := 0, 0, 0, 0
	for i := 0; i <= len(m); i++ {
		if i < len(m) && m[i] < 2 {
			code, n = code<<1|int(m[i]), n+1
			gaps = 0
			continue
		}
		if n > 0 {
			c := -1
			if n <= 4 {
				c = morseTree[1<<n|code&(1<<n-1)]
			}
			if c < 0 {
				bad++
			} else {
				buf = append(buf, uint8(c))
			}
		} else if gaps++; gaps > 1 {
			bad++
		}
		code, n = 0, 0
	}
	if len(buf) < 4 {
		return -1000, buf
	}
	return lang.Quick(buf) - 4*float64(bad), buf
}

var morseTree = func() (t [32]int) {
	for i := range t {
		t[i] = -1
	}
	for i, s := range strings.Fields(".- -... -.-. -.. . ..-. --. .... .. .--- -.- .-.. -- -. --- .--. --.- .-. ... - ..- ...- .-- -..- -.-- --..") {
		v := 1
		for _, c := range s {
			v <<= 1
			if c == '-' {
				v |= 1
			}
		}
		t[v] = i
	}
	return
}()

func morseText(m []uint8) string {
	s := make([]byte, len(m))
	for i, c := range m {
		s[i] = ".-x"[c]
	}
	t, _ := cipher.ReadMorseX(string(s))
	return t
}

func (b *board) putMorse(name, key string, m []uint8, prior float64, symbols int, per float64) {
	s, l := morseScore(m, nil)
	bad := (lang.Quick(l) - s) / 4 // groups that aren't letters
	if bad > max(1, float64(symbols)/60) {
		return
	}
	l = append([]uint8(nil), l...)
	r := Result{Cipher: name, Key: key, letters: l, finish: func() string { return morseText(m) }}
	r.Score = b.plain(l) + prior + float64(symbols)*per + b.credit - 4*bad
	if len(b.crib) == 0 || contains(l, b.crib) {
		b.record(string(l), r)
	}
}

func pollux(b *board) {
	d := cipher.Digits(b.text)
	if len(d) < 20 || len(d) != len(squash(b.text)) {
		return
	}
	type hit struct {
		key [10]uint8
		s   float64
	}
	var mu sync.Mutex
	var hits []hit
	var jobs []func()
	look := d[:min(len(d), 120)]
	for first := range 27 {
		jobs = append(jobs, func() {
			m, buf := make([]uint8, len(look)), make([]uint8, len(look))
			best := hit{s: math.Inf(-1)}
			for v := range 2187 {
				var k [10]uint8
				x := v*27 + first
				for i := range k {
					k[i] = uint8(x % 3)
					x /= 3
				}
				// Reject keys that make impossible Morse before reading it all.
				run, gaps, ok := 0, 0, true
				for i, c := range look {
					if m[i] = k[c]; m[i] == 2 {
						run = 0
						gaps++
					} else {
						run++
						gaps = 0
					}
					if run > 4 || gaps > 2 {
						ok = false
						break
					}
				}
				if !ok {
					continue
				}
				if s, l := morseScore(m, buf); s/float64(len(l)+1) > best.s {
					best = hit{k, s / float64(len(l)+1)}
				}
			}
			mu.Lock()
			hits = append(hits, best)
			mu.Unlock()
		})
	}
	parallel(jobs, b.stop)
	sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
	for _, h := range hits[:3] {
		m := make([]uint8, len(d))
		for i, c := range d {
			m[i] = h.key[c]
		}
		key := ""
		for _, c := range h.key {
			key += string(".-x"[c])
		}
		b.putMorse("pollux", key, m, log10share("pollux")-10*math.Log10(3), len(d), math.Log10(3)*0.85)
	}
}

func squash(s string) string { return strings.Join(strings.Fields(s), "") }

func morbit(b *board) {
	d := cipher.Digits(b.text)
	if len(d) < 20 || len(d) != len(squash(b.text)) || slices.Contains(d, 0) {
		return
	}
	var jobs []func()
	for seed := range 60 {
		jobs = append(jobs, func() {
			r := rng(uint64(seed+1) * 0x9E3779B97F4A7C15)
			key := [9]uint8{0, 1, 2, 3, 4, 5, 6, 7, 8} // digit to pair
			for i := 8; i > 0; i-- {
				j := r.below(i + 1)
				key[i], key[j] = key[j], key[i]
			}
			m, buf := make([]uint8, 2*len(d)), make([]uint8, 2*len(d))
			score := func() float64 {
				for i, c := range d {
					p := key[c-1]
					m[2*i], m[2*i+1] = p/3, p%3
				}
				s, l := morseScore(m, buf)
				return s + 1.1*float64(len(l))
			}
			cur := score()
			best, bestKey := cur, key
			hot := 1 + 0.03*float64(len(d))
			for range 1500 {
				i, j := r.below(9), r.below(9)
				key[i], key[j] = key[j], key[i]
				v := score()
				if cur-v <= r.allowed(hot) {
					if cur = v; v > best {
						best, bestKey = v, key
					}
				} else {
					key[i], key[j] = key[j], key[i]
				}
				hot *= 0.9975
			}
			key = bestKey
			score()
			var show [9]byte // pair to digit
			for digit, p := range key {
				show[p] = byte('1' + digit)
			}
			b.putMorse("morbit", string(show[:]), m, log10share("morbit")-logFact(9), len(d), math.Log10(9)*0.95)
		})
	}
	parallel(jobs, b.certain)
}

func fracMorse(words, rounds int) func(*board) {
	return func(b *board) {
		n := len(b.ct)
		if n < 15 {
			return
		}
		expand := func(pos *[26]uint8, m []uint8) {
			for i, c := range b.ct {
				p := pos[c]
				m[3*i], m[3*i+1], m[3*i+2] = p/9, p/3%3, p%3
			}
		}
		per := math.Log10(26)
		finish := func(pos [26]uint8, prior float64, key string) {
			m := make([]uint8, 3*n)
			expand(&pos, m)
			if key == "" {
				var abc [26]uint8
				for c, p := range pos {
					abc[p] = uint8(c)
				}
				key = cipher.Text(abc[:])
			}
			b.putMorse("fractionated-morse", key, m, log10share("fractionated-morse")+prior, n, per)
		}
		type hit struct {
			pos [26]uint8
			w   int
			s   float64
		}
		var mu sync.Mutex
		var hits []hit
		var jobs []func()
		for from := 0; from < words; from += 1000 {
			jobs = append(jobs, func() {
				m, buf := make([]uint8, 3*n), make([]uint8, 3*n)
				best := hit{s: math.Inf(-1)}
				for w := from; w < min(from+1000, len(lang.Words)); w++ {
					a, err := cipher.NewAlphabet(cipher.Text(lang.Words[w].Letters))
					if err != nil || len(lang.Words[w].Letters) < 4 {
						continue
					}
					expand(&a.Pos, m)
					if s, l := morseScore(m, buf); s+1.1*float64(len(l)) > best.s {
						best = hit{a.Pos, w, s + 1.1*float64(len(l))}
					}
				}
				mu.Lock()
				hits = append(hits, best)
				mu.Unlock()
			})
		}
		parallel(jobs, b.stop)
		sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
		for _, h := range hits[:min(3, len(hits))] {
			w := lang.Words[h.w].Letters
			finish(h.pos, lang.Key(w), cipher.Text(w))
		}
		if n < 60 {
			return
		}
		jobs = jobs[:0]
		for seed := range rounds {
			jobs = append(jobs, func() {
				r := rng(uint64(seed+1) * 0x9E3779B97F4A7C15)
				var pos [26]uint8
				for i := range pos {
					pos[i] = uint8(i)
				}
				for i := 25; i > 0; i-- {
					j := r.below(i + 1)
					pos[i], pos[j] = pos[j], pos[i]
				}
				m, buf := make([]uint8, 3*n), make([]uint8, 3*n)
				score := func() float64 {
					expand(&pos, m)
					s, l := morseScore(m, buf)
					return s + 1.1*float64(len(l))
				}
				cur := score()
				best, bestPos := cur, pos
				const steps = 25_000
				hot := 1 + 0.03*float64(n)
				cool := math.Pow(0.06, 1.0/steps)
				for range steps {
					i, j := r.below(26), r.below(26)
					pos[i], pos[j] = pos[j], pos[i]
					v := score()
					if cur-v <= r.allowed(hot) {
						if cur = v; v > best {
							best, bestPos = v, pos
						}
					} else {
						pos[i], pos[j] = pos[j], pos[i]
					}
					hot *= cool
				}
				finish(bestPos, -logFact(26), "")
			})
		}
		parallel(jobs, b.certain)
	}
}

// ---- shifts that move ----

func trithemius(b *board) {
	b.orderless("trithemius", 26*25, 0, func(i int) []uint8 { return cipher.Trithemius(b.ct, i%26, i/26+1, false) }, func(i int) string {
		if i == 0 {
			return ""
		}
		if i/26 == 0 {
			return fmt.Sprint(i % 26)
		}
		return fmt.Sprintf("%d %d", i%26, i/26+1)
	})
}

// orderless tries every key of a cipher that has few.
func (b *board) orderless(name string, n int, extra float64, dec func(i int) []uint8, key func(i int) string) {
	type hit struct {
		i int
		s float64
	}
	var hits []hit
	for i := range n {
		hits = append(hits, hit{i, lang.Quick(dec(i))})
	}
	sort.Slice(hits, func(i, j int) bool { return hits[i].s > hits[j].s })
	for _, h := range hits[:min(4, len(hits))] {
		b.put(name, key(h.i), dec(h.i), log10share(name)-math.Log10(float64(n))+extra)
	}
}

func ragbaby(b *board) {
	b.words("ragbaby", "", 40_000, log10share("ragbaby"), func(w, out []uint8) []uint8 {
		return cipher.Letters(cipher.Ragbaby(b.text, w, false))
	})
}

// enigma tries every rotor order and start with no plugs.
func enigma(b *board) {
	n := len(b.ct)
	if n < 20 {
		return
	}
	names := []string{"I", "II", "III", "IV", "V"}
	look := min(n, 30)
	type hit struct {
		key   string
		start [3]uint8
		e     *cipher.Enigma
		s     float64
	}
	var mu sync.Mutex
	var hits []hit
	var jobs []func()
	for _, ref := range []string{"B", "C"} {
		for x := range 5 {
			for y := range 5 {
				for z := range 5 {
					if x == y || y == z || x == z {
						continue
					}
					jobs = append(jobs, func() {
						e, _ := cipher.NewEnigma(ref, [3]string{names[x], names[y], names[z]})
						buf := make([]uint8, look)
						best := hit{s: math.Inf(-1), e: e, key: ref + " " + names[x] + "-" + names[y] + "-" + names[z]}
						for p := range 17576 {
							st := [3]uint8{uint8(p / 676), uint8(p / 26 % 26), uint8(p % 26)}
							e.Run(b.ct[:look], buf, st)
							if s := lang.Quick(buf); s > best.s {
								best.s, best.start = s, st
							}
						}
						mu.Lock()
						hits = append(hits, best)
						mu.Unlock()
						if best.s > -0.95*float64(look) {
							out := make([]uint8, n)
							e.Run(b.ct, out, best.start)
							b.put("enigma", best.key+" "+cipher.Text(best.start[:]), out, log10share("enigma")-math.Log10(120*17576))
						}
					})
				}
			}
		}
	}
	parallel(jobs, b.certain)
}

// ---- repeating XOR ----

// xorKeys finds a repeating key for bytes that aren't text.
func xorKeys(data string) []variant {
	n := len(data)
	if n < 12 {
		return nil
	}
	type fit struct {
		l int
		s float64
	}
	var fits []fit
	for l := 2; l <= min(32, n/3); l++ { // bytes a key length apart differ in few bits
		d := 0
		for i := l; i < n; i++ {
			d += bits.OnesCount8(data[i] ^ data[i-l])
		}
		fits = append(fits, fit{l, float64(d)/float64(n-l) + 0.01*float64(l)})
	}
	sort.SliceStable(fits, func(i, j int) bool { return fits[i].s < fits[j].s })
	var out []variant
	for _, f := range fits[:min(5, len(fits))] {
		key := make([]byte, f.l)
		for c := range key {
			best := math.Inf(-1)
			for k := range 256 {
				s := 0.0
				for i := c; i < n; i += f.l {
					s += byteLogP[data[i]^byte(k)]
				}
				if s > best {
					best, key[c] = s, byte(k)
				}
			}
		}
		t := cipher.XOR(data, key)
		if !cipher.Readable([]byte(t)) {
			continue
		}
		show := string(key)
		if !cipher.Readable(key) || strings.ContainsAny(show, " >|\n#") || strings.HasPrefix(show, "0x") {
			show = "0x" + strings.ToUpper(hex.EncodeToString(key))
		}
		out = append(out, variant{"xor " + show, t, -2 - 2.4*float64(f.l)})
	}
	return out
}

var byteLogP = func() (t [256]float64) {
	for i := range t {
		t[i] = -5
		switch {
		case i == ' ':
			t[i] = -0.77
		case i >= 32 && i < 127:
			t[i] = -3
		case i == '\n':
			t[i] = -2.5
		}
	}
	for i, c := range "etaoinshrdlcumwfgypbvkjxqz" {
		p := []float64{12.7, 9.1, 8.2, 7.5, 7, 6.7, 6.3, 6.1, 6, 4.3, 4, 2.8, 2.8, 2.4, 2.4, 2.2, 2, 2, 1.9, 1.5, 1, 0.8, 0.15, 0.15, 0.1, 0.07}[i] / 100
		t[c] = math.Log10(p * 0.78)
		t[c-32] = math.Log10(p*0.03 + 0.0002)
	}
	for _, c := range ".,'0123456789" {
		t[c] = -2.2
	}
	return
}()
