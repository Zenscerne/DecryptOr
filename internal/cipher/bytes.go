package cipher

import (
	"bytes"
	"compress/bzip2"
	"compress/flate"
	_ "embed"
	"encoding/base32"
	"fmt"
	"io"
	"math/bits"
	"regexp"
	"strconv"
	"strings"
)

// More encodings of bytes, and rearrangements of bits.

//go:embed data/tables.txt
var tablesText string

var (
	pgpWords   [2][]string // even and odd positions
	pgpByte    [2]map[string]byte
	base2048   [2]map[rune]int // qntm's alphabet, then the Rust library's
	base2048At []rune
	base65536  = map[rune]byte{} // start of each block, by second byte
	base65536R [256]rune
)

func init() {
	l := strings.Split(tablesText, "\n")
	for i := range 2 {
		pgpWords[i] = strings.Fields(l[i])
		pgpByte[i] = map[string]byte{}
		for v, w := range pgpWords[i] {
			pgpByte[i][w] = byte(v)
		}
	}
	base2048At = []rune(l[4])
	for i, set := range []string{l[4], l[2]} {
		base2048[i] = map[rune]int{}
		for v, r := range []rune(set) {
			base2048[i][r] = v
		}
	}
	for i, h := range strings.Fields(l[3]) {
		v, _ := strconv.ParseUint(h, 16, 32)
		base65536[rune(v)] = byte(i)
		base65536R[i] = rune(v)
	}
}

func rawPGP(s string) [][]byte {
	f := strings.Fields(strings.ToLower(s))
	if len(f) < 2 {
		return nil
	}
	var b []byte
	for i, w := range f {
		v, ok := pgpByte[i%2][w]
		if !ok {
			return nil
		}
		b = append(b, v)
	}
	return [][]byte{b}
}

func encodePGP(b []byte) string {
	var out []string
	for i, c := range b {
		out = append(out, pgpWords[i%2][c])
	}
	return strings.Join(out, " ")
}

func rawBase2048(s string) (out [][]byte) {
	for _, set := range base2048 {
		out = append(out, fromBase2048(s, set)...)
	}
	return
}

func fromBase2048(s string, set map[rune]int) [][]byte {
	r := []rune(squash2(s))
	if len(r) < 2 {
		return nil
	}
	acc, n := 0, 0
	var b []byte
	for i, c := range r {
		w := 11
		v, ok := set[c]
		if i == len(r)-1 && c >= '0' && c <= '7' { // a short ending
			v, ok, w = int(c-'0'), true, 3
		} else if k := strings.IndexRune("།༎༏༐༑༆༈༒", c); i == len(r)-1 && k >= 0 {
			v, ok, w = k/3, true, 8-n%8
		}
		if !ok {
			return nil
		}
		acc, n = acc<<w|v, n+w
		for n >= 8 {
			b = append(b, byte(acc>>(n-8)))
			n -= 8
		}
		acc &= 1<<n - 1
	}
	return [][]byte{b}
}

func encodeBase2048(b []byte) string {
	var o strings.Builder
	acc, n := 0, 0
	for _, c := range b {
		acc, n = acc<<8|int(c), n+8
		if n >= 11 {
			o.WriteRune(base2048At[acc>>(n-11)])
			n -= 11
			acc &= 1<<n - 1
		}
	}
	switch { // the end is filled up with ones
	case n > 3:
		o.WriteRune(base2048At[acc<<(11-n)|(1<<(11-n)-1)])
	case n > 0:
		o.WriteByte(byte('0' + (acc<<(3-n) | (1<<(3-n) - 1))))
	}
	return o.String()
}

func rawBase65536(s string) [][]byte {
	var b []byte
	for _, c := range squash2(s) {
		low := byte(c)
		if hi, ok := base65536[c&^0xff]; ok {
			b = append(b, low, hi)
		} else if c&^0xff == 0x1500 {
			b = append(b, low)
		} else {
			return nil
		}
	}
	return [][]byte{b}
}

