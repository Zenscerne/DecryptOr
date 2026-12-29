package cipher

import (
	"fmt"
	"math"
	"regexp"
	"strconv"
	"strings"
	"unicode"
)

// ---- symbols that stand for letters ----

// glyphs maps symbols, longest first, to text.
type glyphs struct {
	of   map[rune]string
	from map[byte]string
	long []string // symbols made of more than one character
}

func newGlyphs(letters string, symbols []string) glyphs {
	g := glyphs{of: map[rune]string{}, from: map[byte]string{}}
	for i, s := range symbols {
		if s == "" {
			continue
		}
		c := letters[i]
		if _, ok := g.from[c]; !ok {
			g.from[c] = s
		}
		if r := []rune(s); len(r) == 1 {
			g.of[r[0]] = string(c)
		} else {
			g.long = append(g.long, s+"\x00"+string(c))
		}
	}
	return g
}

// read replaces symbols by letters. At least most of the text must be symbols.
func (g glyphs) read(s string) []string {
	for _, l := range g.long {
		sym, c, _ := strings.Cut(l, "\x00")
		s = strings.ReplaceAll(s, sym, c+"\x01")
	}
	var o strings.Builder
	hits, other, strange := strings.Count(s, "\x01"), 0, 0
	for _, r := range strings.ReplaceAll(s, "\x01", "") {
		if x, ok := g.of[r]; ok {
			o.WriteString(x)
			hits++
			continue
		}
		if r == 0xFE0E || r == 0xFE0F || r == 0x200D {
			continue
		}
		if unicode.IsLetter(r) {
			other++
		} else if r > 127 {
			strange++
		}
		o.WriteRune(r)
	}
	if hits < 2 || strange*5 > hits || other > hits+len(g.long)*hits {
		return nil
	}
	return []string{o.String()}
}

func (g glyphs) write(s string) string {
	var o strings.Builder
	for i := range len(s) {
		c := s[i]
		x, ok := g.from[c]
		if !ok && c >= 'a' && c <= 'z' {
			x, ok = g.from[c-32]
		} else if !ok && c >= 'A' && c <= 'Z' {
			x, ok = g.from[c+32]
		}
		if ok {
			o.WriteString(x)
		} else {
			o.WriteByte(c)
		}
	}
	return o.String()
}

func each(s string) []string { return strings.Split(s, "") }

var (
	galactic  = newGlyphs(upper, []string{"ᔑ", "ʖ", "ᓵ", "↸", "ᒷ", "⎓", "⊣", "⍑", "╎", "⋮", "ꖌ", "ꖎ", "ᒲ", "リ", "𝙹", "!¡", "ᑑ", "∷", "ᓭ", "ℸ ̣", "⚍", "⍊", "∴", " ̇/", "||", "⨅"})
	wingdings = newGlyphs(upper+lower+digits, append(append(each("✌👌👍👎☜☞☝☟✋☺😐☹💣☠⚐🏱✈☼💧❄🕆✞🕈✠✡☪"),
		each("♋♌♍♎♏♐♑♒♓🙰🙵●❍■□◻❑❒⬧⧫◆❖⬥⌧⍓⌘")...), each("📁📂📄🗏🗐🗄⌛🖮🖰🖲")...))
	// The rune alphabet of Cicada 3301's Liber Primus.
	primus = func() glyphs {
		g := glyphs{of: map[rune]string{}, from: map[byte]string{}}
		names := []string{"F", "U", "TH", "O", "R", "C", "G", "W", "H", "N", "I", "J", "EO", "P", "X", "S", "T", "B", "E", "M", "L", "NG", "OE", "D", "A", "AE", "Y", "IA", "EA"}
		for i, r := range []rune("ᚠᚢᚦᚩᚱᚳᚷᚹᚻᚾᛁᛄᛇᛈᛉᛋᛏᛒᛖᛗᛚᛝᛟᛞᚪᚫᚣᛡᛠ") {
			g.of[r] = names[i]
			if len(names[i]) == 1 {
				g.from[names[i][0]] = string(r)
			}
		}
		for r, n := range map[rune]string{'ᚨ': "A", 'ᚲ': "K", 'ᚺ': "H", 'ᛃ': "J", 'ᛊ': "S", 'ᛜ': "NG", 'ᚫ': "AE", 'ᛕ': "K", 'ᛣ': "K", 'ᛂ': "J", 'ᚴ': "K", 'ᛦ': "R", 'ᛅ': "A", 'ᚼ': "H", 'ᚬ': "A", '᛫': " ", '᛬': " ", '•': " ", '᛭': " "} {
			g.of[r] = n
		}
		g.from['K'], g.from['V'], g.from['Q'], g.from['Z'] = "ᚳ", "ᚢ", "ᚳ", "ᛋ"
		return g
	}()
	greek    = newGlyphs("ABGDEZHQIKLMNXOPRSTUFCYWabgdezhqiklmnxoprstufcyws", each("ΑΒΓΔΕΖΗΘΙΚΛΜΝΞΟΠΡΣΤΥΦΧΨΩαβγδεζηθικλμνξοπρστυφχψως"))
	cyrillic = newGlyphs("ABVGDEZIKLMNOPRSTUFHabvgdezijklmnoprstufhC", each("АБВГДЕЗИКЛМНОПРСТУФХабвгдезийклмнопрстуфхЦ"))
)

