package main

import (
	"bufio"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

const goodToken = "good-token"

func fakeAPI(t *testing.T) *httptest.Server {
	t.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer "+goodToken {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case r.URL.Path == "/apis/authentication.k8s.io/v1/selfsubjectreviews":
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"status":{"userInfo":{"username":"alice","groups":["dev"]}}}`)
		case r.Header.Get("Upgrade") != "":
			conn, buf, err := w.(http.Hijacker).Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = buf.WriteString("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\nhello")
			_ = buf.Flush()
		default:
			w.Header().Set("Set-Cookie", "x=1")
			w.Header().Set("X-Seen-Cookie", r.Header.Get("Cookie"))
			w.Header().Set("X-Seen-Impersonate", r.Header.Get("Impersonate-User"))
			_, _ = io.WriteString(w, r.URL.RequestURI())
		}
	}))
	t.Cleanup(api.Close)
	return api
}

func newTestServer(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	s, err := newServer(Config{DataDir: t.TempDir(), APIServer: fakeAPI(t).URL, SessionTTL: time.Hour, IdleTimeout: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.handler())
	t.Cleanup(ts.Close)
	return s, ts
}

func do(t *testing.T, method, url, body string, cookie *http.Cookie, headers map[string]string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, url, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	if cookie != nil {
		req.AddCookie(cookie)
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp, string(b)
}

func login(t *testing.T, base string) *http.Cookie {
	t.Helper()
	resp, body := do(t, "POST", base+"/api/auth/login", `{"token":" Bearer good-token\n"}`, nil, nil)
	if resp.StatusCode != 200 || !strings.Contains(body, "alice") {
		t.Fatalf("login: %d %s", resp.StatusCode, body)
	}
	if strings.Contains(body, goodToken) {
		t.Fatal("the token must not be returned to the browser")
	}
	c := resp.Cookies()[0]
	if !c.HttpOnly || c.SameSite != http.SameSiteStrictMode || strings.Contains(c.Value, goodToken) {
		t.Fatalf("insecure cookie: %+v", c)
	}
	return c
}

func TestLoginRejectsBadToken(t *testing.T) {
	_, ts := newTestServer(t)
	resp, _ := do(t, "POST", ts.URL+"/api/auth/login", `{"token":"nope"}`, nil, nil)
	if resp.StatusCode != 401 || len(resp.Cookies()) != 0 {
		t.Fatalf("got %d, cookies %v", resp.StatusCode, resp.Cookies())
	}
}

func TestProxy(t *testing.T) {
	_, ts := newTestServer(t)

	resp, _ := do(t, "GET", ts.URL+"/api/k8s/api/v1/pods", "", nil, nil)
	if resp.StatusCode != 401 {
		t.Fatalf("without session: %d", resp.StatusCode)
	}

	c := login(t, ts.URL)
	resp, body := do(t, "GET", ts.URL+"/api/k8s/api/v1/pods?limit=5", "", c, map[string]string{
		"Impersonate-User": "admin", "Authorization": "Bearer evil",
	})
	if resp.StatusCode != 200 || body != "/api/v1/pods?limit=5" {
		t.Fatalf("proxy: %d %q", resp.StatusCode, body)
	}
	if resp.Header.Get("X-Seen-Cookie") != "" || resp.Header.Get("X-Seen-Impersonate") != "" || len(resp.Cookies()) != 0 {
		t.Fatalf("leaked headers: %v", resp.Header)
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Security-Policy"), "sandbox") {
		t.Fatal("missing CSP sandbox")
	}

	for _, p := range []string{
		"/api/v1/namespaces/a/pods/b/proxy/x",
		"/api/v1/namespaces/a/services/b/proxy",
		"/api/v1/nodes/n/proxy/logs",
		"/api/v1/namespaces/a/pods/b%2Fproxy",
		"/metrics",
	} {
		resp, _ := do(t, "GET", ts.URL+"/api/k8s"+p, "", c, nil)
		if resp.StatusCode != 403 {
			t.Errorf("%s: %d, want 403", p, resp.StatusCode)
		}
	}
}

func TestCSRF(t *testing.T) {
	_, ts := newTestServer(t)
	c := login(t, ts.URL)
	url := ts.URL + "/api/k8s/api/v1/namespaces/a/pods/b"
	if resp, _ := do(t, "DELETE", url, "", c, map[string]string{"Origin": "https://evil.example"}); resp.StatusCode != 403 {
		t.Fatalf("foreign origin: %d", resp.StatusCode)
	}
	if resp, _ := do(t, "DELETE", url, "", c, map[string]string{"Origin": ts.URL}); resp.StatusCode != 200 {
		t.Fatalf("same origin: %d", resp.StatusCode)
	}
}

func TestWebSocketUpgrade(t *testing.T) {
	_, ts := newTestServer(t)
	c := login(t, ts.URL)
	host := strings.TrimPrefix(ts.URL, "http://")

	dial := func(origin string) (string, *bufio.Reader) {
		conn, err := net.Dial("tcp", host)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() { conn.Close() })
		_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
		_, _ = io.WriteString(conn, "GET /api/k8s/api/v1/namespaces/a/pods/b/exec?command=sh HTTP/1.1\r\nHost: "+host+
			"\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n"+origin+"Cookie: "+c.Name+"="+c.Value+"\r\n\r\n")
		r := bufio.NewReader(conn)
		line, err := r.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		return line, r
	}

	for _, bad := range []string{"", "Origin: http://evil.example\r\n"} {
		if line, _ := dial(bad); !strings.Contains(line, "403") {
			t.Errorf("origin %q: %s", bad, line)
		}
	}
	line, r := dial("Origin: " + ts.URL + "\r\n")
	if !strings.Contains(line, "101") {
		t.Fatalf("upgrade: %s", line)
	}
	rest, _ := io.ReadAll(r)
	if !strings.HasSuffix(string(rest), "hello") {
		t.Fatalf("stream: %q", rest)
	}
}

func TestLogoutAndExpiry(t *testing.T) {
	s, ts := newTestServer(t)
	c := login(t, ts.URL)
	do(t, "POST", ts.URL+"/api/auth/logout", "", c, nil)
	if resp, _ := do(t, "GET", ts.URL+"/api/auth/me", "", c, nil); resp.StatusCode != 401 {
		t.Fatalf("after logout: %d", resp.StatusCode)
	}

	c = login(t, ts.URL)
	s.sessions.now = func() time.Time { return time.Now().Add(2 * time.Hour) }
	if resp, _ := do(t, "GET", ts.URL+"/api/auth/me", "", c, nil); resp.StatusCode != 401 {
		t.Fatalf("expired session: %d", resp.StatusCode)
	}
}
