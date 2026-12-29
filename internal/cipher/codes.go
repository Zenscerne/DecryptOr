package cipher

import (
	"fmt"
	"html"
	"io"
	"math"
	"mime/quotedprintable"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

// ---- escapes used on the web ----

func changed(old, new string) []string {
	if new == old || !Readable([]byte(new)) {
		return nil
	}
	return []string{new}
}

func decodeHTML(s string) []string {
	if !strings.Contains(s, "&") || !strings.Contains(s, ";") {
		return nil
	}
	return changed(s, html.UnescapeString(s))
}

func encodeHTML(s string) string {
	var b strings.Builder
	for _, r := range s {
		fmt.Fprintf(&b, "&#%d;", r)
	}
	return b.String()
}

var escapes = regexp.MustCompile(`(?i)(?:\\u\{?|\\x|%u|U\+)([0-9a-f]{2,6})\}? ?`)

func decodeUnicode(s string) []string {
	if !strings.ContainsAny(s, "\\%") && !strings.Contains(s, "U+") && !strings.Contains(s, "u+") {
		return nil
	}
	return changed(s, escapes.ReplaceAllStringFunc(s, func(m string) string {
		v, _ := strconv.ParseUint(escapes.FindStringSubmatch(m)[1], 16, 32)
		if strings.HasSuffix(m, " ") && !strings.HasPrefix(strings.ToUpper(m), "U+") {
			return string(rune(v)) + " "
		}
		return string(rune(v))
	}))
}

func encodeUnicode(s string) string {
	var b strings.Builder
	for _, r := range s {
		fmt.Fprintf(&b, `\u%04x`, r)
	}
	return b.String()
}

var qpMark = regexp.MustCompile(`=[0-9A-F]{2}`)

func decodeQP(s string) []string {
	if !qpMark.MatchString(s) {
		return nil
	}
	b, err := io.ReadAll(quotedprintable.NewReader(strings.NewReader(s)))
	if err != nil {
		return nil
	}
	return changed(s, string(b))
}

func encodeQP(s string) string {
	var b strings.Builder
	w := quotedprintable.NewWriter(&b)
	io.WriteString(w, s)
	w.Close()
	return b.String()
}

// decodeJWT shows the header and contents of a web token.
func decodeJWT(s string) []string {
	p := strings.Split(strings.TrimSpace(s), ".")
	if len(p) != 3 || !strings.HasPrefix(p[0], "eyJ") {
		return nil
	}
	var out []string
	for _, x := range p[:2] {
		b := rawBase64(x)
		if len(b) == 0 || !Readable(b[0]) {
			return nil
		}
		out = append(out, string(b[0]))
	}
	return []string{strings.Join(out, "\n")}
}

// ---- codes with a table ----

// table is a fixed list of letters and their codes.
type table struct {
	code map[byte]string
	char map[string]byte
}

func newTable(letters string, codes func(i int) string) table {
	t := table{map[byte]string{}, map[string]byte{}}
	for i := range len(letters) {
		c := codes(i)
		t.code[letters[i]], t.char[c] = c, letters[i]
	}
	return t
}

func (t table) read(s string, width int) string {
	var b []byte
	if len(s)%width != 0 {
		return ""
	}
	for i := 0; i < len(s); i += width {
		c, ok := t.char[s[i:i+width]]
		if !ok {
			return ""
		}
		b = append(b, c)
	}
	return string(b)
}

func (t table) write(s, sep string) string {
	var out []string
	for _, c := range []byte(strings.ToUpper(s)) {
		if x, ok := t.code[c]; ok {
			out = append(out, x)
		}
	}
	return strings.Join(out, sep)
}

func inBase(set string, width int) func(int) string {
	return func(i int) string {
		b := make([]byte, width)
		for j := width - 1; j >= 0; j-- {
			b[j] = set[i%len(set)]
			i /= len(set)
		}
		return string(b)
	}
}

var (
	dnaTable  = newTable(upper+" ", inBase("ACGT", 3))
	triTable  = newTable(upper+" ", inBase("ABC", 3))
	triTable2 = newTable(" "+upper, inBase("ABC", 3))
)

func decodeDNA(s string) []string {
	d := strings.ToUpper(ungroup(s, 3))
	if !only(d, "ACGT") || len(d)%3 != 0 || len(d) < 9 {
		return nil
	}
	return uniq([]string{dnaTable.read(d, 3)})
}

func encodeDNA(s string) string { return dnaTable.write(s, "") }

// decodeTrilateral reads letters written with three symbols, in any order.
func decodeTrilateral(s string) []string {
	d := ungroup(s, 3)
	seen := ""
	for _, r := range d {
		if r > 126 {
			return nil
		}
		if !strings.ContainsRune(seen, r) {
			seen += string(r)
		}
	}
	if len(seen) != 3 || len(d)%3 != 0 || len(d) < 9 {
		return nil
	}
	var out []string
	a := []byte(seen)
	for i := range a { // sort, so that the natural order comes first
		for j := range i {
			if a[i] < a[j] {
				a[i], a[j] = a[j], a[i]
			}
		}
	}
	for _, o := range [][3]int{{0, 1, 2}, {0, 2, 1}, {1, 0, 2}, {1, 2, 0}, {2, 0, 1}, {2, 1, 0}} {
		x := strings.NewReplacer(string(a[o[0]]), "A", string(a[o[1]]), "B", string(a[o[2]]), "C").Replace(d)
		out = append(out, triTable.read(x, 3), triTable2.read(x, 3))
	}
	return uniq(out)
}

func encodeTrilateral(s string) string { return triTable.write(s, " ") }

// Baudot (ITA2). The figures row is reached with a shift code.
const (
	baudotLetters = "\x00E\nA SIU\rDRJNFCKTZLWHYPQOBG\x0fMXV\x0e"
	baudotFigures = "\x003\n- '87\r$4\x07,!:(5+)2$6019?&\x0f./;\x0e"
)

func decodeBaudot(s string) []string {
	d := ungroup(s, 5)
	if !only(d, "01") || len(d)%5 != 0 || len(d) < 15 {
		return nil
	}
	read := func(flip bool) string {
		var b []byte
		row := baudotLetters
		for i := 0; i < len(d); i += 5 {
			v := 0
			for j := range 5 {
				bit := int(d[i+j] - '0')
				if flip {
					v |= bit << j
				} else {
					v = v<<1 | bit
				}
			}
			switch c := row[v]; {
			case v == 27:
				row = baudotFigures
			case v == 31:
				row = baudotLetters
			case c == '\r':
			case c < 10:
				return ""
			default:
				b = append(b, c)
			}
		}
		return string(b)
	}
	out := []string{read(false), read(true)}
	for _, flip := range []bool{false, true} { // the older, French alphabet
		var b []byte
		for i := 0; i < len(d); i += 5 {
			g := d[i : i+5]
			if flip {
				g = ReverseText(g)
			}
			c := indexOf(baudot1, g)
			if c < 0 {
				b = nil
				break
			}
			b = append(b, (upper + " ")[c])
		}
		out = append(out, string(b))
	}
	return uniq(out)
}

var baudot1 = strings.Fields("00001 01100 01101 01111 00010 01110 01010 01011 00110 01001 11001 11011 11010 11110 00111 11111 11101 11100 10100 10101 00101 10111 10110 10010 00100 10011 10000")

func encodeBaudot(s string) string {
	var out []string
	put := func(v int) { out = append(out, fmt.Sprintf("%05b", v)) }
	figures := false
	for _, c := range []byte(strings.ToUpper(s)) {
		l, f := strings.IndexByte(baudotLetters, c), strings.IndexByte(baudotFigures, c)
		switch {
		case c == ' ' || c == '\n':
			put(l)
		case l >= 0:
			if figures {
				put(31)
				figures = false
			}
			put(l)
		case f >= 0:
			if !figures {
				put(27)
				figures = true
			}
			put(f)
		}
	}
	return strings.Join(out, " ")
}

const braille = "⠁⠃⠉⠙⠑⠋⠛⠓⠊⠚⠅⠇⠍⠝⠕⠏⠟⠗⠎⠞⠥⠧⠺⠭⠽⠵"

func decodeBraille(s string) []string {
	cells := []rune(braille)
	var b strings.Builder
	n, number := 0, false
	for _, r := range s {
		i := -1
		for j, c := range cells {
			if c == r {
				i = j
			}
		}
		switch {
		case r == '⠼':
			number = true
		case r == '⠠': // capital sign
		case i >= 0 && number && i < 10:
			b.WriteByte("1234567890"[i])
			n++
		case i >= 0:
			b.WriteByte(byte('A' + i))
			number = false
			n++
		case r == ' ' || r == '⠀' || r == '\n':
			b.WriteByte(' ')
			number = false
		default:
			if r >= '⠀' && r <= '⣿' {
				b.WriteByte('?')
			} else {
				b.WriteRune(r)
			}
		}
	}
	if n < 2 {
		return nil
	}
	return []string{b.String()}
}

// Braille and Quadoo can also be written as numbers that say which dots or lines
// a letter has, such as 136 for U. A cell is a set of up to six of them, one bit
// each.
type cells struct {
	letter  map[uint8]string
	cell    map[rune]string
	number  uint8 // the cell that turns the letters after it into digits, if any
	capital uint8 // the cell that says that a capital follows, if any
}

func newCells(of map[rune]string) *cells {
	c := &cells{letter: map[uint8]string{}, cell: of}
	for r, s := range of {
		c.letter[cellOf(s)] = string(r)
	}
	return c
}

// cellOf is 0 when the text isn't a set of numbers from 1 to 6.
func cellOf(s string) (c uint8) {
	for i := range len(s) {
		if s[i] < '1' || s[i] > '6' || c>>(s[i]-'1')&1 == 1 {
			return 0
		}
		c |= 1 << (s[i] - '1')
	}
	return c
}

// DotNumbers says how unlikely it is, as a power of ten, that other numbers look
// like the dots or lines of letters: none above 6, and each group in order.
func DotNumbers(s string) float64 {
	sum, n := 0.0, 0
	for _, g := range strings.FieldsFunc(s, func(r rune) bool { return r < '1' || r > '9' }) {
		if cellOf(g) == 0 || !slices.IsSorted([]byte(g)) {
			return 0
		}
		sum += float64(len(g)) - math.Log10([]float64{1, 6, 15, 20, 15, 6, 1}[len(g)])
		n++
	}
	if n < 3 {
		return 0
	}
	return sum
}

// brailleCells is Braille with the dots numbered down the columns, as is usual
// (1 4, 2 5, 3 6), or along the rows (1 2, 3 4, 5 6).
func brailleCells(rows bool) *cells {
	name := "123456"
	if rows {
		name = "135246"
	}
	of := map[rune]string{}
	put := func(r rune, dots int) {
		var b []byte
		for i := range 6 {
			if dots>>i&1 == 1 {
				b = append(b, name[i])
			}
		}
		slices.Sort(b)
		of[r] = string(b)
	}
	for i, r := range []rune(braille) {
		put(rune('A'+i), int(r-'⠀'))
	}
	for r, c := range map[rune]rune{',': '⠂', ';': '⠆', ':': '⠒', '.': '⠲', '!': '⠖', '?': '⠦', '\'': '⠄', '-': '⠤', '#': '⠼'} {
		put(r, int(c-'⠀'))
	}
	c := newCells(of)
	c.number, c.capital = cellOf(of['#']), 1<<5
	return c
}

// quadooCells is the square script by Alexander Fakoó. Its lines are numbered top,
// right, bottom, left, rising and falling.
func quadooCells() *cells {
	of := map[rune]string{'?': "126"}
	for i, s := range strings.Fields(`25 1235 35 235 134 14 16 24 5 23 345 34 1245 246 1234 145 12346 146 36 12 234 45 2345 56 236 135
		12345 2 123 125 156 136 1346 15 1356 1236`) {
		of[rune("ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"[i])] = s
	}
	return newCells(of)
}

// decode reads numbers with something between them. Words are apart by a slash, a
// new line, a zero or a wider gap than letters are.
func (c *cells) decode(s string) []string {
	spaces := strings.ContainsAny(s, ",.;:-_") && !strings.ContainsAny(s, "/|0") // 1-12-145 25-6
	var b strings.Builder
	good, bad := 0, 0
	digits := false
	space := func() {
		if t := b.String(); t != "" && t[len(t)-1] != ' ' {
			b.WriteByte(' ')
		}
		digits = false
	}
	for i := 0; i < len(s); {
		j := i
		for j < len(s) && s[j] >= '0' && s[j] <= '9' {
			j++
		}
		if j == i {
			for j < len(s) && (s[j] < '0' || s[j] > '9') {
				j++
			}
			gap := strings.ReplaceAll(s[i:j], "\r", "")
			if strings.ContainsAny(gap, "/|\n") || spaces && strings.Trim(gap, " ") == "" || strings.Contains(gap, "  ") {
				space()
			}
			i = j
			continue
		}
		t := s[i:j]
		i = j
		if strings.Trim(t, "0") == "" {
			space()
			continue
		}
		cell := cellOf(t)
		l, ok := c.letter[cell]
		switch {
		case cell == 0:
			return nil // a 7 or the same number twice
		case cell == c.capital:
		case cell == c.number:
			digits = true
		case !ok:
			b.WriteByte('?')
			bad++
		case digits && l >= "A" && l <= "J":
			b.WriteByte("1234567890"[l[0]-'A'])
			good++
		default:
			digits = digits && l < "A"
			b.WriteString(l)
			good++
		}
	}
	if good < 2 || bad*5 > good {
		return nil
	}
	return []string{strings.TrimSpace(b.String())}
}

func (c *cells) encode(s string) string {
	var words []string
	for _, w := range strings.Fields(strings.ToUpper(s)) {
		var out []string
		digits := false
		for _, r := range w {
			if c.number != 0 && r >= '0' && r <= '9' {
				if !digits {
					out = append(out, c.cell['#'])
				}
				digits = true
				out = append(out, c.cell[rune("JABCDEFGHI"[r-'0'])])
				continue
			}
			if t := c.cell[r]; t != "" && (r != '#' || c.number == 0) {
				out = append(out, t)
				digits = false
			}
		}
		if len(out) > 0 {
			words = append(words, strings.Join(out, " "))
		}
	}
	return strings.Join(words, " / ")
}

var columnCells, rowCells, lineCells = brailleCells(false), brailleCells(true), quadooCells()

func encodeBraille(s string) string {
	cells := []rune(braille)
	return strings.Map(func(r rune) rune {
		if r >= 'A' && r <= 'Z' {
			return cells[r-'A']
		}
		if r == ' ' {
			return '⠀'
		}
		return r
	}, strings.ToUpper(s))
}

var nato = strings.Fields(`ALFA BRAVO CHARLIE DELTA ECHO FOXTROT GOLF HOTEL INDIA JULIETT KILO LIMA MIKE
	NOVEMBER OSCAR PAPA QUEBEC ROMEO SIERRA TANGO UNIFORM VICTOR WHISKEY XRAY YANKEE ZULU`)

var natoOther = map[string]byte{"ALPHA": 'A', "JULIET": 'J', "WHISKY": 'W', "X-RAY": 'X', "ZERO": '0', "ONE": '1', "TWO": '2',
	"THREE": '3', "FOUR": '4', "FIVE": '5', "SIX": '6', "SEVEN": '7', "EIGHT": '8', "NINE": '9', "NINER": '9', "SPACE": ' '}

func decodeNATO(s string) []string {
	words := strings.FieldsFunc(strings.ToUpper(s), func(r rune) bool { return strings.ContainsRune(" ,.\t\n;", r) })
	if len(words) < 3 {
		return nil
	}
	var b []byte
next:
	for _, w := range words {
		if w == "/" || w == "|" {
			b = append(b, ' ')
			continue
		}
		for i, n := range nato {
			if n == w {
				b = append(b, byte('A'+i))
				continue next
			}
		}
		c, ok := natoOther[w]
		if !ok {
			return nil
		}
		b = append(b, c)
	}
	return []string{string(b)}
}

func encodeNATO(s string) string {
	var words []string
	for _, w := range strings.Fields(s) {
		var n []string
		for _, l := range Letters(w) {
			n = append(n, nato[l])
		}
		words = append(words, strings.Join(n, " "))
	}
	return strings.Join(words, " / ")
}

// Old phone keypads: 44 is H, the second letter on the 4 key.
var keypad = [10]string{0: " ", 2: "ABC", 3: "DEF", 4: "GHI", 5: "JKL", 6: "MNO", 7: "PQRS", 8: "TUV", 9: "WXYZ"}

func decodeMultitap(s string) []string {
	groups := 0
	out := perWord(s, func(w string) (string, bool) {
		var b []byte
		for _, g := range numbers(w) {
			k := keypad[g[0]%16%10]
			if g[0] < '0' || g[0] > '9' || strings.Trim(g, g[:1]) != "" || len(g) > len(k) {
				return "", false
			}
			b = append(b, k[len(g)-1])
			groups++
		}
		return string(b), true
	})
	if groups < 3 {
		return nil
	}
	return uniq([]string{out})
}

func encodeMultitap(s string) string {
	var out []string
	for _, c := range []byte(strings.ToUpper(s)) {
		for k, l := range keypad {
			if i := strings.IndexByte(l, c); i >= 0 {
				out = append(out, strings.Repeat(strconv.Itoa(k), i+1))
			}
		}
	}
	return strings.Join(out, " ")
}

// decodeBrainfuck runs the program and returns what it prints.
func decodeBrainfuck(s string) []string {
	p := squash2(s)
	if len(p) < 10 || !only(p, "+-<>[].,") || !strings.Contains(p, ".") || strings.Count(p, "[") != strings.Count(p, "]") {
		return nil
	}
	// Runs of the same command become one step, which is where the time goes.
	type step struct {
		op byte
		n  int // how many times, where to jump, or how far away a cell is
		by int // for '*': how much to add there for each time round
	}
	prog := make([]step, 0, len(p)/2)
	var stack []int
	for i := 0; i < len(p); {
		c, n := p[i], 1
		switch c {
		case '[':
			stack = append(stack, len(prog))
		case ']':
			if len(stack) == 0 {
				return nil
			}
			n = stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			prog[n].n = len(prog)
			// A loop that only counts down while adding to other cells is a
			// multiplication, and can be done in one go.
			move, count, simple := 0, 0, true
			var adds [8]step
			used := 0
			for _, q := range prog[n+1:] {
				switch q.op {
				case '>':
					move += q.n
				case '<':
					move -= q.n
				case '+', '-':
					if q.op == '-' {
						q.n = -q.n
					}
					if move == 0 {
						count += q.n
					} else if used < len(adds) {
						adds[used] = step{'*', move, q.n}
						used++
					} else {
						simple = false
					}
				default:
					simple = false
				}
			}
			if simple && move == 0 && count == -1 && len(prog) > n+1 {
				prog = append(append(prog[:n], adds[:used]...), step{'0', 0, 0})
				i++
				continue
			}
		case '+', '-', '<', '>':
			for i+n < len(p) && p[i+n] == c {
				n++
			}
		}
		prog = append(prog, step{c, n, 0})
		if c == '[' || c == ']' {
			n = 1
		}
		i += n
	}
	tape, at := make([]byte, 30_000), 0
	out := make([]byte, 0, 64)
	for i, steps := 0, 0; i < len(prog); i++ {
		if steps++; steps > 20_000_000 || len(out) > 1<<16 {
			return nil
		}
		switch s := prog[i]; s.op {
		case '+':
			tape[at] += byte(s.n)
		case '-':
			tape[at] -= byte(s.n)
		case '>':
			if at += s.n; at >= len(tape) {
				at %= len(tape)
			}
		case '<':
			for at -= s.n; at < 0; {
				at += len(tape)
			}
		case '.':
			out = append(out, tape[at])
		case '*':
			if tape[at] != 0 {
				to := ((at+s.n)%len(tape) + len(tape)) % len(tape)
				tape[to] += tape[at] * byte(s.by)
			}
		case '0':
			tape[at] = 0
		case '[':
			if tape[at] == 0 {
				i = s.n
			}
		case ']':
			if tape[at] != 0 {
				i = s.n
			}
		}
	}
	if !Readable(out) {
		return nil
	}
	return []string{string(out)}
}

func squash2(s string) string { return strings.Join(strings.Fields(s), "") }

func encodeBrainfuck(s string) string {
	var b strings.Builder
	last := 0
	for _, c := range []byte(s) {
		d := int(c) - last
		sign := "+"
		if d < 0 {
			d, sign = -d, "-"
		}
		if d > 12 {
			b.WriteString(">" + strings.Repeat("+", d/8) + "[<" + strings.Repeat(sign, 8) + ">-]<")
			d %= 8
		}
		b.WriteString(strings.Repeat(sign, d) + ".")
		last = int(c)
	}
	return b.String()
}
