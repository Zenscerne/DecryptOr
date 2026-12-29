package cipher

import (
	_ "embed"
	"fmt"
	"strconv"
	"strings"
	"sync"
)

//go:embed data/isbn.txt
var isbnData string

type isbnGroup struct {
	name   string
	ranges [][3]int // from, to and length of the publisher's number
}

// isbnGroups is keyed by what an ISBN starts with, such as 9780.
var isbnGroups = sync.OnceValue(func() map[string]isbnGroup {
	m := map[string]isbnGroup{}
	for _, l := range strings.Split(strings.TrimSpace(isbnData), "\n") {
		f := strings.Split(l, "\t")
		g := isbnGroup{name: f[1]}
		for _, r := range strings.Split(f[2], ";") {
			var x [3]int
			if n, _ := fmt.Sscanf(r, "%d-%d-%d", &x[0], &x[1], &x[2]); n == 3 {
				g.ranges = append(g.ranges, x)
			}
		}
		m[f[0]] = g
	}
	return m
})

func isbn13Check(d string) byte { // of the first 12 digits
	s := 0
	for i := range 12 {
		s += int(d[i]-'0') * (1 + 2*(i%2))
	}
	return byte('0' + (10-s%10)%10)
}

func isbn10Check(d string) byte { // of the first 9 digits
	s := 0
	for i := range 9 {
		s += int(d[i]-'0') * (10 - i)
	}
	if c := (11 - s%11) % 11; c < 10 {
		return byte('0' + c)
	}
	return 'X'
}

// hyphens puts an ISBN-13 into its parts and names the group it belongs to.
func hyphens(d string) (string, string, bool) {
	for n := 4; n <= 8; n++ {
		g, ok := isbnGroups()[d[:n]]
		if !ok {
			continue
		}
		rest := d[n:12]
		v, _ := strconv.Atoi((rest + "0000000")[:7])
		for _, r := range g.ranges {
			if v >= r[0] && v <= r[1] && r[2] < len(rest) {
				return strings.Join([]string{d[:3], d[3:n], rest[:r[2]], rest[r[2]:], d[12:]}, "-"), g.name, true
			}
		}
		return d, g.name, false // the group exists but not such a publisher
	}
	return d, "", false
}

// Book is a reading of some digits as an ISBN.
type Book struct {
	ISBN13, ISBN10, Split, Group string
	Added                        string // what had to be filled in
	Good                         bool   // a check digit was there, and it fits
	Known                        bool   // the publisher's range has been given out
}

// Books reads digits as an ISBN, complete or with its beginning or its check
// digit missing. Every reading that could be real is returned, the best first.
func Books(s string) []Book {
	s = strings.ToUpper(strings.TrimSpace(s))
	for _, p := range []string{"ISBN-13", "ISBN-10", "ISBN", "SBN"} {
		s = strings.TrimPrefix(s, p)
	}
	d := strings.Map(func(r rune) rune {
		if strings.ContainsRune(" -:.\u2010\u2011\u2012\u2013\t", r) {
			return -1
		}
		return r
	}, s)
	n := len(d)
	if n < 8 || n > 13 || strings.Trim(d[:n-1], digits) != "" || strings.Trim(d[n-1:], digits+"X") != "" {
		return nil
	}
	x := d[n-1] == 'X'
	var out []Book
	add := func(first12 string, check byte, added string, ten bool) {
		if len(first12) != 12 || !strings.HasPrefix(first12, "978") && !strings.HasPrefix(first12, "979") {
			return
		}
		b := Book{ISBN13: first12 + string(isbn13Check(first12)), Added: added}
		if strings.HasPrefix(first12, "978") {
			b.ISBN10 = first12[3:] + string(isbn10Check(first12[3:]))
		}
		if check != 0 {
			want := isbn13Check(first12)
			if ten {
				want = isbn10Check(first12[3:])
			}
			if check != want {
				return
			}
			b.Good = true
		}
		b.Split, b.Group, b.Known = hyphens(b.ISBN13)
		if b.Group == "" {
			return
		}
		for _, o := range out {
			if o.ISBN13 == b.ISBN13 {
				return
			}
		}
		out = append(out, b)
	}
	last := d[n-1]
	switch n {
	case 13:
		if !x {
			add(d[:12], last, "", false)
		}
	case 12: // no check digit, or no first digit
		if !x {
			add("9"+d[:11], last, "the first 9", false)
			add(d, 0, "the last digit, "+string(isbn13Check(d)), false)
		}
	case 11: // the 97 left off
		if !x {
			add("97"+d[:10], last, "97 at the front", false)
		}
	case 10:
		add("978"+d[:9], last, "", true)
		if !x {
			for _, p := range []string{"978", "979"} {
				add(p+d[:9], last, p+" at the front", false)
			}
			add("97"+d, 0, "97 at the front and the last digit", false)
		}
	case 9: // an SBN from before 1970, or an ISBN-10 without its last digit
		add("9780"+d[:8], last, "0 at the front (an SBN, used until 1970)", true)
		if !x {
			add("9780"+d[:8], last, "9780 at the front", false)
			add("9781"+d[:8], last, "9781 at the front", false)
			add("978"+d, 0, "the last digit, "+string(isbn10Check(d)), false)
		}
	case 8:
		if !x {
			add("9780"+d, 0, "0 at the front and the last digit", false)
		}
	}
	// A reading with a fitting check digit is far better than one without.
	good := out[:0:0]
	for _, pass := range []func(Book) bool{func(b Book) bool { return b.Good && b.Known }, func(b Book) bool { return !b.Good && b.Known }, func(b Book) bool { return b.Good && !b.Known }} {
		for _, b := range out {
			if pass(b) {
				good = append(good, b)
			}
		}
	}
	return good
}

func recogniseBook(s string) *Known {
	list := Books(s)
	if len(list) == 0 || len(Letters(s)) > 4 && !strings.Contains(strings.ToUpper(s), "SBN") {
		return nil
	}
	b := list[0]
	if !b.Good && (len(strings.TrimSpace(s)) < 9 || DotNumbers(s) > 0) {
		return nil // eight digits could be anything
	}
	k := &Known{Name: "a book number (ISBN)", Note: "Look it up to find the book.", Link: "https://openlibrary.org/isbn/" + b.ISBN13}
	if n := len(strings.Map(func(r rune) rune {
		if r < '0' || r > '9' {
			return -1
		}
		return r
	}, s)); b.Good && n < 12 && !strings.Contains(strings.ToUpper(s), "SBN") {
		k.Name = "probably a book number (ISBN)"
		k.Note = "About one number in ten passes the same check by chance, so look it up to be sure."
	}
	if !b.Good {
		k.Name = "possibly a book number (ISBN) with digits missing"
	}
	row := func(a, b string) {
		if b != "" {
			k.Rows = append(k.Rows, [2]string{a, b})
		}
	}
	row("ISBN-13", b.Split)
	row("ISBN-10", b.ISBN10)
	row("Language or Region", b.Group)
	row("Filled In", b.Added)
	if b.Good {
		row("Check Digit", "Correct")
	} else {
		row("Check Digit", "Missing, so this can't be confirmed")
	}
	for _, o := range list[1:] {
		row("Could Also Be", o.Split+" ("+o.Group+", adding "+o.Added+")")
	}
	return k
}