func encodeBase65536(b []byte) string {
	var out strings.Builder
	for i := 0; i < len(b); i += 2 {
		if i+1 < len(b) {
			out.WriteRune(base65536R[b[i+1]] + rune(b[i]))
		} else {
			out.WriteRune(0x1500 + rune(b[i]))
		}
	}
	return out.String()
}

func rawBase100(s string) [][]byte {
	var b []byte
	for _, c := range squash2(s) {
		if c == 0xFE0F {
			continue
		}
		if c < 0x1F3F7 || c > 0x1F3F7+255 {
			return nil
		}
		b = append(b, byte(c-0x1F3F7))
	}
	return [][]byte{b}
}

func encodeBase100(b []byte) string {
	var out strings.Builder
	for _, c := range b {
		out.WriteRune(0x1F3F7 + rune(c))
	}
	return out.String()
}

const base92Set = "!#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_abcdefghijklmnopqrstuvwxyz{|}"

func rawBase92(s string) [][]byte {
	s = squash2(s)
	if len(s) < 6 {
		return nil
	}
	var b []byte
	acc, n := 0, 0
	push := func(v, w int) {
		acc, n = acc<<w|v, n+w
		for n >= 8 {
			b = append(b, byte(acc>>(n-8)))
			n -= 8
		}
		acc &= 1<<n - 1
	}
	for i := 0; i < len(s); i += 2 {
		x := strings.IndexByte(base92Set, s[i])
		if x < 0 {
			return nil
		}
		if i+1 == len(s) {
			push(x, 6)
			break
		}
		y := strings.IndexByte(base92Set, s[i+1])
		if y < 0 || x*91+y >= 1<<13 {
			return nil
		}
		push(x*91+y, 13)
	}
	return [][]byte{b}
}

func encodeBase92(b []byte) string {
	var bin strings.Builder
	for _, c := range b {
		fmt.Fprintf(&bin, "%08b", c)
	}
	s := bin.String()
	var out strings.Builder
	for i := 0; i < len(s); i += 13 {
		if rest := s[i:min(i+13, len(s))]; len(rest) <= 6 {
			v, _ := strconv.ParseUint(rest+strings.Repeat("0", 6-len(rest)), 2, 16)
			out.WriteByte(base92Set[v])
		} else {
			v, _ := strconv.ParseUint(rest+strings.Repeat("0", 13-len(rest)), 2, 16)
			out.WriteByte(base92Set[v/91])
			out.WriteByte(base92Set[v%91])
		}
	}
	return out.String()
}

// base32Kinds are the alphabets other than the usual one.
var base32Kinds = []struct {
	name string
	enc  *base32.Encoding
}{
	{"base32hex", base32.HexEncoding.WithPadding(base32.NoPadding)},
	{"crockford", base32.NewEncoding("0123456789ABCDEFGHJKMNPQRSTVWXYZ").WithPadding(base32.NoPadding)},
	{"z-base-32", base32.NewEncoding("ybndrfg8ejkmcpqxot1uwisza345h769").WithPadding(base32.NoPadding)},
}

func base32Like(k int) (func(string) [][]byte, func([]byte) string) {
	e := base32Kinds[k].enc
	return func(s string) [][]byte {
			s = strings.TrimRight(squash(s), "=")
			if k == 2 {
				s = strings.ToLower(s)
			} else {
				s = strings.ToUpper(s)
			}
			if k == 1 {
				s = strings.NewReplacer("O", "0", "I", "1", "L", "1").Replace(s)
			}
			if len(s) < 7 || !strings.ContainsAny(s, "0123456789") {
				return nil
			}
			b, err := e.DecodeString(s)
			if err != nil {
				return nil
			}
			return [][]byte{b}
		}, func(b []byte) string {
			return e.EncodeToString(b)
		}
}

// ---- bubble babble ----

const bubbleV, bubbleC = "aeiouy", "bcdfghklmnprstvzx"

var bubbleShape = regexp.MustCompile(`^x([aeiouy][bcdfghklmnprstvzx][aeiouy][bcdfghklmnprstvzx]-[bcdfghklmnprstvzx])*[aeiouy][bcdfghklmnprstvzx][aeiouy]x$`)

