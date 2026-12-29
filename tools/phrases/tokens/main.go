// tokens turns the parsed Wikipedia dump into a stream of word numbers.
// stdin: one JSON object per line. Writes tokens.bin, vocab.txt, titles.txt.
package main

import (
	"bufio"
	"bytes"
	"encoding/binary"
	"fmt"
	"io"
	"os"
	"strconv"
	"strings"
	"unicode"
)

func foldRune(r rune) string { return folds[r] }

var folds = map[rune]string{}

func main() {
	fr := []rune("ÀÁÂÃÄÅĀĂĄÇĆĈĊČÐĎĐÈÉÊËĒĔĖĘĚĜĞĠĢĤĦÌÍÎÏĨĪĬĮİĴĶĹĻĽĿŁÑŃŅŇÒÓÔÕÖØŌŎŐŔŖŘŚŜŞŠȘŢŤŦȚÙÚÛÜŨŪŬŮŰŲŴÝŶŸŹŻŽàáâãäåāăąçćĉċčðďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõöøōŏőŕŗřśŝşšșţťŧțùúûüũūŭůűųŵýŷÿźżž")
	to := "aaaaaaaaacccccdddeeeeeeeeegggghhiiiiiiiiijklllllnnnnooooooooorrrsssssttttuuuuuuuuuuwyyyzzzaaaaaaaaacccccdddeeeeeeeeegggghhiiiiiiiiijklllllnnnnooooooooorrrsssssttttuuuuuuuuuuwyyyzzz"
	if len(fr) != len(to) {
		panic(fmt.Sprint(len(fr), " ", len(to)))
	}
	for i, r := range fr {
		folds[r] = string(to[i])
	}
	folds['ß'], folds['æ'], folds['Æ'], folds['œ'], folds['Œ'], folds['þ'], folds['Þ'] = "ss", "ae", "ae", "oe", "oe", "th", "th"

	r := bufio.NewReaderSize(os.Stdin, 1<<24)
	dir := os.Args[1]
	lines := make(chan []byte, 64)
	type doc struct {
		title string
		words []byte // normalised: words separated by ' ', breaks as '\n'
	}
	docs := make(chan doc, 64)
	go func() {
		for {
			l, err := r.ReadBytes('\n')
			if len(l) > 10 {
				lines <- l
			}
			if err != nil {
				if err != io.EOF {
					fmt.Fprintln(os.Stderr, err)
				}
				close(lines)
				return
			}
		}
	}()
	done := make(chan bool)
	for range 2 {
		go func() {
			var raw, out []byte
			for l := range lines {
				t := field(l, `"title": "`)
				title := unquote(nil, t)
				raw = raw[:0]
				if i := bytes.Index(l, []byte(`"section_texts": [`)); i >= 0 {
					raw = array(raw, l[i+18:])
				}
				out = normal(make([]byte, 0, len(raw)), raw)
				docs <- doc{string(title), out}
			}
			done <- true
		}()
	}
	go func() { <-done; <-done; close(docs) }()

	tf, _ := os.Create(dir + "/tokens.bin")
	tw := bufio.NewWriterSize(tf, 1<<24)
	ti, _ := os.Create(dir + "/titles.txt")
	tiw := bufio.NewWriterSize(ti, 1<<20)
	ids := make(map[string]uint32, 1<<24)
	var names []string
	var counts []uint32
	names, counts = append(names, ""), append(counts, 0)
	var n4 [4]byte
	n, nd := 0, 0
	put := func(v uint32) { binary.LittleEndian.PutUint32(n4[:], v); tw.Write(n4[:]); n++ }
	for d := range docs {
		nd++
		if nd%500000 == 0 {
			fmt.Println(nd, n, len(names))
		}
		tiw.WriteString(d.title)
		tiw.WriteByte('\n')
		start := 0
		last := true
		w := d.words
		for i := 0; i <= len(w); i++ {
			if i < len(w) && w[i] > ' ' {
				continue
			}
			if i > start && i-start <= 30 {
				id, ok := ids[string(w[start:i])]
				if !ok {
					id = uint32(len(names))
					s := string(w[start:i])
					ids[s] = id
					names = append(names, s)
					counts = append(counts, 0)
				}
				counts[id]++
				put(id)
				last = false
			}
			if (i == len(w) || w[i] == '\n') && !last {
				put(0)
				last = true
			}
			start = i + 1
		}
	}
	tw.Flush()
	tf.Close()
	tiw.Flush()
	vf, _ := os.Create(dir + "/vocab.txt")
	vw := bufio.NewWriterSize(vf, 1<<20)
	for i, s := range names {
		vw.WriteString(s + "\t" + strconv.Itoa(int(counts[i])) + "\n")
	}
	vw.Flush()
	fmt.Println("docs", nd, "tokens", n, "vocab", len(names))
}

