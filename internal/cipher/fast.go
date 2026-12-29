package cipher

// ---- decoders for the common encodings, built for speed ----
//
// Each reads the tidy form that people and programs normally write, makes no
// allocations of its own, and gives up at the first byte that isn't text.
// Whatever they turn down still goes to the full decoders.

// QuickCode is one of them. Decode appends to dst.
type QuickCode struct {
	Name   string
	Decode func(dst []byte, s string) ([]byte, bool)
	// Plainly is set when a text in this form is hardly ever anything else.
	Plainly bool
	of      *Encoding
}

// Encoding is the full version, with its cost and proof.
func (q *QuickCode) Encoding() *Encoding { return q.of }

// Fits is false when the text can't be in this encoding.
func (q *QuickCode) Fits(s Shape) bool { return q.of.Fits(s) }

// QuickCodes run from the strictest alphabet to the loosest.
var QuickCodes = []QuickCode{
	{Name: "brainfuck", Decode: quickBrainfuck, Plainly: true}, {Name: "binary", Decode: quickBinary, Plainly: true}, {Name: "morse", Decode: quickMorse, Plainly: true}, {Name: "tapcode", Decode: quickTap, Plainly: true}, {Name: "hex", Decode: quickHex},
	{Name: "ascii", Decode: quickDecimal, Plainly: true}, {Name: "octal", Decode: quickOctal}, {Name: "a1z26", Decode: quickA1Z26, Plainly: true},
	{Name: "base32", Decode: quickBase32}, {Name: "base64", Decode: quickBase64}, {Name: "base45", Decode: quickBase45}, {Name: "base85", Decode: quickBase85},
}

func init() {
	for i := range QuickCodes {
		QuickCodes[i].of = EncodingNamed(QuickCodes[i].Name)
	}
}

const (
	none  = 0xFF
	blank = 0xFE // space that may be skipped
)

func valuesOf(set string, fold bool) *[256]uint8 {
	var t [256]uint8
	for i := range t {
		t[i] = none
	}
	for i := range len(set) {
		t[set[i]] = uint8(i)
		if c := set[i]; fold && c >= 'A' && c <= 'Z' {
			t[c|0x20] = uint8(i)
		}
	}
	return &t
}

func skipping(t *[256]uint8, set string) *[256]uint8 {
	for i := range len(set) {
		t[set[i]] = blank
	}
	return t
}

var (
	hexValue    = skipping(valuesOf("0123456789ABCDEF", true), " \t\r\n:")
	base32Value = skipping(valuesOf("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567", true), " \t\r\n")
	base64Value = func() *[256]uint8 {
		t := skipping(valuesOf(upper+lower+digits+"+/", false), " \t\r\n")
		t['-'], t['_'] = 62, 63
		return t
	}()
	base45Value = valuesOf(base45Set, false)
	gapValue    = skipping(valuesOf("", false), " ,-\r\n\t")
)

// isText is true for the bytes that plain text is made of.
var isText = func() (t [256]bool) {
	for i := range t {
		t[i] = i >= 32 && i < 127 || i == '\n' || i == '\r' || i == '\t'
	}
	return
}()

func quickHex(dst []byte, s string) ([]byte, bool) {
	hi := -1
	for i := range len(s) {
		v := hexValue[s[i]]
		switch {
		case v == blank:
		case v == none:
			return dst, false
		case hi < 0:
			hi = int(v)
		default:
			c := byte(hi<<4) | v
			if !isText[c] {
				return dst, false
			}
			dst, hi = append(dst, c), -1
		}
	}
	return dst, hi < 0
}

func quickBinary(dst []byte, s string) ([]byte, bool) {
	v, n := 0, 0
	for i := range len(s) {
		switch c := s[i]; c {
		case '0', '1':
			v, n = v<<1|int(c&1), n+1
			if n == 8 {
				if !isText[v] {
					return dst, false
				}
				dst = append(dst, byte(v))
				v, n = 0, 0
			}
		case ' ', '\n', '\r', '\t':
		default:
			return dst, false
		}
	}
	return dst, n == 0
}

// quickNumbers reads numbers with gaps between them.
func quickNumbers(dst []byte, s string, base, digits int, letter func(v int) byte) ([]byte, bool) {
	v, n := 0, 0
	for i := 0; i <= len(s); i++ {
		if i < len(s) && s[i] >= '0' && s[i] <= '9' {
			d := int(s[i] - '0')
			if n++; d >= base || n > digits {
				return dst, false
			}
			v = v*base + d
			continue
		}
		if i < len(s) && gapValue[s[i]] != blank {
			return dst, false
		}
		if n > 0 {
			c := letter(v)
			if c == 0 {
				return dst, false
			}
			dst = append(dst, c)
			v, n = 0, 0
		}
	}
	return dst, true
}

func textCode(v int) byte {
	if v > 255 || !isText[v] {
		return 0
	}
	return byte(v)
}

func quickDecimal(dst []byte, s string) ([]byte, bool) {
	return quickNumbers(dst, s, 10, 3, textCode)
}
func quickOctal(dst []byte, s string) ([]byte, bool) { return quickNumbers(dst, s, 8, 3, textCode) }

func quickA1Z26(dst []byte, s string) ([]byte, bool) {
	for i := range len(s) {
		if c := s[i]; c != '-' && c != ' ' && (c < '0' || c > '9') {
			return dst, false
		}
	}
	return quickNumbers(dst, s, 10, 2, func(v int) byte {
		if v < 1 || v > 26 {
			return 0
		}
		return byte(v) + 'A' - 1
	})
}

