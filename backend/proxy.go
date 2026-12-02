package main

import (
	"context"
	"log"
	"net/http"
	"net/http/httputil"
	"path"
	"strings"
)

const proxyPrefix = "/api/k8s"

type credentialsKey struct{}

// allowedPath limits the proxy to Kubernetes API paths and blocks the
// proxy subresource, which would serve pod content from the console origin.
func allowedPath(p string) bool {
	if p != path.Clean(p) {
		return false
	}
	seg := strings.Split(strings.TrimPrefix(p, "/"), "/")
	switch seg[0] {
	case "version":
		return len(seg) == 1
	case "apis":
		return true
	case "api":
	default:
		return false
	}
	if len(seg) > 2 && seg[2] == "proxy" { // /api/v1/proxy/...
		return false
	}
	if len(seg) > 4 && seg[2] == "nodes" && seg[4] == "proxy" {
		return false
	}
	if len(seg) > 6 && seg[2] == "namespaces" && seg[6] == "proxy" {
		return false
	}
	return true
}

func (s *server) newProxy(rt http.RoundTripper) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{
		Transport:     rt,
		FlushInterval: -1, // logs and watches must not be buffered
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Path = strings.TrimPrefix(pr.Out.URL.Path, proxyPrefix)
			pr.Out.URL.RawPath = strings.TrimPrefix(pr.Out.URL.RawPath, proxyPrefix)
			pr.SetURL(s.apiURL)
			h := pr.Out.Header
			// Identity comes from the server-side session only.
			h.Del("Cookie")
			h.Del("Origin")
			h.Del("Referer")
			for name := range h {
				if strings.HasPrefix(strings.ToLower(name), "impersonate-") {
					h.Del(name)
				}
			}
			// Client-supplied identity headers are removed above, so only
			// the ones prepared from the session remain.
			h.Del("Authorization")
			creds, _ := pr.In.Context().Value(credentialsKey{}).(http.Header)
			for name, values := range creds {
				h[name] = values
			}
		},
		ModifyResponse: func(resp *http.Response) error {
			h := resp.Header
			h.Del("Set-Cookie")
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Content-Security-Policy", "sandbox; default-src 'none'")
			h.Set("Cache-Control", "no-store")
			if compressible(resp) {
				compress(resp)
			} else if wantsKeepAlive(resp) {
				keepAlive(resp, logKeepAlive)
			}
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			if r.Context().Err() != nil {
				return // the client closed the stream
			}
			log.Printf("proxy %s %s: %v", r.Method, r.URL.Path, err)
			writeError(w, http.StatusBadGateway, "the cluster API server is unavailable")
		},
	}
}

func (s *server) handleProxy(w http.ResponseWriter, r *http.Request) {
	_, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	escaped := strings.ToLower(r.URL.EscapedPath())
	if strings.Contains(escaped, "%2f") || !allowedPath(strings.TrimPrefix(r.URL.Path, proxyPrefix)) {
		writeError(w, http.StatusForbidden, "path not allowed")
		return
	}
	creds := http.Header{}
	if err := s.credentials(creds, ss); err != nil {
		log.Printf("credentials: %v", err)
		writeError(w, http.StatusBadGateway, "the console cannot act on behalf of this user")
		return
	}
	s.proxy.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), credentialsKey{}, creds)))
}
