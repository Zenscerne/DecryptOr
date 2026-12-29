// DecryptOr works out how a message was encoded or enciphered, and undoes it.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"math"
	"os"
	"strings"
	"time"
	"unicode/utf16"

	"decryptor/internal/cipher"
	"decryptor/internal/crack"
)

var version = "dev" // set by the build

const usage = `DecryptOr - decodes messages without being told how they were made

USAGE
  decryptor "TEXT"                        work out every layer and decode it
  decryptor -k KEY "TEXT"                 the same, with keys to try: -k moon,tide
  decryptor chain "CHAIN" "TEXT"          run your own steps, as in CyberChef
  decryptor crack "TEXT"                  brute-force the Vigenere family
  decryptor identify "TEXT"               name the likely ciphers without solving
  decryptor list                          every cipher and encoding, and its key
  decryptor pattern "PATTERN"             find words and phrases, as in Nutrimatic
  decryptor regex "EXPRESSION"            find words and phrases, or search a text
  decryptor anagram "TEXT"                rearrange letters into other words
  decryptor file photo.png                look for what is hidden in a picture, sound or other file
      -k A,B,C passwords for gifshuffle and OutGuess   -o FOLDER save what is found   --words

  Add -f message.txt to read the text from a file.

CHAINS
  Steps go in order, separated by >
    decryptor chain "base64 > reverse > caesar 13" "TEXT"
  Put "to" in front to encode instead:
    decryptor chain "to vigenere LANTERN > to base64" "TEXT"
  Extras: "bifid KEY period 7", "vigenere KEY alphabet KRYPTOS", "bacon #2"

OPTIONS FOR DECODING
  -k, --key A,B,C      keys to try in every cipher that takes one
  -w, --word WORD      only show answers containing this
  -c, --cipher LIST    only try these, one layer: -c caesar,atbash
      --no-crack       only decode; don't look for keys
      --depth N        most layers to remove (default 30)
      --timeout N      seconds to spend on decoding (default 3)
      --deep           keep looking after the first good answer

OPTIONS FOR CRACK
  -c, --cipher LIST    vigenere, beaufort, variant, autokey, gronsfeld, porta
  -k, --key A,B,C      keys to consider first
  -w, --word WORD      a word you know is in the message
  -p, --pattern KEY    the part of the key you know, e.g. RANDOM?????
  -l, --length N       the exact key length
  -m, --max N          longest key length to try (default 26, or 40 for longer texts)
  -a, --alphabet KEY   the cipher's keyed alphabet, e.g. KRYPTOS
      --deep           search wider: much slower, for stubborn messages

ALWAYS
  -n, --top N          how many results to show (default 3)
  -o, --out PATH       save the answer to a file (needed for images and so on)
      --json           machine-readable output

OTHER COMMANDS
  decryptor crib -w WORD "TEXT"           slide a known word along a Vigenere text
  decryptor stats "TEXT"                  letter statistics and likely key lengths
`

type options struct {
	cipher, word, pattern, alphabet, file, key, out string
	length, max, top, depth, timeout                int
	deep, json, help, noCrack                       bool

	abc   *cipher.Alphabet
	chain string // for chain: the first argument
	words []string
	text  string
}

func main() {
	enableColour()
	if len(os.Args) == 1 && isTerminal(os.Stdin) {
		fmt.Print(usage + "\n" + wordUsage)
		return
	}
	if err := run(os.Args[1:]); err != nil {
		fmt.Fprintln(os.Stderr, red("error: ")+err.Error())
		os.Exit(1)
	}
}

func run(args []string) error {
	cmd := "auto"
	if len(args) > 0 {
		if t := isWordTool(args[0]); t != "" {
			return wordTool(t, args[1:])
		}
		switch args[0] {
		case "chain", "crack", "crib", "stats", "identify":
			cmd, args = args[0], args[1:]
		case "file", "files":
			return fileTool(args[1:])
		case "help":
			fmt.Print(usage + "\n" + wordUsage)
			return nil
		case "list", "ciphers":
			list()
			return nil
		case "version", "--version":
			fmt.Println("DecryptOr", version)
			return nil
		}
	}
	o, err := parse(args)
	if err != nil {
		return err
	}
	if o.help {
		fmt.Print(usage + "\n" + wordUsage)
		return nil
	}
	if cmd == "chain" {
		if o.chain, o.text = splitChain(o); o.chain == "" {
			return fmt.Errorf("give a chain first, e.g. decryptor chain \"base64 > reverse\" \"TEXT\"")
		}
	}
	return dispatch(cmd, o)
}