func field(l []byte, key string) []byte {
	i := bytes.Index(l, []byte(key))
	if i < 0 {
		return nil
	}
	l = l[i+len(key):]
	for j := 0; j < len(l); j++ {
		if l[j] == '\\' {
			j++
		} else if l[j] == '"' {
			return l[:j]
		}
	}
	return nil
}

// array appends the unquoted strings of a JSON array, one per line.
func array(out, l []byte) []byte {
	for i := 0; i < len(l); i++ {
		switch l[i] {
		case ']':
			return out
		case '"':
			j := i + 1
			for ; j < len(l) && l[j] != '"'; j++ {
				if l[j] == '\\' {
					j++
				}
			}
			out = append(unquote(out, l[i+1:min(j, len(l))]), '\n')
			i = j
		}
	}
	return out
}

func unquote(out, s []byte) []byte {
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' || i+1 >= len(s) {
			out = append(out, s[i])
			continue
		}
		i++
		switch s[i] {
		case 'n', 'r':
			out = append(out, '\n')
		case 't':
			out = append(out, ' ')
		case 'u':
			if i+4 < len(s) {
				v, _ := strconv.ParseUint(string(s[i+1:i+5]), 16, 32)
				out = append(out, string(rune(v))...)
				i += 4
			}
		default:
			out = append(out, s[i])
		}
	}
	return out
}

// normal keeps letters and digits, in lower case. Apostrophes vanish, sentence
// punctuation breaks phrases, and anything else is a space.
func normal(out, s []byte) []byte {
	word := 0 // letters in the current word
	for i := 0; i < len(s); {
		c := s[i]
		if c < 128 {
			i++
			switch {
			case c >= 'a' && c <= 'z' || c >= '0' && c <= '9':
				out = append(out, c)
				word++
				continue
			case c >= 'A' && c <= 'Z':
				out = append(out, c|32)
				word++
				continue
			case c == '\'':
				if i < len(s) && s[i] == '\'' { // wiki bold and italics
					for i < len(s) && s[i] == '\'' {
						i++
					}
				}
				continue
			case c == '<': // a leftover tag
				if j := bytes.IndexByte(s[i:min(len(s), i+200)], '>'); j >= 0 {
					i += j + 1
				}
				out = append(out, '\n')
			case c == '.' && word <= 3 && word > 0 && i < len(s) && s[i] != '\n':
				out = append(out, ' ')
			case strings.IndexByte(".,;:!?()[]{}|=\"*#\n/<>", c) >= 0:
				out = append(out, '\n')
			default:
				out = append(out, ' ')
			}
			word = 0
			continue
		}
		r, n := rune(0), 0
		for k, x := range string(s[i:min(len(s), i+4)]) {
			if k == 0 {
				r = x
			} else {
				n = k
				break
			}
		}
		if n == 0 {
			n = min(4, len(s)-i)
			if r == unicode.ReplacementChar {
				n = 1
			} else {
				n = len(string(r))
			}
		}
		i += n
		if f := foldRune(r); f != "" {
			out = append(out, f...)
			word++
		} else if r == '’' || r == '‘' || r == 'ʻ' || r == 'ʼ' {
		} else if unicode.IsLetter(r) || unicode.Is(unicode.Mn, r) {
			out = append(out, 1) // another alphabet: spoils the word
			word++
		} else {
			if r == '–' || r == '-' || r == '\u00a0' {
				out = append(out, ' ')
			} else {
				out = append(out, '\n')
			}
			word = 0
		}
	}
	return out
}
