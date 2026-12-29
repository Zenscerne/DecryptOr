package cipher

import (
	"encoding/hex"
	"fmt"
	"strconv"
	"strings"
	"unicode"
)

// Params are the extras some ciphers need besides a key.
type Params struct {
	Alphabet *Alphabet // for the Vigenere family
	Period   int       // Bifid block length
	Reading  int       // which reading to use when an encoding has several, from 1
}

func pick(name string, readings []string, n int) (string, error) {
	if len(readings) == 0 {
		return "", fmt.Errorf("that isn't valid %s", name)
	}
	if n > len(readings) {
		return "", fmt.Errorf("%s has only %d readings of that", name, len(readings))
	}
	return readings[max(n, 1)-1], nil
}

// Group is a set of related operations, for listings.
type Group struct {
	Title string
	Names []string
}

var Groups = []Group{
	{"Simple ciphers", []string{"caesar", "rot47", "rot18", "ascii-shift", "atbash", "affine", "keyboard", "xor", "reverse", "reverse-words",
		"railfence", "scytale", "swapcase", "leet"}},
	{"Vigenere family", []string{"vigenere", "beaufort", "variant", "autokey", "gronsfeld", "porta",
		"porta-reverse"}},
	{"Substitution", []string{"substitution", "playfair", "bifid"}},
	{"Transposition", append([]string{"columnar"}, extraNames("transposition")...)},
	{"Squares and matrices", extraNames("polygraphic")},
	{"Moving alphabets and machines", extraNames("stream")},
	{"Morse and digit ciphers", extraNames("morse")},
	{"Encodings", encodingNames()},
}

func encodingNames() (n []string) {
	for _, e := range Encodings {
		n = append(n, e.Name)
	}
	return
}

func extraNames(kind string) (n []string) {
	for _, e := range Extras {
		if e.Kind == kind {
			n = append(n, e.Name)
		}
	}
	return
}

// keyHelp describes the key each cipher takes. Anything missing takes none.
var keyHelp = map[string]string{
	"caesar": "shift, e.g. 3", "ascii-shift": "shift, e.g. 5", "affine": "e.g. 5x+8", "keyboard": "right, left, or e.g. dvorak-qwerty",
	"xor": "a number such as 0x2A, or text", "railfence": "rails, e.g. 3, or 4 offset 2", "scytale": "letters per turn, e.g. 5",
	"vigenere": "word", "beaufort": "word", "variant": "word", "autokey": "word", "gronsfeld": "digits, e.g. 31415", "porta": "word", "porta-reverse": "word",
	"substitution": "keyword or 26 letters", "columnar": "word, or an order such as 3-1-2", "playfair": "keyword or 25 letters", "bifid": "keyword, e.g. MONARCHY period 7",
	"polybius": optional + "keyword or 25 letters", "tapcode": optional + "keyword or 25 letters",
}

const optional = "optional: "

// KeyHelp says what key a cipher takes, or "" for none.
func KeyHelp(name string) string {
	if e := extraNamed(name); e != nil {
		return e.Help
	}
	return keyHelp[name]
}

// Aliases are other names people use.
var Aliases = map[string]string{
	"rot": "caesar", "shift": "caesar", "rot13": "caesar", "rail": "railfence", "rails": "railfence", "zigzag": "railfence",
	"varb": "variant", "beau": "beaufort", "sub": "substitution", "cryptogram": "substitution", "transposition": "columnar",
	"b64": "base64", "b32": "base32", "b58": "base58", "b62": "base62", "b45": "base45", "b85": "base85", "b91": "base91", "ascii85": "base85",
	"tap": "tapcode", "braille-dots": "braille-numbers", "braille-columns": "braille-numbers", "braille-rows": "braille-numbers-rows", "decimal": "ascii", "charcode": "ascii", "hexadecimal": "hex", "bin": "binary", "oct": "octal", "gunzip": "gzip", "inflate": "zlib",
	"v": "vigenere", "b": "beaufort", "trithemian": "trithemius", "progressive": "trithemius", "monome-dinome": "checkerboard",
	"twosquare": "two-square", "foursquare": "four-square", "double-transposition": "double-columnar", "turning-grille": "grille", "chao": "chaocipher",
	"fracmorse": "fractionated-morse", "caesar-box": "scytale", "vernam": "vigenere", "running-key": "vigenere",
	"uu": "uuencode", "qp": "quoted-printable", "bf": "brainfuck", "baconian": "bacon", "phonetic": "nato", "t9": "multitap", "caesarbox": "scytale",
	"baudotcode": "baudot", "ita2": "baudot", "utf-16": "utf16", "reversewords": "reverse-words", "asciishift": "ascii-shift", "rotate": "caesar",
}