func rawBubble(s string) [][]byte {
	s = strings.ToLower(strings.TrimSpace(s))
	if len(s) < 5 || !bubbleShape.MatchString(s) {
		return nil
	}
	v := func(i int) int { return strings.IndexByte(bubbleV, s[i]) }
	c := func(i int) int { return strings.IndexByte(bubbleC, s[i]) }
	var b []byte
	sum := 1
	i := 1
	for ; i+5 < len(s); i += 6 {
		hi, lo := (v(i)-sum%6+6)%6, (v(i+2)-sum/6+6)%6
		x := hi<<6 | c(i+1)<<2 | lo
		y := c(i+3)<<4 | c(i+5)
		if hi > 3 || lo > 3 || x > 255 || y > 255 {
			return nil
		}
		b = append(b, byte(x), byte(y))
		sum = (sum*5 + x*7 + y) % 36
	}
	if s[i+1] != 'x' {
		hi, lo := (v(i)-sum%6+6)%6, (v(i+2)-sum/6+6)%6
		if hi > 3 || lo > 3 {
			return nil
		}
		b = append(b, byte(hi<<6|c(i+1)<<2|lo))
	}
	return [][]byte{b}
}

func encodeBubble(b []byte) string {
	var o strings.Builder
	o.WriteByte('x')
	sum := 1
	for i := 0; ; i += 2 {
		if i == len(b) {
			o.WriteString(string([]byte{bubbleV[sum%6], 'x', bubbleV[sum/6]}))
			break
		}
		x := int(b[i])
		o.WriteString(string([]byte{bubbleV[(x>>6+sum%6)%6], bubbleC[x>>2&15], bubbleV[(x&3+sum/6)%6]}))
		if i+1 == len(b) {
			break
		}
		y := int(b[i+1])
		o.WriteString(string([]byte{bubbleC[y>>4], '-', bubbleC[y&15]}))
		sum = (sum*5 + x*7 + y) % 36
	}
	o.WriteByte('x')
	return o.String()
}

// ---- bytes written another way round ----

// bitBytes reads text as raw bytes from hex, binary or decimal numbers.
func bitBytes(s string) []byte {
	for _, raw := range []func(string) [][]byte{rawBits8, rawHex, func(s string) [][]byte { return rawNumbers(s, 10) }} {
		if b := raw(s); len(b) > 0 && len(b[0]) > 1 {
			return b[0]
		}
	}
	return nil
}

func rawBits8(s string) [][]byte {
	s = squash(s)
	if !only(s, "01") || len(s) < 16 || len(s)%8 != 0 {
		return nil
	}
	var b []byte
	for i := 0; i < len(s); i += 8 {
		v, _ := strconv.ParseUint(s[i:i+8], 2, 8)
		b = append(b, byte(v))
	}
	return [][]byte{b}
}

// remap makes an encoding out of a change to every byte, shown as hex.
func remap(f, inv func(byte) byte) (func(string) [][]byte, func([]byte) string) {
	return func(s string) [][]byte {
			b := bitBytes(s)
			if b == nil {
				return nil
			}
			out := make([]byte, len(b))
			for i, c := range b {
				out[i] = f(c)
			}
			if !Readable(out) {
				return nil
			}
			return [][]byte{out}
		}, func(b []byte) string {
			out := make([]byte, len(b))
			for i, c := range b {
				out[i] = inv(c)
			}
			return eachByte(string(out), 16, 2)
		}
}

func ungray(b byte) byte {
	b ^= b >> 4
	b ^= b >> 2
	return b ^ b>>1
}

func gray(b byte) byte   { return b ^ b>>1 }
func invert(b byte) byte { return ^b }

