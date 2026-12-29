package cipher

import (
	"unicode/utf8"
)

// Shape is what a text is made of. Comparing it with what each encoding is
// allowed to contain rules nearly all of them out without running them.
type Shape struct {
	set   [2]uint64 // ASCII characters present
	wide  bool      // has characters past ASCII
	kinds int       // how many different ASCII characters
}

func ShapeOf(s string) Shape {
	var sh Shape
	for i := range len(s) {
		c := s[i]
		if c >= utf8.RuneSelf {
			sh.wide = true
			continue
		}
		sh.set[c>>6] |= 1 << (c & 63)
	}
	for _, w := range sh.set {
		for ; w != 0; w &= w - 1 {
			sh.kinds++
		}
	}
	return sh
}

type need struct {
	only  *[2]uint64 // nothing outside these; nil for anything
	any   *[2]uint64 // at least one of these
	wide  bool       // must have characters past ASCII
	ascii bool       // must not
	kinds int        // at most this many different ASCII characters, 0 for any
}

func setOf(s string) *[2]uint64 {
	var m [2]uint64
	for i := range len(s) {
		m[s[i]>>6] |= 1 << (s[i] & 63)
	}
	return &m
}

const gaps = " \t\r\n"
const marks = gaps + ",.;:-_/|"

// needs is keyed by encoding name. An encoding that isn't here is always tried.
var needs = func() map[string]need {
	alnum := digits + upper + lower
	hexish := need{only: setOf("0123456789abcdefABCDEFxX\\" + marks), ascii: true}
	two := need{only: setOf("0123456789abcdefABCDEFxX\\" + marks), ascii: true}
	nums := need{only: setOf(digits + marks), any: setOf(digits), ascii: true}
	dots := need{only: setOf("0123456" + marks), any: setOf(gaps + ",.;:-_/|"), ascii: true}
	wide := need{wide: true}
	bf := need{only: setOf("+-<>[].," + gaps), any: setOf("."), ascii: true}
	return map[string]need{
		"base64": {only: setOf(alnum + "+/=-_" + gaps), ascii: true}, "hex": hexish, "ascii": nums, "octal": nums, "binary": {kinds: 6},
		"base32": {only: setOf(alnum + "=" + gaps), ascii: true}, "base58": {only: setOf(alnum + gaps), ascii: true}, "base62": {only: setOf(alnum + gaps), ascii: true},
		"base45": {only: setOf(digits + upper + " $%*+-./:\r\n"), ascii: true}, "base85": {ascii: true}, "base91": {ascii: true}, "uuencode": {ascii: true},
		"integer": {only: setOf(digits + gaps), ascii: true}, "gzip": {any: setOf("\x1f")}, "utf16": {any: setOf("\x00")},
		"url": {any: setOf("%")}, "html": {any: setOf("&")}, "unicode": {any: setOf("\\+%")}, "quoted-printable": {any: setOf("=")}, "jwt": {any: setOf(".")},
		"morse": {only: setOf(".-_/|" + gaps + ",")}, "a1z26": nums, "a0z25": nums, "a1z26-joined": nums, "a0z25-joined": nums, "polybius": nums, "tapcode": {kinds: 8}, "bacon": {},
		"trilateral": {kinds: 7, ascii: true}, "baudot": {only: setOf("01" + marks), ascii: true}, "dna": {only: setOf("ACGTUacgtu" + marks), ascii: true},
		"braille": wide, "braille-numbers": dots, "braille-numbers-rows": dots, "quadoo": dots, "nato": {any: setOf("aeiouAEIOU"), ascii: true}, "multitap": nums, "brainfuck": bf,

		"three-digit": nums, "joined-decimal": nums, "base32hex": {only: setOf(alnum + "=" + gaps), any: setOf(digits), ascii: true},
		"crockford": {only: setOf(alnum + "=" + gaps), any: setOf(digits), ascii: true}, "z-base-32": {only: setOf(alnum + "=" + gaps), any: setOf(digits), ascii: true},
		"base36": {only: setOf(alnum + gaps), any: setOf(digits), ascii: true}, "base26": {only: setOf(upper + lower), ascii: true}, "base92": {ascii: true, any: setOf("!#$%&'()*+,-./:;<=>?@[\\]^_{|}")},
		"base100": wide, "base2048": wide, "base65536": wide, "rot8000": wide, "galactic": wide, "wingdings": wide, "runes": wide, "greek": wide, "cyrillic": wide,
		"fancy-text": wide, "upside-down": wide, "invisible": wide, "zalgo": wide,
		"bubble-babble": {only: setOf(lower + upper + "-" + gaps), any: setOf("xX"), ascii: true}, "pgp-words": {only: setOf(lower + upper + "-" + gaps), any: setOf(gaps), ascii: true},
		"chuck-norris": {only: setOf("0" + gaps), ascii: true}, "manchester": {only: setOf("01" + marks), ascii: true}, "excess-3": two, "ebcdic": two, "bit-reverse": two, "bit-flip": two,
		"gray-code": two, "hexdump": {any: setOf("0123456789"), ascii: true}, "lzw": nums, "bzip2": {any: setOf("Z")}, "rle": {any: setOf(digits)}, "bwt": {any: setOf("$|\x03"), ascii: true},
		"morse-symbols": {kinds: 5}, "navajo": {any: setOf("-"), only: setOf(lower + upper + digits + "-/,.;" + gaps), ascii: true}, "kenny": {only: setOf("mpfMPF .,!?'\"\n-"), ascii: true},
		"roman": {only: setOf("IVXLCDMivxlcdm" + marks), any: setOf(marks), ascii: true}, "number-words": {only: setOf(lower + upper + marks), any: setOf(marks), ascii: true}, "primes": nums,
		"elements": {only: setOf(lower + upper + digits + marks), any: setOf(marks), ascii: true}, "dtmf": {any: setOf(digits), ascii: true}, "phone-keys": nums, "keyboard-grid": nums,
		"ook": {any: setOf("oO"), ascii: true, kinds: 12}, "blub": {any: setOf("bB"), ascii: true, kinds: 12}, "alphuck": {only: setOf("aceijops" + gaps), ascii: true},
		"reversefuck": {only: bf.only, any: setOf(","), ascii: true}, "binaryfuck": {only: setOf("01" + gaps), ascii: true}, "spoon": {only: setOf("01" + gaps), ascii: true}, "pikalang": {only: setOf("pikachuPIKACHU" + gaps), ascii: true},
		"deadfish": {only: setOf("idsoIDSO" + gaps), any: setOf("oO"), ascii: true}, "whitespace": {only: setOf(gaps), ascii: true}, "malbolge": {ascii: true, any: setOf("`@&^~")},
	}
}()

