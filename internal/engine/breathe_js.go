package engine

import "time"

var breath = time.Now()

// breathe lets the browser deliver messages, such as one that says to stop. A
// worker hears nothing while it is busy.
func breathe() {
	if time.Since(breath) > 80*time.Millisecond {
		time.Sleep(time.Millisecond) // less would be over before the browser gets its turn
		breath = time.Now()
	}
}
