package words

import (
	"os"
	"slices"
	"testing"
)

// What the quick list finds has to be what the whole list puts first.
func TestQuick(t *testing.T) {
	read := func(name string) *index {
		b, err := os.ReadFile("data/" + name + ".bin")
		if err != nil {
			t.Fatal(err)
		}
		x, err := unpack(b)
		if err != nil {
			t.Fatal(err)
		}
		return x
	}
	quick, whole := read("quick"), read("common")
	for _, p := range []string{"m_nk_y", "C*aC*aC*a", "<listen>", `"_____ _____"`, "the b*"} {
		find := func(x *index, join bool) ([]Match, bool) {
			m := newMachine()
			id, err := parsePattern(m, p)
			if err != nil {
				t.Fatal(err)
			}
			f := (&searcher{x: x, m: m, join: join}).run(id, Limits{Max: 100})
			slices.SortStableFunc(f.Matches, func(a, b Match) int {
				if a.Score != b.Score {
					return int((b.Score - a.Score) * 1e6)
				}
				return slices.Compare([]byte(a.Text), []byte(b.Text))
			})
			return f.Matches, f.More
		}
		a, more := find(quick, false)
		b, _ := find(whole, true)
		if len(a) == 0 || more && len(a) != 100 {
			t.Errorf("%s: %d found", p, len(a))
		}
		for i := range a { // the last few can be as common as others that are left out
			if a[i].Score > a[len(a)-1].Score && a[i] != b[i] {
				t.Errorf("%s: %v, but the whole list has %v", p, a[i], b[i])
				break
			}
		}
	}
}
