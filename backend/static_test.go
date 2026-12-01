package main

import (
	"bytes"
	"compress/gzip"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"testing/fstest"
)

func TestStaticCompression(t *testing.T) {
	js := strings.Repeat("console.log('hello');\n", 200)
	files := fstest.MapFS{
		"index.html":    {Data: []byte("<html>" + strings.Repeat("<p>x</p>", 100) + "</html>")},
		"assets/app.js": {Data: []byte(js)},
		"assets/a.png":  {Data: []byte(strings.Repeat("a", 500))},
	}
	compressed, err := precompress(files)
	if err != nil {
		t.Fatal(err)
	}
	s := &server{static: files, compressed: compressed}
	get := func(path, accept string) *http.Response {
		r := httptest.NewRequest("GET", path, nil)
		r.Header.Set("Accept-Encoding", accept)
		w := httptest.NewRecorder()
		s.handleStatic(w, r)
		return w.Result()
	}
	body := func(resp *http.Response) string {
		data, _ := io.ReadAll(resp.Body)
		if resp.Header.Get("Content-Encoding") == "gzip" {
			zr, err := gzip.NewReader(bytes.NewReader(data))
			if err != nil {
				t.Fatal(err)
			}
			data, _ = io.ReadAll(zr)
		}
		return string(data)
	}

	resp := get("/assets/app.js", "br, gzip;q=0.8")
	if resp.Header.Get("Content-Encoding") != "gzip" || !strings.Contains(resp.Header.Get("Content-Type"), "javascript") ||
		resp.Header.Get("Vary") != "Accept-Encoding" || !strings.Contains(resp.Header.Get("Cache-Control"), "immutable") {
		t.Fatalf("headers: %v", resp.Header)
	}
	if body(resp) != js {
		t.Fatal("content differs after decompression")
	}
	for _, accept := range []string{"", "br", "gzip;q=0"} {
		resp := get("/assets/app.js", accept)
		if resp.Header.Get("Content-Encoding") != "" || body(resp) != js {
			t.Errorf("%q: must be sent as is", accept)
		}
	}
	for _, p := range []string{"/", "/index.html", "/r/pods"} {
		resp := get(p, "gzip")
		if resp.StatusCode != 200 || resp.Header.Get("Content-Encoding") != "gzip" || !strings.HasPrefix(body(resp), "<html>") {
			t.Errorf("%s: %d %v", p, resp.StatusCode, resp.Header)
		}
	}
	if get("/assets/a.png", "gzip").Header.Get("Content-Encoding") != "" {
		t.Error("images must not be compressed again")
	}
}
