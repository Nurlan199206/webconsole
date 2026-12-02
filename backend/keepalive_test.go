package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestKeepAlive(t *testing.T) {
	src, srcW := io.Pipe()
	req := httptest.NewRequest(http.MethodGet, "/api/k8s/api/v1/namespaces/a/pods/b/log?follow=true&timestamps=true", nil)
	resp := &http.Response{StatusCode: http.StatusOK, Request: req, Body: src}
	if !wantsKeepAlive(resp) {
		t.Fatal("a followed log with time stamps must get keep-alive")
	}
	plain := httptest.NewRequest(http.MethodGet, "/api/k8s/api/v1/namespaces/a/pods/b/log?follow=true", nil)
	if wantsKeepAlive(&http.Response{StatusCode: http.StatusOK, Request: plain}) {
		t.Fatal("without time stamps an empty line would be part of the log")
	}
	keepAlive(resp, 30*time.Millisecond)
	defer resp.Body.Close()

	// read returns the next n bytes; empty lines before them are keep-alive, not data
	read := func(n int) string {
		one := make([]byte, 1)
		for {
			if _, err := io.ReadFull(resp.Body, one); err != nil {
				t.Fatal(err)
			}
			if one[0] != '\n' || n == 1 {
				break
			}
		}
		buf := make([]byte, n)
		buf[0] = one[0]
		if _, err := io.ReadFull(resp.Body, buf[1:]); err != nil {
			t.Fatal(err)
		}
		return string(buf)
	}
	go func() { _, _ = srcW.Write([]byte("2026-01-01T00:00:00Z a\n")) }()
	if got := read(len("2026-01-01T00:00:00Z a\n")); got != "2026-01-01T00:00:00Z a\n" {
		t.Fatalf("data: %q", got)
	}
	one := make([]byte, 1)
	if _, err := io.ReadFull(resp.Body, one); err != nil || one[0] != '\n' {
		t.Fatalf("keep-alive: %q %v", one, err)
	}
	// in the middle of a line nothing is added
	go func() { _, _ = srcW.Write([]byte("2026-01-01T00:00:01Z half")) }()
	read(len("2026-01-01T00:00:01Z half"))
	time.Sleep(120 * time.Millisecond)
	go func() { _, _ = srcW.Write([]byte(" line\n")) }()
	if got := read(len(" line\n")); got != " line\n" {
		t.Fatalf("a line was cut: %q", got)
	}
	srcW.Close()
	if _, err := io.ReadAll(resp.Body); err != nil {
		t.Fatalf("end of stream: %v", err)
	}
}
