package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"net/url"
	"strings"
	"testing"
)

func TestCompressAPIReplies(t *testing.T) {
	big := `{"items":"` + strings.Repeat("a", 4000) + `"}`
	reply := func(query, contentType, body string) *http.Response {
		return &http.Response{
			StatusCode:    http.StatusOK,
			Header:        http.Header{"Content-Type": {contentType}},
			Body:          io.NopCloser(strings.NewReader(body)),
			ContentLength: int64(len(body)),
			Request: &http.Request{Method: http.MethodGet, URL: &url.URL{RawQuery: query},
				Header: http.Header{"Accept-Encoding": {"gzip"}}},
		}
	}

	resp := reply("", "application/json", big)
	if !compressible(resp) {
		t.Fatal("a JSON list must be compressed")
	}
	compress(resp)
	zr, err := gzip.NewReader(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	got, err := io.ReadAll(zr)
	if err != nil || string(got) != big || resp.Header.Get("Content-Encoding") != "gzip" {
		t.Fatalf("wrong compressed reply: %v", err)
	}

	for name, resp := range map[string]*http.Response{
		"watch":        reply("watch=true", "application/json", big),
		"followed log": reply("follow=true", "application/json", big),
		"plain text":   reply("", "text/plain", big),
		"small":        reply("", "application/json", "{}"),
	} {
		if compressible(resp) {
			t.Errorf("%s must not be compressed", name)
		}
	}
	noGzip := reply("", "application/json", big)
	noGzip.Request.Header.Del("Accept-Encoding")
	if compressible(noGzip) {
		t.Error("a client without gzip must get the plain reply")
	}
}
