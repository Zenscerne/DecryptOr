package cipher

import (
	"encoding/base32"
	"encoding/base64"
	"encoding/hex"
	"math/big"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Encoding is a keyless, reversible notation. Decode may offer several
// readings, and returns none when the text isn't in this notation.
type Encoding struct {
	Name   string
	Decode func(string) []string
	Encode func(string) string
	// Raw is set for encodings of bytes. It gives the bytes even when they
	// aren't readable, as with compressed data.
	Raw func(string) [][]byte
	// Cost is the log10 chance of meeting this encoding compared with the
	// commonest ones.
	Cost float64
	// Proof is how much each letter of output says that the encoding is right,
	// as a log10. 0 means the usual amount.
	Proof float64
	// Slow is set for encodings with a quick version, or that take too long or
	// prove too little to try before the full search.
	Slow bool

	need need
}

func (e Encoding) sure(proof float64) Encoding { e.Proof = proof; return e }

// ofBytes builds an Encoding from its byte decoder.
func ofBytes(name string, cost float64, raw func(string) [][]byte, enc func([]byte) string) Encoding {
	var encode func(string) string
	if enc != nil {
		encode = func(s string) string { return enc([]byte(s)) }
	}
	return Encoding{
		Name: name, Raw: raw, Cost: cost, Encode: encode,
		Decode: func(s string) []string {
			var out []string
			for _, b := range raw(s) {
				if Readable(b) {
					out = append(out, string(b))
				}
			}
			return uniq(out)
		},
	}
}

func ofText(name string, cost float64, dec func(string) []string, enc func(string) string) Encoding {
	return Encoding{Name: name, Decode: dec, Encode: enc, Cost: cost}
}

// Encodings lists them all. Order only matters for equal scores.
var Encodings = []Encoding{
	ofBytes("base64", 0, rawBase64, base64.StdEncoding.EncodeToString),
	ofBytes("hex", 0, rawHex, func(b []byte) string { return eachByte(string(b), 16, 2) }),
	ofBytes("binary", 0, rawBinary, func(b []byte) string { return eachByte(string(b), 2, 8) }),
	ofBytes("ascii", 0, func(s string) [][]byte { return rawNumbers(s, 10) }, func(b []byte) string { return eachByte(string(b), 10, 0) }),
	ofBytes("octal", -0.3, rawOctal, func(b []byte) string { return eachByte(string(b), 8, 3) }),
	ofBytes("base32", -0.2, rawBase32, base32.StdEncoding.EncodeToString),
	ofBytes("base85", -0.5, rawBase85, encodeBase85),
	ofBytes("base58", -0.5, rawBase58, func(b []byte) string { return encodeBig(b, base58Sets[0]) }),
	ofBytes("base45", -0.7, rawBase45, encodeBase45),
	ofBytes("base62", -0.8, rawBase62, func(b []byte) string { return encodeBig(b, base62Set) }),
	ofBytes("base91", -1, rawBase91, encodeBase91),
	ofBytes("uuencode", -0.5, rawUU, encodeUU),
	ofBytes("integer", -1, rawInteger, func(b []byte) string { return new(big.Int).SetBytes(b).String() }),
	ofBytes("gzip", 0, rawGzip, encodeGzip),
	ofBytes("zlib", 0, rawZlib, encodeZlib),
	ofBytes("utf16", 0, rawUTF16, encodeUTF16),

	ofText("url", 0, decodeURL, url.PathEscape),
	ofText("html", 0, decodeHTML, encodeHTML),
	ofText("unicode", 0, decodeUnicode, encodeUnicode),
	ofText("quoted-printable", -0.3, decodeQP, encodeQP),
	ofText("jwt", 0, decodeJWT, nil),

	ofText("morse", 0, decodeMorse, encodeMorse),
	ofText("a1z26", 0, letterNumbers(1), numberLetters(1)),
	ofText("a0z25", -0.4, letterNumbers(0), numberLetters(0)),
	ofText("a1z26-joined", -0.8, decodeRunTogether(1), joinLetters(1)),
	ofText("a0z25-joined", -1.2, decodeRunTogether(0), joinLetters(0)),
	ofText("polybius", -0.2, func(s string) []string { return decodePolybius(s, "") }, func(s string) string { return encodePolybius(s, "") }),
	ofText("tapcode", -0.4, func(s string) []string { return decodeTap(s, "") }, func(s string) string { return encodeTap(s, "") }),
	ofText("bacon", -0.1, decodeBacon, encodeBacon),
	ofText("trilateral", -0.6, decodeTrilateral, encodeTrilateral),
	ofText("baudot", -0.4, decodeBaudot, encodeBaudot),
	ofText("dna", -0.4, decodeDNA, encodeDNA),
	ofText("braille", 0, decodeBraille, encodeBraille),
	ofText("braille-numbers", -0.5, columnCells.decode, columnCells.encode),
	ofText("braille-numbers-rows", -0.6, rowCells.decode, rowCells.encode),
	ofText("quadoo", -0.7, lineCells.decode, lineCells.encode),
	ofText("nato", 0, decodeNATO, encodeNATO),
	ofText("multitap", -0.3, decodeMultitap, encodeMultitap),
	ofText("brainfuck", 0, decodeBrainfuck, encodeBrainfuck).sure(3),

	ofBytes("three-digit", -0.3, rawThreeDigits, func(b []byte) string { return strings.ReplaceAll(eachByte(string(b), 10, 3), " ", "") }),
	ofBytes("joined-decimal", -0.8, rawJoined, func(b []byte) string { return strings.ReplaceAll(eachByte(string(b), 10, 0), " ", "") }).sure(0.25),
	bytesOf("base32hex", -0.8)(base32Like(0)),
	bytesOf("crockford", -0.8)(base32Like(1)),
	bytesOf("z-base-32", -0.9)(base32Like(2)),
	ofBytes("base36", -1, func(s string) [][]byte { return [][]byte{decodeBig(strings.ToUpper(s), digits+upper)} }, func(b []byte) string { return encodeBig(b, digits+upper) }),
	ofBytes("base26", -1.6, func(s string) [][]byte { return [][]byte{decodeBig(strings.ToUpper(s), upper)} }, func(b []byte) string { return encodeBig(b, upper) }),
	ofBytes("base92", -1, rawBase92, encodeBase92),
	ofBytes("base100", 0, rawBase100, encodeBase100).sure(2),
	ofBytes("base2048", 0, rawBase2048, encodeBase2048).sure(1.5),
	ofBytes("base65536", 0, rawBase65536, encodeBase65536).sure(1.5),
	ofBytes("bubble-babble", 0, rawBubble, encodeBubble).sure(1),
	ofBytes("pgp-words", 0, rawPGP, encodePGP).sure(2),
	ofBytes("chuck-norris", 0, rawChuck, encodeChuck),
	ofBytes("manchester", -0.5, rawManchester, encodeManchester).sure(0.8),
	ofBytes("excess-3", -1, rawExcess3, encodeExcess3),
	bytesOf("ebcdic", -1)(remap(func(b byte) byte { return ebcdicTo[b] }, func(b byte) byte { return ebcdicFrom[b] })),
	bytesOf("bit-reverse", -1.2)(remap(bitReverse, bitReverse)),
	bytesOf("bit-flip", -1.2)(remap(invert, invert)),
	bytesOf("gray-code", -1.4)(remap(ungray, gray)),
	ofBytes("hexdump", 0, rawHexdump, encodeHexdump),
	ofBytes("lzw", -0.3, rawLZW, encodeLZW).sure(0.8),
	ofBytes("deflate", -0.5, rawDeflate, encodeDeflate).sure(0.6),
	ofBytes("bzip2", 0, rawBzip2, nil).sure(5),
	ofText("rle", -0.5, decodeRLE, encodeRLE),
	ofText("bwt", -0.8, decodeBWT, encodeBWT).sure(0.1),

	ofText("fancy-text", 0, decodeStyled, encodeStyled).sure(1.5),
	ofText("upside-down", 0, decodeFlipped, func(s string) string { return ReverseText(toFlipped.Replace(strings.ToLower(s))) }).sure(1),
	ofText("invisible", 0, decodeHidden, encodeHidden).sure(1.5),
	ofText("zalgo", 0, decodeZalgo, encodeZalgo).sure(1.5),
	ofText("rot8000", 0, decodeROT8000, rot8k).sure(1.5),
	ofText("galactic", 0, galactic.read, galactic.write).sure(1),
	ofText("wingdings", 0, wingdings.read, wingdings.write).sure(1),
	ofText("runes", 0, primus.read, primus.write).sure(1),
	ofText("greek", -0.3, greek.read, greek.write),
	ofText("cyrillic", -0.5, cyrillic.read, cyrillic.write),
	ofText("morse-symbols", -0.8, decodeMorseSymbols, func(s string) string { return strings.NewReplacer(".", "o", "-", "x").Replace(encodeMorse(s)) }).sure(0.2),
	ofText("navajo", 0, decodeNavajo, encodeNavajo).sure(3),
	ofText("kenny", 0, decodeKenny, encodeKenny).sure(1),
	ofText("roman", 0, decodeRoman, func(s string) string { return perLetter(s, func(c uint8) string { return toRoman(int(c) + 1) }) }).sure(0.8),
	ofText("number-words", 0, decodeNumberWords, func(s string) string {
		return strings.ReplaceAll(perLetter(s, func(c uint8) string { return inWords(int(c) + 1) }), " / ", " ")
	}).sure(2),
	ofText("primes", -0.3, decodePrimes, func(s string) string { return perLetter(s, func(c uint8) string { return strconv.Itoa(primes[c]) }) }).sure(0.5),
	ofText("elements", -0.4, decodeElements, func(s string) string { return perLetter(s, func(c uint8) string { return elements[c] }) }),
	ofText("dtmf", 0, decodeDTMF, encodeDTMF).sure(2),
	ofText("phone-keys", -0.5, decodePhone, encodePhone).sure(0.1),
	ofText("keyboard-grid", -0.8, decodeKeyRows, encodeKeyRows).sure(0.1),

	fuckLang(0, 0), fuckLang(1, 0), fuckLang(2, 0), fuckLang(3, -0.5), fuckLang(4, -0.5), fuckLang(5, -0.5), fuckLang(6, 0),
	ofText("deadfish", -0.3, decodeDeadfish, encodeDeadfish).sure(1),
	ofText("whitespace", 0, decodeWhitespace, encodeWhitespace).sure(1),
	ofText("malbolge", 0, decodeMalbolge, nil).sure(3),
}

func bytesOf(name string, cost float64) func(func(string) [][]byte, func([]byte) string) Encoding {
	return func(raw func(string) [][]byte, enc func([]byte) string) Encoding {
		return ofBytes(name, cost, raw, enc)
	}
}

// EncodingNamed finds an encoding, or returns nil.
func EncodingNamed(name string) *Encoding {
	for i := range Encodings {
		if Encodings[i].Name == name {
			return &Encodings[i]
		}
	}
	return nil
}

// Readable is true for valid text with no control characters.
func Readable(b []byte) bool {
	for i, c := range b {
		if c >= utf8.RuneSelf {
			return readableRunes(b[i:])
		}
		if !isText[c] {
			return false
		}
	}
	return len(b) > 0
}

func readableRunes(b []byte) bool {
	if !utf8.Valid(b) {
		return false
	}
	for _, r := range string(b) {
		if r != '\n' && r != '\r' && r != '\t' && !unicode.IsPrint(r) {
			return false
		}
	}
	return true
}

func eachByte(s string, base, width int) string {
	var out []string
	for i := 0; i < len(s); i++ {
		v := strconv.FormatInt(int64(s[i]), base)
		for len(v) < width {
			v = "0" + v
		}
		out = append(out, v)
	}
	return strings.Join(out, " ")
}

func squash(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.IsSpace(r) || r == ',' {
			return -1
		}
		return r
	}, s)
}

