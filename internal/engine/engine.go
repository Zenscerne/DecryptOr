// Package engine answers what the page asks for: decoding, searching for words,
// and looking into pictures and recordings. In the browser it runs in a worker,
// so nothing that is pasted or opened leaves the visitor's computer.
package engine

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"strings"
	"time"

	"decryptor/internal/cipher"
	"decryptor/internal/crack"
)

// Request is a question from the page.
type Request struct {
	Ctx     context.Context
	Options string // for files, which are the body as they are
	Body    []byte
}

// Reply is where the answer goes. Send may be called several times.
type Reply struct {
	Send   func(b []byte)
	failed string
}

func (w *Reply) Write(b []byte) (int, error) {
	w.Send(append([]byte{}, b...))
	return len(b), nil
}

// Fail ends a request with a message for the visitor.
func (w *Reply) Fail(message string) { w.failed = message }

var routes = map[string]func(*Reply, *Request){
	"info": about, "decode": decode, "chain": chain, "identify": identify,
	"picture/open": pictureOpen, "picture/report": pictureReport, "picture/bits": pictureBits, "picture/keys": pictureKeys,
	"picture/save": pictureSave, "picture/qr": pictureQR, "qr": repairQR, "picture/symbols": pictureSymbols,
	"sound/open": soundOpen, "sound/about": soundAbout, "sound/report": soundReport, "sound/bits": soundBits,
	"words": ready, "pattern": search("pattern"), "regex": search("regex"), "anagram": search("anagram"),
}

// Answer runs one request. What it returns is an error for the visitor, or "".
func Answer(name string, r *Request, send func([]byte)) string {
	h := routes[name]
	if h == nil {
		return "there is nothing called " + name
	}
	w := &Reply{Send: send}
	h(w, r)
	return w.failed
}

func reply(w *Reply, v any) {
	json.NewEncoder(w).Encode(v)
}

type op struct {
	Name   string `json:"name"`
	Key    string `json:"key"` // what sort of key it takes, or ""
	Encode bool   `json:"encode"`
}

func about(w *Reply, _ *Request) {
	type group struct {
		Title string `json:"title"`
		Ops   []op   `json:"ops"`
	}
	var groups []group
	for _, g := range cipher.Groups {
		x := group{Title: g.Title}
		for _, n := range g.Names {
			e := cipher.EncodingNamed(n)
			x.Ops = append(x.Ops, op{n, cipher.KeyHelp(n), e == nil || e.Encode != nil})
		}
		groups = append(groups, x)
	}
	var family []string
	for _, m := range cipher.EveryMode {
		family = append(family, m.String())
	}
	reply(w, map[string]any{"groups": groups, "family": family, "aliases": cipher.Aliases})
}

// ---- decoding ----

type decodeRequest struct {
	Text     string   `json:"text"`
	Keys     []string `json:"keys"`
	Word     string   `json:"word"`
	Crack    bool     `json:"crack"` // go straight to the Vigenere family
	Ciphers  []string `json:"ciphers"`
	Length   int      `json:"length"`
	Max      int      `json:"max"`
	Pattern  string   `json:"pattern"`
	Alphabet string   `json:"alphabet"`
	Deep     bool     `json:"deep"`
}

type output struct {
	Text  string `json:"text"`
	Data  string `json:"data,omitempty"`  // Base64, when the text isn't text
	Image string `json:"image,omitempty"` // media type, when it can be shown
}

func outputOf(s string) output {
	o := output{Text: crack.Printable(s)}
	if o.Text != s {
		o.Data = base64.StdEncoding.EncodeToString([]byte(s))
		o.Image = imageType(s)
	}
	return o
}

// imageType is what a browser calls the picture in s, or "" if it isn't one.
func imageType(s string) string {
	for _, k := range [][2]string{{"\x89PNG\r\n\x1a\n", "image/png"}, {"\xff\xd8\xff", "image/jpeg"}, {"GIF8", "image/gif"}, {"BM", "image/bmp"}} {
		if strings.HasPrefix(s, k[0]) {
			return k[1]
		}
	}
	if strings.HasPrefix(s, "RIFF") && len(s) > 12 && s[8:12] == "WEBP" {
		return "image/webp"
	}
	return ""
}

