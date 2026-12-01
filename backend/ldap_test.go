package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"testing"
	"time"
)

const impersonator = "impersonator-token"

// ldapTestServer has a fake API that accepts an admin token and the
// impersonator token, and a fake directory with one user.
func ldapTestServer(t *testing.T) (*server, *httptest.Server) {
	t.Helper()
	api := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth := r.Header.Get("Authorization")
		asLDAP := auth == "Bearer "+impersonator && r.Header.Get("Impersonate-User") != ""
		if auth != "Bearer admin" && auth != "Bearer dev" && !asLDAP {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		switch {
		case strings.HasSuffix(r.URL.Path, "selfsubjectaccessreviews"):
			w.WriteHeader(http.StatusCreated)
			if auth == "Bearer admin" {
				_, _ = io.WriteString(w, `{"status":{"allowed":true}}`)
			} else {
				_, _ = io.WriteString(w, `{"status":{"allowed":false}}`)
			}
		case strings.HasSuffix(r.URL.Path, "selfsubjectreviews"):
			w.WriteHeader(http.StatusCreated)
			_, _ = io.WriteString(w, `{"status":{"userInfo":{"username":"x"}}}`)
		default:
			_, _ = io.WriteString(w, auth+"|"+strings.Join(r.Header.Values("Impersonate-User"), ",")+"|"+
				strings.Join(r.Header.Values("Impersonate-Group"), ",")+"|"+r.Header.Get("Impersonate-Uid"))
		}
	}))
	t.Cleanup(api.Close)

	tokenFile := filepath.Join(t.TempDir(), "token")
	if err := os.WriteFile(tokenFile, []byte(impersonator+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	s, err := newServer(Config{APIServer: api.URL, DataDir: t.TempDir(), ImpersonatorTokenFile: tokenFile,
		SessionTTL: time.Hour, IdleTimeout: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	s.ldapLookup = func(_ LDAPConfig, username, password string, _ bool) (UserInfo, error) {
		if username != "jdoe" || password != "pw" {
			return UserInfo{}, errLDAPCredentials
		}
		return UserInfo{Username: "ldap:jdoe", Groups: []string{"ldap:dev", "ldap:ops"}}, nil
	}
	ts := httptest.NewServer(s.handler())
	t.Cleanup(ts.Close)
	return s, ts
}

func tokenLogin(t *testing.T, base, token string) *http.Cookie {
	t.Helper()
	resp, body := do(t, "POST", base+"/api/auth/login", `{"token":"`+token+`"}`, nil, nil)
	if resp.StatusCode != 200 {
		t.Fatalf("login: %d %s", resp.StatusCode, body)
	}
	return resp.Cookies()[0]
}

const settings = `{"enabled":true,"url":"ldap://dir:389","bindDN":"cn=svc","bindPassword":"s3cret","userBaseDN":"dc=x"}`

func TestSettingsRequireClusterAdmin(t *testing.T) {
	_, ts := ldapTestServer(t)
	url := ts.URL + "/api/settings/ldap"
	dev := tokenLogin(t, ts.URL, "dev")
	for _, c := range []struct {
		method, path, body string
		cookie             *http.Cookie
		want               int
	}{
		{"GET", url, "", nil, 401},
		{"PUT", url, settings, nil, 401},
		{"GET", url, "", dev, 403},
		{"PUT", url, settings, dev, 403},
		{"POST", url + "/test", `{"config":` + settings + `}`, dev, 403},
	} {
		if resp, _ := do(t, c.method, c.path, c.body, c.cookie, nil); resp.StatusCode != c.want {
			t.Errorf("%s %s: %d, want %d", c.method, c.path, resp.StatusCode, c.want)
		}
	}
}

func TestBindPasswordIsWriteOnly(t *testing.T) {
	s, ts := ldapTestServer(t)
	url := ts.URL + "/api/settings/ldap"
	admin := tokenLogin(t, ts.URL, "admin")

	resp, body := do(t, "PUT", url, settings, admin, nil)
	if resp.StatusCode != 200 || strings.Contains(body, "s3cret") || !strings.Contains(body, `"hasBindPassword":true`) {
		t.Fatalf("save: %d %s", resp.StatusCode, body)
	}
	if _, body := do(t, "GET", url, "", admin, nil); strings.Contains(body, "s3cret") {
		t.Fatal("bind password returned to the browser")
	}
	keep := strings.Replace(settings, `"bindPassword":"s3cret",`, "", 1)
	if resp, body := do(t, "PUT", url, keep, admin, nil); resp.StatusCode != 200 || s.ldap.get().BindPassword != "s3cret" {
		t.Fatalf("keep password: %d %s", resp.StatusCode, body)
	}
	moved := strings.Replace(keep, "dir:389", "evil:389", 1)
	if resp, _ := do(t, "PUT", url, moved, admin, nil); resp.StatusCode != 400 {
		t.Fatalf("stored password must not follow a new URL: %d", resp.StatusCode)
	}
	info, err := os.Stat(s.ldap.path)
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("settings file: %v %v", info.Mode(), err)
	}
	reopened, err := openLDAPStore(filepath.Dir(s.ldap.path))
	if err != nil || reopened.get() != s.ldap.get() {
		t.Fatalf("settings not persisted: %v", err)
	}
}

func TestLDAPLoginImpersonates(t *testing.T) {
	_, ts := ldapTestServer(t)
	login := func(body string) (*http.Response, string) {
		return do(t, "POST", ts.URL+"/api/auth/ldap", body, nil, nil)
	}
	good := `{"username":"jdoe","password":"pw"}`
	if resp, _ := login(good); resp.StatusCode != 403 {
		t.Fatalf("disabled LDAP: %d", resp.StatusCode)
	}
	admin := tokenLogin(t, ts.URL, "admin")
	do(t, "PUT", ts.URL+"/api/settings/ldap", settings, admin, nil)

	if _, body := do(t, "GET", ts.URL+"/api/auth/providers", "", nil, nil); !strings.Contains(body, `"enabled":true`) {
		t.Fatalf("providers: %s", body)
	}
	resp, body := login(good)
	if resp.StatusCode != 200 || !strings.Contains(body, `"authMethod":"ldap"`) || strings.Contains(body, impersonator) {
		t.Fatalf("ldap login: %d %s", resp.StatusCode, body)
	}
	user := resp.Cookies()[0]

	_, got := do(t, "GET", ts.URL+"/api/k8s/api/v1/pods", "", user, map[string]string{
		"Impersonate-User": "admin", "Impersonate-Group": "system:masters", "Impersonate-Uid": "0",
		"Authorization": "Bearer admin", "Connection": "Impersonate-User",
	})
	if want := "Bearer " + impersonator + "|ldap:jdoe|ldap:dev,ldap:ops|"; got != want {
		t.Fatalf("headers: %q, want %q", got, want)
	}
	// A token session must never carry impersonation headers.
	_, got = do(t, "GET", ts.URL+"/api/k8s/api/v1/pods", "", admin, map[string]string{"Impersonate-User": "root"})
	if got != "Bearer admin|||" {
		t.Fatalf("token session headers: %q", got)
	}

	// Disabling LDAP ends LDAP sessions and keeps token sessions.
	do(t, "PUT", ts.URL+"/api/settings/ldap", `{"enabled":false}`, admin, nil)
	if resp, _ := do(t, "GET", ts.URL+"/api/auth/me", "", user, nil); resp.StatusCode != 401 {
		t.Fatalf("ldap session survived: %d", resp.StatusCode)
	}
	if resp, _ := do(t, "GET", ts.URL+"/api/auth/me", "", admin, nil); resp.StatusCode != 200 {
		t.Fatalf("token session ended: %d", resp.StatusCode)
	}
}

func TestLDAPRateLimit(t *testing.T) {
	_, ts := ldapTestServer(t)
	admin := tokenLogin(t, ts.URL, "admin")
	do(t, "PUT", ts.URL+"/api/settings/ldap", settings, admin, nil)
	var codes []int
	for range maxPerUser + 1 {
		resp, _ := do(t, "POST", ts.URL+"/api/auth/ldap", `{"username":"JDoe","password":"no"}`, nil, nil)
		codes = append(codes, resp.StatusCode)
	}
	if !slices.Equal(codes, []int{401, 401, 401, 401, 401, 429}) {
		t.Fatalf("codes: %v", codes)
	}
}

func TestEmptyPasswordNeverAuthenticates(t *testing.T) {
	// No server is listening: the check must happen before any connection.
	if _, err := ldapLookup(LDAPConfig{URL: "ldap://127.0.0.1:1"}, "jdoe", "", true); err != errLDAPCredentials {
		t.Fatalf("got %v", err)
	}
}

func TestFilterEscaping(t *testing.T) {
	got := groupFilter("(member={dn})", "cn=a)(uid=*", "x")
	if strings.Contains(got, ")(uid=*") {
		t.Fatalf("unescaped: %s", got)
	}
}

// TestRealDirectory runs against a live server (see the Makefile).
func TestRealDirectory(t *testing.T) {
	url := os.Getenv("LDAP_TEST_URL")
	if url == "" {
		t.Skip("LDAP_TEST_URL is not set")
	}
	c := LDAPConfig{URL: url, BindDN: "cn=admin,dc=example,dc=org", BindPassword: "admin",
		UserBaseDN: "ou=users,dc=example,dc=org", GroupBaseDN: "ou=groups,dc=example,dc=org"}.withDefaults()
	if err := c.validate(); err != nil {
		t.Fatal(err)
	}
	u, err := ldapLookup(c, "alice", "alice123", true)
	if err != nil || u.Username != "ldap:alice" || !slices.Equal(u.Groups, []string{"ldap:k8s-admins"}) {
		t.Fatalf("alice: %+v %v", u, err)
	}
	for _, bad := range [][2]string{{"alice", "wrong"}, {"alice", ""}, {"nobody", "x"}, {"*", "alice123"}, {"ali*", "alice123"}} {
		if _, err := ldapLookup(c, bad[0], bad[1], true); err != errLDAPCredentials {
			t.Errorf("%v: %v", bad, err)
		}
	}
	c.RequiredGroup = "developers"
	if _, err := ldapLookup(c, "alice", "alice123", true); err != errLDAPCredentials {
		t.Errorf("required group: %v", err)
	}
	if u, err := ldapLookup(c, "bob", "bob123", true); err != nil || !slices.Equal(u.Groups, []string{"ldap:developers"}) {
		t.Errorf("bob: %+v %v", u, err)
	}
}

// Everybody behind a proxy or NAT shares one address: successful logins must
// not use up its allowance, while failed ones still do.
func TestSuccessfulLoginsAreNotRateLimited(t *testing.T) {
	_, ts := ldapTestServer(t)
	admin := tokenLogin(t, ts.URL, "admin")
	do(t, "PUT", ts.URL+"/api/settings/ldap", settings, admin, nil)
	login := func(user, password string) int {
		resp, _ := do(t, "POST", ts.URL+"/api/auth/ldap", `{"username":"`+user+`","password":"`+password+`"}`, nil, nil)
		return resp.StatusCode
	}
	for i := range maxPerIP * 2 {
		if code := login("jdoe", "pw"); code != 200 {
			t.Fatalf("login %d: %d", i, code)
		}
	}
	// Guessing across many usernames is still stopped per address.
	for i := range maxPerIP {
		if code := login("user"+strconv.Itoa(i), "no"); code != 401 {
			t.Fatalf("failure %d: %d", i, code)
		}
	}
	if code := login("another", "no"); code != 429 {
		t.Fatalf("address limit: %d", code)
	}
}
