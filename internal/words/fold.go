package words

import "strings"

const (
	accented = "àáâãäåāăąçćĉċčðďđèéêëēĕėęěĝğġģĥħìíîïĩīĭįıĵķĺļľŀłñńņňòóôõöøōŏőŕŗřśŝşšșţťŧțùúûüũūŭůűųŵýŷÿźżž"
	plain    = "aaaaaaaaacccccdddeeeeeeeeegggghhiiiiiiiiijklllllnnnnooooooooorrrsssssttttuuuuuuuuuuwyyyzzz"
)

var folds = func() map[rune]string {
	m := map[rune]string{'ß': "ss", 'ẞ': "ss", 'æ': "ae", 'Æ': "ae", 'œ': "oe", 'Œ': "oe", 'þ': "th", 'Þ': "th"}
	i := 0
	for _, r := range accented {
		m[r] = plain[i : i+1]
		m[[]rune(strings.ToUpper(string(r)))[0]] = plain[i : i+1]
		i++
	}
	return m
}()

const ascii = "abcdefghijklmnopqrstuvwxyz"

func foldRune(r rune) string {
	switch {
	case r >= 'a' && r <= 'z':
		return ascii[r-'a' : r-'a'+1]
	case r >= 'A' && r <= 'Z':
		return ascii[r-'A' : r-'A'+1]
	case r < 128:
		return ""
	}
	return folds[r]
}

// Fold lowers a text and takes off its accents. Other characters stay.
func Fold(s string) string {
	var b strings.Builder
	for _, r := range s {
		if f := foldRune(r); f != "" {
			b.WriteString(f)
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}
