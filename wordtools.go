package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"strings"
	"time"

	"decryptor/internal/words"
)

const wordUsage = `WORD TOOLS
  decryptor pattern "PATTERN"             words and phrases that fit, in Nutrimatic's language
      -n, --top N          how many to show (default 30)
      Letters, 0-9 and space stand for themselves
      A any letter   C consonant   V vowel   # digit   _ letter or digit   . anything
      [abc] one of these   ab|cd either   ( ) group   x* x+ x? x{2,5} repeat
      <letters> any order   a&b both must fit   "..." no extra spaces   - optional space

  decryptor regex "EXPRESSION"            words and phrases that match
      -n, --top N          how many to show (default 30)
      -W, --words          single words only
      -S, --no-spaces      match as if there were no spaces
      -t, --in TEXT        search this text instead (-f FILE for a file)

  decryptor anagram "TEXT"                rearrange the letters
      -l, --language L     english, obscure, german, spanish, esperanto, french, italian,
                           latin, dutch, portuguese, swedish, names
      -n, --top N          how many to show (default 500, 0 for all)
      -m, --max-words N    most words per anagram
      -i, --include W,W    words it must have
      -x, --exclude W,W    words it must not have
          --min N          fewest letters in a word
          --max N          most letters in a word
      -r, --repeat         the same word may appear twice
          --candidates     only list the words that could be used
          --numbers        number the lines
          --case C         first, lower or upper
          --az             sort A to Z instead of most common first

  --json works with all three, and --timeout N sets the most seconds to spend (default 20).
`

func isWordTool(cmd string) string {
	switch cmd {
	case "pattern", "nutrimatic":
		return "pattern"
	case "regex", "regexp", "anagram":
		return strings.Replace(cmd, "regexp", "regex", 1)
	case "anagrams":
		return "anagram"
	}
	return ""
}

func wordTool(cmd string, args []string) error {
	fs := flag.NewFlagSet(cmd, flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	def := 30
	if cmd == "anagram" {
		def = 500
	}
	num := func(names string, def int) *int {
		p := new(int)
		for _, n := range strings.Fields(names) {
			fs.IntVar(p, n, def, "")
		}
		return p
	}
	str := func(names string) *string {
		p := new(string)
		for _, n := range strings.Fields(names) {
			fs.StringVar(p, n, "", "")
		}
		return p
	}
	yes := func(names string) *bool {
		p := new(bool)
		for _, n := range strings.Fields(names) {
			fs.BoolVar(p, n, false, "")
		}
		return p
	}
	top, timeout, asJSON, help := num("n top", def), num("timeout", 20), yes("json"), yes("h help")
	only, noSpaces, in, file := new(bool), new(bool), new(string), new(string)
	opt := words.AnagramOptions{}
	include, exclude, style := new(string), new(string), new(string)
	candidates, numbers := new(bool), new(bool)
	switch cmd {
	case "regex":
		only, noSpaces, in, file = yes("W words"), yes("S no-spaces"), str("t in"), str("f file")
	case "anagram":
		fs.StringVar(&opt.Language, "l", "", "")
		fs.StringVar(&opt.Language, "language", "", "")
		fs.IntVar(&opt.MaxWords, "m", 0, "")
		fs.IntVar(&opt.MaxWords, "max-words", 0, "")
		fs.IntVar(&opt.MinLetters, "min", 0, "")
		fs.IntVar(&opt.MaxLetters, "max", 0, "")
		fs.BoolVar(&opt.Repeat, "r", false, "")
		fs.BoolVar(&opt.Repeat, "repeat", false, "")
		fs.BoolVar(&opt.Alphabet, "az", false, "")
		include, exclude, style = str("i include"), str("x exclude"), str("case")
		candidates, numbers = yes("candidates"), yes("numbers")
	}
	var text []string
	for len(args) > 0 {
		if strings.HasPrefix(args[0], "-") && !isOption(args[0]) { // a pattern such as -##
			text, args = append(text, args[0]), args[1:]
			continue
		}
		if err := fs.Parse(args); err != nil {
			if errors.Is(err, flag.ErrHelp) {
				break
			}
			return fmt.Errorf("%v (run \"decryptor help\" for the options)", err)
		}
		if args = fs.Args(); len(args) > 0 {
			text, args = append(text, args[0]), args[1:]
		}
	}
	if *help || len(text) == 0 && isTerminal(os.Stdin) {
		fmt.Print(wordUsage)
		return nil
	}
	if len(text) == 0 {
		b, err := io.ReadAll(os.Stdin)
		if err != nil {
			return err
		}
		text = append(text, strings.TrimRight(decodeText(b), "\r\n"))
	}
	what := strings.Join(text, " ")
	if *top <= 0 {
		*top = 250_000
	}
	lim := words.Limits{Max: *top, Time: time.Duration(max(1, *timeout)) * time.Second}
	start := time.Now()
	late := func(cut bool) {
		if cut {
			fmt.Fprintln(os.Stderr, dim("Stopped early: there may be more. --timeout allows more time."))
		}
	}

	switch cmd {
	case "pattern":
		f, err := words.Find(what, lim)
		return showFound(f, err, *asJSON, start, late)
	case "regex":
		if *file != "" {
			b, err := os.ReadFile(*file)
			if err != nil {
				return err
			}
			*in = decodeText(b)
		}
		if *in == "" {
			f, err := words.Regex(what, words.RegexOptions{Limits: lim, WordsOnly: *only, IgnoreSpaces: *noSpaces})
			return showFound(f, err, *asJSON, start, late)
		}
		spans, more, err := words.RegexIn(what, *in, lim)
		if err != nil {
			return err
		}
		if *asJSON {
			return printJSON(map[string]any{"matches": spans, "more": more})
		}
		for _, s := range spans {
			fmt.Printf("%s %s\n", dim(fmt.Sprintf("%6d", s.Start)), s.Text)
		}
		if len(spans) == 0 {
			fmt.Println("No matches")
		}
		return nil
	}

	opt.Limits, opt.Include, opt.Exclude = lim, splitList(strings.ReplaceAll(*include, " ", ",")), splitList(strings.ReplaceAll(*exclude, " ", ","))
	var a words.Anagrams
	var err error
	if *candidates {
		a.Lines, err = words.Candidates(what, opt)
	} else {
		a, err = words.Anagram(what, opt)
	}
	if err != nil {
		return err
	}
	for i, l := range a.Lines {
		a.Lines[i] = words.Style(l, *style)
	}
	if *asJSON {
		return printJSON(a)
	}
	var b strings.Builder
	for i, l := range a.Lines {
		if *numbers {
			fmt.Fprintf(&b, "%d. ", i+1)
		}
		b.WriteString(l + "\n")
	}
	fmt.Print(b.String())
	if len(a.Lines) == 0 {
		fmt.Println("No anagrams found")
	} else if a.More {
		fmt.Fprintln(os.Stderr, dim("There are more: -n sets how many to show"))
	}
	late(a.Cut)
	return nil
}

func showFound(f words.Found, err error, asJSON bool, start time.Time, late func(bool)) error {
	if err != nil {
		return err
	}
	if asJSON {
		return printJSON(map[string]any{"matches": f.Matches, "more": f.More, "cut": f.Cut, "ms": float64(f.Took.Microseconds()) / 1000})
	}
	for _, m := range f.Matches {
		if m.Parts > 1 {
			fmt.Println(dim(m.Text))
		} else {
			fmt.Println(m.Text)
		}
	}
	if len(f.Matches) == 0 {
		fmt.Println("Nothing fits")
	}
	late(f.Cut)
	return nil
}