// Find resolves a name, an alias or an unambiguous beginning.
func Find(s string) (string, error) {
	s = strings.ToLower(strings.TrimSpace(s))
	if a, ok := Aliases[s]; ok {
		return a, nil
	}
	var hits []string
	for _, g := range Groups {
		for _, n := range g.Names {
			if n == s {
				return n, nil
			}
			if s != "" && strings.HasPrefix(n, s) {
				hits = append(hits, n)
			}
		}
	}
	switch len(hits) {
	case 1:
		return hits[0], nil
	case 0:
		return "", fmt.Errorf("unknown cipher %q (run \"decryptor list\" to see them all)", s)
	}
	return "", fmt.Errorf("%q could mean %s", s, strings.Join(hits, ", "))
}

// NeedsKey reports whether decoding and encoding want a key for this cipher.
func NeedsKey(name string) bool {
	h := KeyHelp(name)
	return h != "" && !strings.HasPrefix(h, optional)
}

// ModeOf finds the Vigenere-family mode with this name.
func ModeOf(name string) (Mode, bool) {
	for _, m := range EveryMode {
		if m.String() == name {
			return m, true
		}
	}
	return 0, false
}

func ints(s string) []int {
	var out []int
	for _, f := range strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsDigit(r) && r != '-' }) {
		if v, err := strconv.Atoi(f); err == nil {
			out = append(out, v)
		}
	}
	return out
}