var ebcdicTo = func() (t [256]byte) {
	put := func(from int, s string) {
		for i := range len(s) {
			t[from+i] = s[i]
		}
	}
	put(0x40, " ")
	put(0x4B, ".<(+|&")
	put(0x5A, "!$*);")
	put(0x60, "-/")
	put(0x6B, ",%_>?")
	put(0x79, "`:#@'=\"")
	put(0x81, "abcdefghi")
	put(0x91, "jklmnopqr")
	put(0xA1, "~stuvwxyz")
	put(0xC0, "{ABCDEFGHI")
	put(0xD0, "}JKLMNOPQR")
	put(0xE2, "STUVWXYZ")
	put(0xF0, "0123456789")
	t[0x15], t[0x25] = '\n', '\n'
	return
}()

var ebcdicFrom = func() (t [256]byte) {
	for i, c := range ebcdicTo {
		if c != 0 {
			t[c] = byte(i)
		}
	}
	return
}()

// Manchester writes 0 as 01 and 1 as 10, or the other way round.
func rawManchester(s string) [][]byte {
	s = squash(s)
	if !only(s, "01") || len(s) < 32 || len(s)%16 != 0 {
		return nil
	}
	var a, b strings.Builder
	for i := 0; i < len(s); i += 2 {
		switch s[i : i+2] {
		case "01":
			a.WriteByte('0')
			b.WriteByte('1')
		case "10":
			a.WriteByte('1')
			b.WriteByte('0')
		default:
			return nil
		}
	}
	return append(rawBits8(a.String()), rawBits8(b.String())...)
}

func encodeManchester(b []byte) string {
	var o strings.Builder
	for _, c := range b {
		for i := 7; i >= 0; i-- {
			o.WriteString([2]string{"01", "10"}[c>>i&1])
		}
	}
	return o.String()
}

// Excess-3 writes each decimal digit as its value plus three, in four bits.
func rawExcess3(s string) [][]byte {
	b := rawBits8(s)
	if b == nil {
		b = rawHex(s)
	}
	if len(b) == 0 {
		return nil
	}
	var d strings.Builder
	for _, c := range b[0] {
		for _, n := range []byte{c >> 4, c & 15} {
			if n < 3 || n > 12 {
				return nil
			}
			d.WriteByte('0' + n - 3)
		}
	}
	return threeDigits(d.String())
}

func encodeExcess3(b []byte) string {
	var o strings.Builder
	d := ""
	for _, c := range b {
		d += fmt.Sprintf("%03d", c)
	}
	if len(d)%2 == 1 {
		d = "0" + d
	}
	for i := range len(d) {
		fmt.Fprintf(&o, "%X", d[i]-'0'+3)
	}
	return o.String()
}

// threeDigits reads character codes written as 072101108.
func threeDigits(s string) [][]byte {
	if len(s) >= 7 && len(s)%3 == 1 && s[0] == '0' {
		s = s[1:]
	}
	if len(s) < 6 || len(s)%3 != 0 || !only(s, digits) {
		return nil
	}
	var b []byte
	for i := 0; i < len(s); i += 3 {
		v, _ := strconv.Atoi(s[i : i+3])
		if v > 255 {
			return nil
		}
		b = append(b, byte(v))
	}
	return [][]byte{b}
}

// rawOctal also reads codes run together, such as 110145154.
func rawOctal(s string) [][]byte {
	if t := strings.TrimSpace(s); len(t) >= 9 && len(t)%3 == 0 && only(t, "01234567") {
		var f []string
		for i := 0; i < len(t); i += 3 {
			f = append(f, t[i:i+3])
		}
		s = strings.Join(f, " ")
	}
	return rawNumbers(s, 8)
}

func rawThreeDigits(s string) [][]byte { return threeDigits(strings.TrimSpace(s)) }

// joinedDecimal reads codes from 32 to 126 written with no gaps: 72101108.
func rawJoined(s string) [][]byte {
	s = strings.TrimSpace(s)
	if len(s) < 6 || !only(s, digits) {
		return nil
	}
	var b []byte
	for i := 0; i < len(s); {
		w := 2
		if s[i] == '1' {
			w = 3
		}
		if i+w > len(s) {
			return nil
		}
		v, _ := strconv.Atoi(s[i : i+w])
		if v < 32 || v > 126 {
			return nil
		}
		b = append(b, byte(v))
		i += w
	}
	return [][]byte{b}
}

