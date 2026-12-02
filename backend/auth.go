package main

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"time"
)

const cookieName = "webconsole_session"

var errBadToken = errors.New("token rejected by the API server")

// credentials sets the headers that make a request act as the session's user.
// Token sessions use their own token; LDAP sessions use the console's service
// account and impersonate the user.
func (s *server) credentials(h http.Header, ss session) error {
	if ss.method == methodToken {
		h.Set("Authorization", "Bearer "+ss.token)
		return nil
	}
	if ss.method != methodLDAP || !strings.HasPrefix(ss.user.Username, identityPrefix) {
		return errors.New("invalid session")
	}
	token, err := s.impersonatorToken()
	if err != nil {
		return err
	}
	h.Set("Authorization", "Bearer "+token)
	h.Set("Impersonate-User", ss.user.Username)
	for _, g := range ss.user.Groups {
		h.Add("Impersonate-Group", g)
	}
	return nil
}

// impersonatorToken is re-read every time because projected tokens rotate.
func (s *server) impersonatorToken() (string, error) {
	if s.cfg.ImpersonatorTokenFile == "" {
		return "", errors.New("no impersonator token file is configured")
	}
	data, err := os.ReadFile(s.cfg.ImpersonatorTokenFile)
	if err != nil {
		return "", err
	}
	token := strings.TrimSpace(string(data))
	if token == "" {
		return "", errors.New("the impersonator token file is empty")
	}
	return token, nil
}

// callAPI performs a request as the session's user and decodes a successful
// response into out (if not nil).
func (s *server) callAPI(ctx context.Context, ss session, method, path, body string, out any) (int, error) {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, method, s.apiURL.JoinPath(path).String(), strings.NewReader(body))
	if err != nil {
		return 0, err
	}
	if err := s.credentials(req.Header, ss); err != nil {
		return 0, err
	}
	req.Header.Set("Accept", "application/json")
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return 0, err
	}
	defer resp.Body.Close()
	if out != nil && (resp.StatusCode == http.StatusOK || resp.StatusCode == http.StatusCreated) {
		if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(out); err != nil {
			return resp.StatusCode, err
		}
	}
	return resp.StatusCode, nil
}

// verifyToken checks a token with SelfSubjectReview, which every
// authenticated user is allowed to call.
func (s *server) verifyToken(ctx context.Context, token string) (UserInfo, error) {
	ss := session{method: methodToken, token: token}
	var review struct {
		Status struct {
			UserInfo UserInfo `json:"userInfo"`
		} `json:"status"`
	}
	code, err := s.callAPI(ctx, ss, http.MethodPost, "/apis/authentication.k8s.io/v1/selfsubjectreviews",
		`{"apiVersion":"authentication.k8s.io/v1","kind":"SelfSubjectReview"}`, &review)
	if err != nil {
		return UserInfo{}, err
	}
	switch code {
	case http.StatusOK, http.StatusCreated:
		u := review.Status.UserInfo
		if u.Username == "" || u.Username == "system:anonymous" {
			return UserInfo{}, errBadToken
		}
		return u, nil
	case http.StatusUnauthorized:
		return UserInfo{}, errBadToken
	case http.StatusNotFound, http.StatusForbidden:
		// Old clusters without SelfSubjectReview v1 (< 1.28): it is enough
		// that discovery works with this token.
		code, err := s.callAPI(ctx, ss, http.MethodGet, "/api", "", nil)
		if err != nil {
			return UserInfo{}, err
		}
		if code != http.StatusOK {
			return UserInfo{}, errBadToken
		}
		return UserInfo{Username: "token user"}, nil
	default:
		return UserInfo{}, errors.New("API server replied " + http.StatusText(code))
	}
}

func writeJSON(w http.ResponseWriter, code int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(code)
	_ = json.NewEncoder(w).Encode(v)
}

// writeError replies with a Status object, like Kubernetes does.
func writeError(w http.ResponseWriter, code int, msg string) {
	writeJSON(w, code, map[string]any{"kind": "Status", "status": "Failure", "message": msg, "code": code})
}

func (s *server) setCookie(w http.ResponseWriter, value string, maxAge int) {
	http.SetCookie(w, &http.Cookie{
		Name:     cookieName,
		Value:    value,
		Path:     "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   s.cfg.SecureCookie,
		SameSite: http.SameSiteStrictMode,
	})
}

func (s *server) currentSession(r *http.Request) (string, session, bool) {
	c, err := r.Cookie(cookieName)
	if err != nil {
		return "", session{}, false
	}
	ss, ok := s.sessions.get(c.Value)
	return c.Value, ss, ok
}

func (s *server) handleLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token string `json:"token"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 64<<10)).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "bad request")
		return
	}
	token := strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(body.Token), "Bearer "))
	if token == "" || strings.ContainsAny(token, " \t\r\n") {
		writeError(w, http.StatusBadRequest, "enter the token as a single line without spaces")
		return
	}

	user, err := s.verifyToken(r.Context(), token)
	switch {
	case errors.Is(err, errBadToken):
		log.Printf("login rejected: %s", r.RemoteAddr)
		writeError(w, http.StatusUnauthorized, "Invalid or expired token")
		return
	case err != nil:
		log.Printf("token check failed: %v", err)
		writeError(w, http.StatusBadGateway, "Cannot reach the cluster API server")
		return
	}

	s.startSession(w, r, session{method: methodToken, token: token, user: user})
}

func (s *server) startSession(w http.ResponseWriter, r *http.Request, ss session) {
	if old, _, ok := s.currentSession(r); ok {
		s.sessions.delete(old)
	}
	s.setCookie(w, s.sessions.create(ss), int(s.cfg.SessionTTL.Seconds()))
	log.Printf("login: %q via %s (%s)", ss.user.Username, ss.method, r.RemoteAddr)
	s.writeMe(w, r, ss)
}

func (s *server) writeMe(w http.ResponseWriter, r *http.Request, ss session) {
	// isAdmin only controls what the UI shows; every endpoint checks again.
	admin, _ := s.isClusterAdmin(r.Context(), ss)
	writeJSON(w, http.StatusOK, map[string]any{
		"user": ss.user, "clusterName": s.cfg.ClusterName, "authMethod": ss.method, "isAdmin": admin, "portForward": s.cfg.PortForward,
	})
}

// handleMe re-checks the token so that a revoked token ends the session.
func (s *server) handleMe(w http.ResponseWriter, r *http.Request) {
	id, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	if ss.method == methodLDAP {
		s.writeMe(w, r, ss)
		return
	}
	if _, err := s.verifyToken(r.Context(), ss.token); errors.Is(err, errBadToken) {
		s.sessions.delete(id)
		s.setCookie(w, "", -1)
		writeError(w, http.StatusUnauthorized, "the token is no longer valid")
		return
	}
	s.writeMe(w, r, ss)
}

func (s *server) handleLogout(w http.ResponseWriter, r *http.Request) {
	if id, _, ok := s.currentSession(r); ok {
		s.sessions.delete(id)
	}
	s.setCookie(w, "", -1)
	w.WriteHeader(http.StatusNoContent)
}
