package main

import (
	"os"
	"syscall"
)

// enableANSI turns on colour codes, which older Command Prompt windows leave off.
func enableANSI() bool {
	const virtualTerminal = 0x0004
	h := syscall.Handle(os.Stdout.Fd())
	var mode uint32
	if syscall.GetConsoleMode(h, &mode) != nil {
		return false
	}
	set := syscall.NewLazyDLL("kernel32.dll").NewProc("SetConsoleMode")
	ok, _, _ := set.Call(uintptr(h), uintptr(mode|virtualTerminal))
	return ok != 0
}