// ungroup is squash for text cut into groups of n: it also drops whatever single
// mark stands between them, as in 4d-45-45 or ACG|TTA.
func ungroup(s string, n int) string {
	s = squash(s)
	if len(s) < 2*n+1 || (len(s)+1)%(n+1) != 0 || isWordByte(s[n]) {
		return s
	}
	mark := s[n]
	b := make([]byte, 0, len(s))
	for i := range len(s) {
		if i%(n+1) == n {
			if s[i] != mark {
				return s
			}
		} else if s[i] == mark {
			return s
		} else {
			b = append(b, s[i])
		}
	}
	return string(b)
}

func isWordByte(c byte) bool {
	return c >= '0' && c <= '9' || c|0x20 >= 'a' && c|0x20 <= 'z' || c > 126
}

func only(s, set string) bool { return s != "" && strings.Trim(s, set) == "" }

func uniq(in []string) []string {
	out := in[:0]
	for _, s := range in {
		if s != "" && !slices.Contains(out, s) {
			out = append(out, s)
		}
	}
	return out
}

// twoSymbols rewrites text made of exactly two different characters as 0s and
// 1s, in alphabetical order. Anything else comes back unchanged.
func twoSymbols(s string) string {
	if s == "" {
		return s
	}
	a, b := s[0], s[0]
	for i := range len(s) {
		if c := s[i]; c != a && c != b {
			if a != b || c > 126 {
				return s
			}
			b = c
		}
	}
	if a > b {
		a, b = b, a
	}
	if a == b {
		return s
	}
	return strings.Map(func(r rune) rune {
		if byte(r) == a {
			return '0'
		}
		return '1'
	}, s)
}

