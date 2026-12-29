package lang

import (
	"testing"
	"time"
)

func num(s string) []uint8 {
	b := []uint8(s)
	for i := range b {
		b[i] -= 'A'
	}
	return b
}

func TestModel(t *testing.T) {
	start := time.Now()
	Load()
	t.Logf("loaded in %v", time.Since(start))
	if r := Rank(num("THE")); r < 0 || r > 5 {
		t.Errorf("THE is ranked %d", r)
	}
	if Rank(num("XQZJV")) != -1 {
		t.Error("nonsense is in the dictionary")
	}
	for i := 0; i < len(Words); i += 997 {
		if Rank(Words[i].Letters) != i {
			t.Fatalf("word %d can't be found", i)
		}
	}
	good, bad := Segment(num("MEETMEATTHEOLDMILL")), Segment(num("XQZJVKWPFHGTRMLLQW"))
	if good < bad+10 {
		t.Errorf("English scores %.1f, noise %.1f", good, bad)
	}
	if w := Split(num("SEEYOUATNOON")); len(w) != 4 {
		t.Errorf("split into %d words", len(w))
	}
}

func BenchmarkSegment(b *testing.B) {
	Load()
	p := num("HEYHELLOITSMEZENCANYOUTRYTOSOLVEMYPUZZLEREALQUICK")
	for range b.N {
		Segment(p)
	}
}

func BenchmarkQuick(b *testing.B) {
	Load()
	p := num("HEYHELLOITSMEZENCANYOUTRYTOSOLVEMYPUZZLEREALQUICK")
	for range b.N {
		Quick(p)
	}
}
