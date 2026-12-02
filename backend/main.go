// webconsole is a web console for managing a Kubernetes cluster.
package main

import (
	"context"
	"errors"
	"log"
	"net/http"
	"os/signal"
	"syscall"
	"time"
)

func main() {
	cfg, err := loadConfig()
	if err != nil {
		log.Fatalf("configuration: %v", err)
	}
	srv, err := newServer(cfg)
	if err != nil {
		log.Fatalf("initialization: %v", err)
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	go srv.sessions.cleanupLoop(ctx, time.Minute)
	go srv.forwards.janitor(ctx, srv.sessions, 20*time.Second)
	go func() {
		for range time.Tick(time.Minute) {
			srv.attempts.cleanup()
		}
	}()

	// No WriteTimeout: logs and terminals are long-lived streams.
	httpSrv := &http.Server{
		Addr:              cfg.Listen,
		Handler:           srv.handler(),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}
	go func() {
		<-ctx.Done()
		sctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = httpSrv.Shutdown(sctx)
	}()

	log.Printf("webconsole: listening on %s, API server %s", cfg.Listen, cfg.APIServer)
	if cfg.InsecureSkipVerify {
		log.Print("WARNING: API server TLS verification is disabled")
	}
	if cfg.TLSCert != "" {
		err = httpSrv.ListenAndServeTLS(cfg.TLSCert, cfg.TLSKey)
	} else {
		err = httpSrv.ListenAndServe()
	}
	if err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}
