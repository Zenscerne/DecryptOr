package cipher

import (
	"fmt"
	"strings"
)

// Extra is a cipher outside the Vigenere family that takes text and a key.
type Extra struct {
	Name string
	Kind string // substitution, transposition, polygraphic, stream or morse
	Help string // what the key looks like
	Run  func(text, key string, p Params, enc bool) (string, error)
}

// ordered wraps a cipher that only moves letters.
func ordered(f func(n int, key string) (Order, error)) func(string, string, Params, bool) (string, error) {
	return func(text, key string, _ Params, enc bool) (string, error) {
		l := Letters(text)
		o, err := f(len(l), key)
		if err != nil {
			return "", err
		}
		if enc {
			return Text(o.Do(l)), nil
		}
		return Text(o.Undo(l)), nil
	}
}

func paired(kind PairKind, name string) func(string, string, Params, bool) (string, error) {
	return func(text, key string, _ Params, enc bool) (string, error) {
		k := strings.Fields(key)
		if len(k) != 2 {
			return "", fmt.Errorf("%s takes two keywords, e.g. EXAMPLE KEYWORD", name)
		}
		a, b, l := NewGrid(Letters(k[0])), NewGrid(Letters(k[1])), Letters(text)
		if enc {
			return Text(doPair(kind, l, a, b)), nil
		}
		if len(l)%2 != 0 {
			return "", fmt.Errorf("%s text has an even number of letters; this has %d", name, len(l))
		}
		out := make([]uint8, len(l))
		UnPair(kind, l, out, a, b)
		return Text(out), nil
	}
}

