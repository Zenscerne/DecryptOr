//go:build !onlywords && !onlytext

package engine

import (
	"bytes"
	"encoding/binary"
	"encoding/json"

	"decryptor/internal/stego"
)

func init() {
	add(map[string]func(*Reply, *Request){
		"picture/open": pictureOpen, "picture/report": pictureReport, "picture/bits": pictureBits, "picture/keys": pictureKeys,
		"picture/save": pictureSave, "picture/qr": pictureQR, "qr": repairQR, "picture/symbols": pictureSymbols,
	})
}

// Pictures and recordings are sent as they are, with the options in a header.

type fileRequest struct {
	W, H  int // set when the body is pixels and not a file
	Frame int
	Size  int // of a QR code
	Keys  []string
	Bits  stego.Bits
	Whole bool
	Text  string
	stego.SymbolOptions
}

func readFile(w *Reply, r *Request) (q fileRequest, b []byte, ok bool) {
	if r.Options != "" && json.Unmarshal([]byte(r.Options), &q) != nil {
		w.Fail("couldn't read that")
		return
	}
	return q, r.Body, true
}

func (q fileRequest) picture(b []byte) (*stego.Picture, error) {
	if q.W > 0 && q.H > 0 && len(b) == 4*q.W*q.H {
		return &stego.Picture{W: q.W, H: q.H, Pix: b}, nil
	}
	return stego.Open(b)
}

// withData answers with some JSON and then plain bytes, which would take longer
// to pack and unpack than to look at.
func withData(w *Reply, head any, data []byte) {
	j, _ := json.Marshal(head)
	binary.Write(w, binary.LittleEndian, uint32(len(j)))
	w.Write(j)
	w.Write(data)
}

func pictureOpen(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	var p *stego.Picture
	var err error
	frames := 1
	if bytes.HasPrefix(b, []byte("GIF8")) {
		var one *stego.Picture
		if one, frames, err = stego.Frame(b, q.Frame); one != nil {
			p = one
			err = nil
		}
	}
	if p == nil {
		p, err = q.picture(b)
	}
	if err != nil {
		w.Fail(err.Error())
		return
	}
	withData(w, map[string]any{"format": p.Format, "w": p.W, "h": p.H, "alpha": p.Alpha, "palette": p.Index != nil || p.Format == "GIF", "deep": p.Low != nil, "frames": frames}, p.Pix)
}

func pictureReport(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	var out []stego.Finding
	if p, err := q.picture(b); err == nil {
		out = p.Report(b)
	} else {
		out = stego.Around(b)
	}
	if q.Whole {
		for i, t := range stego.Strings(b, 12) {
			if i == 0 {
				out = append(out, stego.Finding{Title: "Words in the file"})
			}
			if i < 200 {
				out[len(out)-1].Text += t + "\n"
			}
		}
	}
	reply(w, append([]stego.Finding{}, out...))
}

func pictureBits(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	p, err := q.picture(b)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	limit := 4096
	if q.Whole {
		limit = 0
	}
	d := p.Extract(q.Bits, limit)
	kind, ext := stego.KindOf(d)
	withData(w, map[string]any{"kind": kind, "ext": ext}, d)
}

func pictureKeys(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	type found struct {
		stego.Finding
		Key string `json:"key"`
	}
	out := []found{}
	for _, k := range q.Keys {
		if breathe(); r.Ctx.Err() != nil {
			return
		}
		for _, f := range stego.Keyed(b, k) {
			if f.Look || len(q.Keys) == 1 {
				out = append(out, found{f, k})
			}
		}
	}
	reply(w, out)
}

func pictureSave(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	d, err := stego.PNG(b, q.W, q.H)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	w.Write(d)
}

type qrReply struct {
	Size    int              `json:"size"`
	Cells   []byte           `json:"cells"`
	Results []stego.QRResult `json:"results"`
	Found   bool             `json:"found"`
}

// pictureQR finds a QR code in a picture and repairs it.
func pictureQR(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	p, err := q.picture(b)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	code, res := p.ReadQR(q.Size)
	reply(w, qrReply{code.Size, code.Cells, append([]stego.QRResult{}, res...), len(code.Cells) > 0})
}

// repairQR repairs a code given as squares.
func repairQR(w *Reply, r *Request) {
	var q struct {
		Size  int    `json:"size"`
		Cells []byte `json:"cells"`
	}
	if json.Unmarshal(r.Body, &q) != nil {
		w.Fail("couldn't read that")
		return
	}
	reply(w, qrReply{q.Size, q.Cells, append([]stego.QRResult{}, stego.QR{Size: q.Size, Cells: q.Cells}.Repair()...), true})
}

// pictureSymbols finds and reads symbols.
func pictureSymbols(w *Reply, r *Request) {
	q, b, ok := readFile(w, r)
	if !ok {
		return
	}
	p, err := q.picture(b)
	if err != nil {
		w.Fail(err.Error())
		return
	}
	reply(w, p.ReadSymbols(q.SymbolOptions))
}
