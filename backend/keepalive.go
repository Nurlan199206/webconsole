package main

import (
	"io"
	"net/http"
	"strings"
	"sync"
	"time"
)

// A followed log of a quiet container sends nothing for minutes, and proxies in front
// of the console (nginx, the OpenShift router) close connections that stay silent.
const logKeepAlive = 15 * time.Second

// wantsKeepAlive picks the followed logs the console itself requests with
// timestamps=true. There every real line starts with a time stamp, so an empty
// line is never part of the log and the page drops it.
func wantsKeepAlive(resp *http.Response) bool {
	r := resp.Request
	q := r.URL.Query()
	return r.Method == http.MethodGet && resp.StatusCode == http.StatusOK && strings.HasSuffix(r.URL.Path, "/log") &&
		q.Get("follow") == "true" && q.Get("timestamps") == "true"
}

type keepAliveBody struct {
	io.Reader
	body io.Closer
	pr   *io.PipeReader
	once sync.Once
	done chan struct{}
}

func (k *keepAliveBody) Close() error {
	k.once.Do(func() { close(k.done) })
	_ = k.pr.Close()
	return k.body.Close()
}

// keepAlive adds an empty line to the stream whenever it was silent for the interval.
// It never cuts into a line: the line is sent only after a line break.
func keepAlive(resp *http.Response, every time.Duration) {
	// resp.Body is replaced below: the copier must read the original
	src := resp.Body
	pr, pw := io.Pipe()
	k := &keepAliveBody{Reader: pr, body: src, pr: pr, done: make(chan struct{})}
	var (
		mu        sync.Mutex
		last      = time.Now()
		atLineEnd = true
	)
	go func() {
		buf := make([]byte, 32<<10)
		for {
			n, err := src.Read(buf)
			if n > 0 {
				mu.Lock()
				_, werr := pw.Write(buf[:n])
				atLineEnd = buf[n-1] == '\n'
				last = time.Now()
				mu.Unlock()
				if werr != nil {
					return
				}
			}
			if err != nil {
				if err == io.EOF {
					err = nil
				}
				// an error must not look like a complete reply
				pw.CloseWithError(err)
				return
			}
		}
	}()
	go func() {
		t := time.NewTicker(every / 3)
		defer t.Stop()
		for {
			select {
			case <-k.done:
				return
			case <-t.C:
				mu.Lock()
				if atLineEnd && time.Since(last) >= every {
					if _, err := pw.Write([]byte("\n")); err != nil {
						mu.Unlock()
						return
					}
					last = time.Now()
				}
				mu.Unlock()
			}
		}
	}()
	resp.Body = k
}