// upside-down letters, read from the other end
var flipped = strings.NewReplacer("ɐ", "a", "ɔ", "c", "ǝ", "e", "ɟ", "f", "ƃ", "g", "ᵷ", "g", "ɓ", "g", "ɥ", "h", "ᴉ", "i", "ı", "i", "ɾ", "j", "ſ", "j", "ʞ", "k", "ꞁ", "l", "ʃ", "l", "ɯ", "m",
	"ɹ", "r", "ʇ", "t", "ʌ", "v", "ʍ", "w", "ʎ", "y", "∀", "A", "Ɔ", "C", "Ǝ", "E", "Ⅎ", "F", "⅁", "G", "ſ", "J", "⅂", "L", "˥", "L", "Ԁ", "P", "┴", "T", "∩", "U", "Λ", "V", "⅄", "Y", "Ɐ", "A",
	"n", "u", "u", "n", "p", "d", "d", "p", "b", "q", "q", "b", "M", "W", "W", "M", "6", "9", "9", "6", "˙", ".", "¿", "?", "¡", "!", "‾", "_", "Ɛ", "3", "ㄣ", "4", "↊", "2", "ᔭ", "4", "ㄥ", "7", "Ƨ", "S")
var flippedMark = "ɐɔǝɟƃᵷɥᴉɾʞꞁɯɹʇʌʍʎƎⅎ⅁⅂˥Ԁ"

func decodeFlipped(s string) []string {
	n := 0
	for _, r := range s {
		if strings.ContainsRune(flippedMark, r) {
			n++
		}
	}
	if n < 2 {
		return nil
	}
	return []string{flipped.Replace(ReverseText(s))}
}

var toFlipped = strings.NewReplacer("a", "ɐ", "b", "q", "c", "ɔ", "d", "p", "e", "ǝ", "f", "ɟ", "g", "ƃ", "h", "ɥ", "i", "ᴉ", "j", "ɾ", "k", "ʞ", "l", "ꞁ", "m", "ɯ", "n", "u", "p", "d", "q", "b", "r", "ɹ", "t", "ʇ", "u", "n", "v", "ʌ", "w", "ʍ", "y", "ʎ")

// styled finds the plain letter behind a decorated one: bold, circled, wide,
// small capitals, flags and so on.
func styled(r rune) (rune, bool) {
	between := func(start rune, n rune, to rune) (rune, bool) {
		if r >= start && r < start+n {
			return to + r - start, true
		}
		return 0, false
	}
	switch {
	case r >= 0x1D400 && r < 0x1D6A4: // mathematical letters
		i := (r - 0x1D400) % 52
		if i < 26 {
			return 'A' + i, true
		}
		return 'a' + i - 26, true
	case r >= 0x1D7CE && r <= 0x1D7FF:
		return '0' + (r-0x1D7CE)%10, true
	case r == 0x3000:
		return ' ', true
	}
	for _, b := range []struct{ start, n, to rune }{{0xFF01, 94, '!'}, {0x24B6, 26, 'A'}, {0x24D0, 26, 'a'}, {0x249C, 26, 'a'}, {0x1F110, 26, 'A'}, {0x1F130, 26, 'A'},
		{0x1F150, 26, 'A'}, {0x1F170, 26, 'A'}, {0x1F1E6, 26, 'A'}, {0x2460, 9, '1'}, {0x2776, 9, '1'}, {0x2080, 10, '0'}, {0xE0020, 95, ' '}} {
		if c, ok := between(b.start, b.n, b.to); ok {
			return c, true
		}
	}
	if i := strings.IndexRune(smallCaps, r); i >= 0 {
		return []rune(smallCapsAs)[len([]rune(smallCaps[:i]))], true
	}
	return 0, false
}

