package squash

import (
	"math/rand"
	"os"
	"testing"
)

// words.lzma is read by internal/lang, whose tests say whether it came out
// right. Here it is only broken in many ways.
func TestDamaged(t *testing.T) {
	b, err := os.ReadFile("../lang/data/words.lzma")
	if err != nil {
		t.Fatal(err)
	}
	if out, err := Open(b); err != nil || len(out) != Size(b) {
		t.Fatal(len(out), err)
	}
	r := rand.New(rand.NewSource(1))
	for range 60 {
		c := append([]byte{}, b...)
		for range 1 + r.Intn(4) {
			c[r.Intn(20)*r.Intn(2)*r.Intn(len(c)/20)] = byte(r.Intn(256))
		}
		if Size(c) < 1<<24 {
			Open(c[:r.Intn(len(c))])
		}
	}
	for n := range 20 {
		Open(b[:n])
	}
}
