//go:build js && !onlytext && !onlyfiles

package main

import (
	"syscall/js"

	"decryptor/internal/words"
)

func init() {
	parts = append(parts, func() {
		set("engineLists", func(a []js.Value) any { words.UseLists(toGo(a[0])); return nil })
		set("engineQuick", func(a []js.Value) any {
			if err := words.UseStored(toGo(a[0])); err != nil {
				return err.Error()
			}
			return nil
		})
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

	})
}
