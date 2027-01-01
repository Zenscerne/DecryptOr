//go:build js && !onlywords

package main

import (
	"syscall/js"

	"decryptor/internal/lang"
)

func init() {
	parts = append(parts, func() {
		set("engineWarm", func([]js.Value) any { go lang.Load(); return nil })
	})
}