// Convert encrypts or decrypts with any cipher in Groups.
func Convert(name, text, key string, p Params, enc bool) (string, error) {
	if p.Alphabet == nil {
		p.Alphabet = Standard
	}
	if m, ok := ModeOf(name); ok {
		if enc {
			return Encrypt(text, key, m, p.Alphabet)
		}
		return Decrypt(text, key, m, p.Alphabet)
	}
	if name == "polybius" || name == "tapcode" {
		decode, encode := decodePolybius, encodePolybius
		if name == "tapcode" {
			decode, encode = decodeTap, encodeTap
		}
		if enc {
			return encode(text, key), nil
		}
		return pick(name, decode(text, key), p.Reading)
	}
	if e := EncodingNamed(name); e != nil {
		if enc {
			if e.Encode == nil {
				return "", fmt.Errorf("%s can only be decoded", name)
			}
			return e.Encode(text), nil
		}
		d := e.Decode(text)
		if len(d) == 0 && e.Raw != nil { // not text, but maybe the next step can use it
			for _, b := range e.Raw(text) {
				if len(b) > 0 {
					d = append(d, string(b))
				}
			}
		}
		return pick(name, d, p.Reading)
	}

	if e := extraNamed(name); e != nil {
		return e.Run(text, key, p, enc)
	}

	mono := func(m Map) (string, error) {
		if enc {
			m = m.Inverse()
		}
		return Overlay(text, m.Apply(Letters(text))), nil
	}
	l := Letters(text)
	move := func(o Order) (string, error) {
		if enc {
			return Text(o.Do(l)), nil
		}
		return Text(o.Undo(l)), nil
	}
	k := Letters(key)
	needWord := func() error {
		if len(k) == 0 {
			return fmt.Errorf("%s needs a keyword", name)
		}
		return nil
	}

	switch name {
	case "rot47":
		return ROT47(text), nil
	case "reverse":
		return ReverseText(text), nil
	case "reverse-words":
		return ReverseWords(text), nil
	case "swapcase":
		return SwapCase(text), nil
	case "rot18":
		return ROT18(text), nil
	case "leet":
		if enc {
			return toLeet.Replace(text), nil
		}
		return UnLeet(text), nil
	case "keyboard":
		return Keyboard(text, key, enc)
	case "ascii-shift":
		n := ints(key)
		if len(n) != 1 {
			return "", fmt.Errorf("an ascii-shift key is one number")
		}
		if enc {
			n[0] = -n[0]
		}
		return AsciiShift(text, n[0]), nil
	case "xor":
		k := []byte(key)
		if v, err := strconv.ParseUint(key, 0, 8); err == nil {
			k = []byte{byte(v)}
		} else if len(key) > 4 && strings.HasPrefix(key, "0x") {
			if b, err := hex.DecodeString(key[2:]); err == nil {
				k = b
			}
		}
		if len(k) == 0 {
			return "", fmt.Errorf("an XOR key is a number such as 0x2A, or some text")
		}
		return XOR(text, k), nil
	case "scytale":
		n := ints(key)
		if len(n) != 1 || n[0] < 2 {
			return "", fmt.Errorf("a scytale key is a number, 2 or more")
		}
		return Scytale(text, n[0], enc), nil
	case "atbash":
		return mono(AtbashMap())
	case "caesar":
		if n := ints(key); len(n) == 1 {
			return mono(CaesarMap(n[0]))
		}
		if len(k) == 1 {
			return mono(CaesarMap(int(k[0])))
		}
		return "", fmt.Errorf("a Caesar key is a shift such as 3, or one letter")
	case "affine":
		n := ints(key)
		if len(n) != 2 {
			return "", fmt.Errorf("an affine key is two numbers, such as 5x+8")
		}
		if err := checkAffine(n[0]); err != nil {
			return "", err
		}
		return mono(AffineMap(n[0]%26, n[1]%26))
	case "substitution":
		if err := needWord(); err != nil {
			return "", err
		}
		a, err := NewAlphabet(Text(k))
		if err != nil {
			return "", err
		}
		return mono(AlphabetMap(a))
	case "railfence":
		n := ints(key)
		if len(n) == 0 || len(n) > 2 || n[0] < 2 {
			return "", fmt.Errorf("a rail fence key is the number of rails, 2 or more")
		}
		off := 0
		if len(n) == 2 {
			off = max(0, n[1])
		}
		return RailText(text, n[0], off, enc), nil
	case "columnar":
		cols := KeyColumns(k)
		if len(k) == 0 { // a reading order such as 3-1-2
			n := ints(strings.ReplaceAll(key, "-", " "))
			cols = make([]int, len(n))
			seen := make([]bool, len(n))
			for i, v := range n {
				if v < 1 || v > len(n) || seen[v-1] {
					return "", fmt.Errorf("a columnar key is a word, or an order such as 3-1-2")
				}
				seen[v-1] = true
				cols[i] = v - 1
			}
		}
		if len(cols) < 2 {
			return "", fmt.Errorf("a columnar key needs at least 2 columns")
		}
		return move(ColumnOrder(len(l), cols))
	case "playfair":
		if err := needWord(); err != nil {
			return "", err
		}
		g := NewGrid(k)
		if enc {
			return Text(g.DoPlayfair(l)), nil
		}
		if len(l)%2 != 0 {
			return "", fmt.Errorf("Playfair text has an even number of letters; this has %d", len(l))
		}
		out := make([]uint8, len(l))
		g.UnPlayfair(l, out)
		return Text(out), nil
	case "bifid":
		if err := needWord(); err != nil {
			return "", err
		}
		g := NewGrid(k)
		if enc {
			return Text(g.DoBifid(l, p.Period)), nil
		}
		out := make([]uint8, len(l))
		g.UnBifid(l, out, p.Period)
		return Text(out), nil
	}
	return "", fmt.Errorf("unknown cipher %q", name)
}
