package stego

import (
	"os"
	"testing"
)

// Files from strangers are often broken on purpose. None may crash it.
func FuzzFiles(f *testing.F) {
	list, _ := os.ReadDir("testdata")
	for _, e := range list {
		if b, err := os.ReadFile("testdata/" + e.Name()); err == nil && len(b) < 20000 {
			f.Add(b)
		}
	}
	f.Add([]byte("ID3\x03\x00\x00\x00\x00\x00\x20COMM\x00\x00\x00\x0a\x00\x00\x01eng\xff\xfeh\x00\xff\xfei\x00"))
	f.Add([]byte("%PDF-1.4 /Title (hello \\) there) /Author <</x"))
	f.Add([]byte("P6 2 2 255\n123456789012"))
	f.Fuzz(func(t *testing.T, b []byte) {
		Around(b)
		Keyed(b, "")
		if p, err := Open(b); err == nil && p.W*p.H < 40000 {
			p.Report(b)
			p.ReadQR(0)
			p.ReadSymbols(SymbolOptions{})
		}
	})
}