// ---- unary, run lengths and compression ----

func rawChuck(s string) [][]byte {
	f := strings.Fields(s)
	if len(f) < 2 || len(f)%2 != 0 || strings.Trim(s, "0 \r\n") != "" {
		return nil
	}
	var o strings.Builder
	for i := 0; i < len(f); i += 2 {
		switch f[i] {
		case "0":
			o.WriteString(strings.Repeat("1", len(f[i+1])))
		case "00":
			o.WriteString(strings.Repeat("0", len(f[i+1])))
		default:
			return nil
		}
	}
	s = o.String()
	var out [][]byte
	for _, w := range []int{7, 8} {
		if len(s)%w == 0 {
			var b []byte
			for i := 0; i < len(s); i += w {
				v, _ := strconv.ParseUint(s[i:i+w], 2, 8)
				b = append(b, byte(v))
			}
			out = append(out, b)
		}
	}
	return out
}

func encodeChuck(b []byte) string {
	s := ""
	for _, c := range b {
		s += fmt.Sprintf("%07b", c)
	}
	var out []string
	for i := 0; i < len(s); {
		j := i
		for j < len(s) && s[j] == s[i] {
			j++
		}
		out = append(out, map[byte]string{'1': "0", '0': "00"}[s[i]], strings.Repeat("0", j-i))
		i = j
	}
	return strings.Join(out, " ")
}

var runShape = regexp.MustCompile(`^(\d{1,4}\D)+$`)
var runPart = regexp.MustCompile(`(?s)(\d{1,4})(\D)`)

func decodeRLE(s string) []string {
	if len(s) < 4 || !runShape.MatchString(s) {
		return nil
	}
	var o strings.Builder
	big := len(s) >= 8 // all ones is odd but unmistakable
	for _, m := range runPart.FindAllStringSubmatch(s, -1) {
		n, _ := strconv.Atoi(m[1])
		if n == 0 || o.Len()+n > 10*len(s) {
			return nil
		}
		big = big || n > 1
		o.WriteString(strings.Repeat(m[2], n))
	}
	if !big {
		return nil
	}
	return []string{o.String()}
}

func encodeRLE(s string) string {
	var o strings.Builder
	r := []rune(s)
	for i := 0; i < len(r); {
		j := i
		for j < len(r) && r[j] == r[i] {
			j++
		}
		fmt.Fprintf(&o, "%d%c", j-i, r[i])
		i = j
	}
	return o.String()
}

// decodeBWT needs an end marker, since without one any text is a valid
// transform of something.
func decodeBWT(s string) []string {
	n := len(s)
	if n < 6 || n > 5000 {
		return nil
	}
	mark := byte(0)
	for _, m := range []byte("$|\x03") {
		if strings.Count(s, string(m)) == 1 {
			mark = m
		}
	}
	if mark == 0 {
		return nil
	}
	rank := func(c byte) int { // the marker sorts first
		if c == mark {
			return 0
		}
		return int(c) + 1
	}
	var count [258]int
	for i := range n {
		count[rank(s[i])+1]++
	}
	for i := 1; i < 258; i++ {
		count[i] += count[i-1]
	}
	next := make([]int, n)
	for i := range n {
		k := rank(s[i])
		next[i] = count[k]
		count[k]++
	}
	out := make([]byte, n)
	at := strings.IndexByte(s, mark)
	at = next[at]
	for i := n - 1; i >= 0; i-- {
		out[i] = s[at]
		at = next[at]
	}
	// out ends with the marker and starts the text.
	t := strings.Trim(string(append(out[1:], out[0])), string(mark))
	if len(t) != n-1 {
		return nil
	}
	return []string{t}
}

