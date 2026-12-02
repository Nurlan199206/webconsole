package main

import (
	"context"
	"crypto/rand"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"sort"
	"strconv"
	"sync"
	"time"

	"github.com/coder/websocket"
)

// Port forwarding opens a port on 127.0.0.1 of the host that runs the console and carries every
// connection to it through the API server (pods/portforward) to a port of the pod, as
// "kubectl port-forward" does. The browser cannot do this itself.
//
// Anybody on that host can use the open port without signing in, so it is off by default
// (-port-forward) and only meant for a console that runs on the user's own machine, or on a host
// shared with people who may reach the same pods.

const (
	maxForwardsPerSession = 10
	forwardChannelData    = 0
	forwardChannelError   = 1
)

type forward struct {
	ID        string    `json:"id"`
	Namespace string    `json:"namespace"`
	Pod       string    `json:"pod"`
	Port      int       `json:"port"`
	LocalPort int       `json:"localPort"`
	Address   string    `json:"address"`
	Created   time.Time `json:"created"`

	session string
	ln      net.Listener
	ctx     context.Context
	stop    context.CancelFunc
}

type forwardStore struct {
	mu sync.Mutex
	m  map[string]*forward
}

func newForwardStore() *forwardStore { return &forwardStore{m: map[string]*forward{}} }

func (f *forward) close() {
	f.stop()
	_ = f.ln.Close()
}

func (st *forwardStore) remove(id string) {
	st.mu.Lock()
	f := st.m[id]
	delete(st.m, id)
	st.mu.Unlock()
	if f != nil {
		f.close()
	}
}

// janitor ends the forwards of sessions that are over.
func (st *forwardStore) janitor(ctx context.Context, sessions *sessionStore, every time.Duration) {
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			st.mu.Lock()
			all := st.m
			st.m = map[string]*forward{}
			st.mu.Unlock()
			for _, f := range all {
				f.close()
			}
			return
		case <-tick.C:
			st.sweep(sessions)
		}
	}
}

// sweep ends the forwards whose session is gone.
func (st *forwardStore) sweep(sessions *sessionStore) {
	var dead []string
	st.mu.Lock()
	for id, f := range st.m {
		if !sessions.alive(f.session) {
			dead = append(dead, id)
		}
	}
	st.mu.Unlock()
	for _, id := range dead {
		st.remove(id)
	}
}

func (s *server) forwardSession(w http.ResponseWriter, r *http.Request) (string, session, bool) {
	if !s.cfg.PortForward {
		writeError(w, http.StatusNotFound, "port forwarding is disabled: start the console with -port-forward")
		return "", session{}, false
	}
	id, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
	}
	return id, ss, ok
}

func (s *server) handleListForwards(w http.ResponseWriter, r *http.Request) {
	if !s.cfg.PortForward {
		writeJSON(w, http.StatusOK, map[string]any{"enabled": false, "items": []forward{}})
		return
	}
	id, _, ok := s.forwardSession(w, r)
	if !ok {
		return
	}
	items := []*forward{}
	s.forwards.mu.Lock()
	for _, f := range s.forwards.m {
		if f.session == id {
			items = append(items, f)
		}
	}
	s.forwards.mu.Unlock()
	sort.Slice(items, func(i, j int) bool { return items[i].Created.Before(items[j].Created) })
	writeJSON(w, http.StatusOK, map[string]any{"enabled": true, "items": items})
}