const (
	smallCaps   = "ᴀʙᴄᴅᴇꜰɢʜɪᴊᴋʟᴍɴᴏᴘʀꜱᴛᴜᴠᴡʏᴢℎℬℰℱℋℐℒℳℛℯℊℴℭℌℑℜℨℂℍℕℙℚℝℤ⓪⁰¹²³⁴⁵⁶⁷⁸⁹ᵃᵇᶜᵈᵉᶠᵍʰⁱʲᵏˡᵐⁿᵒᵖʳˢᵗᵘᵛʷˣʸᶻ"
	smallCapsAs = "abcdefghijklmnoprstuvwyzhBEFHILMRegoCHIRZCHNPQRZ00123456789abcdefghijklmnoprstuvwxyz"
)

func decodeStyled(s string) []string {
	if strings.ContainsAny(s, "ᒲᒷ⍑ꖎᓭᔑ") {
		return nil // the Galactic alphabet borrows one of these letters
	}
	var o strings.Builder
	n := 0
	for _, r := range s {
		if c, ok := styled(r); ok {
			o.WriteRune(c)
			n++
		} else if r != 0xFE0F && r != 0x200D {
			o.WriteRune(r)
		}
	}
	if n < 2 || n*3 < len(Letters(o.String())) {
		return nil
	}
	return []string{strings.TrimSpace(o.String())}
}

func encodeStyled(s string) string {
	return strings.Map(func(r rune) rune {
		if r > ' ' && r < 127 {
			return r + 0xFEE0
		}
		return r
	}, s)
}

// Text hidden in characters that don't show.
func decodeHidden(s string) []string {
	var out []string
	var tags strings.Builder
	var marks []rune
	seen := map[rune]bool{}
	for _, r := range s {
		switch {
		case r >= 0xE0020 && r < 0xE007F:
			tags.WriteRune(r - 0xE0000)
		case r >= 0xE0100 && r <= 0xE01EF: // variation selectors 17 to 256
			tags.WriteByte(byte(r - 0xE0100 + 16))
		case strings.ContainsRune("\u200b\u200c\u200d\u2060\ufeff\u180e\u2061\u2062\u2063\u2064\u200e\u200f", r):
			marks = append(marks, r)
			seen[r] = true
		}
	}
	if t := tags.String(); len(t) > 1 && Readable([]byte(t)) {
		out = append(out, t)
	}
	if len(marks) < 14 {
		return out
	}
	var kinds []rune
	for _, r := range "\u200b\u200c\u200d\u2060\ufeff\u180e\u2061\u2062\u2063\u2064\u200e\u200f" {
		if seen[r] {
			kinds = append(kinds, r)
		}
	}
	try := func(bits string) {
		for _, w := range []int{8, 7, 16} {
			if len(bits)%w != 0 {
				continue
			}
			var b []byte
			for i := 0; i < len(bits); i += w {
				v, _ := strconv.ParseUint(bits[i:i+w], 2, 16)
				if v > 255 {
					b = nil
					break
				}
				b = append(b, byte(v))
			}
			if Readable(b) {
				out = append(out, string(b))
			}
		}
	}
	if len(kinds) == 2 || len(kinds) == 3 { // the third usually marks the gaps
		for skip := range len(kinds) {
			if len(kinds) == 2 && skip > 0 {
				break
			}
			for swap := range 2 {
				var b strings.Builder
				for _, r := range marks {
					i := 0
					for _, k := range kinds {
						if len(kinds) == 3 && k == kinds[skip] {
							continue
						}
						if k == r {
							b.WriteByte(byte('0' + i ^ swap))
						}
						i++
					}
				}
				try(b.String())
			}
		}
	}
	if len(kinds) == 4 {
		var b strings.Builder
		for _, r := range marks {
			for i, k := range kinds {
				if k == r {
					fmt.Fprintf(&b, "%02b", i)
				}
			}
		}
		try(b.String())
	}
	return uniq(out)
}

func encodeHidden(s string) string {
	var o strings.Builder
	for _, c := range []byte(s) {
		for i := 7; i >= 0; i-- {
			o.WriteString([2]string{"\u200b", "\u200c"}[c>>i&1])
		}
	}
	return o.String()
}

