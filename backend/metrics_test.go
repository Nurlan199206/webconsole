package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"
)

func TestMetrics(t *testing.T) {
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		switch r.URL.Path {
		case "/apis/authentication.k8s.io/v1/selfsubjectreviews":
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"status":{"userInfo":{"username":"alice"}}}`)
		case "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews":
			w.WriteHeader(http.StatusCreated)
			allowed := !strings.Contains(string(body), `"secret-ns"`) && !strings.Contains(string(body), `"*"`)
			_, _ = io.WriteString(w, `{"status":{"allowed":`+map[bool]string{true: "true", false: "false"}[allowed]+`}}`)
		}
	}))
	defer api.Close()
	var queries []url.Values
	prom := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		_ = r.ParseForm()
		if strings.Contains(r.PostForm.Get("query"), "memory_working_set") {
			queries = append(queries, r.PostForm)
		}
		_, _ = io.WriteString(w, `{"data":{"result":[{"values":[[1,"2.5"],[31,"NaN"]]}]}}`)
	}))
	defer prom.Close()

	s, err := newServer(Config{DataDir: t.TempDir(), APIServer: api.URL, PrometheusURL: prom.URL, SessionTTL: time.Hour, IdleTimeout: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	ts := httptest.NewServer(s.handler())
	defer ts.Close()

	if resp, _ := do(t, http.MethodGet, ts.URL+"/api/metrics/pods/demo/web", "", nil, nil); resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("without a session: %d", resp.StatusCode)
	}
	cookie := login(t, ts.URL)
	resp, body := do(t, http.MethodGet, ts.URL+"/api/metrics/pods/demo/web?range=6h", "", cookie, nil)
	if resp.StatusCode != http.StatusOK || !strings.Contains(body, `"memory":{"points":[[1,2.5]]}`) {
		t.Fatalf("metrics: %d %s", resp.StatusCode, body)
	}
	if len(queries) != 1 || queries[0].Get("step") != "180" || !strings.Contains(queries[0].Get("query"), `pod="web"`) {
		t.Fatalf("wrong query: %v", queries)
	}
	if resp, body := do(t, http.MethodGet, ts.URL+"/api/metrics/cluster", "", cookie, nil); resp.StatusCode != http.StatusOK || !strings.Contains(body, `"cpuRequests"`) {
		t.Fatalf("cluster metrics: %d %s", resp.StatusCode, body)
	}
	if resp, body := do(t, http.MethodGet, ts.URL+"/api/metrics/pod-sparks?namespace=demo", "", cookie, nil); resp.StatusCode != http.StatusOK || !strings.Contains(body, `"cpu"`) {
		t.Fatalf("pod sparks: %d %s", resp.StatusCode, body)
	}
	if resp, body := do(t, http.MethodGet, ts.URL+"/api/metrics/node-sparks", "", cookie, nil); resp.StatusCode != http.StatusOK || !strings.Contains(body, `"memory"`) {
		t.Fatalf("node sparks: %d %s", resp.StatusCode, body)
	}
	for path, want := range map[string]int{
		"/api/metrics/pod-sparks?namespace=secret-ns": http.StatusForbidden,
		`/api/metrics/pod-sparks?namespace=a%22%7D`:   http.StatusBadRequest,
		"/api/metrics/pods/secret-ns/web":             http.StatusForbidden,
		`/api/metrics/pods/demo/a%22%7D`:              http.StatusBadRequest, // a"}
		`/api/metrics/nodes/x%22%7D%20or%20up`:        http.StatusBadRequest,
	} {
		if resp, _ := do(t, http.MethodGet, ts.URL+path, "", cookie, nil); resp.StatusCode != want {
			t.Errorf("%s: %d, want %d", path, resp.StatusCode, want)
		}
	}
}

func TestNodeKey(t *testing.T) {
	for nodename, want := range map[string]string{"worker1.example.com": "worker1", "worker1": "worker1", "10.0.0.5": "10.0.0.5", "": ""} {
		if got := nodeKey(map[string]string{"nodename": nodename}); got != want {
			t.Errorf("%q: %q, want %q", nodename, got, want)
		}
	}
}

func TestNodeQueryHostName(t *testing.T) {
	for node, want := range map[string]string{
		"worker1.example.com": `nodename=~"worker1(\\..*)?"`,
		"10.0.0.5":            `nodename=~"10\\.0\\.0\\.5"`,
	} {
		if q := nodeQueries(node)["cpu"]; !strings.Contains(q, want) {
			t.Errorf("%s: %s", node, q)
		}
	}
}
