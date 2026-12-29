package main

import (
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"strings"

	"decryptor/internal/sound"
	"decryptor/internal/stego"
)

// fileTool looks for what is hidden in a picture, a recording or any other file.
func fileTool(args []string) error {
	fs := flag.NewFlagSet("file", flag.ContinueOnError)
	fs.SetOutput(io.Discard)
	key, out, asJSON, words := fs.String("k", "", ""), fs.String("o", "", ""), fs.Bool("json", false, ""), fs.Bool("words", false, "")
	fs.StringVar(key, "key", "", "")
	fs.StringVar(out, "out", "", "")
	var names []string
	for {
		if err := fs.Parse(args); err != nil {
			return err
		}
		if args = fs.Args(); len(args) == 0 {
			break
		}
		names, args = append(names, args[0]), args[1:]
	}
	if len(names) == 0 {
		return fmt.Errorf("give a file, e.g. decryptor file picture.png")
	}
	all := map[string][]stego.Finding{}
	for _, name := range names {
		b, err := os.ReadFile(name)
		if err != nil {
			return err
		}
		found := lookInto(b, *key)
		if *words {
			if w := stego.Strings(b, 8); len(w) > 0 {
				found = append(found, stego.Finding{Title: "Words in the file", Text: strings.Join(w, "\n")})
			}
		}
		all[name] = found
		if *asJSON {
			continue
		}
		if len(names) > 1 {
			fmt.Println(bold(name) + "\n")
		}
		if len(found) == 0 {
			fmt.Println(dim("nothing found"))
		}
		for i, f := range found {
			s := f.String()
			head, rest, _ := strings.Cut(s, "\n")
			if f.Look {
				head = green(head)
			} else {
				head = bold(head)
			}
			fmt.Println(head)
			if rest != "" {
				fmt.Println(rest)
			}
			if f.Data != nil && *out != "" {
				if err := os.MkdirAll(*out, 0o755); err != nil {
					return err
				}
				to := filepath.Join(*out, fmt.Sprintf("%d-%s", i+1, filepath.Base(f.Name)))
				if err := os.WriteFile(to, f.Data, 0o644); err != nil {
					return err
				}
				fmt.Println("  saved as " + to)
			} else if f.Data != nil {
				fmt.Println(dim("  add -o FOLDER to save it"))
			}
			fmt.Println()
		}
	}
	if *asJSON {
		return printJSON(all)
	}
	return nil
}

func lookInto(b []byte, key string) []stego.Finding {
	if s, err := sound.Open(b); err == nil {
		return append(append(sound.Report(s.Data, s.Rate), stego.Around(b)...), s.LowBits()...)
	}
	if m, err := sound.MIDI(b); err == nil {
		var out []stego.Finding
		for _, w := range m.Words {
			out = append(out, stego.Finding{Title: w[0], Text: w[1], Look: true})
		}
		var n []string
		for _, x := range m.Notes {
			n = append(n, fmt.Sprint(x.Key))
		}
		return append(out, stego.Finding{Title: "Note numbers", Text: strings.Join(n, " ")})
	}
	p, err := stego.Open(b)
	if err != nil {
		return stego.Around(b)
	}
	out := p.Report(b)
	if key != "" {
		var with []stego.Finding
		for _, k := range strings.Split(key, ",") {
			for _, f := range stego.Keyed(b, strings.TrimSpace(k)) {
				if f.Look {
					with = append(with, f)
				}
			}
		}
		out = append(with, out...)
	}
	if _, r := p.ReadQR(0); len(r) > 0 && !r[0].Partial {
		return append([]stego.Finding{{Title: "QR code", Text: r[0].Text, Look: true}}, out...)
	}
	if p.W*p.H < 4e6 {
		if s := p.ReadSymbols(stego.SymbolOptions{}); len(s.Readings) > 0 && s.Readings[0].Sure {
			out = append([]stego.Finding{{Title: s.Readings[0].Name, Text: s.Readings[0].Text, Look: true}}, out...)
		}
	}
	return out
}