func dispatch(cmd string, o *options) error {
	if o.top == 0 {
		o.top = 3
		if cmd == "crib" {
			o.top = 15
		}
	}
	if strings.TrimSpace(o.text) == "" || cmd != "auto" && cmd != "chain" && cmd != "identify" && len(cipher.Letters(o.text)) == 0 {
		return fmt.Errorf("there is no text to work on (run \"decryptor help\" for examples)")
	}
	switch cmd {
	case "chain":
		return runChain(o)
	case "crack":
		return crackText(o)
	case "identify":
		identify(o)
		return nil
	case "crib":
		return crib(o)
	case "stats":
		return stats(o)
	}
	return auto(o)
}

func parse(args []string) (*options, error) {
	o := &options{}
	fs := flag.NewFlagSet("decryptor", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	str := func(p *string, short, long string) {
		if short != "" {
			fs.StringVar(p, short, *p, "")
		}
		fs.StringVar(p, long, *p, "")
	}
	num := func(p *int, short, long string, def int) {
		fs.IntVar(p, short, def, "")
		fs.IntVar(p, long, def, "")
	}
	str(&o.cipher, "c", "cipher")
	str(&o.word, "w", "word")
	str(&o.pattern, "p", "pattern")
	str(&o.alphabet, "a", "alphabet")
	str(&o.file, "f", "file")
	str(&o.key, "k", "key")
	num(&o.length, "l", "length", 0)
	num(&o.max, "m", "max", 26)
	num(&o.top, "n", "top", 0)
	str(&o.out, "o", "out")
	fs.IntVar(&o.depth, "depth", 30, "")
	fs.IntVar(&o.timeout, "timeout", 3, "")
	fs.BoolVar(&o.noCrack, "no-crack", false, "")
	fs.BoolVar(&o.deep, "deep", false, "")
	fs.BoolVar(&o.json, "json", false, "")
	fs.BoolVar(&o.help, "h", false, "")
	fs.BoolVar(&o.help, "help", false, "")

	// Options may come before or after the text. Morse and negative numbers also
	// start with a dash, so those are marked to keep them out of the parser.
	const mark = "\x00"
	args = append([]string(nil), args...)
	for i, a := range args {
		if strings.HasPrefix(a, "-") && !isOption(a) {
			args[i] = mark + a
		}
	}
	var words []string
	for {
		if err := fs.Parse(args); err != nil {
			return nil, err
		}
		if args = fs.Args(); len(args) == 0 {
			break
		}
		words = append(words, strings.TrimPrefix(args[0], mark))
		args = args[1:]
	}
	o.key = strings.TrimPrefix(o.key, mark)
	if o.help {
		return o, nil
	}
	if o.length < 0 || o.max < 1 || o.top < 0 || o.depth < 1 || o.timeout < 1 {
		return nil, fmt.Errorf("--length, --max, --top, --depth and --timeout must be positive")
	}
	var err error
	if o.abc, err = cipher.NewAlphabet(o.alphabet); err != nil {
		return nil, err
	}
	switch {
	case o.file != "":
		b, err := os.ReadFile(o.file)
		if err != nil {
			return nil, err
		}
		o.text = decodeText(b)
		o.chain = strings.Join(words, " ")
	case len(words) > 0:
		o.chain, o.words = words[0], words
		o.text = strings.Join(words, " ")
	case !isTerminal(os.Stdin):
		b, err := io.ReadAll(os.Stdin)
		if err != nil {
			return nil, err
		}
		o.text = decodeText(b)
	}
	o.text = strings.TrimRight(o.text, "\r\n")
	return o, nil
}

func isOption(s string) bool {
	s = strings.TrimPrefix(strings.TrimPrefix(s, "-"), "-")
	return s != "" && (s[0]|0x20 >= 'a' && s[0]|0x20 <= 'z')
}

// decodeText handles the UTF-16 and BOM-marked files Windows tools like to write.
func decodeText(b []byte) string {
	if len(b) >= 2 && (b[0] == 0xFF && b[1] == 0xFE || b[0] == 0xFE && b[1] == 0xFF) {
		lo, hi := 0, 1
		if b[0] == 0xFE {
			lo, hi = 1, 0
		}
		var u []uint16
		for i := 2; i+1 < len(b); i += 2 {
			u = append(u, uint16(b[i+lo])|uint16(b[i+hi])<<8)
		}
		return string(utf16.Decode(u))
	}
	return strings.TrimPrefix(string(b), "\uFEFF")
}

// splitChain separates the chain from the text: decryptor chain CHAIN TEXT, or
// decryptor chain CHAIN with the text in a file or piped in.
func splitChain(o *options) (chain, text string) {
	if o.file == "" && len(o.words) > 0 {
		text = strings.Join(o.words[1:], " ")
		if text == "" && !isTerminal(os.Stdin) {
			if b, err := io.ReadAll(os.Stdin); err == nil {
				text = strings.TrimRight(decodeText(b), "\r\n")
			}
		}
		return o.chain, text
	}
	return o.chain, o.text
}

// ciphers reads the -c option. "all" and nothing both mean everything.
func (o *options) ciphers() ([]string, error) {
	var out []string
	for _, c := range splitList(o.cipher) {
		if strings.EqualFold(c, "all") {
			return nil, nil
		}
		n, err := cipher.Find(c)
		if err != nil {
			return nil, err
		}
		out = append(out, n)
	}
	return out, nil
}

func splitList(s string) []string {
	var out []string
	for _, f := range strings.Split(s, ",") {
		if f = strings.TrimSpace(f); f != "" {
			out = append(out, f)
		}
	}
	return out
}

func auto(o *options) error {
	names, err := o.ciphers()
	if err != nil {
		return err
	}
	if len(names) == 0 && (o.pattern != "" || o.length > 0 || o.alphabet != "") {
		return crackText(o) // only the brute force uses those
	}
	stage, stop := working()
	rep := crack.Solve(o.text, crack.Options{
		Ciphers: names, Keys: splitList(o.key), Alphabet: o.abc, MaxKey: o.max, Crib: o.word, Deep: o.deep,
		DecodeOnly: o.noCrack, MaxDepth: o.depth, Timeout: time.Duration(o.timeout) * time.Second, Progress: stage,
	})
	stop()
	return show(o, rep)
}

func identify(o *options) {
	if k := cipher.Recognise(o.text); k != nil {
		fmt.Printf("This is %s. %s\n", k.Name, k.Note)
		return
	}
	if g := crack.Identify(o.text); len(g) > 0 {
		printGuesses(g)
		return
	}
	fmt.Println("Nothing I know looks like this.")
}

func printGuesses(g []crack.Guess) {
	for _, x := range g {
		fmt.Printf("  %3.0f%%  %s\n", x.Share*100, x.Name)
	}
}

func crackText(o *options) error {
	names, err := o.ciphers()
	if err != nil {
		return err
	}
	if len(names) == 0 {
		names = []string{"vigenere", "beaufort", "variant", "autokey"}
		if o.pattern == "" && o.alphabet == "" {
			names = append(names, "gronsfeld", "porta", "porta-reverse")
		}
	}
	for _, n := range names {
		if _, ok := cipher.ModeOf(n); !ok {
			return fmt.Errorf("crack only does the Vigenere family; for %s, run decryptor without \"crack\"", n)
		}
	}
	if n := len(cipher.Letters(o.text)); o.length > n {
		return fmt.Errorf("the key can't be longer than the message (%d letters)", n)
	}
	stage, stop := working()
	rep := crack.Solve(o.text, crack.Options{
		Ciphers: names, Alphabet: o.abc, MaxKey: o.max, KeyLen: o.length, KeyPattern: o.pattern,
		Crib: o.word, Keys: splitList(o.key), Deep: o.deep, Progress: stage,
	})
	stop()
	return show(o, rep)
}

func runChain(o *options) error {
	steps, err := cipher.ParseChain(o.chain)
	if err != nil {
		return err
	}
	text := o.text
	var trail []crack.Step
	for _, st := range steps {
		if text, err = st.Run(text); err != nil {
			if len(trail) > 0 && !o.json {
				printSteps(trail)
			}
			return fmt.Errorf("%s: %w", st, err)
		}
		trail = append(trail, crack.Step{Op: st.String(), Text: text})
	}
	if o.json {
		return printJSON(map[string]any{"steps": trail, "text": text})
	}
	if len(trail) > 1 && isTerminal(os.Stdout) {
		printSteps(trail[:len(trail)-1])
		fmt.Println()
	}
	if o.out != "" {
		return save(o.out, text)
	}
	fmt.Println(crack.Printable(text))
	return nil
}

func save(path, text string) error {
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		return err
	}
	fmt.Fprintf(os.Stderr, "saved %d bytes to %s\n", len(text), path)
	return nil
}

