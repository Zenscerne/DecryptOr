package engine

import (
	"encoding/binary"
	"encoding/json"
	"os"
	"strings"
	"testing"
)

func file(t *testing.T, name string) string {
	b, err := os.ReadFile("../" + name)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestFiles(t *testing.T) {
	with := func(path, options, body string) (string, string) {
		failed, b := call(t, path, options, body)
		return failed, string(b)
	}
	gif, jpg, wav := file(t, "stego/testdata/shuffle-key.gif"), file(t, "stego/testdata/outguess-default.jpg"), file(t, "sound/testdata/lsb.wav")
	for _, c := range []struct{ path, options, body, want string }{
		{"picture/open", `{}`, gif, `"GIF"`},
		{"picture/report", `{}`, jpg, "under the old bridge"},
		{"picture/keys", `{"Keys":["wrong","hello world"]}`, gif, "Meet me at 6"},
		{"picture/symbols", `{}`, file(t, "stego/testdata/symbols-pigpen-hand.png"), "OLD STONE BRIDGE"},
		{"sound/open", `{}`, wav, `"WAV"`},
		{"sound/open", `{}`, file(t, "sound/testdata/song.mid"), `"MIDI"`},
		{"sound/about", `{}`, wav, "the samples hide this message"},
	} {
		if code, got := with(c.path, c.options, c.body); code != "" || !strings.Contains(got, c.want) {
			t.Errorf("%s: %q %.200q", c.path, code, got)
		}
	}
	// What is sent back is some JSON with its length in front, then the bytes.
	_, got := with("sound/open", `{}`, wav)
	n := binary.LittleEndian.Uint32([]byte(got))
	var head struct{ Rate, Channels int }
	if json.Unmarshal([]byte(got[4:4+n]), &head) != nil || head.Rate != 44100 || head.Channels != 1 || (len(got)-4-int(n))%4 != 0 {
		t.Errorf("%+v", head)
	}
	// Nonsense gets an error and never a crash.
	for _, p := range []string{"open", "report", "bits", "keys", "save", "qr", "symbols"} {
		for _, b := range []string{"", "not a picture", gif[:40], jpg[:300]} {
			with("picture/"+p, `{"W":5,"H":-2,"Frame":-4,"Size":-1}`, b)
		}
	}
	for _, p := range []string{"open", "about", "report", "bits"} {
		for _, o := range []string{`{}`, `{"Rate":1,"Channels":32}`, `{"Rate":-1}`, `{`} {
			with("sound/"+p, o, wav[:300])
		}
	}
	for _, q := range []string{`{}`, `{"size":-1}`, `{"size":21,"cells":"AAA="}`, `{"size":100000}`} {
		call(t, "qr", "", q)
	}
}
