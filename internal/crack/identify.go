package crack

import (
	_ "embed"
	"encoding/binary"
	"math"
	"sort"
	"strconv"
	"strings"
	"unicode"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// ---- naming the cipher from the look of the text ----

// Guess is one possible cipher and how likely it is, from 0 to 1.
type Guess struct {
	Name  string  `json:"name"`  // as people know it
	Id    string  `json:"id"`    // as a chain step, or a family
	Share float64 `json:"share"` // probability
}

// families are the kinds of cipher the network tells apart for text made of
// letters. Several ciphers that look alike share one.
var families = []struct{ id, name string }{
	{"plain", "Plain English"},
	{"substitution", "Substitution (Caesar, Atbash, Affine, keyword or random alphabet)"},
	{"transposition", "Transposition (columnar, rail fence, route and others)"},
	{"vigenere", "Vigenère family (Vigenère, Beaufort, Gronsfeld, Porta)"},
	{"autokey", "Autokey"},
	{"playfair", "Playfair"},
	{"bifid", "Bifid"},
	{"four-square", "Four-square"},
	{"two-square", "Two-square"},
	{"trifid", "Trifid"},
	{"hill", "Hill"},
	{"phillips", "Phillips"},
	{"fractionated-morse", "Fractionated Morse"},
	{"ragbaby", "Ragbaby"},
	{"enigma", "Enigma, one-time pad or another machine"},
}

const nFeatures, nHidden = 34, 40

// features describes letters by numbers that differ from cipher to cipher. All
// are scaled to be around 1 or less.
func features(l []uint8) (f [nFeatures]float32) {
	n := len(l)
	if n < 4 {
		return
	}
	at := 0
	put := func(v float64) { f[at] = float32(max(-3, min(3, v))); at++ }
	N := float64(n)
	var c [26]float64
	for _, x := range l {
		c[x]++
	}
	ic := func(count []float64, n float64) float64 {
		s := 0.0
		for _, x := range count {
			s += x * (x - 1)
		}
		return s / max(1, n*(n-1))
	}
	flat := 1.0 / 26
	sd := math.Sqrt(2*flat*(1-flat)) / N // how far chance alone moves the IC
	i1 := ic(c[:], N)
	put(math.Log10(N) / 2)
	put(i1*26 - 1)
	put((i1 - flat) / sd / 20)
	uni, bi, tri := 0.0, 0.0, 0.0
	for i, x := range l {
		uni += float64(lang.P1[x])
		if i > 0 {
			bi += float64(lang.P2[int(l[i-1])*26+int(x)])
		}
		if i > 1 {
			tri += float64(lang.P3[(int(l[i-2])*26+int(l[i-1]))*26+int(x)])
		}
	}
	put(uni/N + 1.5)
	put(bi/(N-1) + 1.5)
	put(tri/(N-2) + 1.5)
	// Periodic coincidence.
	best, second, bestAt := -9.0, -9.0, 0
	for p := 2; p <= min(20, n/3); p++ {
		same, pairs := 0.0, 0.0
		for j := range p {
			var k [26]float64
			m := 0.0
			for i := j; i < n; i += p {
				k[l[i]]++
				m++
			}
			for _, x := range k {
				same += x * (x - 1)
			}
			pairs += m * (m - 1)
		}
		z := (same - pairs*i1) / math.Sqrt(pairs*2*flat+1)
		if z > best {
			best, second, bestAt = z, best, p
		} else if z > second {
			second = z
		}
	}
	put(best / 6)
	put(second / 6)
	put(float64(bestAt) / 20)
	// Repeats at a distance.
	most := 0.0
	for d := 1; d <= min(20, n/2); d++ {
		s := 0.0
		for i := d; i < n; i++ {
			if l[i] == l[i-d] {
				s++
			}
		}
		z := (s - float64(n-d)*i1) / math.Sqrt(float64(n-d)*i1+1)
		if d == 1 || d == 2 {
			put(z / 4)
		}
		most = max(most, z)
	}
	put(most / 6)
	// Pairs, at even places and everywhere.
	even, odd, all := make([]float64, 676), make([]float64, 676), make([]float64, 676)
	doubles, doublesOdd := 0.0, 0.0
	for i := 0; i+1 < n; i++ {
		p := int(l[i])*26 + int(l[i+1])
		all[p]++
		if i%2 == 0 {
			even[p]++
		} else {
			odd[p]++
		}
		if l[i] == l[i+1] {
			if i%2 == 0 {
				doubles++
			} else {
				doublesOdd++
			}
		}
	}
	half := math.Floor(N / 2)
	pairSD := math.Sqrt(2.0/676) / max(1, half)
	ie, io, ia := ic(even, half), ic(odd, math.Floor((N-1)/2)), ic(all, N-1)
	put((ie - i1*i1) / pairSD / 10)
	put((io - i1*i1) / pairSD / 10)
	put(ia*676/10 - 0.1)
	put(doubles / half * 13)
	put(doublesOdd / half * 13)
	if doubles == 0 {
		put(min(1, N/100))
	} else {
		put(0)
	}
	// Pairs that also turn up reversed: a sign of squares.
	rev, revAll := 0.0, 0.0
	for p, x := range even {
		q := p%26*26 + p/26
		if q > p {
			rev += x * even[q]
			revAll += x*x + even[q]*even[q]
		}
	}
	put(rev / (revAll + 1) * 3)
	// Letters missing altogether.
	kinds := 0
	for _, x := range c {
		if x > 0 {
			kinds++
		}
	}
	put(float64(kinds) / 26)
	expect := 26 * (1 - math.Pow(25.0/26, N))
	put((float64(kinds) - expect) / 4)
	if c[9] == 0 {
		put(min(1, N/150))
	} else {
		put(-0.5)
	}
	if n%2 == 0 {
		put(0.5)
	} else {
		put(-0.5)
	}
	if n%3 == 0 {
		put(0.3)
	} else {
		put(-0.3)
	}
	// Letters at odd places against even ones.
	var e, o [26]float64
	for i, x := range l {
		if i%2 == 0 {
			e[x]++
		} else {
			o[x]++
		}
	}
	d := 0.0
	for i := range e {
		if t := e[i] + o[i]; t > 0 {
			d += (e[i] - o[i]) * (e[i] - o[i]) / t
		}
	}
	put(d/25 - 1)
	put((ic(e[:], math.Ceil(N/2)) - i1) * 40)
	put((ic(o[:], half) - i1) * 40)
	// The shape of the letter counts, whatever the letters are.
	s := c
	sort.Sort(sort.Reverse(sort.Float64Slice(s[:])))
	put(s[0] / N * 6)
	put((s[0] + s[1] + s[2]) / N * 2.5)
	put(s[12] / N * 25)
	put((s[20] + s[21] + s[22] + s[23] + s[24] + s[25]) / N * 6)
	// W and X come out together in Ragbaby, which has no X.
	put(c[23] / N * 15)
	return
}

// network is a plain two-layer network: features, one hidden layer, families.
type network struct {
	in  [nHidden][nFeatures + 1]float32
	out [32][nHidden + 1]float32
}

//go:embed data/identify.bin
var weights []byte

var net = func() *network {
	n := &network{}
	if len(weights) < 4 {
		return n
	}
	at := 0
	next := func() float32 {
		v := math.Float32frombits(binary.LittleEndian.Uint32(weights[at:]))
		at += 4
		return v
	}
	for i := range n.in {
		for j := range n.in[i] {
			n.in[i][j] = next()
		}
	}
	for i := range families {
		for j := range n.out[i] {
			n.out[i][j] = next()
		}
	}
	return n
}()

func (n *network) run(f *[nFeatures]float32) (h [nHidden]float32, p [32]float32) {
	for i := range n.in {
		w := &n.in[i]
		s := w[nFeatures]
		for j, x := range f {
			s += w[j] * x
		}
		h[i] = max(0.05*s, s)
	}
	top := float32(-1e9)
	for i := range families {
		w := &n.out[i]
		s := w[nHidden]
		for j, x := range h {
			s += w[j] * x
		}
		p[i] = s
		top = max(top, s)
	}
	sum := float32(0)
	for i := range families {
		p[i] = float32(math.Exp(float64(p[i] - top)))
		sum += p[i]
	}
	for i := range families {
		p[i] /= sum
	}
	return
}

// familyOdds is how likely each family is for a text of letters.
func familyOdds(l []uint8) map[string]float64 {
	f := features(l[:min(len(l), 2000)])
	_, p := net.run(&f)
	out := map[string]float64{}
	for i, x := range families {
		out[x.id] = float64(p[i])
	}
	return out
}

// Identify says what a text could be, likeliest first, without solving it.
func Identify(text string) []Guess {
	lang.Load()
	var out []Guess
	rest := 1.0
	add := func(id, name string, share float64) {
		out = append(out, Guess{name, id, share})
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return nil
	}
	type found struct {
		id    string
		proof float64
	}
	var enc []found
	seen := map[string]bool{}
	for _, d := range decodings(node{text: text}) {
		op, _, _ := strings.Cut(d.steps[0].Op, " ")
		if !seen[op] && d.proof+d.cost > 0.5 {
			seen[op] = true
			enc = append(enc, found{op, d.proof + d.cost})
		}
	}
	sort.SliceStable(enc, func(i, j int) bool { return enc[i].proof > enc[j].proof })
	if len(enc) > 0 {
		sure := 1 - math.Pow(10, -enc[0].proof/2)
		total := 0.0
		for _, e := range enc {
			total += math.Pow(10, (e.proof-enc[0].proof)/2)
		}
		for _, e := range enc[:min(4, len(enc))] {
			add(e.id, TitleOf(e.id), sure*math.Pow(10, (e.proof-enc[0].proof)/2)/total)
		}
		rest = 1 - sure
	}
	l := cipher.Letters(text)
	upper := strings.ToUpper(text)
	letters, digits, other := 0, 0, 0
	for _, r := range text {
		switch {
		case r < 128 && unicode.IsLetter(r):
			letters++
		case unicode.IsDigit(r):
			digits++
		case !unicode.IsSpace(r) && !unicode.IsPunct(r):
			other++
		}
	}
	switch {
	case letters >= 6 && len(only(upper, "ADFGX")) == letters && digits == 0:
		add("adfgx", "ADFGX", rest*0.95)
	case letters >= 6 && len(only(upper, "ADFGVX")) == letters && digits == 0:
		add("adfgvx", "ADFGVX", rest*0.95)
	case letters >= 4 && letters > 3*(digits+other):
		for i, p := range familyOdds(l) {
			for _, f := range families {
				if f.id == i {
					add(f.id, f.name, rest*p)
				}
			}
		}
	case digits >= 6 && letters == 0 && other == 0:
		for _, g := range digitOdds(text) {
			add(g.Id, g.Name, rest*g.Share)
		}
	default:
		if syms, names, _ := symbols26(text); len(syms) > 0 && len(names) > 3 {
			add("symbols", "Substitution with symbols for letters", rest*0.8)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Share > out[j].Share })
	for i, g := range out {
		if i > 0 && (g.Share < 0.01 || i >= 6) {
			return out[:i]
		}
	}
	return out
}

func only(s, set string) string {
	return strings.Map(func(r rune) rune {
		if strings.ContainsRune(set, r) {
			return r
		}
		return -1
	}, s)
}

// digitOdds weighs up the ciphers written in digits by simple rules.
func digitOdds(text string) []Guess {
	d := cipher.Digits(text)
	var c [10]float64
	for _, x := range d {
		c[x]++
	}
	kinds, top := 0, 0.0
	for _, x := range c {
		if x > 0 {
			kinds++
		}
		top = max(top, x)
	}
	n := float64(len(d))
	score := map[string]float64{"pollux": 0.2, "checkerboard": 0.2, "morbit": 0, "nihilist": 0, "symbols": 0.2}
	joined := len(squash(text)) == len(d) && !strings.Contains(strings.TrimSpace(text), " ")
	if c[0] == 0 && kinds == 9 && joined {
		score["morbit"] = 1.5
	}
	if !joined {
		score["pollux"], score["checkerboard"], score["symbols"] = 0.05, 0.1, 0.5
		nums := cipher.NihilistNumbers(text)
		in := 0
		for _, v := range nums {
			if v >= 22 && v <= 110 {
				in++
			}
		}
		if in == len(nums) {
			score["nihilist"] = 1.5
		}
	} else if top/n < 0.16 {
		score["pollux"] = 0.6 // it spreads its digits evenly on purpose
	} else {
		score["checkerboard"] = 0.6
	}
	total := 0.0
	for _, v := range score {
		total += v
	}
	var out []Guess
	for id, v := range score {
		if v > 0 {
			out = append(out, Guess{TitleOf(id), id, 0.9 * v / total})
		}
	}
	sort.Slice(out, func(i, j int) bool {
		return out[i].Share > out[j].Share || out[i].Share == out[j].Share && out[i].Id < out[j].Id
	})
	return out
}

// TitleOf writes a cipher's name the way people do.
func TitleOf(id string) string {
	if t, ok := titles[id]; ok {
		return t
	}
	w := strings.Split(id, "-")
	for i, x := range w {
		w[i] = strings.ToUpper(x[:1]) + x[1:]
	}
	return strings.Join(w, " ")
}

var titles = map[string]string{
	"vigenere": "Vigenère", "variant": "Variant Beaufort", "porta-reverse": "Porta (reversed tables)", "adfgx": "ADFGX", "adfgvx": "ADFGVX", "rot47": "ROT47", "rot18": "ROT18",
	"rot8000": "ROT8000", "ascii": "ASCII codes", "ascii-shift": "ASCII shift", "a1z26": "A1Z26 letter numbers", "a0z25": "A0Z25 letter numbers", "a1z26-joined": "A1Z26 letter numbers without spaces", "a0z25-joined": "A0Z25 letter numbers without spaces", "xor": "XOR", "url": "URL encoding", "html": "HTML entities",
	"jwt": "JSON Web Token", "dna": "DNA code", "nato": "NATO alphabet", "utf16": "UTF-16", "uuencode": "Uuencoding", "morse": "Morse code", "morse-symbols": "Morse code in other symbols",
	"tapcode": "Tap code", "polybius": "Polybius square", "bacon": "Bacon's cipher", "hex": "Hexadecimal", "railfence": "Rail fence", "leet": "Leetspeak", "swapcase": "Swapped case",
	"ebcdic": "EBCDIC", "lzw": "LZW compression", "rle": "Run-length encoding", "bwt": "Burrows-Wheeler transform", "gzip": "GZIP compression", "zlib": "ZLIB compression",
	"deflate": "Deflate compression", "bzip2": "BZIP2 compression", "dtmf": "DTMF phone tones", "pgp-words": "PGP word list", "ook": "Ook!", "blub": "Blub!", "primes": "Prime number code",
	"elements": "Periodic table code", "kenny": "Kenny language", "galactic": "Standard Galactic Alphabet", "chuck-norris": "Chuck Norris unary", "crockford": "Crockford Base32",
	"base32hex": "Base32 hex", "z-base-32": "z-base-32", "trilateral": "Trilateral code", "braille-numbers": "Braille dot numbers (14 25 36)", "braille-numbers-rows": "Braille dot numbers (12 34 56)", "quadoo": "Quadoo line numbers", "multitap": "Multi-tap phone code", "phone-keys": "Phone key pairs", "integer": "One big number",
	"checkerboard": "Straddling checkerboard", "hexdump": "Hex dump", "invisible": "Invisible characters", "symbols": "Symbols for letters", "three-digit": "Three-digit character codes",
	"joined-decimal": "Character codes run together", "excess-3": "Excess-3", "skip": "Skip cipher", "quoted-printable": "Quoted-printable", "roman": "Roman numerals",
	"unicode": "Unicode escapes", "caesar": "Caesar", "rot13": "ROT13", "reverse": "Reversed text", "reverse-words": "Words in reverse order",
}

// Named says in words which ciphers a result undoes, in order.
func (r Result) Named() string {
	var out []string
	ops := make([]string, 0, len(r.Steps)+1)
	for _, st := range r.Steps {
		ops = append(ops, st.Op)
	}
	if r.Cipher != "" {
		ops = append(ops, r.LastOp())
	}
	for _, op := range ops {
		name, key, _ := strings.Cut(op, " ")
		if name == "caesar" && key == "13" {
			name, key = "rot13", ""
		}
		t := TitleOf(name)
		if key != "" && !strings.HasPrefix(key, "#") && len(key) <= 40 {
			t += " (" + key + ")"
		}
		if n := len(out); n > 0 && strings.TrimSuffix(strings.Split(out[n-1], " × ")[0], "") == t {
			c := 2
			if _, x, ok := strings.Cut(out[n-1], " × "); ok {
				c, _ = strconv.Atoi(x)
				c++
			}
			out[n-1] = t + " × " + strconv.Itoa(c)
			continue
		}
		out = append(out, t)
	}
	return strings.Join(out, ", then ")
}
