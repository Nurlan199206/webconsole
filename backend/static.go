package main

import (
	"bytes"
	"compress/gzip"
	"io/fs"
	"mime"
	"net/http"
	"path"
	"strconv"
	"strings"
)

// precompress gzips the text assets once at startup: they are embedded in the
// binary and never change. API responses are not touched, so log and terminal
// streams are never buffered.
func precompress(static fs.FS) (map[string][]byte, error) {
	out := map[string][]byte{}
	err := fs.WalkDir(static, ".", func(name string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() {
			return err
		}
		switch path.Ext(name) {
		case ".html", ".js", ".css", ".svg", ".json":
		default:
			return nil
		}
		data, err := fs.ReadFile(static, name)
		if err != nil {
			return err
		}
		var buf bytes.Buffer
		zw, err := gzip.NewWriterLevel(&buf, gzip.BestCompression)
		if err != nil {
			return err
		}
		if _, err := zw.Write(data); err != nil {
			return err
		}
		if err := zw.Close(); err != nil {
			return err
		}
		if buf.Len() < len(data) {
			out[name] = buf.Bytes()
		}
		return nil
	})
	return out, err
}

func acceptsGzip(r *http.Request) bool {
	for _, part := range strings.Split(r.Header.Get("Accept-Encoding"), ",") {
		coding, params, _ := strings.Cut(strings.TrimSpace(part), ";")
		if strings.EqualFold(strings.TrimSpace(coding), "gzip") {
			q, found := strings.CutPrefix(strings.TrimSpace(params), "q=")
			if !found {
				return true
			}
			v, err := strconv.ParseFloat(q, 64)
			return err == nil && v > 0
		}
	}
	return false
}

// serveFile sends an embedded file, compressed when the browser allows it.
func (s *server) serveFile(w http.ResponseWriter, r *http.Request, name string) {
	compressed, ok := s.compressed[name]
	if ok {
		w.Header().Add("Vary", "Accept-Encoding")
	}
	if !ok || !acceptsGzip(r) {
		http.ServeFileFS(w, r, s.static, name)
		return
	}
	w.Header().Set("Content-Type", mime.TypeByExtension(path.Ext(name)))
	w.Header().Set("Content-Encoding", "gzip")
	w.Header().Set("Content-Length", strconv.Itoa(len(compressed)))
	if r.Method != http.MethodHead {
		_, _ = w.Write(compressed)
	}
}

// handleStatic serves the React build; unknown paths get index.html (SPA).
func (s *server) handleStatic(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	name := strings.TrimPrefix(path.Clean(r.URL.Path), "/")
	if info, err := fs.Stat(s.static, name); name != "" && name != "index.html" && err == nil && !info.IsDir() {
		if strings.HasPrefix(name, "assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		}
		s.serveFile(w, r, name)
		return
	}
	if strings.HasPrefix(name, "assets/") {
		http.NotFound(w, r)
		return
	}
	// Not ServeFileFS: it redirects requests for index.html to "./".
	index, err := fs.ReadFile(s.static, "index.html")
	if err != nil {
		http.Error(w, "frontend is not built: run make build", http.StatusNotFound)
		return
	}
	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("Cache-Control", "no-cache")
	if compressed, ok := s.compressed["index.html"]; ok {
		w.Header().Add("Vary", "Accept-Encoding")
		if acceptsGzip(r) {
			w.Header().Set("Content-Encoding", "gzip")
			index = compressed
		}
	}
	_, _ = w.Write(index)
}
