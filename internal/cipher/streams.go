package cipher

import (
	"fmt"
	"strings"
)

// Trithemius shifts each letter one step further than the last.
func Trithemius(in []uint8, start, step int, enc bool) []uint8 {
	out := make([]uint8, len(in))
	for i, c := range in {
		k := start + i*step
		if !enc {
			k = -k
		}
		out[i] = uint8(((int(c)+k)%26 + 26) % 26)
	}
	return out
}

// Chaocipher rearranges both its alphabets after every letter.
func Chaocipher(in []uint8, left, right *Alphabet, enc bool) []uint8 {
	l, r := left.Letter, right.Letter
	out := make([]uint8, len(in))
	var t [26]uint8
	for i, c := range in {
		at := 0
		from, to := &l, &r
		if enc {
			from, to = &r, &l
		}
		for from[at] != c {
			at++
		}
		out[i] = to[at]
		for j := range t {
			t[j] = l[(at+j)%26]
		}
		x := t[1]
		copy(t[1:13], t[2:14])
		t[13] = x
		l = t
		for j := range t {
			t[j] = r[(at+1+j)%26]
		}
		x = t[2]
		copy(t[2:13], t[3:14])
		t[13] = x
		r = t
	}
	return out
}

// Ragbaby shifts letters along a keyed 24-letter alphabet by their place in the
// text: word 1 starts at 1, word 2 at 2.
func Ragbaby(text string, key []uint8, enc bool) string {
	var abc []uint8
	var pos [26]uint8
	var used [26]bool
	fold := func(c uint8) uint8 {
		switch c {
		case 9:
			return 8
		case 23:
			return 22
		}
		return c
	}
	for _, c := range append(append([]uint8(nil), key...), identity26[:26]...) {
		if c = fold(c); !used[c] {
			used[c] = true
			pos[c] = uint8(len(abc))
			abc = append(abc, c)
		}
	}
	b := []byte(text)
	word, n, in := 0, 0, false
	for i, x := range b {
		c := x | 0x20
		if c < 'a' || c > 'z' {
			if x != '\'' && x != '-' {
				in = false
			}
			continue
		}
		if !in {
			in = true
			word++
			n = word
		}
		k := n % 24
		if !enc {
			k = 24 - k
		}
		b[i] = abc[(int(pos[fold(c-'a')])+k)%24] + 'A' | x&0x20
		n++
	}
	return string(b)
}

// ---- enigma ----

var rotors = map[string]struct{ wiring, turn string }{
	"I": {"EKMFLGDQVZNTOWYHXUSPAIBRCJ", "Q"}, "II": {"AJDKSIRUXBLHWTMCQGZNPYFVOE", "E"}, "III": {"BDFHJLCPRTXVZNYEIWGAKMUSQO", "V"},
	"IV": {"ESOVPZJAYQUIRHXLNFTGKDCMWB", "J"}, "V": {"VZBRGITYUPSDNHLXAWMJQOFECK", "Z"},
}

// Reflectors are the two in common use.
var Reflectors = map[string]string{"B": "YRUHQSLDPXNGOKMIEBFZCWVJAT", "C": "FVPJIAOYEDRZXWGCTKUQSBNMHL"}

// Enigma is a three-rotor machine. Settings don't change between letters except
// for the rotors turning, so one can be reused by resetting Pos.
type Enigma struct {
	f, b    [3][52]uint8 // wiring, forwards and backwards, repeated to save a wrap
	turn    [3]uint8
	reflect [26]uint8
	Plug    [26]uint8
	Ring    [3]uint8
}

func NewEnigma(reflector string, names [3]string) (*Enigma, error) {
	e := &Enigma{}
	ref, ok := Reflectors[reflector]
	if !ok {
		return nil, fmt.Errorf("the reflector is B or C")
	}
	for i := range e.reflect {
		e.reflect[i] = ref[i] - 'A'
		e.Plug[i] = uint8(i)
	}
	for r, n := range names {
		w, ok := rotors[n]
		if !ok {
			return nil, fmt.Errorf("rotors are I to V")
		}
		for i := range 26 {
			c := w.wiring[i] - 'A'
			e.f[r][i], e.f[r][i+26] = c, c
			e.b[r][c], e.b[r][c+26] = uint8(i), uint8(i)
		}
		e.turn[r] = w.turn[0] - 'A'
	}
	return e, nil
}