var Extras = []Extra{
	{"myszkowski", "transposition", "word with repeated letters, e.g. TOMATO", ordered(func(n int, key string) (Order, error) {
		k := Letters(key)
		if len(k) < 2 {
			return nil, fmt.Errorf("myszkowski needs a keyword")
		}
		return MyszkowskiOrder(n, k), nil
	})},
	{"amsco", "transposition", "word or order, e.g. 4-1-3-2-5; add 2 to start with a pair", ordered(func(n int, key string) (Order, error) {
		f, first := strings.Fields(key), 1
		if len(f) == 2 && f[1] == "2" {
			first, key = 2, f[0]
		}
		c, err := wordOrder(key)
		if err != nil || len(c) < 2 {
			return nil, fmt.Errorf("an amsco key is a word, or an order such as 4-1-3-2-5")
		}
		if len(Letters(key)) == 0 {
			c = inverse(c) // digits number the columns
		}
		return AmscoOrder(n, c, first), nil
	})},
	{"redefence", "transposition", "order of the rails, e.g. 2-3-1", ordered(func(n int, key string) (Order, error) {
		c, err := wordOrder(key)
		if err != nil || len(c) < 2 {
			return nil, fmt.Errorf("a redefence key is the order the rails are read in, e.g. 2-3-1")
		}
		return RedefenceOrder(n, c), nil
	})},
	{"route", "transposition", "columns and path, e.g. 6 spiral", ordered(func(n int, key string) (Order, error) { return parseRoute(key, n) })},
	{"skip", "transposition", "step, e.g. 7", ordered(func(n int, key string) (Order, error) {
		k := ints(key)
		if len(k) == 0 || n == 0 || gcd(k[0], n) != 1 {
			return nil, fmt.Errorf("the step must share no factor with the length, %d", n)
		}
		start := 0
		if len(k) > 1 {
			start = k[1]
		}
		return SkipOrder(n, k[0], start), nil
	})},
	{"double-columnar", "transposition", "two words", func(text, key string, _ Params, enc bool) (string, error) {
		k := strings.Fields(key)
		if len(k) == 1 {
			k = append(k, k[0])
		}
		if len(k) != 2 {
			return "", fmt.Errorf("double-columnar takes two keywords")
		}
		a, err := wordOrder(k[0])
		b, err2 := wordOrder(k[1])
		if err != nil || err2 != nil || len(a) < 2 || len(b) < 2 {
			return "", fmt.Errorf("double-columnar takes two keywords")
		}
		l := Letters(text)
		if enc {
			return Text(ColumnOrder(len(l), b).Do(ColumnOrder(len(l), a).Do(l))), nil
		}
		return Text(ColumnOrder(len(l), a).Undo(ColumnOrder(len(l), b).Undo(l))), nil
	}},
	{"grille", "transposition", "one digit from 0 to 3 per quarter cell, e.g. 0123", func(text, key string, _ Params, enc bool) (string, error) {
		return grilleText(Letters(text), key, enc)
	}},

	{"two-square", "polygraphic", "two words", paired(TwoSquare, "two-square")},
	{"two-square-h", "polygraphic", "two words", paired(TwoSquareH, "two-square-h")},
	{"four-square", "polygraphic", "two words", paired(FourSquare, "four-square")},
	{"trifid", "polygraphic", "keyword, e.g. FELIX period 5", func(text, key string, p Params, enc bool) (string, error) {
		l := Letters27(text)
		out := make([]uint8, len(l))
		NewCube(Letters27(key)).Trifid(l, out, p.Period, enc)
		return text27(out), nil
	}},
	{"hill", "polygraphic", "4 or 9 letters, e.g. HILL", func(text, key string, _ Params, enc bool) (string, error) { return hill(text, key, enc) }},
	{"adfgx", "polygraphic", "two words", func(text, key string, _ Params, enc bool) (string, error) {
		return adfg("adfgx", text, strings.Fields(key), enc)
	}},
	{"adfgvx", "polygraphic", "two words", func(text, key string, _ Params, enc bool) (string, error) {
		return adfg("adfgvx", text, strings.Fields(key), enc)
	}},
	{"nihilist", "polygraphic", "two words, e.g. ZEBRAS RUSSIAN", func(text, key string, _ Params, enc bool) (string, error) {
		return nihilist(text, strings.Fields(key), enc)
	}},
	{"phillips", "polygraphic", "keyword", func(text, key string, _ Params, enc bool) (string, error) {
		return Text(Phillips(Letters(text), Letters(key), enc)), nil
	}},

	{"symbols", "stream", "what each symbol stands for, e.g. ☺=A ☹=B", func(text, key string, _ Params, enc bool) (string, error) { return symbolText(text, key, enc) }},
	{"trithemius", "stream", "", func(text, key string, _ Params, enc bool) (string, error) {
		k := append(ints(key), 0, 1)
		if len(k) == 3 {
			k = []int{k[0], 1}
		}
		return Overlay(text, Trithemius(Letters(text), k[0], k[1], enc)), nil
	}},
	{"ragbaby", "stream", "keyword", func(text, key string, _ Params, enc bool) (string, error) {
		return Ragbaby(text, Letters(key), enc), nil
	}},
	{"chaocipher", "stream", "the two alphabets", func(text, key string, _ Params, enc bool) (string, error) {
		k := strings.Fields(key)
		if len(k) != 2 {
			return "", fmt.Errorf("chaocipher takes its left and right alphabets")
		}
		l, err := NewAlphabet(k[0])
		if err != nil {
			return "", err
		}
		r, err := NewAlphabet(k[1])
		if err != nil {
			return "", err
		}
		return Overlay(text, Chaocipher(Letters(text), l, r, enc)), nil
	}},
	{"enigma", "stream", "e.g. B I-II-III AAA", func(text, key string, _ Params, _ bool) (string, error) { return enigmaText(text, key) }},

	{"fractionated-morse", "morse", "keyword", func(text, key string, _ Params, enc bool) (string, error) {
		return fractionated(text, Letters(key), enc), nil
	}},
	{"morbit", "morse", "9-letter word", func(text, key string, _ Params, enc bool) (string, error) { return morbit(text, key, enc) }},
	{"pollux", "morse", "what 0 to 9 stand for, e.g. .-x.-x.-x.", func(text, key string, _ Params, enc bool) (string, error) { return pollux(text, key, enc) }},
	{"checkerboard", "morse", "word and two digits, e.g. ESTONIAR 26", func(text, key string, _ Params, enc bool) (string, error) { return checkerboard(text, key, enc) }},
}