func rawBinary(s string) [][]byte {
	s = twoSymbols(ungroup(ungroup(s, 8), 7))
	if !only(s, "01") || len(s) < 8 {
		return nil
	}
	var out [][]byte
	for _, w := range []int{8, 7} {
		if len(s)%w != 0 {
			continue
		}
		var a, b []byte // as written, and with 0 and 1 swapped
		for i := 0; i < len(s); i += w {
			v, _ := strconv.ParseUint(s[i:i+w], 2, 8)
			a, b = append(a, byte(v)), append(b, byte(1<<w-1-v))
		}
		if w == 7 && !Readable(a) {
			a = nil // only the 8-bit reading makes sense as raw data
		}
		if !Readable(b) {
			b = nil
		}
		out = append(out, a, b)
	}
	if len(s)%5 == 0 { // 5-bit letters, counting from 0 or from 1
		for base := range 2 {
			var a []byte
			for i := 0; i < len(s); i += 5 {
				v, _ := strconv.ParseUint(s[i:i+5], 2, 8)
				if int(v) < base || int(v) >= 26+base {
					a = nil
					break
				}
				a = append(a, byte(int(v)-base+'A'))
			}
			out = append(out, a)
		}
	}
	return out
}

func rawHex(s string) [][]byte {
	s = ungroup(strings.NewReplacer("0x", "", "0X", "", "\\x", "", ":", "").Replace(s), 2)
	if len(s) < 4 {
		return nil
	}
	b, err := hex.DecodeString(s)
	if err != nil {
		return nil
	}
	return [][]byte{b}
}

