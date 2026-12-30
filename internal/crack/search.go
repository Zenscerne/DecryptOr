package crack

import (
	"container/heap"
	"fmt"
	"math"
	"regexp"
	"slices"
	"sort"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"

	"decryptor/internal/cipher"
	"decryptor/internal/lang"
)

// stopAt is the score at which there is no point looking further.
const stopAt = 5

// beyondDoubt ends a search in the middle of a pass.
const beyondDoubt = 12

type Report struct {
	Results []Result
	// Peeled is how far decoding got, for when the last step isn't solved.
	Peeled *Result
	// Known is set for formats that can be named but not decoded, such as hashes.
	Known *cipher.Known
	// Guesses say what the text could be when it isn't solved.
	Guesses []Guess
	// Readings are for a message too short to settle: what the likeliest keys make of it.
	Readings []Result
}

// node is a text somewhere along the way.
type node struct {
	text  string
	steps []Step
	cost  float64 // log10 prior of this route
	proof float64 // evidence from the decoding itself: wrong bytes are rarely all printable
	inner bool    // decodes further, so it isn't an answer itself
	moved int     // simple ciphers applied in a row without decoding anything
	bends int     // simple ciphers applied in all
	later bool    // already decoded; the simple ciphers are still to try
	sure  bool    // an encoding fits so well that only the user's keys are
}

func (n node) promise() float64 {
	if n.later {
		return n.cost + 0.5*n.proof - 1.5
	}
	return n.cost + 0.5*n.proof
}

func (n node) then(op, text string, cost, proof float64) node {
	return node{text: text, cost: n.cost + cost, proof: n.proof + proof, bends: n.bends,
		steps: append(append([]Step(nil), n.steps...), Step{op, text})}
}

type queue []node

func (q queue) Len() int           { return len(q) }
func (q queue) Less(i, j int) bool { return q[i].promise() > q[j].promise() }
func (q queue) Swap(i, j int)      { q[i], q[j] = q[j], q[i] }
func (q *queue) Push(x any)        { *q = append(*q, x.(node)) }
func (q *queue) Pop() any {
	o := *q
	x := o[len(o)-1]
	*q = o[:len(o)-1]
	return x
}

// searcher explores texts in order of promise: decode one, look at what comes
// out, and carry on from whatever looks most like progress.
type searcher struct {
	opt     Options
	todo    queue
	seen    map[string]bool
	results []Result
	peeled  []node
}

// Solve works out how text was made and undoes it.
func Solve(text string, opt Options) Report {
	lang.Load()
	if opt.Progress == nil {
		opt.Progress = func(string) {}
	}
	if opt.Alphabet == nil {
		opt.Alphabet = cipher.Standard
	}
	if opt.MaxDepth <= 0 {
		opt.MaxDepth = 30
	}
	if opt.MaxKey <= 0 {
		opt.MaxKey = 26
	}
	if opt.Timeout <= 0 {
		opt.Timeout = 3 * time.Second
	}
	if opt.CrackTime <= 0 {
		opt.CrackTime = 15 * time.Second
		if opt.Deep {
			opt.CrackTime = 10 * time.Minute
		}
	}
	if len(opt.Ciphers) > 0 {
		return Report{Results: solveNamed(text, opt)}
	}

	if k := cipher.Recognise(text); k != nil && k.Name == "Spammimic" { // it reads like English, so nothing else would stop at it
		return Report{Known: k}
	}

	if plainFlag(text) {
		return Report{Results: []Result{{Kind: "flag", Plain: text, Score: 9}}}
	}

	if !opt.Deep && !opt.full && len(opt.Crib) == 0 && len(opt.Keys) == 0 {
		if r, ok := fastSolve(text, opt.MaxDepth); ok {
			r.Words = wordsOf(r)
			return Report{Results: []Result{r}}
		}
	}

	s := &searcher{opt: opt, seen: map[string]bool{text: true}}
	opt.Progress("decoders")
	s.decode(node{text: text})
	rep := Report{}
	if !s.solved() {
		rep.Known = cipher.Recognise(text)
	}
	if !s.solved() && !opt.DecodeOnly && rep.Known == nil {
		s.bruteForce(node{text: text})
	}
	rep.Results = tidy(s.results)
	for _, n := range s.peeled {
		if n.proof >= 0.7 && (rep.Peeled == nil || n.promise() > rep.Peeled.Score) {
			rep.Peeled = &Result{Steps: n.steps, Plain: n.text, Score: n.promise()}
		}
	}
	if !s.solved() {
		rep.Guesses = Identify(text)
		if v, _ := Judge(rep.Results); v <= Possible && rep.Known == nil && !opt.DecodeOnly && fewLetters(text) && (rep.Peeled == nil || rep.Peeled.Score < 0) {
			o := opt
			o.Ciphers = []string{"vigenere"}
			// A key of one letter is a Caesar shift, which has been tried.
			rep.Readings = slices.DeleteFunc(solveNamed(text, o), func(r Result) bool { return len(r.Key) < 2 })
		}
	}
	return rep
}