func (s *server) handleStartForward(w http.ResponseWriter, r *http.Request) {
	sid, ss, ok := s.forwardSession(w, r)
	if !ok {
		return
	}
	var body struct {
		Namespace string `json:"namespace"`
		Pod       string `json:"pod"`
		Port      int    `json:"port"`
		LocalPort int    `json:"localPort"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<10)).Decode(&body); err != nil ||
		!objectName.MatchString(body.Namespace) || !objectName.MatchString(body.Pod) ||
		body.Port < 1 || body.Port > 65535 || (body.LocalPort != 0 && (body.LocalPort < 1024 || body.LocalPort > 65535)) {
		writeError(w, http.StatusBadRequest, "bad request: check the pod, the port (1-65535) and the local port (1024-65535)")
		return
	}
	allowed, err := s.maySub(r.Context(), ss, "create", "pods", "portforward", body.Namespace, body.Pod)
	if err != nil {
		log.Printf("port-forward access review: %v", err)
		writeError(w, http.StatusBadGateway, "the cluster API server is unavailable")
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "you are not allowed to forward ports of this pod")
		return
	}
	s.forwards.mu.Lock()
	count := 0
	for _, f := range s.forwards.m {
		if f.session == sid {
			count++
		}
	}
	s.forwards.mu.Unlock()
	if count >= maxForwardsPerSession {
		writeError(w, http.StatusTooManyRequests, fmt.Sprintf("at most %d forwards at a time: stop one first", maxForwardsPerSession))
		return
	}
	ln, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(body.LocalPort)))
	if err != nil {
		writeError(w, http.StatusConflict, "cannot listen on that local port: "+err.Error())
		return
	}
	ctx, stop := context.WithCancel(context.Background())
	local := ln.Addr().(*net.TCPAddr).Port
	f := &forward{
		ID: rand.Text(), Namespace: body.Namespace, Pod: body.Pod, Port: body.Port, LocalPort: local,
		Address: net.JoinHostPort("127.0.0.1", strconv.Itoa(local)), Created: time.Now().UTC(),
		session: sid, ln: ln, ctx: ctx, stop: stop,
	}
	s.forwards.mu.Lock()
	s.forwards.m[f.ID] = f
	s.forwards.mu.Unlock()
	go s.serveForward(f, ss)
	log.Printf("port-forward: %q opened %s -> %s/%s:%d", ss.user.Username, f.Address, f.Namespace, f.Pod, f.Port)
	writeJSON(w, http.StatusCreated, f)
}

func (s *server) handleStopForward(w http.ResponseWriter, r *http.Request) {
	sid, _, ok := s.forwardSession(w, r)
	if !ok {
		return
	}
	id := r.PathValue("id")
	s.forwards.mu.Lock()
	f := s.forwards.m[id]
	mine := f != nil && f.session == sid
	s.forwards.mu.Unlock()
	if !mine {
		writeError(w, http.StatusNotFound, "no such forward")
		return
	}
	s.forwards.remove(id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *server) serveForward(f *forward, ss session) {
	for {
		conn, err := f.ln.Accept()
		if err != nil {
			// closed by the user or the session end; the store forgets it either way
			s.forwards.remove(f.ID)
			return
		}
		go s.forwardConn(f, ss, conn)
	}
}

// forwardConn carries one TCP connection through a WebSocket to the pod. The API server speaks
// "v4.channel.k8s.io": every message starts with a channel byte, 0 is the data of the first
// port and 1 its errors, and each of the two channels opens with the port number.
func (s *server) forwardConn(f *forward, ss session, conn net.Conn) {
	defer conn.Close()
	ctx, cancel := context.WithCancel(f.ctx)
	defer cancel()

	header := http.Header{}
	if err := s.credentials(header, ss); err != nil {
		log.Printf("port-forward credentials: %v", err)
		return
	}
	u := s.apiURL.JoinPath("/api/v1/namespaces/" + f.Namespace + "/pods/" + f.Pod + "/portforward")
	u.RawQuery = "ports=" + strconv.Itoa(f.Port)
	dialCtx, dialCancel := context.WithTimeout(ctx, 15*time.Second)
	// A client with a timeout would cut the connection; the transport is shared with the proxy.
	ws, _, err := websocket.Dial(dialCtx, u.String(), &websocket.DialOptions{
		HTTPClient:   &http.Client{Transport: s.client.Transport},
		HTTPHeader:   header,
		Subprotocols: []string{"v4.channel.k8s.io"},
	})
	dialCancel()
	if err != nil {
		log.Printf("port-forward %s/%s:%d: %v", f.Namespace, f.Pod, f.Port, err)
		return
	}
	defer ws.CloseNow()
	ws.SetReadLimit(1 << 20)

	// browser side -> pod
	done := make(chan struct{})
	go func() {
		defer close(done)
		buf := make([]byte, 32<<10)
		for {
			n, err := conn.Read(buf[1:])
			if n > 0 {
				buf[0] = forwardChannelData
				if werr := ws.Write(ctx, websocket.MessageBinary, buf[:n+1]); werr != nil {
					return
				}
			}
			if err != nil {
				if err == io.EOF {
					// The protocol has no half-close: let the reply arrive before ending.
					select {
					case <-time.After(3 * time.Second):
					case <-ctx.Done():
					}
				}
				return
			}
		}
	}()
	go func() { <-done; cancel() }()

	// pod -> client
	opened := map[byte]bool{}
	for {
		_, msg, err := ws.Read(ctx)
		if err != nil {
			return
		}
		if len(msg) == 0 {
			continue
		}
		channel, data := msg[0], msg[1:]
		if !opened[channel] {
			opened[channel] = true // the port number
			continue
		}
		switch channel {
		case forwardChannelData:
			if _, err := conn.Write(data); err != nil {
				return
			}
		case forwardChannelError:
			log.Printf("port-forward %s/%s:%d: %s", f.Namespace, f.Pod, f.Port, string(data))
			return
		}
	}
}