func printSteps(steps []crack.Step) {
	width := 0
	for _, st := range steps {
		width = max(width, len(st.Op))
	}
	for i, st := range steps {
		fmt.Printf("  %2d  %-*s  %s\n", i+1, width, st.Op, dim(oneLine(st.Text, 64)))
	}
}

func oneLine(s string, n int) string {
	r := []rune(strings.Join(strings.Fields(crack.Printable(s)), " "))
	if len(r) > n {
		return string(r[:n-3]) + "..."
	}
	return string(r)
}

func list() {
	for _, g := range cipher.Groups {
		fmt.Println(bold(g.Title))
		var plain []string
		for _, n := range g.Names {
			if h := cipher.KeyHelp(n); h != "" {
				fmt.Printf("  %-14s %s\n", n, dim(h))
			} else {
				plain = append(plain, n)
			}
		}
		line := " "
		for _, n := range plain {
			if len(line)+len(n) > 74 {
				fmt.Println(line)
				line = " "
			}
			line += " " + n
		}
		if line != " " {
			fmt.Println(line)
		}
		fmt.Println()
	}
	fmt.Println(dim("Short forms work too: rot13 3, rail 3, sub, b64, tap, gunzip."))
}

func printJSON(v any) error {
	e := json.NewEncoder(os.Stdout)
	e.SetIndent("", "  ")
	e.SetEscapeHTML(false)
	return e.Encode(v)
}