// fewLetters is true for a word or two of cipher text, and not for a code that
// happens to use letters.
func fewLetters(text string) bool {
	l := cipher.Letters(text)
	if len(l) < 4 || len(l) > shortText || strings.IndexFunc(text, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsSpace(r) }) >= 0 {
		return false
	}
	kinds := map[rune]bool{}
	for _, w := range strings.Fields(text) {
		if w != strings.ToUpper(w) && w[1:] != strings.ToLower(w[1:]) { // capitals inside a word are a sign of Base64
			return false
		}
		for _, c := range strings.ToUpper(w) {
			kinds[c] = true
		}
	}
	return len(kinds) > 3
}

func (s *searcher) solved() bool {
	if s.opt.Deep {
		return false
	}
	for _, r := range s.results {
		if r.Score >= stopAt && r.Kind != "code" && !scrambled(r.letters) {
			return true
		}
	}
	return false
}

func (s *searcher) decode(root node) {
	end := time.Now().Add(s.opt.Timeout)
	heap.Push(&s.todo, root)
	for count := 0; len(s.todo) > 0 && count < 4000 && time.Now().Before(end) && !s.opt.stopped(); count++ {
		n := heap.Pop(&s.todo).(node)
		if n.later {
			if !n.sure {
				s.disguises(n)
			}
			s.keyed(n)
			if s.solved() {
				return
			}
			continue
		}
		found := s.unwrap(&n)
		text := cipher.Readable([]byte(n.text))
		if len(n.steps) > 0 && n.proof > 0 && !n.inner && text {
			s.peeled = append(s.peeled, n)
		}
		if !n.inner {
			s.judge(n)
		}
		if s.solved() {
			return
		}
		// A clean decoding makes other explanations of the same text unlikely,
		// so the simple ciphers wait their turn behind it.
		// Keys the user gave are always worth a try.
		if (!found || len(s.opt.Keys) > 0) && len(n.steps) < s.opt.MaxDepth && (text || fileType(n.text) == "") {
			// They also wait until whatever just came out has been looked at.
			n.later, n.sure = true, found
			heap.Push(&s.todo, n)
		}
	}
}

// unwrap queues every encoding that fits. It reports whether one fits so well
// that nothing else needs trying.
func (s *searcher) unwrap(n *node) bool {
	if len(n.steps) >= s.opt.MaxDepth {
		return false
	}
	best := 0.0
	for _, m := range decodings(*n) {
		best = math.Max(best, m.proof-n.proof)
		if s.seen[m.text] {
			continue
		}
		s.seen[m.text] = true
		heap.Push(&s.todo, m)
	}
	if best > 1.5 || best > 0.9 && !mostlyLetters(n.text) {
		n.inner = true
	}
	return best >= 3
}

// decodings lists what each encoding makes of a text.
func decodings(n node) []node {
	var out []node
	text := strings.TrimSpace(n.text)
	shape := cipher.ShapeOf(n.text)
	limit := information(text)
	for i := range cipher.Encodings {
		e := &cipher.Encodings[i]
		if !e.Fits(shape) {
			continue
		}
		in := text
		if e.Raw != nil && !cipher.Readable([]byte(n.text)) {
			in = n.text // binary data: spaces at the ends mean something
		}
		if e.Name == "whitespace" || e.Name == "bwt" || e.Name == "invisible" {
			in = n.text
		}
		readings := e.Decode(in)
		for alt, d := range readings {
			if len(strings.TrimSpace(d)) < 2 || d == n.text {
				continue
			}
			op := e.Name
			if alt > 0 {
				op += fmt.Sprintf(" #%d", alt+1)
			}
			cost := e.Cost - 0.2 - 0.4*float64(alt)
			out = append(out, n.then(op, d, cost, math.Min(limit, proofOf(e, in, d))))
		}
		if e.Raw == nil || len(readings) > 0 {
			continue
		}
		// Bytes that aren't text can still be compressed data, a file, or XORed.
		for _, b := range e.Raw(in) {
			if len(b) >= 4 && packed(string(b)) {
				out = append(out, n.then(e.Name, string(b), e.Cost-0.2, 8))
				break
			}
			if len(b) >= 8 && e.Cost >= -0.2 {
				out = append(out, n.then(e.Name, string(b), e.Cost-1, 0))
				break
			}
		}
	}
	return out
}

// proofOf is how surprising it would be for this decoding to work by accident.
// information is the most that decoding a text could prove. A row of dots can be
// decoded into anything without that meaning much.
func information(s string) float64 {
	if len(s) > 600 {
		s = s[:600]
	}
	var c [256]float64
	for i := range len(s) {
		c[s[i]]++
	}
	h := 0.0
	for _, x := range c {
		if x > 0 {
			h -= x * (log10Of(int(x)) - log10Of(len(s)))
		}
	}
	return 0.6 * h
}

