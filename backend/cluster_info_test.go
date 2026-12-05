package main

import (
	"context"
	"crypto/tls"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
)

func TestAPICertExpiry(t *testing.T) {
	srv := httptest.NewTLSServer(http.NotFoundHandler())
	defer srv.Close()
	u, _ := url.Parse(srv.URL)
	got, err := apiCertExpiry(context.Background(), u, &tls.Config{MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	if want := srv.Certificate().NotAfter; !got.Equal(want) {
		t.Fatalf("expiry %v, want %v", got, want)
	}
	plain, _ := url.Parse("http://127.0.0.1:1")
	if _, err := apiCertExpiry(context.Background(), plain, &tls.Config{}); err == nil {
		t.Fatal("a plain http API server has no certificate")
	}
}

func TestClusterInfo(t *testing.T) {
	_, ts := newTestServer(t)
	if resp, _ := do(t, "GET", ts.URL+"/api/cluster/info", "", nil, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("without a session: %d", resp.StatusCode)
	}
	c := login(t, ts.URL)
	resp, body := do(t, "GET", ts.URL+"/api/cluster/info", "", c, nil)
	if resp.StatusCode != 200 || !strings.Contains(body, `"apiServer":"http://`) {
		t.Fatalf("info: %d %s", resp.StatusCode, body)
	}
	if strings.Contains(body, "apiCertExpires") {
		t.Fatalf("no certificate expected over plain http: %s", body)
	}
}