// Zalgo text is ordinary text buried in accents.
func decodeZalgo(s string) []string {
	n := 0
	t := strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) {
			n++
			return -1
		}
		return r
	}, s)
	if n < 3 || n < len([]rune(t))/2 {
		return nil
	}
	return []string{t}
}

func encodeZalgo(s string) string {
	var o strings.Builder
	for i, r := range s {
		o.WriteRune(r)
		for j := range 3 {
			o.WriteRune(rune(0x300 + (i*7+j*13)%0x40))
		}
	}
	return o.String()
}

// ROT8000 moves every character halfway round the printable part of Unicode.
var rot8000 = func() map[rune]rune {
	var ok []rune
	edges := []struct {
		at rune
		on bool
	}{{33, true}, {127, false}, {161, true}, {5760, false}, {5761, true}, {8192, false}, {8203, true}, {8232, false}, {8234, true}, {8239, false},
		{8240, true}, {8287, false}, {8288, true}, {12288, false}, {12289, true}, {55296, false}, {57344, true}, {65536, false}}
	for i := 0; i+1 < len(edges); i++ {
		for r := edges[i].at; edges[i].on && r < edges[i+1].at; r++ {
			ok = append(ok, r)
		}
	}
	m := make(map[rune]rune, 256)
	for i, r := range ok[:len(ok)/2] {
		if r > 0x250 {
			break
		}
		m[r], m[ok[i+len(ok)/2]] = ok[i+len(ok)/2], r
	}
	return m
}()

func rot8k(s string) string {
	return strings.Map(func(r rune) rune {
		if x, ok := rot8000[r]; ok {
			return x
		}
		return r
	}, s)
}

func decodeROT8000(s string) []string {
	if t := rot8k(s); t != s && !strings.ContainsFunc(t, func(r rune) bool { return r > 0x250 }) && strings.ContainsFunc(s, func(r rune) bool { return r > 0x3000 }) {
		return []string{t}
	}
	return nil
}

// ---- words and numbers that stand for letters ----

var navajoWords = func() (m map[string]byte) {
	m = map[string]byte{}
	for i, w := range strings.Split("wol-la-chee be-la-sana tse-nill,na-hash-chid shush toish-jeh,moasi tla-gin ba-goshi,be chindi lha-cha-eh,ah-jah dzeh ah-nah,chuo tsa-e-donin-ee ma-e,"+
		"ah-tad klizzie jeha,tse-gah cha lin,tkin yeh-hes a-chi,tkele-cho-g ah-ya-tsinne yil-doi,jad-ho-loni ba-ah-ne-di-tinin klizzie-yazzie,dibeh-yazzie ah-jad nash-doie-tso,"+
		"tsin-tliti be-tas-tni na-as-tso-si,tsah a-chin nesh-chee,a-kha tlo-chin ne-ahs-jah,cla-gi-aih bi-so-dih ne-zhoni,ca-yeilth,gah dah-nes-tsa ah-losz,dibeh klesh,"+
		"d-ah a-woh than-zie,shi-da no-da-ih,a-keh-di-glini,gloe-ih,al-na-as-dzoh,tsah-as-zih,besh-do-tliz", ",") {
		for _, x := range strings.Fields(w) {
			m[x] = byte('A' + i)
		}
	}
	return
}()

var navajoFirst = strings.Fields("wol-la-chee shush moasi be dzeh ma-e klizzie lin tkin tkele-cho-g klizzie-yazzie dibeh-yazzie na-as-tso-si nesh-chee a-kha bi-so-dih ca-yeilth gah dibeh than-zie no-da-ih a-keh-di-glini gloe-ih al-na-as-dzoh tsah-as-zih besh-do-tliz")

func decodeNavajo(s string) []string {
	var b []byte
	n := 0
	for _, w := range strings.Fields(strings.ToLower(s)) {
		if c, ok := navajoWords[strings.Trim(w, ",.;")]; ok {
			b = append(b, c)
			n++
		} else if w == "-" || w == "/" {
			b = append(b, ' ')
		} else if len(w) == 1 && w[0] >= '0' && w[0] <= '9' {
			b = append(b, w[0])
		} else {
			return nil
		}
	}
	if n < 2 {
		return nil
	}
	return []string{string(b)}
}