func numbers(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool {
		return unicode.IsSpace(r) || strings.ContainsRune(",.-;:|/_", r)
	})
}

func rawNumbers(s string, base int) [][]byte {
	f := numbers(s)
	if len(f) < 2 {
		return nil
	}
	var b []byte
	for _, x := range f {
		v, err := strconv.ParseUint(x, base, 8)
		if err != nil {
			return nil
		}
		b = append(b, byte(v))
	}
	return [][]byte{b}
}

func rawBase64(s string) [][]byte {
	s = strings.NewReplacer("-", "+", "_", "/").Replace(squash(s))
	s = strings.TrimRight(s, "=")
	if len(s) < 6 || len(s)%4 == 1 {
		return nil
	}
	b, err := base64.RawStdEncoding.DecodeString(s)
	if err != nil {
		return nil
	}
	return [][]byte{b}
}

func rawBase32(s string) [][]byte {
	s = strings.TrimRight(strings.ToUpper(squash(s)), "=")
	if len(s) < 8 {
		return nil
	}
	b, err := base32.StdEncoding.WithPadding(base32.NoPadding).DecodeString(s)
	if err != nil {
		return nil
	}
	return [][]byte{b}
}

func decodeURL(s string) []string {
	if strings.Count(s, "%") < 1 {
		return nil
	}
	d, err := url.PathUnescape(s)
	if err != nil || d == s || !Readable([]byte(d)) {
		return nil
	}
	return []string{d}
}

