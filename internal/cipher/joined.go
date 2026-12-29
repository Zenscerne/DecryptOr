package cipher

import (
	"math"
	"slices"
	"strings"

	"decryptor/internal/lang"
)

// decodeRunTogether reads letter numbers with nothing between them, such as
// 851212 for 8 5 12 12. There are many ways to split them, so it keeps the ones
// that look most like English. from is the number of the letter A.
func decodeRunTogether(from int) func(string) []string {
	return func(s string) []string {
		lang.Load()
		long := false
		out := perWord(s, func(w string) (string, bool) {
			var parts []string
			for _, d := range strings.FieldsFunc(w, func(r rune) bool { return strings.ContainsRune(" ,-.;:", r) }) {
				if !only(d, digits) || len(d) > 3000 {
					return "", false
				}
				long = long || len(d) >= 5
				l := splitLetters(d, from)
				if l == nil {
					return "", false
				}
				parts = append(parts, Text(l))
			}
			return strings.Join(parts, " "), true
		})
		if !long || out == "" {
			return nil
		}
		return []string{out}
	}
}

func splitLetters(d string, from int) []uint8 {
	type state struct {
		cost float64
		prev *state
		last [3]int8 // the letters before, the newest last; -1 before the start
		l    uint8
	}
	price := func(st *state, l uint8) float64 {
		a, b, c := st.last[0], st.last[1], st.last[2]
		switch {
		case a >= 0:
			return float64(lang.P4[((int(a)*26+int(b))*26+int(c))*26+int(l)])
		case b >= 0:
			return float64(lang.P3[(int(b)*26+int(c))*26+int(l)])
		case c >= 0:
			return float64(lang.P2[int(c)*26+int(l)])
		}
		return float64(lang.P1[l])
	}
	at := make([]map[[3]int8]*state, len(d)+1)
	at[0] = map[[3]int8]*state{{-1, -1, -1}: {last: [3]int8{-1, -1, -1}}}
	const wide = 400
	for i := range d {
		if at[i] == nil {
			continue
		}
		list := make([]*state, 0, len(at[i]))
		for _, st := range at[i] {
			list = append(list, st)
		}
		slices.SortFunc(list, func(a, b *state) int {
			switch {
			case a.cost > b.cost:
				return -1
			case a.cost < b.cost:
				return 1
			}
			return slices.Compare(a.last[:], b.last[:])
		})
		for _, st := range list[:min(wide, len(list))] {
			for n := 1; n <= 2 && i+n <= len(d); n++ {
				v := int(d[i] - '0')
				if n == 2 {
					v = v*10 + int(d[i+1]-'0')
				}
				if v -= from; v < 0 || v > 25 {
					continue
				}
				l := uint8(v)
				next := [3]int8{st.last[1], st.last[2], int8(l)}
				c := st.cost + price(st, l)
				if d[i] == '0' && n == 2 {
					c -= 0.3 // 08 for 8 is less usual, and tends to be used throughout
				}
				if at[i+n] == nil {
					at[i+n] = map[[3]int8]*state{}
				}
				if old := at[i+n][next]; old == nil || c > old.cost {
					at[i+n][next] = &state{c, st, next, l}
				}
			}
		}
		at[i] = nil
	}
	var best *state
	top := math.Inf(-1)
	for _, st := range at[len(d)] {
		if st.cost > top || st.cost == top && slices.Compare(st.last[:], best.last[:]) < 0 {
			best, top = st, st.cost
		}
	}
	var out []uint8
	for ; best != nil && best.prev != nil; best = best.prev {
		out = append(out, best.l)
	}
	slices.Reverse(out)
	return out
}

func joinLetters(from int) func(string) string {
	return func(s string) string {
		var words []string
		for _, w := range strings.Fields(s) {
			var b strings.Builder
			for _, l := range Letters(w) {
				b.WriteString(itoa(int(l) + from))
			}
			words = append(words, b.String())
		}
		return strings.Join(words, " ")
	}
}
