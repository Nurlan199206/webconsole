package main

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net"
	"net/http"
	"strings"
)

const (
	maxPerUser = 5
	maxPerIP   = 30
)

// handleProviders is public: the login page needs it to draw the LDAP tab.
func (s *server) handleProviders(w http.ResponseWriter, _ *http.Request) {
	c := s.ldap.get()
	_, err := s.impersonatorToken()
	writeJSON(w, http.StatusOK, map[string]any{
		"clusterName": s.cfg.ClusterName,
		"loginLabel":  s.cfg.LoginLabel,
		"ldap":        map[string]any{"enabled": c.Enabled && err == nil, "label": c.Label},
	})
}

func (s *server) handleLDAPLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Username string `json:"username"`
		Password string `json:"password"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	c := s.ldap.get()
	if !c.Enabled {
		writeError(w, http.StatusForbidden, "LDAP authentication is disabled")
		return
	}
	username := strings.TrimSpace(body.Username)
	if username == "" || body.Password == "" {
		writeError(w, http.StatusBadRequest, "enter a username and a password")
		return
	}
	ip, _, _ := net.SplitHostPort(r.RemoteAddr)
	ipKey, userKey := "ip:"+ip, "user:"+strings.ToLower(username)
	if !s.attempts.take(ipKey, maxPerIP) || !s.attempts.take(userKey, maxPerUser) {
		writeError(w, http.StatusTooManyRequests, "Too many login attempts. Try again in a few minutes.")
		return
	}

	user, err := s.ldapLookup(c, username, body.Password, true)
	if errors.Is(err, errLDAPCredentials) {
		log.Printf("LDAP login rejected: %q (%s)", username, r.RemoteAddr)
		writeError(w, http.StatusUnauthorized, "Invalid username or password")
		return
	}
	if err != nil {
		// Details stay in the log: the caller is not authenticated.
		log.Printf("LDAP login failed: %v", err)
		writeError(w, http.StatusBadGateway, "LDAP authentication is unavailable. Ask an administrator to check the settings.")
		return
	}
	s.attempts.reset(userKey)
	s.attempts.refund(ipKey)

	ss := session{method: methodLDAP, user: user}
	if err := s.checkImpersonation(r.Context(), ss); err != nil {
		log.Printf("impersonation check failed for %q: %v", user.Username, err)
		writeError(w, http.StatusBadGateway, "The console is not allowed to impersonate users in this cluster. Ask an administrator to check its RBAC.")
		return
	}
	s.startSession(w, r, ss)
}

// requireAdmin lets through only sessions with full rights on the cluster:
// whoever controls the LDAP settings controls who can log in.
func (s *server) requireAdmin(next func(http.ResponseWriter, *http.Request, string)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, ss, ok := s.currentSession(r)
		if !ok {
			writeError(w, http.StatusUnauthorized, "no active session")
			return
		}
		admin, err := s.isClusterAdmin(r.Context(), ss)
		if err != nil {
			log.Printf("access review: %v", err)
			writeError(w, http.StatusBadGateway, "Cannot reach the cluster API server")
			return
		}
		if !admin {
			writeError(w, http.StatusForbidden, "Only cluster administrators can manage LDAP settings")
			return
		}
		next(w, r, id)
	}
}

func (s *server) isClusterAdmin(ctx context.Context, ss session) (bool, error) {
	var review struct {
		Status struct {
			Allowed bool `json:"allowed"`
		} `json:"status"`
	}
	code, err := s.callAPI(ctx, ss, http.MethodPost, "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews",
		`{"apiVersion":"authorization.k8s.io/v1","kind":"SelfSubjectAccessReview","spec":{"resourceAttributes":{"verb":"*","group":"*","resource":"*"}}}`, &review)
	if err != nil {
		return false, err
	}
	return (code == http.StatusOK || code == http.StatusCreated) && review.Status.Allowed, nil
}

func (s *server) checkImpersonation(ctx context.Context, ss session) error {
	code, err := s.callAPI(ctx, ss, http.MethodPost, "/apis/authentication.k8s.io/v1/selfsubjectreviews",
		`{"apiVersion":"authentication.k8s.io/v1","kind":"SelfSubjectReview"}`, nil)
	if err != nil {
		return err
	}
	// 404: clusters older than 1.28 have no SelfSubjectReview.
	if code != http.StatusOK && code != http.StatusCreated && code != http.StatusNotFound {
		return errors.New("API server replied " + http.StatusText(code))
	}
	return nil
}

type ldapSettings struct {
	LDAPConfig
	HasBindPassword        bool `json:"hasBindPassword"`
	ImpersonationAvailable bool `json:"impersonationAvailable"`
}

func (s *server) settingsView() ldapSettings {
	c := s.ldap.get()
	_, err := s.impersonatorToken()
	view := ldapSettings{LDAPConfig: c, HasBindPassword: c.BindPassword != "", ImpersonationAvailable: err == nil}
	view.BindPassword = "" // write-only
	return view
}

func (s *server) handleGetLDAP(w http.ResponseWriter, _ *http.Request, _ string) {
	writeJSON(w, http.StatusOK, s.settingsView())
}

// mergePassword keeps the stored bind password when the form leaves it empty,
// but only while it would be sent to the same server in the same way:
// otherwise changing the URL would leak it.
func mergePassword(next, current LDAPConfig) (LDAPConfig, error) {
	if next.BindDN == "" {
		next.BindPassword = ""
		return next, nil
	}
	if next.BindPassword != "" || current.BindPassword == "" {
		return next, nil
	}
	if next.URL != current.URL || next.BindDN != current.BindDN || next.StartTLS != current.StartTLS ||
		next.InsecureSkipVerify != current.InsecureSkipVerify || next.CACert != current.CACert {
		return next, errors.New("enter the bind password again: the connection settings have changed")
	}
	next.BindPassword = current.BindPassword
	return next, nil
}

func (s *server) handlePutLDAP(w http.ResponseWriter, r *http.Request, id string) {
	var body LDAPConfig
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	next, err := mergePassword(body.withDefaults(), s.ldap.get())
	// A disabled configuration may be saved as an unfinished draft.
	if err == nil && next.Enabled {
		err = next.validate()
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if err := s.ldap.set(next); err != nil {
		log.Printf("saving LDAP settings: %v", err)
		writeError(w, http.StatusInternalServerError, "cannot save the settings: check that the data directory is writable")
		return
	}
	// Identities issued under the old settings are no longer trusted. The
	// administrator who saves stays logged in while LDAP remains enabled.
	if !next.Enabled {
		id = ""
	}
	s.sessions.deleteMethod(methodLDAP, id)
	_, ss, _ := s.currentSession(r)
	log.Printf("LDAP settings changed by %q (enabled: %v)", ss.user.Username, next.Enabled)
	writeJSON(w, http.StatusOK, s.settingsView())
}

func (s *server) handleTestLDAP(w http.ResponseWriter, r *http.Request, _ string) {
	var body struct {
		Config       LDAPConfig `json:"config"`
		TestUsername string     `json:"testUsername"`
		TestPassword string     `json:"testPassword"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 128<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	c, err := mergePassword(body.Config.withDefaults(), s.ldap.get())
	if err == nil {
		err = c.validate()
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	username := strings.TrimSpace(body.TestUsername)
	if username == "" {
		conn, err := ldapConnect(c)
		if err == nil {
			defer conn.Close()
			err = serviceBind(conn, c)
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
		writeJSON(w, http.StatusOK, map[string]any{"message": "Connection and bind succeeded"})
		return
	}

	user, err := s.ldapLookup(c, username, body.TestPassword, body.TestPassword != "")
	if errors.Is(err, errLDAPCredentials) {
		writeError(w, http.StatusBadRequest, "User not found, wrong password, or not a member of the required group")
		return
	}
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	message := "User found"
	if body.TestPassword != "" {
		message = "User found and password accepted"
	}
	writeJSON(w, http.StatusOK, map[string]any{"message": message, "user": user})
}
