package crack

import (
	"slices"
	"sort"
	"time"

	"decryptor/internal/cipher"
)

// attacks are the ways into ciphers outside the Vigenere family, for text made
// of letters.
var attacks = []attack{
	{"trithemius", [3]func(*board){trithemius}},
	{"substitution", [3]func(*board){both(substitutionWords(20_000), substitution(4, 5000)), substitution(16, 12_000), substitution(48, 25_000)}},
	{"transposition", [3]func(*board){smallOrders, both(columnar(5, 12, 2), wordColumns(30_000), doubleColumnar(0, 12_000)), both(columnar(7, 20, 12), doubleColumnar(12_000, 70_000))}},
	{"grille", [3]func(*board){grille}},
	{"hill", [3]func(*board){hill(2), hill(3)}},
	{"playfair", [3]func(*board){playfairWords(20_000), both(playfairWords(140_000), playfair(8, 60_000)), playfair(160, 100_000)}},
	{"bifid", [3]func(*board){bifidWords(3_000), both(bifidWords(40_000), bifid(6, 50_000, 2)), bifid(60, 100_000, 3)}},
	{"four-square", [3]func(*board){nil, both(pairWords, pairs("four-square", 2, 6, 60_000, 160)), pairs("four-square", 2, 80, 150_000, 120)}},
	{"two-square", [3]func(*board){nil, nil, both(pairs("two-square", 0, 50, 150_000, 160), pairs("two-square-h", 1, 50, 150_000, 160))}},
	{"trifid", [3]func(*board){nil, trifidWords(30_000)}},
	{"phillips", [3]func(*board){nil, phillipsWords(60_000)}},
	{"fractionated-morse", [3]func(*board){nil, fracMorse(60_000, 4), fracMorse(0, 40)}},
	{"ragbaby", [3]func(*board){nil, ragbaby}},
	{"enigma", [3]func(*board){nil, nil, enigma}},
}

// codeAttacks are for digits, symbols, and letters from a small set.
var codeAttacks = []attack{
	{"adfgx", [3]func(*board){adfgx(6, 2), adfgx(9, 6), adfgx(12, 12)}},
	{"nihilist", [3]func(*board){nihilist}},
	{"symbols", [3]func(*board){symbolCipher(6, 6000), symbolCipher(40, 15_000)}},
	{"pollux", [3]func(*board){pollux}},
	{"checkerboard", [3]func(*board){checkerboard}},
	{"morbit", [3]func(*board){nil, morbit}},
}

func both(fs ...func(*board)) func(*board) {
	return func(b *board) {
		for _, f := range fs {
			if b.done() {
				return
			}
			f(b)
		}
	}
}

// crackLetters runs every attack on a text of letters: the likeliest kinds
// first, and the quick attempts at all of them before the slow ones.
func crackLetters(b *board, opt Options, want func(id string) bool) {
	odds := familyOdds(b.ct)
	odds["vigenere"] += odds["autokey"]
	odds["trithemius"], odds["grille"] = 1, odds["transposition"]
	v := newSolver(b, opt)
	v.prepare(cipher.EveryMode)
	list := append([]attack{{"vigenere", [3]func(*board){
		func(*board) { v.pass(0) }, func(*board) { v.pass(1) }, func(*board) { v.pass(2); v.pass(3) },
	}}}, attacks...)
	// Whole phrases as the key, once the quick attempts at everything else have failed.
	if long := longSolver(b, opt, []cipher.Mode{cipher.Vigenere, cipher.Beaufort}); long != nil {
		list = append([]attack{{"vigenere", [3]func(*board){nil, func(*board) { long.pass(0) }, func(*board) { long.pass(1) }}}}, list...)
	}
	list = slices.DeleteFunc(list, func(a attack) bool { return !want(a.name) })
	sort.SliceStable(list, func(i, j int) bool { return odds[list[i].name] > odds[list[j].name] })
	runLevels(b, opt, list, func(name string, level int) bool {
		if opt.Deep || len(list) < 3 {
			return true
		}
		// On short texts the statistics say little, so leave nothing out.
		return odds[name] > [3]float64{0.0005, 0.003, 0.02}[level]*min(1, float64(len(b.ct))/60)
	})
}

// longSolver looks at keys longer than the usual limit, up to 40 letters. It is nil
// when there isn't enough text for that, or the length is already settled.
func longSolver(b *board, opt Options, modes []cipher.Mode) *solver {
	if opt.MaxKey < 26 || opt.MaxKey >= 40 || opt.KeyLen > 0 || opt.KeyPattern != "" || len(b.ct) < 2*(opt.MaxKey+1) {
		return nil
	}
	opt.longer, opt.MaxKey = opt.MaxKey, min(40, len(b.ct)/2)
	s := newSolver(b, opt)
	s.prepare(modes)
	return s
}

func crackCodes(b *board, opt Options, want func(id string) bool) {
	list := slices.DeleteFunc(slices.Clone(codeAttacks), func(a attack) bool { return !want(a.name) })
	odds := map[string]float64{}
	for _, g := range digitOdds(b.text) {
		odds[g.Id] = g.Share
	}
	sort.SliceStable(list, func(i, j int) bool { return odds[list[i].name] > odds[list[j].name] })
	runLevels(b, opt, list, func(string, int) bool { return true })
}

func runLevels(b *board, opt Options, list []attack, worth func(string, int) bool) {
	end := time.Now().Add(opt.CrackTime)
	stop := b.stop
	b.stop = func() bool { return stop() || time.Now().After(end) }
	for level := range 3 {
		if opt.quick && level == 2 {
			return
		}
		for _, a := range list {
			if a.runs[level] == nil || !worth(a.name, level) {
				continue
			}
			if b.stop() || !opt.Deep && b.top() >= stopAt {
				return
			}
			opt.Progress(TitleOf(a.name))
			a.runs[level](b)
		}
	}
}