func init() {
	for i := range Encodings {
		Encodings[i].need = needs[Encodings[i].Name]
		switch Encodings[i].Name {
		case "base64", "hex", "ascii", "octal", "base32", "base45", "base85", "morse", "a1z26", "tapcode", "brainfuck", // these have quick versions
			"a1z26-joined", "a0z25-joined", "malbolge", "elements", "bwt", "base26", "leet", "morse-symbols", "utf16", "gzip", "zlib", "deflate", "bzip2":
			Encodings[i].Slow = true
		}
	}
}

// Fits is false when the text can't be in this encoding.
func (e *Encoding) Fits(s Shape) bool {
	n := &e.need
	if n.wide && !s.wide || n.ascii && s.wide || n.kinds > 0 && s.kinds > n.kinds {
		return false
	}
	if n.only != nil && (s.set[0]&^n.only[0] != 0 || s.set[1]&^n.only[1] != 0) {
		return false
	}
	return n.any == nil || s.set[0]&n.any[0] != 0 || s.set[1]&n.any[1] != 0
}

// ShapeOfDigits lists which digits occur.
func ShapeOfDigits(d []uint8) (kinds []uint8) {
	var seen [10]bool
	for _, x := range d {
		if !seen[x] {
			seen[x] = true
			kinds = append(kinds, x)
		}
	}
	return
}

// Kinds is how many different ASCII characters there are.
func (s Shape) Kinds() int { return s.kinds }