func encodeBWT(s string) string {
	t := s + "$"
	rot := make([]int, len(t))
	for i := range rot {
		rot[i] = i
	}
	less := func(i, j int) bool {
		for k := range len(t) {
			a, b := t[(i+k)%len(t)], t[(j+k)%len(t)]
			if a != b {
				return a == '$' || b != '$' && a < b
			}
		}
		return false
	}
	for i := 1; i < len(rot); i++ {
		for j := i; j > 0 && less(rot[j], rot[j-1]); j-- {
			rot[j], rot[j-1] = rot[j-1], rot[j]
		}
	}
	var o strings.Builder
	for _, r := range rot {
		o.WriteByte(t[(r+len(t)-1)%len(t)])
	}
	return o.String()
}

// LZW as a list of numbers, the form textbooks use.
func rawLZW(s string) [][]byte {
	f := numbers(s)
	if len(f) < 4 {
		return nil
	}
	dict := map[int][]byte{}
	for i := range 256 {
		dict[i] = []byte{byte(i)}
	}
	var out, prev []byte
	used := false
	for i, x := range f {
		v, err := strconv.Atoi(x)
		if err != nil || v < 0 {
			return nil
		}
		used = used || v > 255
		w, ok := dict[v]
		if !ok {
			if v != len(dict) || i == 0 {
				return nil
			}
			w = append(append([]byte(nil), prev...), prev[0])
		}
		if len(out) > 1<<16 {
			return nil
		}
		out = append(out, w...)
		if i > 0 {
			dict[len(dict)] = append(append([]byte(nil), prev...), w[0])
		}
		prev = w
	}
	if !used {
		return nil // then it's just character codes
	}
	return [][]byte{out}
}

func encodeLZW(b []byte) string {
	dict := map[string]int{}
	for i := range 256 {
		dict[string([]byte{byte(i)})] = i
	}
	var out []string
	w := ""
	for _, c := range b {
		x := w + string([]byte{c})
		if _, ok := dict[x]; ok {
			w = x
			continue
		}
		out = append(out, fmt.Sprint(dict[w]))
		dict[x] = len(dict)
		w = string([]byte{c})
	}
	if w != "" {
		out = append(out, fmt.Sprint(dict[w]))
	}
	return strings.Join(out, " ")
}

func rawDeflate(s string) [][]byte {
	if len(s) < 6 || Readable([]byte(s)) {
		return nil
	}
	in := bytes.NewReader([]byte(s))
	out, err := io.ReadAll(io.LimitReader(flate.NewReader(in), 1<<22))
	if err != nil || in.Len() > 0 || len(out) < 4 {
		return nil
	}
	return [][]byte{out}
}

func encodeDeflate(b []byte) string {
	var o bytes.Buffer
	w, _ := flate.NewWriter(&o, 9)
	w.Write(b)
	w.Close()
	return o.String()
}

func rawBzip2(s string) [][]byte {
	if !strings.HasPrefix(s, "BZh") {
		return nil
	}
	out, err := io.ReadAll(io.LimitReader(bzip2.NewReader(strings.NewReader(s)), 1<<22))
	if err != nil {
		return nil
	}
	return [][]byte{out}
}

var dumpLine = regexp.MustCompile(`(?m)^\s*[0-9a-fA-F]{4,8}:?\s+((?:[0-9a-fA-F]{2,8}[ ]{1,2}){2,16}|(?:[0-9a-fA-F]{2}[ ]?)+)`)

func rawHexdump(s string) [][]byte {
	m := dumpLine.FindAllStringSubmatch(s+" ", -1)
	if len(m) == 0 {
		return nil
	}
	var h strings.Builder
	for _, l := range m {
		h.WriteString(l[1])
	}
	return rawHex(h.String())
}

func encodeHexdump(b []byte) string {
	var o strings.Builder
	for i := 0; i < len(b); i += 16 {
		row := b[i:min(i+16, len(b))]
		fmt.Fprintf(&o, "%08x: ", i)
		for _, c := range row {
			fmt.Fprintf(&o, "%02x ", c)
		}
		o.WriteString(" ")
		for _, c := range row {
			if c < 32 || c > 126 {
				c = '.'
			}
			o.WriteByte(c)
		}
		o.WriteByte('\n')
	}
	return strings.TrimRight(o.String(), "\n")
}

func bitReverse(b byte) byte { return bits.Reverse8(b) }
