//go:build !onlywords && !onlytext

package engine

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"math"

	"decryptor/internal/sound"
	"decryptor/internal/stego"
)

func init() {
	add(map[string]func(*Reply, *Request){
		"sound/open": soundOpen, "sound/about": soundAbout, "sound/report": soundReport, "sound/bits": soundBits,
	})
}

func soundOpen(w *Reply, r *Request) {
	_, b, ok := readFile(w, r)
	if !ok {
		return
	}
	if bytes.HasPrefix(b, []byte("MThd")) {
		song, err := sound.MIDI(b)
		if err != nil {
			w.Fail(err.Error())
			return
		}
		withData(w, map[string]any{"format": "MIDI", "song": song}, nil)
		return
	}
	x, err := sound.Open(b)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	var out bytes.Buffer
	for _, c := range x.Data {
		binary.Write(&out, binary.LittleEndian, c)
	}
	withData(w, map[string]any{"format": x.Format, "rate": x.Rate, "bits": x.Bits, "channels": len(x.Data), "exact": x.Raw != nil}, out.Bytes())
}

// soundAbout reads what is written in the file and in its lowest bits.
func soundAbout(w *Reply, r *Request) {
	_, b, ok := readFile(w, r)
	if !ok {
		return
	}
	out := stego.Around(b)
	if x, err := sound.Open(b); err == nil {
		out = append(out, x.LowBits()...)
	}
	reply(w, append([]stego.Finding{}, out...))
}

// soundReport listens to samples, one channel after another.
func soundReport(w *Reply, r *Request) {
	var q struct{ Rate, Channels int }
	json.Unmarshal([]byte(r.Options), &q)
	_, b, ok := readFile(w, r)
	if !ok {
		return
	}
	if q.Rate < 1 || q.Channels < 1 || q.Channels > 32 {
		w.Fail("couldn't read that")
		return
	}
	n := len(b) / 4 / q.Channels
	data := make([][]float32, q.Channels)
	for c := range data {
		data[c] = make([]float32, n)
		for i := range data[c] {
			v := math.Float32frombits(binary.LittleEndian.Uint32(b[4*(c*n+i):]))
			if v != v || v > 1e6 || v < -1e6 {
				v = 0
			}
			data[c][i] = v
		}
	}
	reply(w, append([]stego.Finding{}, sound.Report(data, q.Rate)...))
}

func soundBits(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	x, err := sound.Open(b)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	limit := 4096
	if q.Whole {
		limit = 0
	}
	d := x.Extract(q.Bits, limit)
	kind, ext := stego.KindOf(d)
	withData(w, map[string]any{"kind": kind, "ext": ext}, d)
}
