package main

import (
	"crypto/tls"
	"crypto/x509"
	"embed"
	"errors"
	"io/fs"
	"net/http"
	"net/http/httputil"
	"net/url"
	"os"
	"strings"
	"time"
)

//go:embed all:web/dist
var webFS embed.FS

type server struct {
	cfg      Config
	apiURL   *url.URL
	client   *http.Client
	proxy    *httputil.ReverseProxy
	sessions *sessionStore
	static   fs.FS
	// compressed holds gzipped copies of the static files.
	compressed map[string][]byte
	ldap       *ldapStore
	prometheus *prometheus // nil when not configured
	attempts   *limiter
	forwards   *forwardStore
	certs      certProbe
	// ldapLookup is replaced in tests.
	ldapLookup func(c LDAPConfig, username, password string, checkPassword bool) (UserInfo, error)
}

func newServer(cfg Config) (*server, error) {
	apiURL, err := url.Parse(cfg.APIServer)
	if err != nil {
		return nil, err
	}
	tlsCfg := &tls.Config{MinVersion: tls.VersionTLS12, InsecureSkipVerify: cfg.InsecureSkipVerify}
	if cfg.CAFile != "" {
		pem, err := os.ReadFile(cfg.CAFile)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("no PEM certificates in -ca-file: " + cfg.CAFile)
		}
		tlsCfg.RootCAs = pool
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = tlsCfg
	// All users share these connections. The default keeps only 2 idle ones
	// (HTTP/1.1), and a silently dead HTTP/2 connection would stall everybody
	// until TCP gives up: ping it when it goes quiet.
	transport.MaxIdleConns = 100
	transport.MaxIdleConnsPerHost = 100
	transport.HTTP2 = &http.HTTP2Config{SendPingTimeout: 30 * time.Second, PingTimeout: 15 * time.Second}

	static, err := fs.Sub(webFS, "web/dist")
	if err != nil {
		return nil, err
	}
	store, err := openLDAPStore(cfg.DataDir)
	if err != nil {
		return nil, err
	}
	compressed, err := precompress(static)
	if err != nil {
		return nil, err
	}
	prom, err := newPrometheus(cfg)
	if err != nil {
		return nil, err
	}
	s := &server{
		prometheus: prom,
		compressed: compressed,
		ldap:       store,
		attempts:   newLimiter(5 * time.Minute),
		forwards:   newForwardStore(),
		ldapLookup: ldapLookup,
		cfg:        cfg,
		apiURL:     apiURL,
		client:     &http.Client{Transport: transport, Timeout: 20 * time.Second},
		sessions:   newSessionStore(cfg.SessionTTL, cfg.IdleTimeout),
		static:     static,
	}
	s.proxy = s.newProxy(transport)
	return s, nil
}

func (s *server) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte("ok")) })
	mux.HandleFunc("POST /api/auth/login", s.handleLogin)
	mux.HandleFunc("POST /api/auth/logout", s.handleLogout)
	mux.HandleFunc("GET /api/auth/me", s.handleMe)
	mux.HandleFunc("GET /api/auth/providers", s.handleProviders)
	mux.HandleFunc("POST /api/auth/ldap", s.handleLDAPLogin)
	mux.HandleFunc("GET /api/settings/ldap", s.requireAdmin(s.handleGetLDAP))
	mux.HandleFunc("PUT /api/settings/ldap", s.requireAdmin(s.handlePutLDAP))
	mux.HandleFunc("POST /api/settings/ldap/test", s.requireAdmin(s.handleTestLDAP))
	mux.HandleFunc("GET /api/metrics/pod-sparks", s.handlePodSparks)
	mux.HandleFunc("GET /api/metrics/node-sparks", s.handleNodeSparks)
	mux.HandleFunc("GET /api/metrics/cluster", s.handleClusterMetrics)
	mux.HandleFunc("GET /api/metrics/nodes/{name}", s.handleNodeMetrics)
	mux.HandleFunc("GET /api/metrics/pods/{namespace}/{name}", s.handlePodMetrics)
	mux.HandleFunc("GET /api/metrics/workloads/{namespace}/{resource}/{name}", s.handleWorkloadMetrics)
	mux.HandleFunc("GET /api/cluster/info", s.handleClusterInfo)
	mux.HandleFunc("GET /api/portforward", s.handleListForwards)
	mux.HandleFunc("POST /api/portforward", s.handleStartForward)
	mux.HandleFunc("DELETE /api/portforward/{id}", s.handleStopForward)
	mux.HandleFunc(proxyPrefix+"/", s.handleProxy)
	mux.HandleFunc("/api/", func(w http.ResponseWriter, _ *http.Request) {
		writeError(w, http.StatusNotFound, "not found")
	})
	mux.HandleFunc("/", s.handleStatic)
	return securityHeaders(checkOrigin(mux))
}

// checkOrigin prevents CSRF and Cross-Site WebSocket Hijacking: mutating
// requests and WebSockets are accepted from the same origin only.
func checkOrigin(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		upgrade := r.Header.Get("Upgrade") != ""
		safe := r.Method == http.MethodGet || r.Method == http.MethodHead
		if upgrade || !safe {
			origin := r.Header.Get("Origin")
			if origin != "" {
				u, err := url.Parse(origin)
				if err != nil || !strings.EqualFold(u.Host, r.Host) {
					writeError(w, http.StatusForbidden, "cross-origin request rejected")
					return
				}
			} else if site := r.Header.Get("Sec-Fetch-Site"); upgrade || (site != "" && site != "same-origin" && site != "none") {
				writeError(w, http.StatusForbidden, "request without Origin rejected")
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

func securityHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Referrer-Policy", "no-referrer")
		if !strings.HasPrefix(r.URL.Path, proxyPrefix+"/") {
			h.Set("Content-Security-Policy", "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
		}
		next.ServeHTTP(w, r)
	})
}
