//go:build js

// The engine as a WebAssembly program, which web/engine.js runs in a worker.
package main

import (
	"context"
	"fmt"
	"syscall/js"

	"decryptor/internal/engine"
	"decryptor/internal/lang"
	"decryptor/internal/words"
)

var stops = map[int]context.CancelFunc{}

func toGo(v js.Value) []byte {
	b := make([]byte, v.Length())
	js.CopyBytesToGo(b, v)
	return b
}

func toJS(b []byte) js.Value {
	v := js.Global().Get("Uint8Array").New(len(b))
	js.CopyBytesToJS(v, b)
	return v
}

// set makes a function that the worker's script can call.
func set(name string, f func(a []js.Value) any) {
	js.Global().Set(name, js.FuncOf(func(_ js.Value, a []js.Value) any { return f(a) }))
}

func main() {
	post := js.Global().Get("engineReply")
	// ask(number, name, options, body) answers with engineReply(number, bytes) as
	// often as there is something to say, and then engineReply(number, null, error).
	set("engineAsk", func(a []js.Value) any {
		id, name := a[0].Int(), a[1].String()
		ctx, stop := context.WithCancel(context.Background())
		stops[id] = stop
		r := &engine.Request{Ctx: ctx, Options: a[2].String(), Body: toGo(a[3])}
		go func() {
			failed := ""
			defer func() {
				if p := recover(); p != nil {
					failed = fmt.Sprint("That didn't work: ", p)
				}
				stop()
				delete(stops, id)
				post.Invoke(id, js.Null(), failed)
			}()
			failed = engine.Answer(name, r, func(b []byte) { post.Invoke(id, toJS(b)) })
		}()
		return nil
	})
	set("engineStop", func(a []js.Value) any {
		if stop := stops[a[0].Int()]; stop != nil {
			stop()
		}
		return nil
	})
	set("engineWarm", func([]js.Value) any { go lang.Load(); return nil })

	set("engineLists", func(a []js.Value) any { words.UseLists(toGo(a[0])); return nil })
	set("engineUnpack", func(a []js.Value) any {
		p, err := words.Unpack(toGo(a[0]))
		if err != nil {
			return err.Error()
		}
		return map[string]any{"edges": toJS(p.Edges), "ahead": toJS(p.Ahead), "root": p.Root, "size": p.Size, "total": p.Total}
	})
	set("engineGather", func(a []js.Value) any {
		n := a[0].Length()
		sizes := make([]int, n)
		for i := range n {
			sizes[i] = a[0].Index(i).Get("ahead").Length() / 4
		}
		parts := words.Gather(sizes)
		for i := range n {
			p := a[0].Index(i)
			js.CopyBytesToGo(parts[i].Edges, p.Get("edges"))
			js.CopyBytesToGo(parts[i].Ahead, p.Get("ahead"))
			parts[i].Root, parts[i].Size, parts[i].Total = uint32(p.Get("root").Int()), p.Get("size").Int(), p.Get("total").Float()
		}
		if err := words.Use(parts); err != nil {
			return err.Error()
		}
		return nil
	})
	js.Global().Call("engineReady")
	select {}
}