type answer struct {
	output
	Name  string       `json:"name"`
	Chain string       `json:"chain"`
	Words string       `json:"words"`
	Kind  string       `json:"kind"`
	Score float64      `json:"score"`
	Steps []crack.Step `json:"steps"`
}

func decode(w *Reply, r *Request) {
	var q decodeRequest
	if err := json.Unmarshal(r.Body, &q); err != nil {
		w.Fail("couldn't read that")
		return
	}
	out := json.NewEncoder(w)
	send := func(v any) { out.Encode(v) }
	fail := func(msg string) { send(map[string]string{"error": msg}) }

	opt := crack.Options{Keys: q.Keys, Crib: q.Word, Deep: q.Deep, MaxKey: q.Max, Stop: stopWith(r.Ctx),
		Progress: func(stage string) { send(map[string]string{"stage": stage}) }}
	if q.Crack {
		if len(cipher.Letters(q.Text)) == 0 {
			fail("There are no letters to work on")
			return
		}
		var err error
		if opt.Alphabet, err = cipher.NewAlphabet(strings.TrimSpace(q.Alphabet)); err != nil {
			fail("The alphabet can only contain letters")
			return
		}
		if q.Length > len(cipher.Letters(q.Text)) {
			fail("The key can't be longer than the message")
			return
		}
		opt.Ciphers, opt.KeyLen, opt.KeyPattern = q.Ciphers, q.Length, q.Pattern
		if len(opt.Ciphers) == 0 {
			for _, m := range cipher.EveryMode {
				opt.Ciphers = append(opt.Ciphers, m.String())
			}
		}
	}
	start := time.Now()
	sum := crack.Solve(q.Text, opt).Summary()
	took := time.Since(start)
	if r.Ctx.Err() != nil {
		return
	}
	answers := []answer{}
	show := 6
	if sum.Short {
		show = 60
	}
	for _, x := range sum.Results[:min(show, len(sum.Results))] {
		a := answer{output: outputOf(x.Plain), Name: x.Named(), Chain: x.Chain(), Words: x.Words, Kind: x.Kind, Score: x.Score, Steps: x.Trail()}
		if len(a.Words) > 600 || strings.EqualFold(a.Words, x.Plain) || strings.ContainsAny(strings.TrimSpace(x.Plain), " \n") {
			a.Words = ""
		}
		for i := range a.Steps {
			a.Steps[i].Text = crack.Printable(a.Steps[i].Text)
		}
		answers = append(answers, a)
	}
	send(map[string]any{"title": sum.Title, "note": sum.Note, "short": sum.Short, "known": sum.Known, "answers": answers, "guesses": append([]crack.Guess{}, sum.Guesses...),
		"ms": float64(took.Microseconds()) / 1000})
}

func stopWith(ctx context.Context) func() bool {
	return func() bool {
		breathe()
		return ctx.Err() != nil
	}
}

func chain(w *Reply, r *Request) {
	var q struct {
		Text  string   `json:"text"`
		Data  []byte   `json:"data"` // instead of the text, when it isn't text
		Steps []string `json:"steps"`
	}
	if err := json.Unmarshal(r.Body, &q); err != nil {
		w.Fail("couldn't read that")
		return
	}
	type stepResult struct {
		Text  string `json:"text"`
		Error string `json:"error,omitempty"`
	}
	steps := []stepResult{}
	text, ok := q.Text, true
	if len(q.Data) > 0 {
		text = string(q.Data)
	}
	for _, line := range q.Steps {
		parsed, err := cipher.ParseChain(line)
		if err == nil {
			text, err = parsed[0].Run(text)
		}
		if err != nil {
			steps, ok = append(steps, stepResult{Error: strings.Split(err.Error(), " (run ")[0]}), false
			break
		}
		steps = append(steps, stepResult{Text: crack.Printable(text)})
	}
	res := map[string]any{"steps": steps, "ok": ok}
	if ok {
		res["output"] = outputOf(text)
	}
	reply(w, res)
}

// identify names what a text could be without solving it.
func identify(w *Reply, r *Request) {
	var q struct {
		Text string `json:"text"`
	}
	if err := json.Unmarshal(r.Body, &q); err != nil {
		w.Fail("couldn't read that")
		return
	}
	json.NewEncoder(w).Encode(append([]crack.Guess{}, crack.Identify(q.Text)...))
}
