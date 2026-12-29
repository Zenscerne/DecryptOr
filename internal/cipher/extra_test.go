package cipher

import (
	"strings"
	"testing"
)

// Vectors come from Wikipedia, the American Cryptogram Association and the
// pycipher, secretpy and codext libraries.
func TestExtraVectors(t *testing.T) {
	const meet = "meetmebehindtheoldmillatnoon"
	for _, c := range []struct {
		name, key string
		p         Params
		pt, ct    string
	}{
		{"two-square", "EXAMPLE KEYWORD", Params{}, "helpmeobiwankenobi", "HECMXWSRKYXPHWNODG"},
		{"two-square", "EXAMPLE KEYWORD", Params{}, meet, "XWETXWBEKGHCRLPKBRMIFFEVNOQM"},
		{"trifid", "FELIXMARIEDELASTELLE", Params{Period: 5}, "aidetoilecieltaidera", "FMJFVOISSUFTFPUFEQQC"},
		{"trifid", "SECRET", Params{Period: 5}, meet, "GAEQJSJPRLGIVTKJLOFIJTK+WK+Z"},
		{"hill", "GYBNQKURP", Params{}, "act", "POH"},
		{"hill", "HILL", Params{}, "shortexample", "APADJTFTWLFJ"},
		{"hill", "HILL", Params{}, meet, "MUYTMUNDJJLUHAKQXYSMJIWBVLUL"},
		{"adfgx", "BTALPDHOZKQFVSNGICUXMREWY CARGO", Params{}, "attackatonce", "FAXDFADDDGDGFFFAFAXAFAFX"},
		{"adfgx", "SECRET PRIVACY", Params{}, meet, "ADFXFDADDDDFGFXGAXFFGXDDFXAAAFFAXFDDDFGGDAAADFAGADGADGGA"},
		{"adfgvx", "NA1C3H8TB2OME5WRPD4F6G7I9J0KLQSUVXYZ PRIVACY", Params{}, "attackat1200am", "DGDDDAGDDGAFADDFDADVDVFAADVX"},
		{"nihilist", "ZEBRAS RUSSIAN", Params{}, "dynamitewinterpalace", "37 106 62 36 67 47 86 26 104 53 62 77 27 55 57 66 55 36 54 27"},
		{"chaocipher", "HXUCZVAMDSLKPEFJRIGTWOBNYQ PTLNBQDEOYSFAVZKGJRIHWXUMC", Params{}, "welldoneisbetterthanwellsaid", "OAHQHCNYNXTSZJRRHJBYHQKSOUJY"},
		{"fractionated-morse", "ROUNDTABLE", Params{}, "come at once", "CBIILTMHVVFL"},
		{"morbit", "WISECRACK", Params{}, "once upon a time", "27435881512827465679378"},
		{"myszkowski", "TOMATO", Params{}, "wearediscoveredfleeatonce", "ROFOACDTEDSEEEACWEIVRLENE"},
		{"amsco", "41325 2", Params{}, "incompletecolumnarwithalternatingsinglelettersanddigraphs", "CECRTEGLENPHPLUTNANTEIOMOWIRSITDDSINTNALINESAALEMHATGLRGR"},
		{"phillips", "SECRET", Params{}, meet, "NDDANKCKOPWLNEPCULNPUUIAWXXW"},
		{"skip", "3", Params{}, "meetmebehindtheoldmillatnoon", "MTBITOMLNNEEHDEDLTOEMENHLIAO"},
		{"enigma", "B I-II-III AAA FVN PO-ML", Params{}, meet, "BHHGXLOGECMUYZVSBRLZYXCJZBUD"},
		{"enigma", "B I-II-III AAA", Params{}, "aaaaa", "BDZGO"},
		{"trithemius", "3", Params{}, meet, "PIJZTMKOSUARIXVGEXHEIJZTOQRR"},
		{"trithemius", "", Params{}, "hello", "HFNOS"},
	} {
		got, err := Convert(c.name, c.pt, c.key, c.p, true)
		if err != nil || !strings.EqualFold(got, c.ct) {
			t.Errorf("%s %s\n got %s (%v)\nwant %s", c.name, c.key, got, err, c.ct)
			continue
		}
		back, err := Convert(c.name, got, c.key, c.p, false)
		if norm := func(s string) string {
			return strings.ReplaceAll(strings.ReplaceAll(strings.ToUpper(s), " ", ""), "J", "I")
		}; err != nil || !strings.HasPrefix(norm(back), norm(c.pt)) {
			t.Errorf("%s doesn't come back: %s (%v)", c.name, back, err)
		}
	}
}

// Every cipher must undo itself.
func TestExtraRoundTrips(t *testing.T) {
	keys := map[string]string{"four-square": "EXAMPLE KEYWORD", "redefence": "2-3-1-4", "route": "7 spiral-tv", "double-columnar": "LANTERN ORCHARD", "grille": "012301230",
		"two-square-h": "EXAMPLE KEYWORD", "ragbaby": "GROSBEAK", "pollux": ".-x.-x.-x.", "checkerboard": "ESTONIAR 26"}
	const pt = "WE HAVE THE TREASURE MEET ME AT THE OLD MILL AT NOON"
	for name, k := range keys {
		ct, err := Convert(name, pt, k, Params{}, true)
		if err != nil {
			t.Errorf("%s: %v", name, err)
			continue
		}
		back, err := Convert(name, ct, k, Params{}, false)
		if err != nil || !strings.HasPrefix(Text(Letters(back)), Text(Letters(pt))) {
			t.Errorf("%s: %s -> %s (%v)", name, ct, back, err)
		}
	}
	for _, r := range Routes {
		for _, turn := range Turns {
			for _, n := range []int{30, 31, 35} {
				o := RouteOrder(n, 6, r, turn)
				seen := map[int]bool{}
				for _, i := range o {
					seen[i] = true
				}
				if len(o) != n || len(seen) != n {
					t.Fatalf("%s-%s misses letters at length %d", r, turn, n)
				}
			}
		}
	}
}
