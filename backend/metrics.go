package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Prometheus knows nothing about Kubernetes permissions. The browser therefore
// cannot send queries: it names a node or a pod, the console checks that the
// user may read it and runs its own fixed queries.

type prometheus struct {
	url       *url.URL
	tokenFile string
	client    *http.Client
}

func newPrometheus(cfg Config) (*prometheus, error) {
	if cfg.PrometheusURL == "" {
		return nil, nil
	}
	u, err := url.Parse(cfg.PrometheusURL)
	if err != nil || u.Host == "" || (u.Scheme != "http" && u.Scheme != "https") {
		return nil, fmt.Errorf("invalid Prometheus URL: %q", cfg.PrometheusURL)
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConnsPerHost = 20
	if cfg.PrometheusCAFile != "" {
		pem, err := os.ReadFile(cfg.PrometheusCAFile)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pem) {
			return nil, errors.New("no PEM certificates in -prometheus-ca-file")
		}
		transport.TLSClientConfig = &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: pool}
	}
	return &prometheus{url: u, tokenFile: cfg.PrometheusTokenFile, client: &http.Client{Transport: transport, Timeout: 20 * time.Second}}, nil
}

type series struct {
	Points [][2]float64 `json:"points"` // Unix seconds and value
}

type promResult struct {
	Metric map[string]string `json:"metric"`
	Values [][2]any          `json:"values"`
}