func extraNamed(name string) *Extra {
	for i := range Extras {
		if Extras[i].Name == name {
			return &Extras[i]
		}
	}
	return nil
}

// SampleKeys has a working key for every cipher that needs a particular kind.
// Anything else takes a word.
var SampleKeys = map[string]string{"symbols": "∆=A ◊=B ○=C ●=D □=E ■=F ▲=G ▼=H ◆=I ★=J ☆=K ♠=L ♣=M ♥=N ♦=O ♪=P ♫=Q ☼=R ☽=S ☾=T ⚡=U ⚙=V ✓=W ✗=X ✚=Y ✦=Z",
	"caesar": "7", "affine": "7x+3", "railfence": "4", "gronsfeld": "2718", "scytale": "5", "xor": "0x2A", "ascii-shift": "9",
	"keyboard": "dvorak-qwerty", "redefence": "2-3-1-4", "route": "7 spiral-tv", "skip": "7", "double-columnar": "LANTERN ORCHARD", "grille": "012301230",
	"two-square": "EXAMPLE KEYWORD", "two-square-h": "EXAMPLE KEYWORD", "four-square": "EXAMPLE KEYWORD", "hill": "HILL", "adfgx": "SECRET PRIVACY",
	"adfgvx": "SECRET PRIVACY", "nihilist": "ZEBRAS RUSSIAN", "trithemius": "3", "chaocipher": "HXUCZVAMDSLKPEFJRIGTWOBNYQ PTLNBQDEOYSFAVZKGJRIHWXUMC",
	"enigma": "B I-II-III AAA", "morbit": "WISECRACK", "pollux": ".-x.-x.-x.", "checkerboard": "ESTONIAR 26"}

// symbolText replaces symbols by the letters a key gives them.
func symbolText(text, key string, enc bool) (string, error) {
	var from, to []string
	wide := false
	for _, p := range strings.Fields(key) {
		i := strings.LastIndex(p, "=")
		if i < 1 || i == len(p)-1 {
			return "", fmt.Errorf("a symbols key says what each symbol stands for, e.g. ☺=A ☹=B")
		}
		from, to = append(from, p[:i]), append(to, p[i+1:])
		wide = wide || len([]rune(p[:i])) > 1
	}
	if enc {
		from, to = to, from
		text = strings.ToUpper(text)
	}
	if !enc && wide { // numbers and the like: one group at a time
		text = strings.TrimSpace(text)
		if !strings.ContainsAny(text, " ,-.\n/|") && len(text)%2 == 0 {
			var g []string
			for i := 0; i < len(text); i += 2 {
				g = append(g, text[i:i+2])
			}
			text = strings.Join(g, " ")
		}
		var o strings.Builder
		for _, w := range strings.FieldsFunc(text, func(r rune) bool { return r == '/' || r == '|' || r == '\n' }) {
			if o.Len() > 0 {
				o.WriteByte(' ')
			}
			for _, g := range strings.FieldsFunc(w, func(r rune) bool { return strings.ContainsRune(" \t,-.", r) }) {
				if i := indexOf(from, g); i >= 0 {
					g = to[i]
				}
				o.WriteString(g)
			}
		}
		return o.String(), nil
	}
	var o strings.Builder
	for _, r := range text {
		if i := indexOf(from, string(r)); i >= 0 {
			o.WriteString(to[i])
			if enc && wide {
				o.WriteByte(' ')
			}
		} else if r == ' ' && enc && wide {
			o.WriteString("/ ")
		} else if r != 0xFE0F && r != 0xFE0E {
			o.WriteRune(r)
		}
	}
	return strings.TrimSpace(o.String()), nil
}