// Run enciphers or deciphers, which are the same thing, from a start position.
func (e *Enigma) Run(in, out []uint8, start [3]uint8) {
	p := start
	next := func(i int) {
		if p[i]++; p[i] == 26 {
			p[i] = 0
		}
	}
	for i, c := range in {
		if p[1] == e.turn[1] {
			next(1)
			next(0)
		} else if p[2] == e.turn[2] {
			next(1)
		}
		next(2)
		c = e.Plug[c]
		for r := 2; r >= 0; r-- {
			o := (p[r] + 26 - e.Ring[r]) % 26
			c = (e.f[r][c+o] + 26 - o) % 26
		}
		c = e.reflect[c]
		for r := range 3 {
			o := (p[r] + 26 - e.Ring[r]) % 26
			c = (e.b[r][c+o] + 26 - o) % 26
		}
		out[i] = e.Plug[c]
	}
}

func enigmaText(text, key string) (string, error) {
	help := fmt.Errorf("an enigma key is reflector, rotors, start and, if used, rings and plugs, e.g. B I-II-III AAA AAA AT-BS")
	f := strings.Fields(strings.ToUpper(key))
	if len(f) < 3 {
		return "", help
	}
	names := strings.Split(f[1], "-")
	if len(names) != 3 || len(Letters(f[2])) != 3 {
		return "", help
	}
	e, err := NewEnigma(f[0], [3]string(names))
	if err != nil {
		return "", err
	}
	if len(f) > 3 && len(Letters(f[3])) == 3 && !strings.Contains(f[3], "-") {
		e.Ring = [3]uint8(Letters(f[3]))
		f = append(f[:3], f[4:]...)
	}
	for _, p := range f[3:] {
		for _, pair := range strings.Split(p, "-") {
			l := Letters(pair)
			if len(l) != 2 {
				return "", help
			}
			e.Plug[l[0]], e.Plug[l[1]] = l[1], l[0]
		}
	}
	l := Letters(text)
	out := make([]uint8, len(l))
	e.Run(l, out, [3]uint8(Letters(f[2])))
	return Overlay(text, out), nil
}

// ---- ciphers that start from Morse ----

var morseOf = func() (t [26]string) {
	for code, c := range morse {
		if c >= 'A' && c <= 'Z' {
			t[c-'A'] = code
		}
	}
	return
}()

var morseLetter = func() map[string]uint8 {
	m := map[string]uint8{}
	for i, s := range morseOf {
		m[s] = uint8(i)
	}
	return m
}()

// MorseX writes words in Morse with x after each letter and xx after each word.
func MorseX(text string) string {
	var b strings.Builder
	for i, w := range strings.Fields(text) {
		if i > 0 {
			b.WriteByte('x')
		}
		for _, c := range Letters(w) {
			b.WriteString(morseOf[c] + "x")
		}
	}
	return strings.TrimSuffix(b.String(), "x")
}

// ReadMorseX is the reverse. ok is false if a group isn't a letter.
func ReadMorseX(s string) (string, bool) {
	var b strings.Builder
	ok := true
	for _, w := range strings.Split(strings.Trim(s, "x"), "xx") {
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		for _, l := range strings.Split(strings.Trim(w, "x"), "x") {
			if c, found := morseLetter[l]; found {
				b.WriteByte(c + 'A')
			} else if l != "" {
				ok = false
				b.WriteByte('?')
			}
		}
	}
	return b.String(), ok
}

// Triples are the Morse groups of Fractionated Morse, in alphabet order.
var Triples = func() (t [26]string) {
	for i := range t {
		t[i] = string([]byte{".-x"[i/9], ".-x"[i/3%3], ".-x"[i%3]})
	}
	return
}()

func fractionated(text string, key []uint8, enc bool) string {
	abc := mustAlphabet(Text(key))
	var b strings.Builder
	if !enc {
		for _, c := range Letters(text) {
			b.WriteString(Triples[abc.Pos[c]])
		}
		s, _ := ReadMorseX(b.String())
		return s
	}
	m := MorseX(text)
	for len(m)%3 != 0 {
		m += "x"
	}
	for i := 0; i < len(m); i += 3 {
		for j, t := range Triples {
			if t == m[i:i+3] {
				b.WriteByte(abc.Letter[j] + 'A')
			}
		}
	}
	return b.String()
}

// MorbitPairs are the Morse pairs of Morbit, in key order.
var MorbitPairs = [9]string{"..", ".-", ".x", "-.", "--", "-x", "x.", "x-", "xx"}