func encodeNavajo(s string) string {
	var out []string
	for i, w := range strings.Fields(s) {
		if i > 0 {
			out = append(out, "/")
		}
		for _, c := range Letters(w) {
			out = append(out, navajoFirst[c])
		}
	}
	return strings.Join(out, " ")
}

// Kenny from South Park: three letters out of m, p and f for each letter.
var kennyTable = newTable(upper, inBase("mpf", 3))

func decodeKenny(s string) []string {
	l := strings.ToLower(s)
	if strings.Trim(l, "mpf .,!?'\"\n-") != "" || len(Letters(l)) < 6 {
		return nil
	}
	var o strings.Builder
	for i := 0; i < len(l); {
		if l[i] != 'm' && l[i] != 'p' && l[i] != 'f' {
			o.WriteByte(l[i])
			i++
			continue
		}
		if i+3 > len(l) {
			return nil
		}
		if l[i:i+3] == "fff" {
			o.WriteByte(' ')
		} else if c, ok := kennyTable.char[l[i:i+3]]; ok {
			o.WriteByte(c)
		} else {
			return nil
		}
		i += 3
	}
	return []string{o.String()}
}

func encodeKenny(s string) string {
	var o strings.Builder
	for _, c := range []byte(strings.ToUpper(s)) {
		if x, ok := kennyTable.code[c]; ok {
			o.WriteString(x)
		} else {
			o.WriteByte(c)
		}
	}
	return o.String()
}

// roman reads one numeral, or returns 0.
func roman(s string) int {
	v, best := 0, 0
	for i := len(s) - 1; i >= 0; i-- {
		x := map[byte]int{'I': 1, 'V': 5, 'X': 10, 'L': 50, 'C': 100, 'D': 500, 'M': 1000}[s[i]&^0x20]
		if x == 0 {
			return 0
		}
		if x < best {
			v -= x
		} else {
			v += x
			best = x
		}
	}
	if toRoman(v) != strings.ToUpper(s) {
		return 0
	}
	return v
}

func toRoman(v int) string {
	var o strings.Builder
	for i, x := range []int{1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1} {
		for v >= x {
			o.WriteString([]string{"M", "CM", "D", "CD", "C", "XC", "L", "XL", "X", "IX", "V", "IV", "I"}[i])
			v -= x
		}
	}
	return o.String()
}

// numbersAsText turns numbers into letters: 1 to 26, or character codes.
func numbersAsText(words [][]int) []string {
	if len(words) == 0 {
		return nil
	}
	var a, b strings.Builder
	okA, okB := true, true
	for i, w := range words {
		if i > 0 {
			a.WriteByte(' ')
			b.WriteByte(' ')
		}
		for _, v := range w {
			okA = okA && v >= 1 && v <= 26
			okB = okB && v >= 32 && v < 127
			a.WriteByte(byte(v) + 'A' - 1)
			b.WriteByte(byte(v))
		}
	}
	var out []string
	if okA {
		out = append(out, a.String())
	}
	if okB {
		out = append(out, b.String())
	}
	return out
}

func tokenWords(s string, f func(string) (int, bool)) [][]int {
	var words [][]int
	n := 0
	for _, w := range regexp.MustCompile(`\s*[/|\n]\s*|\s{2,}`).Split(strings.TrimSpace(s), -1) {
		var cur []int
		for _, x := range strings.FieldsFunc(w, func(r rune) bool { return r == ' ' || r == ',' || r == '-' || r == '.' || r == ';' }) {
			v, ok := f(x)
			if !ok {
				return nil
			}
			cur = append(cur, v)
			n++
		}
		if len(cur) > 0 {
			words = append(words, cur)
		}
	}
	if n < 3 {
		return nil
	}
	return words
}

func decodeRoman(s string) []string {
	return numbersAsText(tokenWords(s, func(x string) (int, bool) { v := roman(x); return v, v > 0 }))
}

// perLetter writes each letter with f and separates words with a slash.
func perLetter(s string, f func(c uint8) string) string {
	var words []string
	for _, w := range strings.Fields(s) {
		var cur []string
		for _, c := range Letters(w) {
			cur = append(cur, f(c))
		}
		words = append(words, strings.Join(cur, " "))
	}
	return strings.Join(words, " / ")
}

var primes = func() (p []int) {
	for n := 2; len(p) < 26; n++ {
		ok := true
		for _, q := range p {
			ok = ok && n%q != 0
		}
		if ok {
			p = append(p, n)
		}
	}
	return
}()

