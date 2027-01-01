//go:build !onlytext && !onlyfiles

package engine

import (
	"encoding/json"
	"strings"
	"time"

	"decryptor/internal/words"
)

func init() {
	add(map[string]func(*Reply, *Request){
		"words": ready, "pattern": search("pattern"), "regex": search("regex"), "anagram": search("anagram"),
	})
}

type wordsRequest struct {
	Pattern string `json:"pattern"`
	Text    string `json:"text"`
	Max     int    `json:"max"`
	Quick   bool   `json:"quick"` // ahead of the whole list, so nothing is joined

	Where        string `json:"where"` // phrases, words or text
	IgnoreSpaces bool   `json:"ignoreSpaces"`

	Language string `json:"language"`
	MaxWords int    `json:"maxWords"`
	Include  string `json:"include"`
	Exclude  string `json:"exclude"`
	Min      int    `json:"min"`
	Longest  int    `json:"longest"`
	Repeat   bool   `json:"repeat"`
	Only     bool   `json:"candidates"`
	Alphabet bool   `json:"alphabet"`
	Case     string `json:"case"`
}

func search(kind string) func(*Reply, *Request) {
	return func(w *Reply, r *Request) {
		var q wordsRequest
		if err := json.Unmarshal(r.Body, &q); err != nil {
			w.Fail("couldn't read that")
			return
		}
		lim := words.Limits{Max: min(max(q.Max, 1), 250_000), Time: 20 * time.Second, Stop: stopWith(r.Ctx), Known: q.Quick}
		start := time.Now()
		out, err := q.answer(kind, lim)
		if err != nil {
			w.Fail(err.Error())
			return
		}
		out["ms"] = float64(time.Since(start).Microseconds()) / 1000
		reply(w, out)
	}
}

func (q *wordsRequest) answer(kind string, lim words.Limits) (map[string]any, error) {
	switch {
	case kind == "pattern":
		f, err := words.Find(q.Pattern, lim)
		return found(f), err
	case kind == "regex" && q.Where == "text":
		spans, more, err := words.RegexIn(q.Pattern, q.Text, lim)
		return map[string]any{"spans": spans, "more": more}, err
	case kind == "regex":
		f, err := words.Regex(q.Pattern, words.RegexOptions{Limits: lim, WordsOnly: q.Where == "words", IgnoreSpaces: q.IgnoreSpaces})
		return found(f), err
	}
	opt := words.AnagramOptions{Limits: lim, Language: q.Language, MaxWords: q.MaxWords, Include: list(q.Include), Exclude: list(q.Exclude),
		MinLetters: q.Min, MaxLetters: q.Longest, Repeat: q.Repeat, Alphabet: q.Alphabet}
	var a words.Anagrams
	var err error
	if q.Only {
		a.Lines, err = words.Candidates(q.Text, opt)
		a.Count = len(a.Lines)
	} else {
		a, err = words.Anagram(q.Text, opt)
	}
	if err != nil {
		return nil, err
	}
	for i, l := range a.Lines {
		a.Lines[i] = words.Style(l, q.Case)
	}
	return map[string]any{"lines": a.Lines, "count": a.Count, "more": a.More, "cut": a.Cut}, nil
}

func found(f words.Found) map[string]any {
	return map[string]any{"matches": f.Matches, "more": f.More, "cut": f.Cut}
}

func list(s string) []string {
	return strings.FieldsFunc(s, func(r rune) bool { return r == ',' || r == ' ' || r == '\n' || r == ';' })
}

// ready loads the word index ahead of the first search.
func ready(w *Reply, r *Request) {
	reply(w, map[string]any{"size": words.Size(), "languages": words.Languages})
}