func show(o *options, rep crack.Report) error {
	sum := rep.Summary()
	res, title := sum.Results, sum.Title
	if o.json {
		type row struct {
			Chain string       `json:"chain"`
			Text  string       `json:"text"`
			Kind  string       `json:"kind,omitempty"`
			Score float64      `json:"score"`
			Steps []crack.Step `json:"steps"`
		}
		rows := []row{}
		for _, r := range res[:min(o.top, len(res))] {
			rows = append(rows, row{r.Chain(), r.Plain, r.Kind, math.Round(r.Score*100) / 100, r.Trail()})
		}
		return printJSON(map[string]any{"verdict": title, "note": sum.Note, "results": rows, "guesses": append([]crack.Guess{}, sum.Guesses...), "known": sum.Known})
	}
	if title == "recognised" {
		fmt.Println(yellow("RECOGNISED") + "  " + sum.Note)
		for _, r := range sum.Known.Rows {
			fmt.Printf("  %s  %s\n", dim(fmt.Sprintf("%-18s", r[0])), r[1])
		}
		if sum.Known.Link != "" {
			fmt.Println("  " + dim(sum.Known.Link))
		}
		return nil
	}
	if title == "unknown" {
		fmt.Println(red("NOT SOLVED") + "  " + dim(sum.Note))
		if len(sum.Guesses) > 0 {
			fmt.Println("\n" + dim("it could be"))
			printGuesses(sum.Guesses)
		}
		return nil
	}
	colour := map[crack.Verdict]func(string) string{
		crack.Solved: green, crack.Likely: green, crack.Possible: yellow, crack.Unsolved: red,
	}[sum.Verdict]
	if title == "decoded" {
		colour = yellow
	}
	b := res[0]
	if title == "readable" {
		fmt.Printf("%s  %s\n\n  %s\n", green("ALREADY READABLE"), dim(sum.Note), b.Plain)
		return nil
	}
	if title == "not solved" {
		fmt.Printf("%s  %s\n", colour("NOT SOLVED"), dim(sum.Note))
		if len(sum.Guesses) > 0 {
			fmt.Println("\n" + dim("it could be"))
			printGuesses(sum.Guesses)
		}
		fmt.Println("\n" + dim("closest guesses"))
		for _, r := range res[:min(o.top, len(res))] {
			text := r.Words
			if text == "" {
				text = r.Plain
			}
			fmt.Printf("  %6.1f  %s  %s\n", r.Score, oneLine(text, 60), dim(r.Chain()))
		}
		fmt.Println(dim("\nIf you suspect a key, add -k KEY. If you know a word in it, add -w WORD."))
		return nil
	}
	fmt.Printf("%s  %s\n\n", colour(strings.ToUpper(title)), dim(sum.Note))
	fmt.Printf("  %s\n\n", bold(strings.ReplaceAll(crack.Printable(b.Plain), "\n", "\n  ")))
	if w := b.Words; len(w) <= 400 && strings.Contains(w, " ") && !strings.ContainsAny(strings.TrimSpace(b.Plain), " \n") {
		fmt.Printf("  %s\n\n", dim("as words: ")+w)
	}
	if n := b.Named(); n != "" {
		fmt.Printf("  %s%s\n\n", dim("cipher: "), n)
	}
	printSteps(b.Trail())
	if len(b.Steps) > 0 && strings.Contains(b.Chain(), ">") {
		fmt.Printf("\n  %s %s\n", dim("chain:"), b.Chain())
	}
	if o.out != "" {
		if err := save(o.out, b.Plain); err != nil {
			return err
		}
	} else if !cipher.Readable([]byte(b.Plain)) {
		fmt.Println(dim("\n  Add -o FILE to save it."))
	}
	shown := 0
	for _, r := range res[1:] {
		if shown >= o.top-1 {
			break
		}
		if r.Chain() == "" || r.Score < b.Score-12 && sum.Verdict >= crack.Likely {
			continue
		}
		if shown == 0 {
			fmt.Println("\n" + dim("other candidates"))
		}
		shown++
		text := r.Words
		if text == "" || r.Kind != "" || strings.Contains(r.Plain, " ") {
			text = r.Plain
		}
		fmt.Printf("  %6.1f  %s  %s\n", r.Score, oneLine(text, 60), dim(r.Chain()))
	}
	return nil
}