// rangeResults runs a range query and returns every series of the answer.
func (p *prometheus) rangeResults(ctx context.Context, query string, end time.Time, span, step time.Duration) ([]promResult, error) {
	form := url.Values{
		"query": {query},
		"start": {strconv.FormatInt(end.Add(-span).Unix(), 10)},
		"end":   {strconv.FormatInt(end.Unix(), 10)},
		"step":  {strconv.Itoa(int(step.Seconds()))},
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, p.url.JoinPath("/api/v1/query_range").String(), strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	if p.tokenFile != "" { // re-read every time: projected tokens rotate
		token, err := os.ReadFile(p.tokenFile)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Authorization", "Bearer "+strings.TrimSpace(string(token)))
	}
	resp, err := p.client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("Prometheus replied %s", resp.Status)
	}
	var body struct {
		Data struct {
			Result []promResult `json:"result"`
		} `json:"data"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 16<<20)).Decode(&body); err != nil {
		return nil, err
	}
	return body.Data.Result, nil
}

// samples reads the points of a series. NaN and Inf cannot be written as JSON.
func samples(values [][2]any) [][2]float64 {
	out := make([][2]float64, 0, len(values))
	for _, v := range values {
		t, ok := v[0].(float64)
		s, ok2 := v[1].(string)
		n, err := strconv.ParseFloat(s, 64)
		if ok && ok2 && err == nil && n-n == 0 {
			out = append(out, [2]float64{t, n})
		}
	}
	return out
}

func (p *prometheus) queryRange(ctx context.Context, query string, end time.Time, span, step time.Duration) (series, error) {
	out := series{Points: [][2]float64{}}
	results, err := p.rangeResults(ctx, query, end, span, step)
	// Every query aggregates into a single series.
	if err != nil || len(results) == 0 {
		return out, err
	}
	out.Points = samples(results[0].Values)
	return out, nil
}

// maxSparkSeries bounds the answer of a cluster with very many pods.
const maxSparkSeries = 3000

// queryRangeBy returns one series per object, keyed by keyOf of its labels; "" skips a series.
func (p *prometheus) queryRangeBy(ctx context.Context, query string, end time.Time, span, step time.Duration, keyOf func(map[string]string) string) (map[string][][2]float64, error) {
	results, err := p.rangeResults(ctx, query, end, span, step)
	out := map[string][][2]float64{}
	for _, r := range results {
		if len(out) >= maxSparkSeries {
			break
		}
		if key := keyOf(r.Metric); key != "" {
			out[key] = samples(r.Values)
		}
	}
	return out, err
}

// podKey keys the series of a pod "namespace/pod".
func podKey(m map[string]string) string {
	if m["pod"] == "" {
		return ""
	}
	return m["namespace"] + "/" + m["pod"]
}

// nodeKey keys the series of a node by its short host name, which the node list
// matches with the short form of the node name, as nodeQueries does.
func nodeKey(m map[string]string) string {
	return shortHost(m["nodename"])
}

func shortHost(name string) string {
	if _, err := netip.ParseAddr(name); err == nil {
		return name
	}
	short, _, _ := strings.Cut(name, ".")
	return short
}

// Names go into PromQL strings, so only what Kubernetes allows is accepted.
var objectName = regexp.MustCompile(`^[a-z0-9]([-a-z0-9.]{0,251}[a-z0-9])?$`)

// nodeQueries joins node-exporter metrics with the host name of the node:
// the "instance" label differs between installations.
func nodeQueries(node string) map[string]string {
	// The host name may be the short or the full form of the node name.
	host := regexp.QuoteMeta(node)
	if _, err := netip.ParseAddr(node); err != nil {
		short, _, _ := strings.Cut(node, ".")
		host = regexp.QuoteMeta(short) + `(\..*)?`
	}
	// QuoteMeta's backslashes must survive the PromQL string.
	on := fmt.Sprintf(` * on(instance) group_left() node_uname_info{nodename=~"%s"}`, strings.ReplaceAll(host, `\`, `\\`))
	const disk = `{fstype=~"ext[234]|xfs|btrfs|zfs"}`
	const nic = `{device!~"lo|veth.*|docker.*|br.*|flannel.*|cni.*|cali.*|tun.*|ovs.*|ovn.*|genev.*"}`
	perDisk := func(expr string) string { return `sum(max by (instance, device) (` + expr + `)` + on + `)` }
	return map[string]string{
		"cpu":             `sum(rate(node_cpu_seconds_total{mode!~"idle|iowait|steal"}[5m])` + on + `)`,
		"cpuTotal":        `count(node_cpu_seconds_total{mode="idle"}` + on + `)`,
		"memory":          `sum((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes)` + on + `)`,
		"memoryTotal":     `sum(node_memory_MemTotal_bytes` + on + `)`,
		"filesystem":      perDisk(`node_filesystem_size_bytes` + disk + ` - node_filesystem_avail_bytes` + disk),
		"filesystemTotal": perDisk(`node_filesystem_size_bytes` + disk),
		"networkIn":       `sum(rate(node_network_receive_bytes_total` + nic + `[5m])` + on + `)`,
		"networkOut":      `sum(rate(node_network_transmit_bytes_total` + nic + `[5m])` + on + `)`,
		"pods":            fmt.Sprintf(`sum(kubelet_running_pods{node="%[1]s"}) or count(kube_pod_info{node="%[1]s"})`, node),
	}
}

// podQueries uses the cAdvisor metrics of the kubelet.
func podQueries(namespace, pod string) map[string]string {
	all := fmt.Sprintf(`{namespace="%s",pod="%s"}`, namespace, pod)
	// without the sums of the whole pod and its sandbox
	containers := fmt.Sprintf(`{namespace="%s",pod="%s",container!="",container!="POD"}`, namespace, pod)
	return map[string]string{
		"cpu":        `sum(rate(container_cpu_usage_seconds_total` + containers + `[5m]))`,
		"memory":     `sum(container_memory_working_set_bytes` + containers + `)`,
		"filesystem": `sum(container_fs_usage_bytes` + containers + `)`,
		"networkIn":  `sum(rate(container_network_receive_bytes_total` + all + `[5m]))`,
		"networkOut": `sum(rate(container_network_transmit_bytes_total` + all + `[5m]))`,
	}
}

// clusterQueries sums the nodes: usage from node-exporter, requests from kube-state-metrics.
func clusterQueries() map[string]string {
	const disk = `{fstype=~"ext[234]|xfs|btrfs|zfs"}`
	const nic = `{device!~"lo|veth.*|docker.*|br.*|flannel.*|cni.*|cali.*|tun.*|ovs.*|ovn.*|genev.*"}`
	// Pods that finished no longer hold their requests.
	live := ` * on(namespace, pod) group_left() (kube_pod_status_phase{phase=~"Pending|Running"} == 1)`
	perDisk := func(expr string) string { return `sum(max by (instance, device) (` + expr + `))` }
	return map[string]string{
		"cpu":             `sum(rate(node_cpu_seconds_total{mode!~"idle|iowait|steal"}[5m]))`,
		"cpuTotal":        `count(node_cpu_seconds_total{mode="idle"})`,
		"cpuRequests":     `sum(kube_pod_container_resource_requests{resource="cpu"}` + live + `)`,
		"memory":          `sum(node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes)`,
		"memoryTotal":     `sum(node_memory_MemTotal_bytes)`,
		"memoryRequests":  `sum(kube_pod_container_resource_requests{resource="memory"}` + live + `)`,
		"filesystem":      perDisk(`node_filesystem_size_bytes` + disk + ` - node_filesystem_avail_bytes` + disk),
		"filesystemTotal": perDisk(`node_filesystem_size_bytes` + disk),
		"networkIn":       `sum(rate(node_network_receive_bytes_total` + nic + `[5m]))`,
		"networkOut":      `sum(rate(node_network_transmit_bytes_total` + nic + `[5m]))`,
		"pods":            `sum(kubelet_running_pods)`,
	}
}

var metricRanges = map[string]struct{ span, step time.Duration }{
	"1h":  {time.Hour, 30 * time.Second},
	"6h":  {6 * time.Hour, 3 * time.Minute},
	"24h": {24 * time.Hour, 12 * time.Minute},
}

// podSparkQueries: the usage of every pod, for the small graphs of the pod list.
func podSparkQueries(namespace string) map[string]string {
	selector := `{container!="",container!="POD"}`
	if namespace != "" {
		selector = fmt.Sprintf(`{namespace="%s",container!="",container!="POD"}`, namespace)
	}
	return map[string]string{
		"cpu":    `sum by (namespace, pod) (rate(container_cpu_usage_seconds_total` + selector + `[5m]))`,
		"memory": `sum by (namespace, pod) (container_memory_working_set_bytes` + selector + `)`,
	}
}

// nodeSparkQueries: the usage of every node from node-exporter, as on the page of a node.
func nodeSparkQueries() map[string]string {
	const on = ` * on(instance) group_left(nodename) node_uname_info`
	return map[string]string{
		"cpu":    `sum by (nodename) (rate(node_cpu_seconds_total{mode!~"idle|iowait|steal"}[5m])` + on + `)`,
		"memory": `sum by (nodename) ((node_memory_MemTotal_bytes - node_memory_MemAvailable_bytes)` + on + `)`,
	}
}

// mayGet asks the API server whether the user may read the object.
func (s *server) mayGet(ctx context.Context, ss session, resource, namespace, name string) (bool, error) {
	return s.may(ctx, ss, "get", resource, namespace, name)
}

func (s *server) may(ctx context.Context, ss session, verb, resource, namespace, name string) (bool, error) {
	return s.maySub(ctx, ss, verb, resource, "", namespace, name)
}

func (s *server) maySub(ctx context.Context, ss session, verb, resource, subresource, namespace, name string) (bool, error) {
	body, err := json.Marshal(map[string]any{
		"apiVersion": "authorization.k8s.io/v1", "kind": "SelfSubjectAccessReview",
		"spec": map[string]any{"resourceAttributes": map[string]string{"verb": verb, "resource": resource, "subresource": subresource, "namespace": namespace, "name": name}},
	})
	if err != nil {
		return false, err
	}
	var review struct {
		Status struct {
			Allowed bool `json:"allowed"`
		} `json:"status"`
	}
	code, err := s.callAPI(ctx, ss, http.MethodPost, "/apis/authorization.k8s.io/v1/selfsubjectaccessreviews", string(body), &review)
	if err != nil {
		return false, err
	}
	return (code == http.StatusOK || code == http.StatusCreated) && review.Status.Allowed, nil
}

func (s *server) handleNodeMetrics(w http.ResponseWriter, r *http.Request) {
	name := r.PathValue("name")
	s.serveMetrics(w, r, "nodes", "", name, func(context.Context, session) (map[string]string, error) { return nodeQueries(name), nil })
}

// handleClusterMetrics shows the whole cluster, so the user must be allowed to read nodes.
func (s *server) handleClusterMetrics(w http.ResponseWriter, r *http.Request) {
	s.serveMetrics(w, r, "nodes", "", "", func(context.Context, session) (map[string]string, error) { return clusterQueries(), nil })
}

// handlePodSparks gives the last hour of every pod of a project (or of all), for the pod list.
// The user must be allowed to list the pods there: the same right as for the list itself.
func (s *server) handlePodSparks(w http.ResponseWriter, r *http.Request) {
	_, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	namespace := r.URL.Query().Get("namespace")
	if namespace != "" && !objectName.MatchString(namespace) {
		writeError(w, http.StatusBadRequest, "invalid name")
		return
	}
	s.serveSparks(w, r, ss, "pods", namespace, podSparkQueries(namespace), podKey)
}

// handleNodeSparks gives the last hour of every node, for the node list; the user must be allowed to list nodes.
func (s *server) handleNodeSparks(w http.ResponseWriter, r *http.Request) {
	_, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	s.serveSparks(w, r, ss, "nodes", "", nodeSparkQueries(), nodeKey)
}

// serveSparks answers with one short series per object, after checking that the user may list them.
func (s *server) serveSparks(w http.ResponseWriter, r *http.Request, ss session, resource, namespace string, queries map[string]string, keyOf func(map[string]string) string) {
	allowed, err := s.may(r.Context(), ss, "list", resource, namespace, "")
	if err != nil {
		log.Printf("metrics access review: %v", err)
		writeError(w, http.StatusBadGateway, "the cluster API server is unavailable")
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "you are not allowed to list these "+resource)
		return
	}
	if s.prometheus == nil {
		writeJSON(w, http.StatusOK, map[string]any{"configured": false})
		return
	}
	const span, step = time.Hour, 2 * time.Minute
	var (
		wg     sync.WaitGroup
		mu     sync.Mutex
		result = map[string]map[string][][2]float64{}
		failed error
		end    = time.Now()
	)
	for key, query := range queries {
		wg.Go(func() {
			data, err := s.prometheus.queryRangeBy(r.Context(), query, end, span, step, keyOf)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = err
			}
			result[key] = data
		})
	}
	wg.Wait()
	if failed != nil {
		log.Printf("Prometheus: %v", failed)
		writeError(w, http.StatusBadGateway, "Prometheus is unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"configured": true, "start": end.Add(-span).Unix(), "end": end.Unix(), "step": int(step.Seconds()), "cpu": result["cpu"], "memory": result["memory"],
	})
}

func (s *server) handlePodMetrics(w http.ResponseWriter, r *http.Request) {
	namespace, name := r.PathValue("namespace"), r.PathValue("name")
	if !objectName.MatchString(namespace) {
		writeError(w, http.StatusBadRequest, "invalid name")
		return
	}
	s.serveMetrics(w, r, "pods", namespace, name, func(context.Context, session) (map[string]string, error) { return podQueries(namespace, name), nil })
}

// serveMetrics checks that the user may read the object and answers with the graphs of the queries.
// The queries are made after that check: a workload needs a look at its pods first.
func (s *server) serveMetrics(w http.ResponseWriter, r *http.Request, resource, namespace, name string, queries func(context.Context, session) (map[string]string, error)) {
	_, ss, ok := s.currentSession(r)
	if !ok {
		writeError(w, http.StatusUnauthorized, "no active session")
		return
	}
	if name != "" && !objectName.MatchString(name) {
		writeError(w, http.StatusBadRequest, "invalid name")
		return
	}
	span, ok := metricRanges[r.URL.Query().Get("range")]
	if !ok {
		span = metricRanges["1h"]
	}
	allowed, err := s.mayGet(r.Context(), ss, resource, namespace, name)
	if err != nil {
		log.Printf("metrics access review: %v", err)
		writeError(w, http.StatusBadGateway, "the cluster API server is unavailable")
		return
	}
	if !allowed {
		writeError(w, http.StatusForbidden, "you are not allowed to read this object")
		return
	}
	if s.prometheus == nil {
		writeJSON(w, http.StatusOK, map[string]any{"configured": false})
		return
	}
	wanted, err := queries(r.Context(), ss)
	if err != nil {
		var denied *deniedError
		if errors.As(err, &denied) {
			writeError(w, http.StatusForbidden, denied.Error())
			return
		}
		log.Printf("metrics: %v", err)
		writeError(w, http.StatusBadGateway, "the cluster API server is unavailable")
		return
	}

	var (
		wg     sync.WaitGroup
		mu     sync.Mutex
		result = map[string]series{}
		failed error
		end    = time.Now()
	)
	for key, query := range wanted {
		wg.Go(func() {
			data, err := s.prometheus.queryRange(r.Context(), query, end, span.span, span.step)
			mu.Lock()
			defer mu.Unlock()
			if err != nil {
				failed = err
			}
			result[key] = data
		})
	}
	wg.Wait()
	if failed != nil {
		log.Printf("Prometheus: %v", failed)
		writeError(w, http.StatusBadGateway, "Prometheus is unavailable")
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"configured": true, "start": end.Add(-span.span).Unix(), "end": end.Unix(), "step": int(span.step.Seconds()), "series": result,
	})
}
