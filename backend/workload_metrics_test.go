package main

import (
	"strings"
	"testing"
)

func TestSelectorString(t *testing.T) {
	var l labelSelector
	l.MatchLabels = map[string]string{"app": "web", "tier": "front"}
	l.MatchExpressions = append(l.MatchExpressions, struct {
		Key      string   `json:"key"`
		Operator string   `json:"operator"`
		Values   []string `json:"values"`
	}{"env", "In", []string{"a", "b"}})
	if got, want := l.String(), "app=web,env in (a,b),tier=front"; got != want {
		t.Fatalf("got %q, want %q", got, want)
	}
}

func TestWorkloadQueriesNamePodsExactly(t *testing.T) {
	q := workloadQueries("demo", []string{"web-7d9c-abcde", "web-7d9c-fghij"})["cpu"]
	if !strings.Contains(q, `pod=~"^(web-7d9c-abcde|web-7d9c-fghij)$"`) || !strings.Contains(q, `namespace="demo"`) {
		t.Fatalf("query: %s", q)
	}
	// no pods: the query must match nothing, not everything
	if q := workloadQueries("demo", nil)["memory"]; !strings.Contains(q, `pod=~"^$none"`) {
		t.Fatalf("empty: %s", q)
	}
}