var morse = map[string]byte{
	".-": 'A', "-...": 'B', "-.-.": 'C', "-..": 'D', ".": 'E', "..-.": 'F', "--.": 'G', "....": 'H',
	"..": 'I', ".---": 'J', "-.-": 'K', ".-..": 'L', "--": 'M', "-.": 'N', "---": 'O', ".--.": 'P',
	"--.-": 'Q', ".-.": 'R', "...": 'S', "-": 'T', "..-": 'U', "...-": 'V', ".--": 'W', "-..-": 'X',
	"-.--": 'Y', "--..": 'Z', "-----": '0', ".----": '1', "..---": '2', "...--": '3', "....-": '4',
	".....": '5', "-....": '6', "--...": '7', "---..": '8', "----.": '9', ".-.-.-": '.', "--..--": ',',
	"..--..": '?', "-.-.--": '!', "-..-.": '/', ".--.-.": '@', "---...": ':', ".----.": '\'', "-....-": '-',
}

func decodeMorse(s string) []string {
	s = strings.NewReplacer("•", ".", "·", ".", "∙", ".", "*", ".", "–", "-", "—", "-", "−", "-", "_", "-",
		"|", "/", "\r", "", "\n", " / ").Replace(strings.TrimSpace(s))
	if !only(s, ".-/ ") || len(s) < 3 || !strings.ContainsAny(s, " /") {
		return nil
	}
	if !strings.Contains(s, " ") { // slashes between letters, doubled between words
		s = strings.ReplaceAll(strings.ReplaceAll(s, "//", " \x00 "), "/", " ")
	}
	s = strings.NewReplacer("/", " \x00 ", "   ", " \x00 ").Replace(s)
	read := func(flip bool) string {
		var b []byte
		for _, f := range strings.Fields(s) {
			if f == "\x00" {
				if len(b) > 0 && b[len(b)-1] != ' ' {
					b = append(b, ' ')
				}
				continue
			}
			if flip {
				f = strings.NewReplacer(".", "-", "-", ".").Replace(f)
			}
			c, ok := morse[f]
			if !ok {
				return ""
			}
			b = append(b, c)
		}
		return strings.TrimSpace(string(b))
	}
	return uniq([]string{read(false), read(true)})
}

func encodeMorse(s string) string {
	codes := map[byte]string{}
	for k, v := range morse {
		codes[v] = k
	}
	var words []string
	for _, w := range strings.Fields(strings.ToUpper(s)) {
		var l []string
		for i := 0; i < len(w); i++ {
			if c, ok := codes[w[i]]; ok {
				l = append(l, c)
			}
		}
		words = append(words, strings.Join(l, " "))
	}
	return strings.Join(words, " / ")
}

// perWord decodes number groups, treating /, | and line breaks as word gaps.
func perWord(s string, f func(string) (string, bool)) string {
	var out []string
	for _, w := range strings.FieldsFunc(s, func(r rune) bool { return r == '/' || r == '|' || r == '\n' }) {
		if strings.TrimSpace(w) == "" {
			continue
		}
		d, ok := f(w)
		if !ok {
			return ""
		}
		out = append(out, d)
	}
	return strings.Join(out, " ")
}

// letterNumbers reads numbers as letters. from is the number of the letter A.
func letterNumbers(from int) func(string) []string {
	return func(s string) []string {
		if len(numbers(s)) < 2 {
			return nil
		}
		return uniq([]string{perWord(s, func(w string) (string, bool) {
			var b []byte
			for _, x := range numbers(w) {
				v, err := strconv.Atoi(x)
				if err == nil && v == 0 && from == 1 {
					b = append(b, ' ') // a common way to mark the gap between words
					continue
				}
				if err != nil || v < from || v >= 26+from || len(x) > 2 {
					return "", false
				}
				b = append(b, byte(v-from+'A'))
			}
			return string(b), true
		})})
	}
}

func numberLetters(from int) func(string) string {
	return func(s string) string {
		var words []string
		for _, w := range strings.Fields(s) {
			var n []string
			for _, l := range Letters(w) {
				n = append(n, strconv.Itoa(int(l)+from))
			}
			words = append(words, strings.Join(n, " "))
		}
		return strings.Join(words, " / ")
	}
}