func morbitKey(key string) ([9]int, error) {
	var d [9]int
	k := Letters(key)
	n := ints(key)
	switch {
	case len(k) == 9:
		for i, c := range KeyColumns(k) {
			d[c] = i + 1
		}
	case len(n) == 1 && len(strings.TrimSpace(key)) == 9:
		for i, c := range strings.TrimSpace(key) {
			d[i] = int(c - '0')
		}
	default:
		return d, fmt.Errorf("a morbit key is a 9-letter word, or the digits 1 to 9 in some order")
	}
	return d, nil
}

func morbit(text, key string, enc bool) (string, error) {
	d, err := morbitKey(key)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	if enc {
		m := MorseX(text)
		if len(m)%2 == 1 {
			m += "x"
		}
		for i := 0; i < len(m); i += 2 {
			for j, p := range MorbitPairs {
				if p == m[i:i+2] {
					fmt.Fprint(&b, d[j])
				}
			}
		}
		return b.String(), nil
	}
	for _, c := range text {
		for j, v := range d {
			if int(c-'0') == v {
				b.WriteString(MorbitPairs[j])
			}
		}
	}
	s, _ := ReadMorseX(b.String())
	return s, nil
}

// pollux: the key says what each digit 0 to 9 stands for: dot, dash or x.
func pollux(text, key string, enc bool) (string, error) {
	key = strings.ToLower(strings.ReplaceAll(key, " ", ""))
	if len(key) != 10 || strings.Trim(key, ".-x") != "" {
		return "", fmt.Errorf("a pollux key says what the digits 0 to 9 stand for, e.g. .-x.-x.-x.")
	}
	var b strings.Builder
	if enc {
		var next [256]int
		for _, c := range []byte(MorseX(text)) {
			for range 10 {
				i := next[c] % 10
				next[c]++
				if key[i] == c {
					b.WriteByte(byte('0' + i))
					break
				}
			}
			if !strings.Contains(key, string(c)) {
				return "", fmt.Errorf("that key has no digit for %q", c)
			}
		}
		return b.String(), nil
	}
	for _, c := range text {
		if c >= '0' && c <= '9' {
			b.WriteByte(key[c-'0'])
		}
	}
	s, _ := ReadMorseX(b.String())
	return s, nil
}

// ---- straddling checkerboard, also called monome-dinome ----

// Board is a checkerboard: one row of ten digits with two gaps, and two more
// rows whose letters take two digits.
type Board struct {
	Rows [2]int // the digits left out of the top row
}

// Split breaks digits into codes: 0 to 9 for one digit, 10 and up for two.
func (b Board) Split(digits []uint8, out []int) ([]int, bool) {
	out = out[:0]
	for i := 0; i < len(digits); i++ {
		d := int(digits[i])
		if d == b.Rows[0] || d == b.Rows[1] {
			if i++; i == len(digits) {
				return out, false
			}
			row := 10
			if d == b.Rows[1] {
				row = 20
			}
			d = row + int(digits[i])
		}
		out = append(out, d)
	}
	return out, true
}

func checkerboard(text, key string, enc bool) (string, error) {
	f := strings.Fields(strings.ToUpper(key))
	help := fmt.Errorf("a checkerboard key is a word for the letters and the two digits left out of the top row, e.g. ESTONIAR 26")
	if len(f) != 2 || len(f[1]) != 2 || f[1][0] == f[1][1] || strings.Trim(f[1], "0123456789") != "" {
		return "", help
	}
	b := Board{[2]int{int(f[1][0] - '0'), int(f[1][1] - '0')}}
	abc := mustAlphabet(f[0]).String() + "./"
	code := map[byte]string{}
	letter := map[int]byte{}
	n := 0
	for d := range 10 {
		if d != b.Rows[0] && d != b.Rows[1] {
			code[abc[n]], letter[d] = fmt.Sprint(d), abc[n]
			n++
		}
	}
	for r := range 2 {
		for d := range 10 {
			code[abc[n]], letter[10+10*r+d] = fmt.Sprint(b.Rows[r], d), abc[n]
			n++
		}
	}
	var out strings.Builder
	if enc {
		for i := range len(text) {
			c := text[i]
			if c >= 'a' && c <= 'z' {
				c -= 32
			}
			out.WriteString(strings.ReplaceAll(code[c], " ", ""))
		}
		return out.String(), nil
	}
	codes, _ := b.Split(Digits(text), nil)
	for _, c := range codes {
		out.WriteByte(letter[c])
	}
	return out.String(), nil
}

// Digits picks the digits out of a text, as numbers.
func Digits(s string) []uint8 {
	var d []uint8
	for i := range len(s) {
		if s[i] >= '0' && s[i] <= '9' {
			d = append(d, s[i]-'0')
		}
	}
	return d
}
