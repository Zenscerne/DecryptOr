package engine

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"
	"time"
)

func call(t *testing.T, name, options, body string) (string, []byte) {
	var out bytes.Buffer
	failed := Answer(name, &Request{Ctx: context.Background(), Options: options, Body: []byte(body)}, func(b []byte) { out.Write(b) })
	return failed, out.Bytes()
}

func TestDecode(t *testing.T) {
	_, w := call(t, "decode", "", `{"text":"NGQgNjUgNjUgNzQgMjAgNmQgNjUgMjAgNjEgNzQgMjAgNmUgNmYgNmYgNmU="}`)
	var last struct {
		Title   string
		Answers []answer
	}
	for _, line := range bytes.Split(bytes.TrimSpace(w), []byte("\n")) {
		if err := json.Unmarshal(line, &last); err != nil {
			t.Fatal(err)
		}
	}
	if last.Title != "solved" || last.Answers[0].Text != "Meet me at noon" || last.Answers[0].Chain != "base64 > hex" || len(last.Answers[0].Steps) != 2 {
		t.Errorf("got %+v", last)
	}
}

func TestStopping(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	start := time.Now()
	Answer("decode", &Request{Ctx: ctx, Body: []byte(`{"text":"XQZJVKWPFHGTRMLLQWOZXQZJVKWPFHGTRMLLQWOZ","crack":true,"deep":true}`)}, func([]byte) {})
	if d := time.Since(start); d > 5*time.Second {
		t.Errorf("took %v", d)
	}
}

func TestBake(t *testing.T) {
	var got struct {
		OK     bool
		Steps  []struct{ Text, Error string }
		Output output
	}
	_, b := call(t, "chain", "", `{"text":"hi","steps":["to caesar 1","to base64"]}`)
	json.Unmarshal(b, &got)
	if !got.OK || got.Output.Text != "aWo=" || got.Steps[0].Text != "ij" {
		t.Errorf("got %+v", got)
	}
	_, b = call(t, "chain", "", `{"text":"hi","steps":["reverse","caesar","hex"]}`)
	json.Unmarshal(b, &got)
	if got.OK || len(got.Steps) != 2 || got.Steps[1].Error == "" {
		t.Errorf("a missing key should stop the chain there, got %+v", got)
	}
}