// oneCase is true for plenty of letters that are all capitals or all small.
func oneCase(s string) bool {
	return len(cipher.Letters(s)) >= 16 && (strings.ToUpper(s) == s || strings.ToLower(s) == s)
}

func proofOf(e *cipher.Encoding, in, out string) float64 {
	n := float64(min(len(out), len(in))) // unpacking a lot from a little proves little
	switch {
	case e.Name == "bwt":
		return 1 // anything with one $ in it can be read this way
	case (e.Name == "base64" || e.Name == "base58" || e.Name == "base62" || e.Name == "base91" || e.Name == "base85") && oneCase(in):
		return 0.03 * n // these mix capitals and small letters
	case e.Name == "elements" && strings.ContainsAny(in, "0123456789"):
		return 0.05 * n // small numbers always name some element
	case e.Proof > 0:
		return min(40, e.Proof*float64(min(len([]rune(in)), len(out))))
	case e.Name == "gzip" || e.Name == "zlib" || e.Name == "jwt" || e.Name == "utf16":
		return 10
	case e.Name == "url":
		return float64(strings.Count(in, "%"))
	case e.Name == "html":
		return float64(strings.Count(in, "&"))
	case e.Name == "quoted-printable" && !mostlyLetters(in) && 6*strings.Count(in, "=") < len(in):
		return -2 // a stray = among symbols; real text in this form is mostly readable
	case e.Name == "unicode" || e.Name == "quoted-printable":
		return 1.5 * float64(max(1, strings.Count(in, "\\")+strings.Count(in, "=")+strings.Count(in, "U+")))
	case e.Raw != nil: // 95 of 256 byte values are printable
		if len(out) < 8 && strings.IndexFunc(out, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) < 0 {
			return 0 // a few marks say nothing
		}
		ascii := 0.0
		for i := range len(out) {
			if out[i] < 128 {
				ascii++
			}
		}
		return 0.43 * min(ascii, n)
	case e.Name == "bacon" && strings.Trim(strings.ToUpper(in), "AB01 \r\n") != "":
		return -2.5 // any text with capitals in it can be read this way
	case strings.HasSuffix(e.Name, "-joined"):
		return 0.02 * n // nearly any digits can be split somehow
	case e.Name == "tapcode" && !strings.ContainsAny(in, " \n12345"):
		return 0.05 * n // short runs of two symbols are nothing special
	case e.Name == "quadoo" || strings.HasPrefix(e.Name, "braille-numbers"):
		// The three ways to read the same numbers are told apart by which gives letters.
		if l := float64(len(cipher.Letters(out))); l < float64(len(strings.ReplaceAll(out, " ", ""))) {
			return 0.25 * l * l / n
		}
		return max(0.25*n, 0.6*cipher.DotNumbers(in))
	case e.Name == "nato":
		return 3 * float64(len(strings.Fields(in)))
	case e.Name == "braille":
		return n
	}
	return 0.25 * n
}

// ---- recognising an answer ----