func decodePrimes(s string) []string {
	return numbersAsText(tokenWords(s, func(x string) (int, bool) {
		v, err := strconv.Atoi(x)
		for i, p := range primes {
			if p == v && err == nil {
				return i + 1, true
			}
		}
		return 0, false
	}))
}

var units = strings.Fields("zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen")
var tens = strings.Fields("- - twenty thirty forty fifty sixty seventy eighty ninety")

func inWords(v int) string {
	switch {
	case v < 20:
		return units[v]
	case v < 100 && v%10 == 0:
		return tens[v/10]
	case v < 100:
		return tens[v/10] + "-" + units[v%10]
	}
	s := units[v/100] + " hundred"
	if v%100 > 0 {
		s += " " + inWords(v%100)
	}
	return s
}

var numberWord = func() map[string]int {
	m := map[string]int{"hundred": 100, "and": -1}
	for i, w := range units {
		m[w] = i
	}
	for i, w := range tens[2:] {
		m[w] = 10 * (i + 2)
	}
	return m
}()

func decodeNumberWords(s string) []string {
	// "twenty eight" is one number or two, depending on whether the writer uses
	// hyphens.
	read := func(loose bool) []string {
		var v []int
		cur, open := 0, false
		flush := func() {
			if open {
				v = append(v, cur)
			}
			cur, open = 0, false
		}
		for _, f := range strings.FieldsFunc(strings.ToLower(s), func(r rune) bool { return unicode.IsSpace(r) || strings.ContainsRune(",./|;", r) }) {
			for i, w := range strings.Split(f, "-") {
				x, ok := numberWord[w]
				switch {
				case !ok:
					return nil
				case x == -1:
				case x == 100 && open && cur < 10:
					cur *= 100
				case open && (loose || i > 0) && cur%100 >= 20 && cur%10 == 0 && x < 10 && x > 0, open && cur >= 100 && cur%100 == 0 && x > 0 && x < 100:
					cur += x
				default:
					flush()
					cur, open = x, true
				}
			}
		}
		flush()
		if len(v) < 3 {
			return nil
		}
		if out := numbersAsText([][]int{v}); len(out) > 0 {
			return out
		}
		var t []string
		for _, x := range v {
			t = append(t, fmt.Sprint(x))
		}
		return []string{strings.Join(t, " ")}
	}
	loose := !strings.Contains(s, "-")
	return uniq(append(read(loose), read(!loose)...))
}

var elements = strings.Fields(`H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe
	Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc Lv Ts Og`)

func decodeElements(s string) []string {
	var out []string
	// Symbols that stand for their atomic numbers.
	if w := tokenWords(s, func(x string) (int, bool) {
		for i, e := range elements {
			if e == x {
				return i + 1, true
			}
		}
		return 0, false
	}); w != nil {
		out = numbersAsText(w)
	}
	// Atomic numbers that spell words with their symbols.
	if w := tokenWords(s, func(x string) (int, bool) { v, err := strconv.Atoi(x); return v, err == nil && v >= 1 && v <= 118 }); w != nil {
		var o strings.Builder
		for i, x := range w {
			if i > 0 {
				o.WriteByte(' ')
			}
			for _, v := range x {
				o.WriteString(elements[v-1])
			}
		}
		out = append(out, o.String())
	}
	return out
}

var keypadTones = map[string]byte{"697 1209": '1', "697 1336": '2', "697 1477": '3', "770 1209": '4', "770 1336": '5', "770 1477": '6', "852 1209": '7', "852 1336": '8',
	"852 1477": '9', "941 1336": '0', "941 1209": '*', "941 1477": '#', "697 1633": 'A', "770 1633": 'B', "852 1633": 'C', "941 1633": 'D'}

func decodeDTMF(s string) []string {
	n := numbers(regexp.MustCompile(`(?i)hz|[+()/,;]`).ReplaceAllString(s, " "))
	if len(n) < 4 || len(n)%2 != 0 {
		return nil
	}
	var b []byte
	for i := 0; i < len(n); i += 2 {
		c := keypadTones[n[i]+" "+n[i+1]]
		if c == 0 {
			c = keypadTones[n[i+1]+" "+n[i]]
		}
		if c == 0 {
			return nil
		}
		b = append(b, c)
	}
	return []string{string(b)}
}

func encodeDTMF(s string) string {
	var out []string
	for i := range len(s) {
		for tone, c := range keypadTones {
			if c == s[i] {
				out = append(out, strings.Replace(tone, " ", "+", 1))
			}
		}
	}
	return strings.Join(out, " ")
}

