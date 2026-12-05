package main

import (
	"context"
	"crypto/tls"
	"errors"
	"net"
	"net/http"
	"net/url"
	"sync"
	"time"
)

const certCacheTTL = 10 * time.Minute

// certProbe remembers when the API server certificate expires: it changes rarely, so one
// handshake per few minutes is enough however many users have the Overview open.
type certProbe struct {
	mu      sync.Mutex
	checked time.Time
	expires time.Time
	err     error
}

// apiCertExpiry makes a TLS handshake with the API server and reads the end of the validity of its certificate.
// Verification is left to the proxy: here only the dates matter, also for a certificate that has expired.
func apiCertExpiry(ctx context.Context, u *url.URL, base *tls.Config) (time.Time, error) {
	if u.Scheme != "https" {
		return time.Time{}, errors.New("the API server is not served over TLS")
	}
	port := u.Port()
	if port == "" {
		port = "443"
	}
	cfg := base.Clone()
	cfg.InsecureSkipVerify = true
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	conn, err := (&tls.Dialer{NetDialer: &net.Dialer{}, Config: cfg}).DialContext(ctx, "tcp", net.JoinHostPort(u.Hostname(), port))
	if err != nil {
		return time.Time{}, err
	}
	defer conn.Close()
	certs := conn.(*tls.Conn).ConnectionState().PeerCertificates
	if len(certs) == 0 {
		return time.Time{}, errors.New("the API server sent no certificate")
	}
	return certs[0].NotAfter, nil
}

func (s *server) certExpiry(ctx context.Context) (time.Time, error) {
	s.certs.mu.Lock()
	defer s.certs.mu.Unlock()
	if !s.certs.checked.IsZero() && time.Since(s.certs.checked) < certCacheTTL {
		return s.certs.expires, s.certs.err
	}
	var base *tls.Config
	if t, ok := s.client.Transport.(*http.Transport); ok && t.TLSClientConfig != nil {
		base = t.TLSClientConfig
	} else {
		base = &tls.Config{MinVersion: tls.VersionTLS12}
	}
	s.certs.expires, s.certs.err = apiCertExpiry(ctx, s.apiURL, base)
	s.certs.checked = time.Now()
	return s.certs.expires, s.certs.err
}

// handleClusterInfo tells where the API server is and until when its certificate is valid. The address is no secret
// to somebody who is signed in: the same one is in every kubeconfig.
func (s *server) handleClusterInfo(w http.ResponseWriter, r *http.Request) {
	if _, _, ok := s.currentSession(r); !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	out := map[string]any{"apiServer": s.cfg.APIServer}
	if expires, err := s.certExpiry(r.Context()); err == nil {
		out["apiCertExpires"] = expires.UTC().Format(time.RFC3339)
	}
	writeJSON(w, http.StatusOK, out)
}
