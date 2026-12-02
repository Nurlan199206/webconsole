package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"
)

// deniedError is a refusal of the API server: the user may not read something.
type deniedError struct{ what string }

func (e *deniedError) Error() string { return "you are not allowed to " + e.what }

// workloadGroups maps the workloads that own pods to their API paths.
var workloadGroups = map[string]string{
	"deployments":  "/apis/apps/v1",
	"statefulsets": "/apis/apps/v1",
	"daemonsets":   "/apis/apps/v1",
}

type labelSelector struct {
	MatchLabels      map[string]string `json:"matchLabels"`
	MatchExpressions []struct {
		Key      string   `json:"key"`
		Operator string   `json:"operator"`
		Values   []string `json:"values"`
	} `json:"matchExpressions"`
}

// String is the selector in the form of the labelSelector query parameter.
func (l labelSelector) String() string {
	var parts []string
	for k, v := range l.MatchLabels {
		parts = append(parts, k+"="+v)
	}
	for _, e := range l.MatchExpressions {
		switch e.Operator {
		case "In":
			parts = append(parts, fmt.Sprintf("%s in (%s)", e.Key, strings.Join(e.Values, ",")))
		case "NotIn":
			parts = append(parts, fmt.Sprintf("%s notin (%s)", e.Key, strings.Join(e.Values, ",")))
		case "Exists":
			parts = append(parts, e.Key)
		case "DoesNotExist":
			parts = append(parts, "!"+e.Key)
		}
	}
	sort.Strings(parts)
	return strings.Join(parts, ",")
}

// getAs reads an object of the API as the user. A refusal is a *deniedError.
func (s *server) getAs(ctx context.Context, ss session, path string, query url.Values, out any) error {
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	u := s.apiURL.JoinPath(path)
	u.RawQuery = query.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return err
	}
	if err := s.credentials(req.Header, ss); err != nil {
		return err
	}
	req.Header.Set("Accept", "application/json")
	resp, err := s.client.Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
		return json.NewDecoder(io.LimitReader(resp.Body, 32<<20)).Decode(out)
	case http.StatusForbidden, http.StatusUnauthorized:
		return &deniedError{what: "read " + path}
	default:
		return fmt.Errorf("API server replied %s to %s", http.StatusText(resp.StatusCode), path)
	}
}

// workloadQueries sums the cAdvisor metrics of the pods the workload owns now.
// Pods are looked up by the selector of the workload, as the user, and named exactly in the
// queries: a name prefix would also take the pods of "web-api" for "web".
func workloadQueries(namespace string, pods []string) map[string]string {
	sort.Strings(pods)
	names := make([]string, len(pods))
	for i, p := range pods {
		names[i] = regexp.QuoteMeta(p)
	}
	// An empty alternative would match every pod without a name.
	match := "^(" + strings.Join(names, "|") + ")$"
	if len(pods) == 0 {
		match = "^$none"
	}
	// QuoteMeta's backslashes must survive the PromQL string.
	match = strings.ReplaceAll(match, `\`, `\\`)
	all := fmt.Sprintf(`{namespace="%s",pod=~"%s"}`, namespace, match)
	containers := fmt.Sprintf(`{namespace="%s",pod=~"%s",container!="",container!="POD"}`, namespace, match)
	return map[string]string{
		"cpu":        `sum(rate(container_cpu_usage_seconds_total` + containers + `[5m]))`,
		"memory":     `sum(container_memory_working_set_bytes` + containers + `)`,
		"filesystem": `sum(container_fs_usage_bytes` + containers + `)`,
		"networkIn":  `sum(rate(container_network_receive_bytes_total` + all + `[5m]))`,
		"networkOut": `sum(rate(container_network_transmit_bytes_total` + all + `[5m]))`,
	}
}

// handleWorkloadMetrics gives the graphs of all pods of a Deployment, StatefulSet or DaemonSet.
// The user must be allowed to read the workload and to list its pods.
func (s *server) handleWorkloadMetrics(w http.ResponseWriter, r *http.Request) {
	namespace, resource, name := r.PathValue("namespace"), r.PathValue("resource"), r.PathValue("name")
	group, ok := workloadGroups[resource]
	if !ok || !objectName.MatchString(namespace) {
		writeError(w, http.StatusBadRequest, "invalid name")
		return
	}
	s.serveMetrics(w, r, resource, namespace, name, func(ctx context.Context, ss session) (map[string]string, error) {
		var workload struct {
			Spec struct {
				Selector labelSelector `json:"selector"`
			} `json:"spec"`
		}
		if err := s.getAs(ctx, ss, fmt.Sprintf("%s/namespaces/%s/%s/%s", group, namespace, resource, name), nil, &workload); err != nil {
			return nil, err
		}
		selector := workload.Spec.Selector.String()
		if selector == "" {
			// An empty selector would list every pod of the project.
			return workloadQueries(namespace, nil), nil
		}
		var list struct {
			Items []struct {
				Metadata struct {
					Name string `json:"name"`
				} `json:"metadata"`
			} `json:"items"`
		}
		if err := s.getAs(ctx, ss, "/api/v1/namespaces/"+namespace+"/pods", url.Values{"labelSelector": {selector}}, &list); err != nil {
			return nil, err
		}
		pods := make([]string, 0, len(list.Items))
		for _, p := range list.Items {
			pods = append(pods, p.Metadata.Name)
		}
		return workloadQueries(namespace, pods), nil
	})
}
