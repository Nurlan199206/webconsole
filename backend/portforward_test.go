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

	"github.com/coder/websocket"
)

// fakeForwardAPI answers the access reviews and speaks the pod side of v4.channel.k8s.io:
// it echoes the data in upper case.
func fakeForwardAPI(t *testing.T) *httptest.Server {
	t.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/apis/authentication.k8s.io/v1/selfsubjectreviews":
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"status":{"userInfo":{"username":"alice"}}}`)
		case "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews":
			body, _ := io.ReadAll(r.Body)
			w.WriteHeader(http.StatusCreated)
			allowed := !strings.Contains(string(body), `"secret"`) && strings.Contains(string(body), `"portforward"`)
			_, _ = io.WriteString(w, `{"status":{"allowed":`+map[bool]string{true: "true", false: "false"}[allowed]+`}}`)
		case "/api/v1/namespaces/demo/pods/web/portforward":
			if r.URL.Query().Get("ports") != "8080" || r.Header.Get("Authorization") != "Bearer good-token" {
				w.WriteHeader(http.StatusBadRequest)
				return
			}
			c, err := websocket.Accept(w, r, &websocket.AcceptOptions{Subprotocols: []string{"v4.channel.k8s.io"}})
			if err != nil {
				return
			}
			defer c.CloseNow()
			ctx := r.Context()
			_ = c.Write(ctx, websocket.MessageBinary, []byte{0, 0x90, 0x1f})
			_ = c.Write(ctx, websocket.MessageBinary, []byte{1, 0x90, 0x1f})
			for {
				_, msg, err := c.Read(ctx)
				if err != nil {
					return
				}
				if len(msg) > 1 && msg[0] == 0 {
					_ = c.Write(ctx, websocket.MessageBinary, append([]byte{0}, []byte(strings.ToUpper(string(msg[1:])))...))
				}
			}
		}
	}))
	t.Cleanup(api.Close)
	return api
}

func TestPortForward(t *testing.T) {
	api := fakeForwardAPI(t)
	s, err := newServer(Config{DataDir: t.TempDir(), APIServer: api.URL, PortForward: true, SessionTTL: time.Hour, IdleTimeout: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.handler())
	defer ts.Close()

	if resp, _ := do(t, http.MethodGet, ts.URL+"/api/portforward", "", nil, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("without a session: %d", resp.StatusCode)
	}
	cookie := login(t, ts.URL)
	headers := map[string]string{"Origin": ts.URL}
	for body, want := range map[string]int{
		`{"namespace":"secret","pod":"web","port":8080}`:           http.StatusForbidden,
		`{"namespace":"demo","pod":"web","port":0}`:                http.StatusBadRequest,
		`{"namespace":"demo","pod":"web","port":80,"localPort":5}`: http.StatusBadRequest,
		`{"namespace":"demo","pod":"a\"}","port":80}`:              http.StatusBadRequest,
	} {
		if resp, _ := do(t, http.MethodPost, ts.URL+"/api/portforward", body, cookie, headers); resp.StatusCode != want {
			t.Errorf("%s: %d, want %d", body, resp.StatusCode, want)
		}
	}

	resp, body := do(t, http.MethodPost, ts.URL+"/api/portforward", `{"namespace":"demo","pod":"web","port":8080}`, cookie, headers)
	if resp.StatusCode != http.StatusCreated || !strings.Contains(body, `"address":"127.0.0.1:`) {
		t.Fatalf("start: %d %s", resp.StatusCode, body)
	}
	address := strings.Split(strings.Split(body, `"address":"`)[1], `"`)[0]

	conn, err := net.Dial("tcp", address)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(5 * time.Second))
	if _, err := conn.Write([]byte("hello\n")); err != nil {
		t.Fatal(err)
	}
	if line, err := bufio.NewReader(conn).ReadString('\n'); err != nil || line != "HELLO\n" {
		t.Fatalf("echo: %q, %v", line, err)
	}

	if _, body := do(t, http.MethodGet, ts.URL+"/api/portforward", "", cookie, nil); !strings.Contains(body, address) {
		t.Fatalf("list: %s", body)
	}
	id := strings.Split(strings.Split(body, `"id":"`)[1], `"`)[0]
	if resp, _ := do(t, http.MethodDelete, ts.URL+"/api/portforward/"+id, "", cookie, headers); resp.StatusCode != http.StatusNoContent {
		t.Fatalf("stop: %d", resp.StatusCode)
	}
	if c, err := net.DialTimeout("tcp", address, time.Second); err == nil {
		c.Close()
		t.Fatal("the port is still open after the forward was stopped")
	}
}

func TestPortForwardDisabled(t *testing.T) {
	_, ts := newTestServer(t)
	cookie := login(t, ts.URL)
	if resp, _ := do(t, http.MethodPost, ts.URL+"/api/portforward", `{"namespace":"demo","pod":"web","port":80}`, cookie, map[string]string{"Origin": ts.URL}); resp.StatusCode != http.StatusNotFound {
		t.Fatalf("disabled: %d", resp.StatusCode)
	}
}

func TestForwardEndsWithSession(t *testing.T) {
	api := fakeForwardAPI(t)
	s, err := newServer(Config{DataDir: t.TempDir(), APIServer: api.URL, PortForward: true, SessionTTL: time.Hour, IdleTimeout: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.handler())
	defer ts.Close()
	cookie := login(t, ts.URL)
	_, body := do(t, http.MethodPost, ts.URL+"/api/portforward", `{"namespace":"demo","pod":"web","port":8080}`, cookie, map[string]string{"Origin": ts.URL})
	address := strings.Split(strings.Split(body, `"address":"`)[1], `"`)[0]
	s.sessions.delete(cookie.Value)
	s.forwards.sweep(s.sessions)
	if c, err := net.DialTimeout("tcp", address, time.Second); err == nil {
		c.Close()
		t.Fatal("the port outlived the session")
	}
}