var (
	linkLike = regexp.MustCompile(`^(?i)(https?://|www\.)[^\s]+$|^(?i)[a-z0-9-]+(\.[a-z0-9-]+)*\.(com|org|net|io|gg|co|uk|dev|xyz|app|me|tv|edu|gov)(/[^\s]*)?$`)
	flagLike = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]{1,15}\{[ -z|~]{3,}\}$`)
	mailLike = regexp.MustCompile(`^[\w.+-]+@[\w-]+(\.[\w-]+)+$`)
)

// judge records a text as a possible answer.
func (s *searcher) judge(n node) { s.judgeAs(n, n.text) }

// judgeAs scores a tidied version of the text, such as Playfair without its
// filler letters.
func (s *searcher) judgeAs(n node, read string) {
	text := strings.TrimSpace(read)
	r := Result{Steps: n.steps, Plain: n.text, letters: cipher.Letters(text)}
	if len(s.opt.Crib) > 0 && !contains(r.letters, cipher.Letters(s.opt.Crib)) {
		return
	}
	switch {
	case !cipher.Readable([]byte(n.text)):
		if r.Kind = fileType(n.text); r.Kind == "" || r.Kind == "compressed data" {
			return
		}
		r.Plain, r.Score = n.text, n.cost+n.proof
	case isLink(text):
		r.Kind, r.Score = "link", n.cost+n.proof+3
		if strings.Contains(text, "://") {
			r.Score += 4
		}
	case isMail(text):
		r.Kind, r.Score = "email address", n.cost+n.proof+3
	case isFlag(text):
		r.Kind, r.Score = "flag", n.cost+n.proof+4
		if !flagName(text[:strings.IndexByte(text, '{')]) {
			r.Kind, r.Score = "code", min(n.cost+n.proof, 2)
		}
	case mostlyLetters(text):
		r.Score = readability(text) + n.cost
		if k := len(n.steps); k == 1 && n.proof > 4 && (n.steps[0].Op == "quadoo" || strings.HasPrefix(n.steps[0].Op, "braille-numbers")) {
			r.Score = max(r.Score, .5+r.Score/20) // the numbers can hardly be anything else, even when it's a name
		}
	case len(n.steps) == 0:
		return
	default: // numbers and codes: only the decoding speaks for them
		if n.proof <= 0 || strings.IndexFunc(text, func(r rune) bool { return unicode.IsLetter(r) || unicode.IsDigit(r) }) < 0 {
			return
		}
		for _, st := range n.steps { // a disguise could turn anything into a "code"
			op, _, _ := strings.Cut(st.Op, " ")
			if cipher.EncodingNamed(op) == nil {
				return
			}
		}
		r.Kind = "code"
		r.Score = min(n.cost+n.proof-1.5, 2.5)
		if len(text) > 40 {
			r.Score = min(r.Score, -0.5) // more likely another layer than an answer
		}
		for _, c := range text {
			if !unicode.IsLetter(c) && !unicode.IsDigit(c) && !strings.ContainsRune(" -_./:,\n", c) {
				r.Score -= 0.6
			}
		}
	}
	s.results = append(s.results, r)
}

// flagName recognises what CTF events put in front of the braces.
// These three rule nearly everything out before paying for a pattern match.
func isLink(s string) bool {
	return len(s) < 2000 && strings.IndexByte(s, '.') > 0 && !strings.ContainsAny(s, " \n") && linkLike.MatchString(s)
}

func isMail(s string) bool {
	return len(s) < 300 && strings.IndexByte(s, '@') > 0 && !strings.ContainsAny(s, " \n") && mailLike.MatchString(s)
}

func isFlag(s string) bool {
	return len(s) > 4 && s[len(s)-1] == '}' && strings.IndexByte(s, '{') > 0 && flagLike.MatchString(s)
}

func flagName(s string) bool {
	s = strings.ToLower(s)
	return strings.Contains(s, "flag") || strings.Contains(s, "ctf") || s == "htb" || s == "thm" || s == "key"
}

// readability compares how well a text reads as English with random letters.
func readability(text string) float64 {
	b := newBoard(text, Options{})
	if len(b.ct) == 0 {
		return -20
	}
	return b.plain(b.ct) + b.base - 0.5*float64(oddities(text)) - clumps(text) + direction(text)
}

// direction looks for signs that a text runs the right way: a capital at the
// start, and a full stop at the end rather than the beginning.
func direction(text string) float64 {
	t := strings.TrimSpace(text)
	v := 0.0
	start, _ := utf8.DecodeRuneInString(t)
	end, _ := utf8.DecodeLastRuneInString(t)
	if len(t) > 3 && strings.ContainsFunc(t, unicode.IsLower) {
		first, last := unicode.IsUpper(start), unicode.IsUpper(end)
		if first && !last {
			v++
		} else if last && !first {
			v--
		}
	}
	if len(t) > 3 {
		if strings.ContainsRune(".!?", end) {
			v += 0.7
		}
		if strings.ContainsRune(".!?,", start) {
			v--
		}
	}
	return v
}

// clumps penalises symbols inside words, which real text hardly ever has.
func clumps(text string) float64 {
	n := 0
	plain := true
	for i := 0; i < len(text) && plain; i++ {
		plain = text[i] < 128
	}
	if plain { // the usual case, without converting
		letter := func(c byte) bool { return c|0x20 >= 'a' && c|0x20 <= 'z' }
		for i := 1; i+1 < len(text); i++ {
			if c := text[i]; !letter(c) && c != ' ' && letter(text[i-1]) && letter(text[i+1]) && !strings.ContainsRune("'-./_\n\r\t", rune(c)) {
				n++
			}
		}
		return 1.5 * float64(n)
	}
	r := []rune(text)
	for i := 1; i+1 < len(r); i++ {
		if unicode.IsLetter(r[i-1]) && unicode.IsLetter(r[i+1]) && !unicode.IsLetter(r[i]) && !unicode.IsSpace(r[i]) &&
			!strings.ContainsRune("'’-./_\n", r[i]) {
			n++
		}
	}
	return 1.5 * float64(n)
}

// oddities counts symbols that are rare in codes, links and numbers.
func oddities(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsLetter(r) && !unicode.IsDigit(r) && !unicode.IsSpace(r) && !strings.ContainsRune("/:.-_?=&,!'\"()", r) {
			n++
		}
	}
	return n
}

func symbols(s string) int {
	n := 0
	for _, r := range s {
		if !unicode.IsLetter(r) && !unicode.IsSpace(r) {
			n++
		}
	}
	return n
}

func mostlyLetters(s string) bool {
	l := len(cipher.Letters(s))
	return l >= 2 && float64(l) >= 0.7*float64(l+symbols(s))
}

// coded is true for one unbroken run with digits in it, like Base64.
func coded(s string) bool {
	s = strings.TrimSpace(s)
	if strings.ContainsAny(s, "0123456789") {
		return !strings.ContainsAny(s, " \n")
	}
	// Trifid writes its 27th letter as +, always among capitals.
	return !strings.ContainsAny(s, " \n") && strings.ContainsAny(s, "+/=") && strings.ToUpper(s) != s
}

var magics = []struct{ start, name string }{
	{"\x1f\x8b", "compressed data"}, {"x\x9c", "compressed data"}, {"x\x01", "compressed data"}, {"x\xda", "compressed data"}, {"x^", "compressed data"},
	{"\x89PNG", "PNG image"}, {"\xff\xd8\xff", "JPEG image"}, {"GIF8", "GIF image"}, {"%PDF", "PDF document"}, {"PK\x03\x04", "ZIP file"},
	{"RIFF", "WAV or WebP file"}, {"OggS", "OGG audio"}, {"ID3", "MP3 audio"}, {"7z\xbc\xaf", "7-Zip file"}, {"Rar!", "RAR file"},
	{"BM", ""}, {"\x7fELF", "Linux program"}, {"SQLite format 3", "SQLite database"},
}

func fileType(s string) string {
	for _, m := range magics {
		if strings.HasPrefix(s, m.start) {
			return m.name
		}
	}
	return ""
}

// packed is true for binary data worth another look.
func packed(s string) bool {
	switch k := fileType(s); k {
	case "compressed data":
		return len(cipher.EncodingNamed("gzip").Raw(s)) > 0 || len(cipher.EncodingNamed("zlib").Raw(s)) > 0
	case "":
		return len(s) >= 6 && strings.Count(s, "\x00")*2 >= len(s)-2 && len(s)%2 == 0 // UTF-16
	}
	return true
}

// ---- simple ciphers ----

// variant is one way of undoing a simple cipher.
type variant struct {
	op   string
	text string
	cost float64
}

// variants undoes every simple cipher with every key it can have.
func variants(text string, want func(string) bool) []variant {
	var out []variant
	letters := cipher.Letters(text)
	add := func(op, t string, cost float64) {
		if t != text {
			out = append(out, variant{op, t, cost})
		}
	}
	mono := func(op string, m cipher.Map, cost float64) {
		add(op, cipher.Overlay(text, m.Apply(letters)), cost)
	}
	hasDigit := strings.ContainsAny(text, "0123456789")
	runes := []rune(text)
	if len(letters) > 0 {
		if want("caesar") {
			for k := 1; k < 26; k++ {
				cost := -0.7 - math.Log10(25)
				if k == 13 {
					cost = -0.8 // ROT13 is far more common than any other shift
				}
				mono(fmt.Sprintf("caesar %d", k), cipher.CaesarMap(k), cost)
			}
		}
		if want("atbash") {
			mono("atbash", cipher.AtbashMap(), -1)
		}
		if want("affine") {
			for a := 3; a < 26; a += 2 {
				for k := 0; k < 26 && a != 13; k++ {
					if a != 25 || k != 25 {
						mono(fmt.Sprintf("affine %dx+%d", a, k), cipher.AffineMap(a, k), -1.7-math.Log10(286))
					}
				}
			}
		}
		if want("swapcase") && len(runes) > 11 && !strings.ContainsAny(text, " ") {
			add("swapcase", cipher.SwapCase(text), -2)
		}
	}
	if want("rot18") && hasDigit {
		add("rot18", cipher.ROT18(text), -2.2)
	}
	if want("leet") && hasDigit && len(letters) > 0 {
		add("leet", cipher.UnLeet(text), -1.5)
	}
	if want("rot47") {
		add("rot47", cipher.ROT47(text), -1.3)
	}
	if want("ascii-shift") {
		for k := 1; k < 95; k++ {
			add(fmt.Sprintf("ascii-shift %d", k), cipher.AsciiShift(text, k), -1.8-math.Log10(94))
		}
	}
	if want("xor") {
		for k := 1; k < 256; k++ {
			if t := cipher.XOR(text, []byte{byte(k)}); cipher.Readable([]byte(t)) {
				add(fmt.Sprintf("xor 0x%02X", k), t, -1.5-math.Log10(255))
			}
		}
	}
	if want("keyboard") {
		for _, k := range cipher.KeyboardKeys {
			t, _ := cipher.Keyboard(text, k, false)
			cost := -2.7
			if strings.Contains(k, "-") && !strings.Contains(k, "qwerty") {
				cost = -3.7
			}
			add("keyboard "+k, t, cost)
		}
	}
	if want("reverse") {
		add("reverse", cipher.ReverseText(text), -1.2)
	}
	if want("reverse-words") && strings.Contains(text, " ") {
		add("reverse-words", cipher.ReverseWords(text), -2.4)
	}
	n := len(runes)
	if want("railfence") {
		for rails := 2; rails <= min(20, n-1); rails++ {
			for off := range 2*rails - 2 {
				op, cost := fmt.Sprintf("railfence %d", rails), -1.2-math.Log10(19)
				if off > 0 {
					op += fmt.Sprintf(" offset %d", off)
					cost -= 1 + math.Log10(float64(2*rails-2))
				}
				add(op, cipher.RailText(text, rails, off, false), cost)
			}
		}
	}
	if want("scytale") {
		for k := 2; k <= min(40, n/2); k++ {
			add(fmt.Sprintf("scytale %d", k), cipher.Scytale(text, k, false), -1.4-math.Log10(39))
		}
	}
	return out
}

// disguises tries the simple ciphers on a text. Some may give the answer; some
// may turn it into an encoding that wasn't visible before.
func (s *searcher) disguises(n node) {
	if n.moved >= 2 || n.bends >= 3 {
		return
	}
	all := func(string) bool { return true }
	lettersOnly := symbols(n.text) == 0 && (strings.ToUpper(n.text) == n.text || strings.Contains(strings.TrimSpace(n.text), " "))
	score := func(from node, vs []variant) {
		type scored struct {
			v variant
			q float64
		}
		var good []scored
		for _, v := range vs {
			// Rough check first; the full one is much slower.
			l := cipher.Letters(v.text)
			q := lang.Chars(l[:min(400, len(l))]) + 1.415*float64(min(400, len(l))) + v.cost + from.cost
			if i := strings.IndexByte(v.text, '{'); i > 0 && flagName(v.text[:i]) {
				q += 100 // always worth the full check
			}
			if q > -6 && mostlyLetters(v.text) || isLink(v.text) || isFlag(v.text) {
				good = append(good, scored{v, q})
			}
		}
		sort.Slice(good, func(i, j int) bool { return good[i].q > good[j].q })
		for _, g := range good[:min(60, len(good))] {
			s.judge(from.then(g.v.op, g.v.text, g.v.cost, 0))
		}
	}
	if !cipher.Readable([]byte(n.text)) {
		all = func(c string) bool { return c == "xor" }
	}
	vs := variants(n.text, all)
	if !cipher.Readable([]byte(n.text)) || len(n.steps) > 0 && !mostlyLetters(n.text) {
		vs = append(vs, xorKeys(n.text)...)
	}
	score(n, vs)
	if s.solved() {
		return
	}

	// Two in a row: rearranged letters that were also shifted.
	if mostlyLetters(n.text) && len(n.text) <= 2000 {
		mono := func(c string) bool { return c == "caesar" || c == "atbash" || c == "affine" }
		for _, v := range vs {
			name, _, _ := strings.Cut(v.op, " ")
			if (name == "reverse" || name == "reverse-words" || name == "scytale" || name == "railfence" && !strings.Contains(v.op, "offset")) && v.cost > -3.2 {
				m := n.then(v.op, v.text, v.cost, 0)
				score(m, variants(v.text, mono))
			}
		}
	}

	// Does undoing one reveal an encoding?
	if lettersOnly {
		return
	}
	var reveal func(from node, vs []variant)
	reveal = func(from node, vs []variant) {
		for _, v := range vs {
			m := from.then(v.op, v.text, v.cost, 0)
			m.moved, m.bends = from.moved+1, from.bends+1
			s.revealed(n, m)
		}
	}
	reveal(n, vs)
	for _, v := range vs {
		if v.op == "reverse" || v.op == "swapcase" {
			m := n.then(v.op, v.text, v.cost, 0)
			reveal(m, variants(v.text, func(c string) bool { return c == "caesar" || c == "atbash" || c == "rot47" || c == "swapcase" }))
		}
	}
}

// ---- ciphers with a key the user supplied ----

func (s *searcher) keyed(n node) {
	if len(s.opt.Keys) == 0 {
		return
	}
	s.withKeys(n)
	if mostlyLetters(n.text) {
		s.withKeys(n.then("reverse", cipher.ReverseText(n.text), -1.2, 0))
	}
}

func (s *searcher) withKeys(n node) {
	text := cipher.Readable([]byte(n.text))
	for _, k := range s.opt.Keys {
		for _, v := range keyedVariants(n.text, k, s.opt.Keys, func(c string) bool { return text || c == "xor" }) {
			m := n.then(v.op, v.text, v.cost, 0)
			read := v.text
			if strings.HasPrefix(v.op, "playfair") {
				read = cipher.Text(cipher.StripFillers(cipher.Letters(read)))
			}
			s.judgeAs(m, read)
			s.revealed(n, m)
		}
	}
}

// revealed queues encodings that only show up in m, a rewritten form of n.
// Escapes such as %41 are left out: scrambled symbols contain those by chance.
func (s *searcher) revealed(n, m node) {
	for _, d := range decodings(m) {
		op, _, _ := strings.Cut(d.steps[len(d.steps)-1].Op, " ")
		if op == "quoted-printable" || op == "unicode" || op == "html" || op == "url" {
			continue
		}
		if d.promise() > n.promise()+0.5 && !s.seen[d.text] {
			s.seen[d.text] = true
			heap.Push(&s.todo, d)
		}
	}
}

func keyedVariants(text, key string, all []string, want func(string) bool) []variant {
	var out []variant
	add := func(name, args string, p cipher.Params, cost float64) {
		if !want(name) {
			return
		}
		if t, err := cipher.Convert(name, text, key, p, false); err == nil && t != text && cipher.Readable([]byte(t)) {
			out = append(out, variant{strings.TrimSpace(name + " " + key + args), t, cost})
		}
	}
	none := cipher.Params{}
	add("xor", "", none, -1.5)
	for _, grid := range []string{"polybius", "tapcode"} {
		add(grid, "", none, -1)
		for i := 2; i <= 4; i++ {
			add(grid, fmt.Sprintf(" #%d", i), cipher.Params{Reading: i}, -1-0.4*float64(i-1))
		}
	}
	if len(cipher.Letters(text)) < 2 {
		return out
	}
	for _, m := range cipher.EveryMode {
		add(m.String(), "", none, math.Log10(share[m.String()]))
	}
	for _, c := range []string{"caesar", "affine", "railfence", "scytale", "ascii-shift", "keyboard"} {
		add(c, "", none, -1)
	}
	add("substitution", "", none, -1)
	add("columnar", "", none, -1)
	add("playfair", "", none, -1)
	add("bifid", "", none, -1.7)
	for p := 3; p <= 12; p++ {
		add("bifid", fmt.Sprintf(" period %d", p), cipher.Params{Period: p}, -2.4)
	}
	for _, other := range all { // two keys: one may be the alphabet
		if other == key {
			continue
		}
		if a, err := cipher.NewAlphabet(other); err == nil {
			p := cipher.Params{Alphabet: a}
			for _, q := range []string{"vigenere", "beaufort"} {
				add(q, " alphabet "+other, p, -1.7)
			}
		}
	}
	return out
}

// ---- brute force ----

// bruteForce runs the Vigenere family on the most promising texts left over.
func (s *searcher) bruteForce(root node) {
	var from []node
	fit := func(n node) bool {
		if isLink(n.text) {
			return false
		}
		if mostlyLetters(n.text) {
			return len(cipher.Letters(n.text)) >= 5 && !coded(n.text)
		}
		return codeLike(n.text)
	}
	for _, n := range s.peeled {
		if fit(n) {
			from = append(from, n)
		}
	}
	// Cipher text is nearly always letters with ordinary spacing, so stray
	// symbols are a sign of a wrong turn.
	hope := func(n node) float64 {
		if !mostlyLetters(n.text) {
			return n.promise() - 2
		}
		return n.promise() - 12*float64(oddities(n.text)+len(cipher.Digits(n.text)))/float64(len(n.text))
	}
	sort.SliceStable(from, func(i, j int) bool { return hope(from[i]) > hope(from[j]) })
	if len(from) > 2 {
		from = from[:2]
	}
	if len(from) == 0 || from[0].proof < 3 || justDigits(root.text) && codeLike(root.text) {
		if fit(root) {
			from = append([]node{root}, from...)
		}
	}
	try := func(n node, opt Options) {
		b := newBoard(n.text, opt)
		crackAny(b, opt, n.text, func(string) bool { return true })
		for _, r := range b.results() {
			r.Steps = append(append([]Step(nil), n.steps...), r.Steps...)
			r.Score += n.cost
			s.results = append(s.results, r)
		}
	}
	enough := func() bool { // a clear answer; other routes would have to be stranger still
		v, _ := Judge(tidy(slices.Clone(s.results)))
		return s.solved() || !s.opt.Deep && v == Solved
	}
	for _, n := range from {
		if try(n, s.opt); enough() {
			return
		}
	}
	// Turning a finished cipher text round is a favourite last step in puzzles.
	quick := s.opt
	quick.quick = true
	for _, n := range from {
		if mostlyLetters(n.text) {
			if try(n.then("reverse", cipher.ReverseText(n.text), -1.2, 0), quick); enough() {
				return
			}
		}
	}
}

func crackAny(b *board, opt Options, text string, want func(string) bool) {
	marks := len(b.ct) >= 20 && len(only(strings.ToUpper(cipher.Text(b.ct)), "ADFGVX")) == len(b.ct)
	if marks || !mostlyLetters(text) {
		crackCodes(b, opt, want)
	}
	if !marks && mostlyLetters(text) {
		crackLetters(b, opt, want)
	}
}

// codeLike is true for digits or symbols that could each stand for a letter.
func codeLike(s string) bool {
	if d := cipher.Digits(s); len(d) >= 20 && strings.Trim(s, "0123456789 ,.-/|\n\r\t") == "" {
		return len(cipher.ShapeOfDigits(d)) > 3
	}
	syms, names, _ := symbols26(s)
	return len(syms) >= 15 && len(names) >= 6
}

// solveNamed runs just the ciphers the user asked for, with every key they can
// have or the keys supplied.
func solveNamed(text string, opt Options) []Result {
	want := map[string]bool{}
	var modes []cipher.Mode
	for _, c := range opt.Ciphers {
		want[c] = true
		if m, ok := cipher.ModeOf(c); ok {
			modes = append(modes, m)
		}
	}
	s := &searcher{opt: opt, seen: map[string]bool{}}
	root := node{text: text}
	for _, d := range decodings(root) {
		name, _, _ := strings.Cut(d.steps[0].Op, " ")
		if want[name] {
			s.judge(d)
		}
	}
	for _, v := range variants(text, func(c string) bool { return want[c] }) {
		s.judge(root.then(v.op, v.text, v.cost, 0))
	}
	for _, k := range opt.Keys {
		for _, v := range keyedVariants(text, k, opt.Keys, func(c string) bool { return want[c] }) {
			s.judge(root.then(v.op, v.text, v.cost, 0))
		}
	}
	for _, a := range slices.Concat(attacks, codeAttacks) {
		inside := func(c string) bool {
			return want[c] || c == "transposition" && (want["columnar"] || want["myszkowski"] || want["amsco"] || want["redefence"] || want["route"] || want["skip"] || want["double-columnar"]) ||
				c == "adfgx" && want["adfgvx"] || c == "two-square" && want["two-square-h"]
		}
		if inside(a.name) {
			b := newBoard(text, opt)
			crackAny(b, opt, text, func(c string) bool { return c != "vigenere" && inside(c) })
			for _, r := range b.results() {
				if want[r.Cipher] {
					s.results = append(s.results, r)
				}
			}
			break
		}
	}
	if len(modes) > 0 && len(cipher.Letters(text)) > 0 {
		b := newBoard(text, opt)
		opt.Progress(TitleOf("vigenere"))
		newSolver(b, opt).vigenere(modes)
		s.results = append(s.results, b.results()...)
	}
	return tidy(s.results)
}

// tidy sorts results and keeps the best route to each plaintext.
func tidy(rs []Result) []Result {
	sort.SliceStable(rs, func(i, j int) bool { return rs[i].Score > rs[j].Score })
	seen := map[string]bool{}
	out := make([]Result, 0, min(100, len(rs)))
	for _, r := range rs {
		id := string(r.letters)
		if !mostlyLetters(r.Plain) {
			id = r.Plain
		}
		if seen[id] || len(out) == 100 {
			continue
		}
		seen[id] = true
		if r.Words == "" {
			r.Words = wordsOf(r)
		}
		out = append(out, r)
	}
	return out
}

// wordsOf splits an answer into words when it was written without spaces.
func wordsOf(r Result) string {
	if r.Kind != "" || !cipher.Readable([]byte(r.Plain)) {
		return ""
	}
	b := newBoard(r.Plain, Options{})
	if b.breaks != nil && strings.IndexByte(r.Plain, ' ') >= 0 {
		return ""
	}
	return b.spaced(b.ct)
}

var flagShape = regexp.MustCompile(`^\s*[A-Za-z0-9_]{2,16}\{([A-Za-z]+(?:[_\- ][A-Za-z]+)+)[.!?]?\}\s*$`)

// plainFlag is true for a flag made of words, such as FLAG{LOOK_BEHIND_YOU}. There
// is nothing left to decode, although the strokes between the words hide them from
// the check for English.
func plainFlag(text string) bool {
	m := flagShape.FindStringSubmatch(text)
	if m == nil {
		return false
	}
	known, all := 0, 0
	for _, w := range strings.FieldsFunc(m[1], func(r rune) bool { return r == '_' || r == '-' || r == ' ' }) {
		all += len(w)
		if len(w) < 3 && slices.Contains(strings.Fields("A I AM AN AS AT BE BY DO GO HE IF IN IS IT ME MY NO OF ON OR SO TO UP US WE"), strings.ToUpper(w)) || len(w) > 2 && lang.Rank(cipher.Letters(w)) >= 0 {
			known += len(w)
		}
	}
	return all > 5 && known*5 >= all*4
}
