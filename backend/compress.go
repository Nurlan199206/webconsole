package main

import (
	"compress/gzip"
	"io"
	"net/http"
	"strings"
	"sync"
)

// Smaller replies fit into a packet or two anyway.
const minCompressed = 1400

var gzipWriters = sync.Pool{New: func() any {
	w, _ := gzip.NewWriterLevel(io.Discard, gzip.BestSpeed)
	return w
}}

// compressible reports whether an API reply may be gzipped. Watches, followed
// logs and upgrades are streams that must reach the browser without delay.
// The API server compresses only large replies itself (128 KiB and more).
func compressible(resp *http.Response) bool {
	r := resp.Request
	q := r.URL.Query()
	return r.Method == http.MethodGet && resp.StatusCode == http.StatusOK && acceptsGzip(r) &&
		resp.Header.Get("Content-Encoding") == "" &&
		strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") &&
		(resp.ContentLength < 0 || resp.ContentLength >= minCompressed) &&
		q.Get("watch") == "" && q.Get("follow") == ""
}

// compress gzips the body on the fly, without holding all of it in memory.
func compress(resp *http.Response) {
	body := resp.Body
	pr, pw := io.Pipe()
	go func() {
		zw := gzipWriters.Get().(*gzip.Writer)
		defer gzipWriters.Put(zw)
		zw.Reset(pw)
		_, err := io.Copy(zw, body)
		if err == nil {
			err = zw.Close()
		}
		_ = body.Close()
		// nil ends the stream normally; an error (also a client that went
		// away) must not look like a complete reply.
		pw.CloseWithError(err)
	}()
	resp.Body = pr
	resp.ContentLength = -1
	resp.Header.Del("Content-Length")
	resp.Header.Set("Content-Encoding", "gzip")
	resp.Header.Add("Vary", "Accept-Encoding")
}
