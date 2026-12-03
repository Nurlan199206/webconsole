package main

import (
	"errors"
	"flag"
	"fmt"
	"net"
	"net/url"
	"os"
	"strconv"
	"time"
)

const inClusterCA = "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt"

// Config holds startup options; each flag can also be set by env variable.
type Config struct {
	Listen             string
	APIServer          string
	CAFile             string
	InsecureSkipVerify bool
	TLSCert            string
	TLSKey             string
	SecureCookie       bool
	ClusterName        string
	// LoginLabel is shown in the top left corner of the login page, e.g. "kubernetes-prod".
	LoginLabel         string
	DataDir            string
	// ImpersonatorTokenFile enables LDAP logins.
	ImpersonatorTokenFile string
	// PrometheusURL enables the graphs of nodes and pods.
	PrometheusURL       string
	PrometheusTokenFile string
	PrometheusCAFile    string
	// PortForward lets users open local ports of the console host that lead to pods.
	PortForward bool
	SessionTTL  time.Duration
	IdleTimeout time.Duration
}

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

func envBool(name string) bool {
	v, _ := strconv.ParseBool(os.Getenv(name))
	return v
}

func loadConfig() (Config, error) {
	var c Config
	flag.StringVar(&c.Listen, "listen", env("WEBCONSOLE_LISTEN", "127.0.0.1:9000"), "HTTP listen address")
	flag.StringVar(&c.APIServer, "api-server", env("WEBCONSOLE_API_SERVER", ""), "Kubernetes API server URL (auto-detected in cluster)")
	flag.StringVar(&c.CAFile, "ca-file", env("WEBCONSOLE_CA_FILE", ""), "API server CA certificate (PEM)")
	flag.BoolVar(&c.InsecureSkipVerify, "insecure-skip-tls-verify", envBool("WEBCONSOLE_INSECURE_SKIP_TLS_VERIFY"), "skip API server certificate verification (testing only)")
	flag.StringVar(&c.TLSCert, "tls-cert", env("WEBCONSOLE_TLS_CERT", ""), "console TLS certificate")
	flag.StringVar(&c.TLSKey, "tls-key", env("WEBCONSOLE_TLS_KEY", ""), "console TLS key")
	flag.BoolVar(&c.SecureCookie, "secure-cookie", envBool("WEBCONSOLE_SECURE_COOKIE"), "set the Secure cookie flag (needed behind a TLS proxy)")
	flag.StringVar(&c.ClusterName, "cluster-name", env("WEBCONSOLE_CLUSTER_NAME", "kubernetes"), "cluster name shown in the UI")
	flag.StringVar(&c.LoginLabel, "login-label", env("WEBCONSOLE_LOGIN_LABEL", ""), "text in the top left corner of the login page, e.g. kubernetes-prod")
	flag.StringVar(&c.DataDir, "data-dir", env("WEBCONSOLE_DATA_DIR", "data"), "directory for settings edited in the UI")
	flag.StringVar(&c.ImpersonatorTokenFile, "impersonator-token-file", env("WEBCONSOLE_IMPERSONATOR_TOKEN_FILE", ""), "service account token used to impersonate LDAP users")
	flag.StringVar(&c.PrometheusURL, "prometheus-url", env("WEBCONSOLE_PROMETHEUS_URL", ""), "Prometheus URL, for the graphs of nodes and pods")
	flag.StringVar(&c.PrometheusTokenFile, "prometheus-token-file", env("WEBCONSOLE_PROMETHEUS_TOKEN_FILE", ""), "bearer token for Prometheus")
	flag.StringVar(&c.PrometheusCAFile, "prometheus-ca-file", env("WEBCONSOLE_PROMETHEUS_CA_FILE", ""), "CA certificate of Prometheus (PEM)")
	flag.BoolVar(&c.PortForward, "port-forward", envBool("WEBCONSOLE_PORT_FORWARD"), "allow port forwarding to pods (opens ports on 127.0.0.1 of the console host)")
	flag.DurationVar(&c.SessionTTL, "session-ttl", 12*time.Hour, "maximum session lifetime")
	flag.DurationVar(&c.IdleTimeout, "idle-timeout", 2*time.Hour, "end the session after inactivity")
	flag.Parse()

	if c.APIServer == "" {
		host, port := os.Getenv("KUBERNETES_SERVICE_HOST"), os.Getenv("KUBERNETES_SERVICE_PORT")
		if host == "" || port == "" {
			return c, errors.New("-api-server (or WEBCONSOLE_API_SERVER) is not set")
		}
		c.APIServer = "https://" + net.JoinHostPort(host, port)
		if c.CAFile == "" {
			c.CAFile = inClusterCA
		}
	}
	u, err := url.Parse(c.APIServer)
	if err != nil || u.Host == "" || (u.Scheme != "https" && u.Scheme != "http") {
		return c, fmt.Errorf("invalid API server URL: %q", c.APIServer)
	}
	if (c.TLSCert == "") != (c.TLSKey == "") {
		return c, errors.New("-tls-cert and -tls-key must be set together")
	}
	if c.TLSCert != "" {
		c.SecureCookie = true
	}
	return c, nil
}
