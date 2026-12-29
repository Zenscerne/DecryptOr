package main

import (
	"fmt"
	"os"
	"time"
)

var colour bool

func isTerminal(f *os.File) bool {
	st, err := f.Stat()
	return err == nil && st.Mode()&os.ModeCharDevice != 0
}

func enableColour() {
	colour = isTerminal(os.Stdout) && os.Getenv("NO_COLOR") == "" && enableANSI()
}

func paint(code, s string) string {
	if !colour {
		return s
	}
	return "\x1b[" + code + "m" + s + "\x1b[0m"
}

func red(s string) string    { return paint("31", s) }
func green(s string) string  { return paint("32", s) }
func yellow(s string) string { return paint("33", s) }
func dim(s string) string    { return paint("90", s) }
func bold(s string) string   { return paint("1", s) }

// working shows the current stage and a timer on stderr. The first function
// changes the stage; the second one clears the line.
func working() (func(string), func()) {
	if !isTerminal(os.Stderr) {
		return func(string) {}, func() {}
	}
	stage := make(chan string)
	done := make(chan bool)
	go func() {
		start, what := time.Now(), ""
		t := time.NewTicker(200 * time.Millisecond)
		defer t.Stop()
		for {
			select {
			case s, ok := <-stage:
				if !ok {
					fmt.Fprintf(os.Stderr, "\r%70s\r", "")
					close(done)
					return
				}
				what = s
			case <-t.C:
				fmt.Fprintf(os.Stderr, "\r%-70s", fmt.Sprintf("trying %s... %.0fs", what, time.Since(start).Seconds()))
			}
		}
	}()
	return func(s string) { stage <- s }, func() { close(stage); <-done }
}
