package main

import (
	"context"
	"crypto/rand"
	"sync"
	"time"
)

// UserInfo is the user as reported by the API server.
type UserInfo struct {
	Username string   `json:"username"`
	Groups   []string `json:"groups,omitempty"`
}

const (
	methodToken = "token"
	methodLDAP  = "ldap"
)

type session struct {
	method   string
	token    string // token sessions only
	user     UserInfo
	created  time.Time
	lastSeen time.Time
}

// sessionStore keeps credentials in server memory only: the browser gets
// a random session ID, never the credentials themselves.
type sessionStore struct {
	mu   sync.Mutex
	m    map[string]*session
	ttl  time.Duration
	idle time.Duration
	now  func() time.Time
}

func newSessionStore(ttl, idle time.Duration) *sessionStore {
	return &sessionStore{m: map[string]*session{}, ttl: ttl, idle: idle, now: time.Now}
}

func (s *sessionStore) create(ss session) string {
	id := rand.Text()
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.now()
	ss.created, ss.lastSeen = t, t
	s.m[id] = &ss
	return id
}

func (s *sessionStore) expired(ss *session, t time.Time) bool {
	return t.Sub(ss.created) > s.ttl || t.Sub(ss.lastSeen) > s.idle
}

// get returns a copy of a live session and refreshes its activity time.
func (s *sessionStore) get(id string) (session, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, ok := s.m[id]
	if !ok {
		return session{}, false
	}
	t := s.now()
	if s.expired(ss, t) {
		delete(s.m, id)
		return session{}, false
	}
	ss.lastSeen = t
	return *ss, true
}

func (s *sessionStore) delete(id string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.m, id)
}

// deleteMethod ends all sessions of one login method, except keep.
func (s *sessionStore) deleteMethod(method, keep string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	for id, ss := range s.m {
		if ss.method == method && id != keep {
			delete(s.m, id)
		}
	}
}

func (s *sessionStore) cleanupLoop(ctx context.Context, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
			s.mu.Lock()
			t := s.now()
			for id, ss := range s.m {
				if s.expired(ss, t) {
					delete(s.m, id)
				}
			}
			s.mu.Unlock()
		}
	}
}

// alive tells whether the session still exists, without counting as activity.
func (s *sessionStore) alive(id string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss, ok := s.m[id]
	return ok && !s.expired(ss, s.now())
}