func itoa(n int) string { return strconv.Itoa(n) }

// readPairs decodes pairs of digits 1-5 as row and column of a 5x5 grid.
func readPairs(s string, cell [25]uint8, swap bool) string {
	return perWord(s, func(w string) (string, bool) {
		d := squash(w)
		if !only(d, "12345") || len(d)%2 != 0 {
			return "", false
		}
		var b []byte
		for i := 0; i < len(d); i += 2 {
			r, c := d[i]-'1', d[i+1]-'1'
			if swap {
				r, c = c, r
			}
			b = append(b, cell[r*5+c]+'A')
		}
		return string(b), true
	})
}

// grids lists the squares a key can mean. 25 or more different letters are the
// square itself. A shorter key leaves one letter out: usually J, or K for taps.
func grids(key string, tap bool) []*Grid {
	k := Letters(key)
	var full []uint8
	for _, c := range k {
		if !slices.Contains(full, c) {
			full = append(full, c)
		}
	}
	without := func(out, as uint8) *Grid {
		g := &Grid{}
		n := 0
		for _, c := range slices.Concat(full, Letters(upper)) {
			if c == out {
				c = as
			}
			if n < 25 && !slices.Contains(g.Cell[:n], c) {
				g.Cell[n] = c
				n++
			}
		}
		g.Index()
		g.Pos[9] = g.Pos[8]
		g.Pos[out] = g.Pos[as]
		return g
	}
	noJ, noK := without(9, 8), without(10, 2)
	switch {
	case len(full) >= 25:
		g := &Grid{}
		copy(g.Cell[:], full)
		for c := range g.Pos {
			g.Pos[c] = 255
		}
		for i, c := range g.Cell {
			g.Pos[c] = uint8(i)
		}
		for c, as := range map[uint8]uint8{9: 8, 10: 2, 16: 10, 25: 18} { // whichever letter is missing
			if g.Pos[c] == 255 {
				g.Pos[c] = g.Pos[as]
			}
		}
		for c := range g.Pos {
			if g.Pos[c] == 255 {
				g.Pos[c] = 0
			}
		}
		return []*Grid{g}
	case tap && len(full) == 0:
		return []*Grid{noK}
	case tap:
		return []*Grid{noK, noJ}
	case len(full) == 0:
		return []*Grid{noJ}
	}
	return []*Grid{noJ, noK}
}

func decodePolybius(s, key string) []string {
	if len(squash(s)) < 4 {
		return nil
	}
	var out []string
	for _, g := range grids(key, false) {
		out = append(out, readPairs(s, g.Cell, false), readPairs(s, g.Cell, true))
	}
	return uniq(out)
}

func encodePolybius(s, key string) string {
	return gridPairs(s, grids(key, false)[0], func(row, col uint8) string { return string([]byte{'1' + row, '1' + col}) }, " ")
}

func gridPairs(s string, g *Grid, pair func(row, col uint8) string, gap string) string {
	var words []string
	for _, w := range strings.Fields(s) {
		var n []string
		for _, l := range Letters(w) {
			n = append(n, pair(g.Pos[l]/5, g.Pos[l]%5))
		}
		words = append(words, strings.Join(n, gap))
	}
	return strings.Join(words, " / ")
}

// tapGrid is the 5x5 grid without K, as knocked on prison walls.
var tapGrid = func() (c [25]uint8) {
	for i := range uint8(25) {
		c[i] = i
		if i >= 10 {
			c[i]++
		}
	}
	return
}()

// decodeTap reads "2,3 1,5" or groups of dots.
func decodeTap(s, key string) []string {
	if len(squash(s)) < 4 {
		return nil
	}
	var out []string
	for _, d := range tapCounts(s) {
		for _, g := range grids(key, true) {
			out = append(out, readPairs(d, g.Cell, false))
		}
	}
	return uniq(out)
}

