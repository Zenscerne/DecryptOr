package crack

import (
	"testing"
	"time"

	"decryptor/internal/lang"
)

// TestBlind gives the search a message in each cipher with no hint of which it
// is or what the key was.
func TestBlind(t *testing.T) {
	lang.Load()
	text := letters(prose)[:170]
	for _, op := range []string{
		"substitution MIRROR", "substitution QAZWSXEDCRFVTGBYHNUJMIKOLP", "vigenere ORCHARD", "beaufort LANTERN", "autokey HARBOUR", "porta HARBOUR", "gronsfeld 31415",
		"trithemius 4", "columnar LANTERN", "columnar 7-2-9-4-1-8-3-6-5", "myszkowski TOMATO", "amsco 4-1-3-2-5", "redefence 2-3-1-4", "route 9 spiral-t", "skip 7", "double-columnar ORCHARD",
		"playfair MONARCHY", "bifid LANTERN period 7", "trifid HARBOUR period 5", "hill HILL", "phillips ORCHARD", "fractionated-morse ROUNDTABLE",
		"nihilist ZEBRAS RUSSIAN", "morbit WISECRACK", "pollux .-x.-x.-x.", "checkerboard ESTONIAR 26", "symbols ∆=A ◊=B ○=C ●=D □=E ■=F ▲=G ▼=H ◆=I ★=J ☆=K ♠=L ♣=M ♥=N ♦=O ♪=P ♫=Q ☼=R ☽=S ☾=T ⚡=U ⚙=V ✓=W ✗=X ✚=Y ✦=Z",
		"vigenere LANTERN > to hex > to reverse > to base64", "playfair MONARCHY > to reverse > to hex", "xor secret > to hex", "xor Zen42 > to base64", "columnar LANTERN > to base64", "vigenere ORCHARD > to hex > to base64", "playfair MONARCHY > to binary",
	} {
		start := time.Now()
		r := Solve(bake(t, "to "+op, text), Options{}).Results
		took := time.Since(start)
		if len(r) == 0 || !alike(r[0].Plain, text) {
			t.Errorf("%s: got %.1f %s %.60q", op, r[0].Score, r[0].Chain(), r[0].Plain)
		} else if v, _ := Judge(r); v < Likely {
			t.Errorf("%s: solved, but judged %v", op, v)
		}
		t.Logf("%-46.46s %5d ms  %.40s", op, took.Milliseconds(), r[0].Named())
	}
}

func TestRecognised(t *testing.T) {
	for in, want := range map[string]string{
		"5f4dcc3b5aa765d61d8327deb882cf99":                             "an MD5 or NTLM hash",
		"$2b$12$EixZaYVK1fsbw1ZfbX3OXePaWxn96p36WQoeG6Lruj3vjPGga31lW": "a bcrypt password hash",
		"123e4567-e89b-12d3-a456-426614174000":                         "a UUID, an ID with no message in it",
	} {
		rep := Solve(in, Options{})
		if rep.Known == nil || rep.Known.Name != want || rep.Summary().Title != "recognised" {
			t.Errorf("%s: got %+v, %s", in, rep.Known, rep.Summary().Title)
		}
	}
	// 32 hex digits that do say something are still decoded.
	if r := Solve("4d656574206d65206174206e6f6f6e21", Options{}).Results; r[0].Plain != "Meet me at noon!" {
		t.Errorf("got %q", r[0].Plain)
	}
}
