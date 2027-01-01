// words writes the two data files of internal/words.
//
//	LC_ALL=C sort phrases.tsv | go run ./tools/words phrases TOTAL OUT EACH    text, tab, count
//
// EACH is how many phrases go into one part of the index. The parts are read side by side.
//
//	go run ./tools/words quick IN OUT MANY              the commonest of a list that is already made
//
//	go run ./tools/words lists < lists.tsv              list, tab, word, tab, log10 of frequency
package main

import (
	"bufio"
	"fmt"
	"math"
	"os"
	"strconv"
	"strings"

	"decryptor/internal/words"
)

func main() {
	if os.Args[1] == "quick" {
		b, err := os.ReadFile(os.Args[2])
		check(err)
		many, err := strconv.Atoi(os.Args[4])
		check(err)
		q, n, err := words.Quick(b, many)
		check(err)
		check(os.WriteFile(os.Args[3], q, 0o644))
		fmt.Println(n, "phrases,", len(q), "bytes")
		return
	}
	in := bufio.NewScanner(os.Stdin)
	in.Buffer(nil, 1<<20)
	if os.Args[1] == "phrases" {
		total, err := strconv.ParseFloat(os.Args[2], 64)
		check(err)
		many, err := strconv.Atoi(os.Args[4])
		check(err)
		var parts [][]byte
		b := words.NewBuilder()
		last, n, left := "", 0, many
		for in.Scan() {
			t, c, _ := strings.Cut(in.Text(), "\t")
			if t == last {
				continue
			}
			if t < last {
				panic("not sorted: " + t)
			}
			if left == 0 {
				parts = append(parts, b.Pack(math.Log10(total)))
				b, left = words.NewBuilder(), many
			}
			v, err := strconv.ParseFloat(c, 64)
			check(err)
			b.Add(t, words.Weigh(v))
			last = t
			n++
			left--
		}
		packed := words.Join(append(parts, b.Pack(math.Log10(total)))...)
		check(os.WriteFile(os.Args[3], packed, 0o644))
		fmt.Println(n, "phrases in", len(parts)+1, "parts,", len(packed), "bytes")
		return
	}
	var out []byte
	name := ""
	var ws []string
	var logs []float64
	flush := func() {
		if len(ws) > 0 {
			out = append(out, words.PackList(name, ws, logs)...)
			fmt.Println(name, len(ws), "words")
		}
		ws, logs = nil, nil
	}
	for in.Scan() {
		f := strings.Split(in.Text(), "\t")
		if f[0] != name {
			flush()
			name = f[0]
		}
		l, err := strconv.ParseFloat(f[2], 64)
		check(err)
		ws, logs = append(ws, f[1]), append(logs, l)
	}
	flush()
	check(os.WriteFile("internal/words/data/lists.bin", out, 0o644))
	fmt.Println(len(out), "bytes")
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}