// tapCounts turns taps into digits. Any symbol can stand for a tap, and with no
// spaces a second symbol is the pause: ** *, xx x and ##-# are all 2 1.
func tapCounts(s string) []string {
	if only(squash(strings.ReplaceAll(s, "/", "")), "12345") {
		return []string{s}
	}
	var marks []rune
	spaced := false
	for _, r := range s {
		if unicode.IsSpace(r) {
			spaced = true
		} else if !slices.Contains(marks, r) {
			if len(marks) == 2 {
				return nil
			}
			marks = append(marks, r)
		}
	}
	count := func(tap rune, pause, word func(rune) bool) string {
		var words []string
		for _, w := range strings.FieldsFunc(s, word) {
			var d []byte
			for _, f := range strings.FieldsFunc(w, pause) {
				n := utf8.RuneCountInString(f)
				if n > 5 || strings.Trim(f, string(tap)) != "" {
					return ""
				}
				d = append(d, byte('0'+n))
			}
			if len(d) > 0 {
				words = append(words, string(d))
			}
		}
		return strings.Join(words, " / ")
	}
	is := func(x rune) func(rune) bool { return func(r rune) bool { return r == x } }
	line := func(r rune) bool { return r == '\n' }
	switch {
	case len(marks) == 1 && spaced:
		return uniq([]string{count(marks[0], unicode.IsSpace, line)})
	case len(marks) == 2 && spaced: // the second only ends words
		var out []string
		for i, m := range marks {
			if strings.ContainsRune("/|,;", m) {
				out = append(out, count(marks[1-i], unicode.IsSpace, func(r rune) bool { return r == m || r == '\n' }))
			}
		}
		return uniq(out)
	case len(marks) == 2:
		return uniq([]string{count(marks[0], is(marks[1]), line), count(marks[1], is(marks[0]), line)})
	}
	return nil
}

func encodeTap(s, key string) string {
	return gridPairs(s, grids(key, true)[0], func(row, col uint8) string {
		return strings.Repeat(".", int(row)+1) + " " + strings.Repeat(".", int(col)+1)
	}, "  ")
}

// decodeBacon reads A/B or 0/1 text, or the pattern of capitals in ordinary text.
func decodeBacon(s string) []string {
	bare := ungroup(s, 5)
	d := strings.ToUpper(bare)
	if t := twoSymbols(bare); only(t, "01") {
		d = t
	}
	if !only(d, "AB") && !only(d, "01") {
		var b []byte
		up, low := 0, 0
		for i := 0; i < len(s); i++ {
			if c := s[i]; c >= 'A' && c <= 'Z' {
				b, up = append(b, 'B'), up+1
			} else if c >= 'a' && c <= 'z' {
				b, low = append(b, 'A'), low+1
			}
		}
		if up == 0 || low == 0 {
			return nil
		}
		d = string(b[:len(b)/5*5])
	}
	if len(d) < 10 || len(d)%5 != 0 {
		return nil
	}
	d = strings.NewReplacer("0", "A", "1", "B").Replace(d)
	read := func(one byte, old bool) string {
		var b []byte
		for i := 0; i < len(d); i += 5 {
			v := 0
			for j := range 5 {
				v *= 2
				if d[i+j] == one {
					v++
				}
			}
			if old { // 24 letters: I=J, U=V
				if v > 8 {
					v++
				}
				if v > 20 {
					v++
				}
			}
			if v > 25 {
				return ""
			}
			b = append(b, byte(v)+'A')
		}
		return string(b)
	}
	return uniq([]string{read('B', false), read('B', true), read('A', false), read('A', true)})
}

func encodeBacon(s string) string {
	var out []string
	for _, l := range Letters(s) {
		b := []byte("AAAAA")
		for j := range 5 {
			if l>>(4-j)&1 == 1 {
				b[j] = 'B'
			}
		}
		out = append(out, string(b))
	}
	return strings.Join(out, " ")
}

// ROT47 is Caesar over all printable ASCII, and is its own opposite.
func ROT47(s string) string {
	return strings.Map(func(r rune) rune {
		if r > 32 && r < 127 {
			return 33 + (r-33+47)%94
		}
		return r
	}, s)
}

func ReverseText(s string) string {
	r := []rune(s)
	for i, j := 0, len(r)-1; i < j; i, j = i+1, j-1 {
		r[i], r[j] = r[j], r[i]
	}
	return string(r)
}
