// Package engine answers what the page asks for: decoding, searching for words,
// and looking into pictures and recordings. In the browser it runs in a worker,
// so nothing that is pasted or opened leaves the visitor's computer.
package engine

import (
	"context"
	"encoding/json"
	"maps"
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

// The site has an engine for text, one for files and one for words, so that nobody
// waits for what they don't use. Each is built with a tag that leaves out the rest.
var routes = map[string]func(*Reply, *Request){}

func add(more map[string]func(*Reply, *Request)) { maps.Copy(routes, more) }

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

func stopWith(ctx context.Context) func() bool {
	return func() bool {
		breathe()
		return ctx.Err() != nil
	}
}
