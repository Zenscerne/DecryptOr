package cipher

import (
	"regexp"
	"strings"
)

// ---- joke programming languages ----

// Relatives of Brainfuck: the same eight commands under other names, in the
// order > < + - . , [ ].
var fuckish = []struct {
	name  string
	names []string
	fold  func(string) string // tidies the source first
}{
	{"ook", strings.Fields("Ook.Ook? Ook?Ook. Ook.Ook. Ook!Ook! Ook!Ook. Ook.Ook! Ook!Ook? Ook?Ook!"), squash2},
	{"blub", strings.Fields("Blub.Blub? Blub?Blub. Blub.Blub. Blub!Blub! Blub!Blub. Blub.Blub! Blub!Blub? Blub?Blub!"), squash2},
	{"alphuck", strings.Fields("a c e i j o p s"), squash2},
	{"reversefuck", strings.Fields("< > - + , . ] ["), squash2},
	{"binaryfuck", strings.Fields("010 011 000 001 100 101 110 111"), squash2},
	{"spoon", strings.Fields("010 011 1 000 001010 0010110 00100 0011"), squash2},
	{"pikalang", strings.Fields("pipi pichu pi ka pikachu pikapi pika chu"), nil},
}

// A command is a prefix of no other except in Pikalang, where spaces separate
// them.
func fuckToBrain(i int, s string) string {
	f := fuckish[i]
	var o strings.Builder
	if f.fold == nil {
		for _, w := range strings.Fields(strings.ToLower(s)) {
			k := indexOf(f.names, w)
			if k < 0 {
				return ""
			}
			o.WriteByte("><+-.,[]"[k])
		}
		return o.String()
	}
	s = f.fold(s)
	for len(s) > 0 {
		hit := -1
		for k, n := range f.names {
			if strings.HasPrefix(s, n) && (hit < 0 || len(n) > len(f.names[hit])) {
				hit = k
			}
		}
		if hit < 0 {
			return ""
		}
		o.WriteByte("><+-.,[]"[hit])
		s = s[len(f.names[hit]):]
	}
	return o.String()
}

func indexOf(l []string, s string) int {
	for i, x := range l {
		if x == s {
			return i
		}
	}
	return -1
}

func fuckLang(i int, cost float64) Encoding {
	sep := ""
	if fuckish[i].fold == nil || i < 2 {
		sep = " "
	}
	e := ofText(fuckish[i].name, cost, func(s string) []string { return decodeBrainfuck(fuckToBrain(i, s)) }, func(s string) string {
		var out []string
		for _, c := range encodeBrainfuck(s) {
			out = append(out, fuckish[i].names[strings.IndexRune("><+-.,[]", c)])
		}
		return strings.Join(out, sep)
	})
	e.Proof = 3
	return e
}

func decodeDeadfish(s string) []string {
	s = strings.Join(strings.Fields(strings.ToLower(s)), "")
	if len(s) < 6 || strings.Trim(s, "idso") != "" || !strings.Contains(s, "o") {
		return nil
	}
	v := 0
	var b []byte
	for i := range len(s) {
		switch s[i] {
		case 'i':
			v++
		case 'd':
			v--
		case 's':
			v *= v
		case 'o':
			if v < 0 || v > 255 {
				return nil
			}
			b = append(b, byte(v))
		}
		if v == 256 || v < 0 {
			v = 0
		}
	}
	if !Readable(b) || len(b) < 2 {
		return nil
	}
	return []string{string(b)}
}

func encodeDeadfish(s string) string {
	var o strings.Builder
	v := 0
	for _, c := range []byte(s) {
		for v < int(c) {
			o.WriteByte('i')
			v++
		}
		for v > int(c) {
			o.WriteByte('d')
			v--
		}
		o.WriteByte('o')
	}
	return o.String()
}

// decodeWhitespace runs the parts of Whitespace that printing needs, and reads
// plain tabs and spaces as bits when it isn't a program.
func decodeWhitespace(s string) []string {
	s = strings.ReplaceAll(s, "\r", "")
	var o strings.Builder
	for _, c := range s {
		switch c {
		case ' ', '\t', '\n':
			o.WriteRune(c)
		default:
			return nil // comments would hide what it is
		}
	}
	p := o.String()
	if len(p) < 14 {
		return nil
	}
	if out := runWhitespace(p); out != "" {
		return []string{out}
	}
	p = strings.ReplaceAll(p, "\n", "")
	for _, m := range []*strings.Replacer{strings.NewReplacer(" ", "0", "\t", "1"), strings.NewReplacer(" ", "1", "\t", "0")} {
		for _, b := range rawBinary(m.Replace(p)) {
			if Readable(b) {
				return []string{string(b)}
			}
		}
	}
	return nil
}