// morseByCode is indexed by the dots and dashes as bits after a leading 1.
var morseByCode = func() (t [128]byte) {
	for code, c := range morse {
		v := 1
		for i := range len(code) {
			v = v<<1 | int(1-(code[i]-'-')) // - is 45 and . is 46
		}
		if len(code) <= 6 {
			t[v] = c
		}
	}
	return
}()

func quickMorse(dst []byte, s string) ([]byte, bool) {
	v, spaces, gaps := 1, 0, 0
	for i := 0; i <= len(s); i++ {
		c := byte(' ')
		if i < len(s) {
			c = s[i]
		}
		switch c {
		case '.', '-':
			if spaces >= 3 && len(dst) > 0 && dst[len(dst)-1] != ' ' {
				dst = append(dst, ' ')
			}
			spaces = 0
			if v = v<<1 | int(1-(c-'-')); v > 127 {
				return dst, false
			}
		case ' ', '/', '\n':
			if v > 1 {
				l := morseByCode[v]
				if l == 0 {
					return dst, false
				}
				dst, v = append(dst, l), 1
				gaps++
			}
			if spaces++; c != ' ' {
				spaces = 3
				if i > 0 && i+1 < len(s) && s[i-1] != ' ' && s[i+1] != ' ' {
					return dst, false // slashes between letters: leave that to the full decoder
				}
			}
		default:
			return dst, false
		}
	}
	return dst, gaps > 1
}

func quickBits(dst []byte, s string, value *[256]uint8, width uint) ([]byte, bool) {
	v, n := uint(0), uint(0)
	end := len(s)
	for end > 0 && s[end-1] == '=' {
		end--
	}
	for i := range end {
		d := value[s[i]]
		if d >= blank {
			if d == blank {
				continue
			}
			return dst, false
		}
		v, n = v<<width|uint(d), n+width
		if n >= 8 {
			n -= 8
			c := byte(v >> n)
			if !isText[c] {
				return dst, false
			}
			dst = append(dst, c)
		}
	}
	return dst, n < width && v&(1<<n-1) == 0
}

func quickBase64(dst []byte, s string) ([]byte, bool) { return quickBits(dst, s, base64Value, 6) }
func quickBase32(dst []byte, s string) ([]byte, bool) { return quickBits(dst, s, base32Value, 5) }

func quickBase45(dst []byte, s string) ([]byte, bool) {
	for i := 0; i < len(s); i += 3 {
		if i+1 == len(s) {
			return dst, false
		}
		a, b := base45Value[s[i]], base45Value[s[i+1]]
		if a == none || b == none {
			return dst, false
		}
		v := int(a) + 45*int(b)
		if i+2 < len(s) {
			c := base45Value[s[i+2]]
			if v += 2025 * int(c); c == none || v > 0xFFFF || !isText[v>>8] {
				return dst, false
			}
			dst = append(dst, byte(v>>8))
			v &= 0xFF
		}
		if v > 255 || !isText[v] {
			return dst, false
		}
		dst = append(dst, byte(v))
	}
	return dst, true
}

func quickBase85(dst []byte, s string) ([]byte, bool) {
	if len(s) > 4 && s[0] == '<' && s[1] == '~' && s[len(s)-1] == '>' && s[len(s)-2] == '~' {
		s = s[2 : len(s)-2]
	}
	v, n := uint64(0), 0
	flush := func(bytes int) bool {
		if v > 0xFFFFFFFF {
			return false
		}
		for i := range bytes {
			c := byte(v >> (24 - 8*i))
			if !isText[c] {
				return false
			}
			dst = append(dst, c)
		}
		v, n = 0, 0
		return true
	}
	for i := range len(s) {
		c := s[i]
		if c == ' ' || c == '\n' || c == '\r' {
			continue
		}
		if c < '!' || c > 'u' {
			return dst, false
		}
		if v, n = v*85+uint64(c-'!'), n+1; n == 5 && !flush(4) {
			return dst, false
		}
	}
	if n == 1 {
		return dst, false
	}
	if n > 1 {
		k := n - 1
		for ; n < 5; n++ {
			v = v*85 + 84
		}
		return dst, flush(k)
	}
	return dst, true
}

func quickTap(dst []byte, s string) ([]byte, bool) {
	row, n := 0, 0
	tap := s[0] // any one symbol will do
	if tap <= ' ' || tap == '/' || tap > 126 || tap >= '0' && tap <= '9' {
		return dst, false
	}
	for i := 0; i <= len(s); i++ {
		if i < len(s) && s[i] == tap {
			if n++; n > 5 {
				return dst, false
			}
			continue
		}
		if i < len(s) && s[i] != ' ' && s[i] != '/' && s[i] != '\n' {
			return dst, false
		}
		if n > 0 {
			if row == 0 {
				row = n
			} else {
				dst, row = append(dst, tapGrid[(row-1)*5+n-1]+'A'), 0
			}
			n = 0
		}
		if i < len(s) && s[i] != ' ' {
			if row != 0 {
				return dst, false
			}
			if len(dst) > 0 && dst[len(dst)-1] != ' ' {
				dst = append(dst, ' ')
			}
		}
	}
	return dst, row == 0
}

func quickBrainfuck(dst []byte, s string) ([]byte, bool) {
	out := decodeBrainfuck(s)
	if len(out) == 0 {
		return dst, false
	}
	return append(dst, out[0]...), true
}