func crib(o *options) error {
	if len(cipher.Letters(o.word)) == 0 {
		return fmt.Errorf("give the known word with -w WORD")
	}
	names, err := o.ciphers()
	if err != nil {
		return err
	}
	modes := []cipher.Mode{cipher.Vigenere, cipher.Beaufort, cipher.VariantBeaufort}
	if len(names) > 0 {
		modes = nil
		for _, n := range names {
			m, ok := cipher.ModeOf(n)
			if !ok {
				return fmt.Errorf("crib only works with the Vigenere family, not %s", n)
			}
			modes = append(modes, m)
		}
	}
	rows := crack.Drag(o.text, o.word, modes, o.abc)
	if len(rows) == 0 {
		return fmt.Errorf("the word is longer than the message")
	}
	rows = rows[:min(o.top, len(rows))]
	if o.json {
		return printJSON(rows)
	}
	fmt.Printf("Key letters needed for %s at each spot, most readable first:\n\n", bold(strings.ToUpper(o.word)))
	fmt.Println(dim("  letter  cipher    key fragment"))
	for _, r := range rows {
		fmt.Printf("  %6d  %-8s  %s\n", r.At+1, r.Cipher, r.Key)
	}
	fmt.Println(dim("\nA fragment may start partway through the key. Use decryptor crack -w " + strings.ToUpper(o.word) + " \"TEXT\" to finish the job."))
	return nil
}

func stats(o *options) error {
	s := crack.Analyse(o.text)
	if o.json {
		return printJSON(s)
	}
	fmt.Printf("  letters                %d\n", s.Letters)
	fmt.Printf("  index of coincidence   %.4f  %s\n", s.IC, dim("English 0.066, random 0.038"))
	fmt.Printf("  reading                %s\n", s.Reading)
	if len(s.Lengths) > 0 {
		fmt.Println("\n  likely key lengths")
		for _, l := range s.Lengths {
			bar := strings.Repeat("#", max(0, int((l.IC-0.03)*600)))
			fmt.Printf("  %4d   %.4f  %s\n", l.Length, l.IC, bar)
		}
	}
	if len(s.Repeats) > 0 {
		fmt.Println("\n  repeated pieces")
		for _, r := range s.Repeats {
			fmt.Printf("  %-8s %d apart\n", r.Text, r.Gap)
		}
	}
	return nil
}
