// build puts the site together:
//
//	go run ./tools/build OUT          OUT is made anew, so don't keep anything in it
//	go run ./tools/build -serve OUT   and shows it at http://localhost:8080
//
// Everything in OUT is a plain file, for GitHub Pages or any other host.
package main

import (
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"io/fs"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"

	"decryptor/internal/squash"
)

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func main() {
	args := os.Args[1:]
	serve := len(args) > 0 && args[0] == "-serve"
	if serve {
		args = args[1:]
	}
	if len(args) != 1 {
		check(fmt.Errorf("say where to put the site: go run ./tools/build OUT"))
	}
	out := args[0]
	if b, err := os.ReadDir(out); err == nil && len(b) > 0 {
		if _, err := os.Stat(filepath.Join(out, "engine.bin")); err != nil {
			check(fmt.Errorf("%s has other things in it", out))
		}
	}
	check(os.RemoveAll(out))
	files := map[string][]byte{}
	folder := func(from, to string) {
		check(filepath.WalkDir(from, func(p string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			b, err := os.ReadFile(p)
			rel, _ := filepath.Rel(from, p)
			files[to+filepath.ToSlash(rel)] = b
			return err
		}))
	}
	folder("web", "")
	folder("tools/site/out", "tools/")

	// The packed parts: CyberChef's engine, what Tesseract knows about English, and libraries.
	unpack := func(name, to string) {
		b := open(name)
		n := 4 + int(binary.LittleEndian.Uint32(b))
		var index map[string][2]int
		check(json.Unmarshal(b[4:n], &index))
		for k, at := range index {
			files[to+k] = b[n+at[0]:][:at[1]]
		}
	}
	unpack("packed/chef.lzma", "chef/")
	unpack("packed/parts.lzma", "")
	files["chef/assets/tesseract/lang-data/eng.traineddata.gz"] = zip(open("packed/ocr.lzma"))

	files["links-known.js"] = files["tools/links-known.js"]
	delete(files, "tools/links-known.js")

	// Each of the website's tools gets a page.
	for f := range files {
		slug, ok := strings.CutSuffix(strings.TrimPrefix(f, "tools/"), ".js")
		if !ok || !strings.HasPrefix(f, "tools/") || strings.HasSuffix(slug, "-worker") || slug == "tool-kit" || strings.Contains(slug, "/") {
			continue
		}
		files["tools/"+slug+"/index.html"] = []byte(strings.ReplaceAll(toolPage, "SLUG", slug))
	}
	for _, f := range []string{"tool.css", "tool-before.js", "tool-after.js"} {
		files["tools/"+f] = files[f]
		delete(files, f)
	}

	// The engine.
	wasm := filepath.Join(os.TempDir(), "decryptor-engine.wasm")
	c := exec.Command("go", "build", "-trimpath", "-ldflags", "-s -w", "-o", wasm, "./cmd/engine")
	c.Env = append(os.Environ(), "GOOS=js", "GOARCH=wasm", "CGO_ENABLED=0")
	c.Stderr = os.Stderr
	check(c.Run())
	b, err := os.ReadFile(wasm)
	check(err)
	files["engine.bin"] = zip(b)
	root, err := exec.Command("go", "env", "GOROOT").Output()
	check(err)
	for _, dir := range []string{"lib", "misc"} { // where it is depends on the version of Go
		if b, err := os.ReadFile(filepath.Join(strings.TrimSpace(string(root)), dir, "wasm", "wasm_exec.js")); err == nil {
			files["wasm_exec.js"] = b
			break
		}
	}
	if files["wasm_exec.js"] == nil {
		check(fmt.Errorf("Go's wasm_exec.js wasn't found"))
	}
	for to, from := range map[string]string{"lists": "lists", "common": "common", "full": "phrases"} {
		b, err := os.ReadFile("internal/words/data/" + from + ".bin")
		check(err)
		files["words/"+to+".bin"] = b
	}

	// A new version has new addresses, so that nobody gets half of the old one.
	h := sha256.New()
	names := []string{}
	for n := range files {
		names = append(names, n)
	}
	slices.Sort(names)
	total := 0
	for _, n := range names {
		fmt.Fprintf(h, "%s %d\n", n, len(files[n]))
		h.Write(files[n])
		total += len(files[n])
	}
	v := hex.EncodeToString(h.Sum(nil))[:10]
	page := string(files["index.html"])
	page = strings.Replace(page, `<html lang="en">`, `<html lang="en" data-build="`+v+`">`, 1)
	for _, n := range names {
		if e := filepath.Ext(n); !strings.Contains(n, "/") && (e == ".js" || e == ".css") {
			page = strings.ReplaceAll(page, `"`+n+`"`, `"`+n+`?v=`+v+`"`)
		}
	}
	files["index.html"] = []byte(page)
	files[".nojekyll"] = nil // GitHub shouldn't process anything
	for n, b := range files {
		p := filepath.Join(out, filepath.FromSlash(n))
		check(os.MkdirAll(filepath.Dir(p), 0o755))
		check(os.WriteFile(p, b, 0o644))
	}
	fmt.Printf("%d files, %.1f MB, in %s\n", len(files), float64(total)/1e6, out)
	if serve {
		fmt.Println("http://localhost:8080")
		check(http.ListenAndServe("localhost:8080", http.FileServer(http.Dir(out))))
	}
}

func open(name string) []byte {
	b, err := os.ReadFile(name)
	check(err)
	b, err = squash.Open(b)
	check(err)
	return b
}

func zip(b []byte) []byte {
	var out bytes.Buffer
	z, _ := gzip.NewWriterLevel(&out, gzip.BestCompression)
	z.Write(b)
	check(z.Close())
	return out.Bytes()
}

const toolPage = `<!doctype html>
<html lang="en" data-theme="dark"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https:; font-src 'self' https://www.zenscerne.xyz; connect-src 'self'; worker-src 'self'; base-uri 'self'">
<base href="../"><title>DecryptOr</title><link rel="stylesheet" href="site.css"><link rel="stylesheet" href="tool.css"></head>
<body><div id="tool" class="toolpage"></div>
<script src="../lib/react.js"></script><script src="../lib/react-dom.js"></script><script src="tool-before.js"></script>
<script src="tool-kit.js"></script><script src="SLUG.js"></script><script src="tool-after.js"></script></body></html>
`