func runWhitespace(p string) string {
	var stack []int
	var out []byte
	i := 0
	number := func() int {
		v, neg := 0, i < len(p) && p[i] == '\t'
		for i++; i < len(p) && p[i] != '\n'; i++ {
			v *= 2
			if p[i] == '\t' {
				v++
			}
		}
		i++
		if neg {
			return -v
		}
		return v
	}
	for i < len(p) {
		switch {
		case strings.HasPrefix(p[i:], "  "):
			i += 2
			stack = append(stack, number())
		case strings.HasPrefix(p[i:], " \n "):
			i += 3
			if len(stack) == 0 {
				return ""
			}
			stack = append(stack, stack[len(stack)-1])
		case strings.HasPrefix(p[i:], "\t\n  "), strings.HasPrefix(p[i:], "\t\n \t"):
			if len(stack) == 0 {
				return ""
			}
			v := stack[len(stack)-1]
			stack = stack[:len(stack)-1]
			if p[i+3] == ' ' {
				out = append(out, string(rune(v))...)
			} else {
				out = append(out, inDigits(v)...)
			}
			i += 4
		case strings.HasPrefix(p[i:], "\n\n\n"):
			i = len(p)
		default:
			return ""
		}
	}
	if !Readable(out) {
		return ""
	}
	return string(out)
}

func inDigits(v int) string {
	if v < 0 {
		return "-" + inDigits(-v)
	}
	if v < 10 {
		return string(rune('0' + v))
	}
	return inDigits(v/10) + string(rune('0'+v%10))
}

func encodeWhitespace(s string) string {
	var o strings.Builder
	for _, c := range []byte(s) {
		o.WriteString("   ")
		for i := 6; i >= 0; i-- {
			o.WriteString([2]string{" ", "\t"}[c>>i&1])
		}
		o.WriteString("\n\t\n  ")
	}
	return o.String() + "\n\n\n"
}

const malbolgeSwap = `5z]&gqtyfr$(we4{WP)H-Zn,[%\3dL+Q;>U!pJS72FhOA1CB6v^=I_0/8|jsb9m<.TVac` + "`" + `uY*MK'X~xDl}REokN:#?G"i@`

// decodeMalbolge runs a program that needs no input.
func decodeMalbolge(s string) []string {
	if len(s) < 20 || s[0] < 33 || !strings.ContainsRune("\x04\x05\x17\x27\x28\x3e\x44\x51", rune(s[0]%94)) {
		return nil
	}
	p := squash2(s)
	if len(p) < 20 || len(p) > 20_000 {
		return nil
	}
	const size = 59049
	mem := make([]int, 0, size)
	for i := range len(p) {
		if p[i] < 33 || p[i] > 126 || !strings.ContainsRune("\x04\x05\x17\x27\x28\x3e\x44\x51", rune((int(p[i])+i)%94)) {
			return nil
		}
		mem = append(mem, int(p[i]))
	}
	crazy := func(x, y int) int {
		r, pow := 0, 1
		for range 10 {
			r += [3][3]int{{1, 0, 0}, {1, 0, 2}, {2, 2, 1}}[y%3][x%3] * pow
			x, y, pow = x/3, y/3, pow*3
		}
		return r
	}
	for len(mem) < size {
		mem = append(mem, crazy(mem[len(mem)-2], mem[len(mem)-1]))
	}
	a, c, d := 0, 0, 0
	var out []byte
	for range 2_000_000 {
		if mem[c] < 33 || mem[c] > 126 {
			break
		}
		switch (mem[c] + c) % 94 {
		case 4:
			c = mem[d]
		case 5:
			out = append(out, byte(a))
		case 23:
			return nil // wants input
		case 39:
			mem[d] = mem[d]/3 + mem[d]%3*19683
			a = mem[d]
		case 40:
			d = mem[d]
		case 62:
			mem[d] = crazy(a, mem[d])
			a = mem[d]
		case 81:
			if Readable(out) {
				return []string{string(out)}
			}
			return nil
		}
		if mem[c] >= 33 && mem[c] <= 126 {
			mem[c] = int(malbolgeSwap[mem[c]-33])
		}
		c, d = (c+1)%size, (d+1)%size
		if len(out) > 1<<14 {
			break
		}
	}
	if len(out) > 1 && Readable(out) {
		return []string{string(out)}
	}
	return nil
}

// Known is a format DecryptOr can name but not undo.
type Known struct {
	Name, Note string
	Rows       [][2]string // details worth listing
	Link       string      // where to look it up
}