// gridText reads pairs of digits as places on something: rows on a keyboard, or
// a phone key and how often to press it.
func gridText(s string, at func(a, b int) byte) []string {
	out := perWord(s, func(w string) (string, bool) {
		d := Digits(w)
		if len(d)%2 != 0 || len(d) == 0 {
			return "", false
		}
		var b []byte
		for i := 0; i < len(d); i += 2 {
			c := at(int(d[i]), int(d[i+1]))
			if c == 0 {
				return "", false
			}
			b = append(b, c)
		}
		return string(b), true
	})
	if len(Letters(out)) < 3 {
		return nil
	}
	return []string{out}
}

var keyRows = [3]string{"QWERTYUIOP", "ASDFGHJKL", "ZXCVBNM"}

func decodeKeyRows(s string) []string {
	var out []string
	for _, flip := range []bool{false, true} {
		out = append(out, gridText(s, func(a, b int) byte {
			if flip {
				a, b = b, a
			}
			if b == 0 {
				b = 10
			}
			if a < 1 || a > 3 || b > len(keyRows[a-1]) {
				return 0
			}
			return keyRows[a-1][b-1]
		})...)
	}
	return uniq(out)
}

func encodeKeyRows(s string) string {
	return perLetter(s, func(c uint8) string {
		for r, k := range keyRows {
			if i := strings.IndexByte(k, c+'A'); i >= 0 {
				return fmt.Sprintf("%d%d", r+1, (i+1)%10)
			}
		}
		return ""
	})
}

func decodePhone(s string) []string {
	var out []string
	for _, flip := range []bool{false, true} {
		out = append(out, gridText(s, func(a, b int) byte {
			if flip {
				a, b = b, a
			}
			if a < 2 || b < 1 || b > len(keypad[a]) {
				return 0
			}
			return keypad[a][b-1]
		})...)
	}
	return uniq(out)
}

func encodePhone(s string) string {
	return perLetter(s, func(c uint8) string {
		for k := 2; k < 10; k++ {
			if i := strings.IndexByte(keypad[k], c+'A'); i >= 0 {
				return fmt.Sprintf("%d%d", k, i+1)
			}
		}
		return ""
	})
}

// Morse with other symbols in place of the dots and dashes, and a third as the
// gap.
func decodeMorseSymbols(s string) []string {
	count := map[rune]int{}
	for _, r := range strings.TrimSpace(s) {
		if r != '\n' && r != '\r' && r != 0xFE0F {
			count[r]++
		}
	}
	if len(count) < 2 || len(count) > 4 {
		return nil
	}
	var k []rune
	for r := range count {
		if r != ' ' && r != '/' && r != '|' && r != ',' {
			k = append(k, r)
		}
	}
	var out []string
	try := func(dot, dash, gap rune) {
		t := strings.Map(func(r rune) rune {
			switch r {
			case dot:
				return '.'
			case dash:
				return '-'
			case gap:
				return ' '
			case 0xFE0F:
				return -1
			}
			return r
		}, s)
		out = append(out, decodeMorse(t)...)
	}
	switch len(k) {
	case 2:
		if k[0] == '.' && k[1] == '-' || k[1] == '.' && k[0] == '-' || strings.ContainsAny(string(k), "01") && !strings.ContainsAny(s, " /|,") {
			return nil
		}
		if k[0] > k[1] {
			k[0], k[1] = k[1], k[0]
		}
		try(k[0], k[1], -1)
		try(k[1], k[0], -1)
	case 3:
		if strings.Contains(s, " ") {
			return nil
		}
		for _, p := range [][3]int{{0, 1, 2}, {1, 0, 2}, {0, 2, 1}, {2, 0, 1}, {1, 2, 0}, {2, 1, 0}} {
			try(k[p[0]], k[p[1]], k[p[2]])
		}
	}
	// The likeliest reading first: the one with the most common letters.
	best, at := math.Inf(-1), 0
	for i, t := range out {
		v := 0.0
		for _, c := range Letters(t) {
			v += float64(strings.IndexByte("ZQXJKVBPYGFWMUCLDRHSNIOATE", c+'A')) / 25
		}
		if v /= float64(len(t) + 3); v > best {
			best, at = v, i
		}
	}
	if len(out) > 0 {
		out[0], out[at] = out[at], out[0]
	}
	return uniq(out)
}