var hashShapes = []struct {
	re   *regexp.Regexp
	name string
}{
	{regexp.MustCompile(`^\$2[aby]?\$\d\d\$[./A-Za-z0-9]{53}$`), "a bcrypt password hash"},
	{regexp.MustCompile(`^\$argon2(id|i|d)\$`), "an Argon2 password hash"},
	{regexp.MustCompile(`^\$1\$[^$]{0,8}\$[./A-Za-z0-9]{22}$`), "an MD5-crypt password hash"},
	{regexp.MustCompile(`^\$5\$[^$]+\$`), "a SHA-256-crypt password hash"},
	{regexp.MustCompile(`^\$6\$[^$]+\$`), "a SHA-512-crypt password hash"},
	{regexp.MustCompile(`^\*[0-9A-F]{40}$`), "a MySQL password hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`), "a UUID, an ID with no message in it"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{32}$`), "an MD5 or NTLM hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{40}$`), "a SHA-1 hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{56}$`), "a SHA-224 hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{64}$`), "a SHA-256 hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{96}$`), "a SHA-384 hash"},
	{regexp.MustCompile(`^(?i)[0-9a-f]{128}$`), "a SHA-512 hash"},
}

// spamLines are sentences that spammimic.com builds its spam from, with whatever
// words it chose between them.
var spamLines = func() (out []*regexp.Regexp) {
	for _, s := range []string{
		`^dear [a-z -]{3,40} [,;:!.] `, `especially for you - this`, `we will comply with all removal requests`, `this mail is being sent in compliance with senate bill \d+`,
		`this is not unsolicited bulk mail`, `this is a legitimate business proposal`, `this is not a get rich (quick )?scheme`, `why work for somebody else when you can become rich`,
		`have you ever noticed`, `your chance to capitalize on this`, `we will help you `, `you can begin at absolutely no cost to you`, `but don't believe us`, `tried us and says`,
		`we are licensed to operate in all states`, `we assure you that we operate within all applicable laws`, `because the internet operates on "internet time"`, `sign up a friend and`,
		`if you no longer wish to receive our publications simply reply with a subject`, `your email address has been submitted to us indicating your interest`, `thank-you for your serious consideration of our offer`,
	} {
		out = append(out, regexp.MustCompile(s))
	}
	return
}()

func recogniseSpam(s string) *Known {
	if len(s) < 60 || len(s) > 100_000 || !strings.Contains(s, "ear ") && !strings.Contains(s, "mail") {
		return nil
	}
	low, n := strings.NewReplacer("“", `"`, "”", `"`, "’", "'").Replace(strings.ToLower(strings.Join(strings.Fields(s), " "))), 0
	for _, re := range spamLines {
		if re.MatchString(low) {
			n++
		}
	}
	// Spam that people wrote has some of these too, but not with a space before the full stop.
	if n >= 3 || n == 2 && strings.Contains(low, " .") {
		return &Known{Name: "Spammimic", Note: "A message is hidden in this spam. How it is hidden is secret, so only spammimic.com can bring it out"}
	}
	return nil
}

// Recognise names formats that carry no recoverable text, or that need another
// program.
func Recognise(s string) *Known {
	s = strings.TrimSpace(s)
	for _, h := range hashShapes {
		if h.re.MatchString(s) {
			note := "Hashes only work one way, so there is nothing to decode. The only way back is guessing the input."
			if strings.Contains(h.name, "UUID") {
				note = "It's an identifier rather than a message."
			}
			return &Known{Name: h.name, Note: note}
		}
	}
	if k := recogniseSpam(s); k != nil {
		return k
	}
	if b := recogniseBook(s); b != nil {
		return b
	}
	squashed := squash2(s)
	switch {
	case len(squashed) > 60 && strings.Trim(squashed, "[]()!+") == "":
		return &Known{Name: "JSFuck", Note: "This is a JavaScript program written with six symbols. A JavaScript engine has to run it."}
	case strings.Contains(s, "ﾟωﾟ") || strings.Contains(s, "(ﾟДﾟ)"):
		return &Known{Name: "AAEncode", Note: "This is a JavaScript program written with faces. A JavaScript engine has to run it."}
	case strings.HasPrefix(squashed, "$=~[];") || strings.Contains(squashed, "=~[];") && strings.Contains(squashed, "___:++"):
		return &Known{Name: "JJEncode", Note: "This is a JavaScript program written with symbols. A JavaScript engine has to run it."}
	case strings.Contains(s, "-----BEGIN PGP MESSAGE-----"):
		return &Known{Name: "a PGP message", Note: "Only the private key it was sent to can open it."}
	case strings.Contains(s, "PRIVATE KEY-----"):
		return &Known{Name: "a private key", Note: "It's a key rather than a message. Keep it to yourself."}
	case strings.HasPrefix(s, "U2FsdGVkX1"):
		return &Known{Name: "OpenSSL or CryptoJS encryption", Note: "This is modern encryption with a password. Without the password it can't be opened."}
	}
	return nil
}
