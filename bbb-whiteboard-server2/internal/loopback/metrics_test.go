package loopback_test

// wb_loopback_requests_total{route,status} and wb_loopback_seconds{route}: every request counted
// once under its route (health, meeting, page, other) and the status it got.

import (
	"net/http"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/metrics"
)

func series(t *testing.T, name string, labels map[string]string) float64 {
	t.Helper()
	got, err := metrics.Registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range got {
		if f.GetName() != name {
			continue
		}
	next:
		for _, m := range f.GetMetric() {
			if len(m.GetLabel()) != len(labels) {
				continue
			}
			for _, l := range m.GetLabel() {
				if labels[l.GetName()] != l.GetValue() {
					continue next
				}
			}
			if h := m.GetHistogram(); h != nil {
				return float64(h.GetSampleCount())
			}
			return m.GetCounter().GetValue()
		}
	}
	return 0
}

func TestRequestsAreCountedByRouteAndStatus(t *testing.T) {
	e := newEnv(t, time.Second)
	cases := []struct {
		method, path, route, status string
	}{
		{http.MethodGet, "/health", "health", "200"},
		{http.MethodGet, "/loopback/meetings/m-1/elements", "meeting", "200"},
		{http.MethodGet, "/loopback/meetings/m-1/pages/p%2F1/elements", "page", "200"},
		{http.MethodGet, "/loopback/meetings/m-1/pages/%E0%A4/elements", "page", "500"},
		{http.MethodGet, "/nothing", "other", "404"},
		{http.MethodPost, "/health", "health", "404"},
	}
	for _, c := range cases {
		labels := map[string]string{"route": c.route, "status": c.status}
		before := series(t, "wb_loopback_requests_total", labels)
		seconds := series(t, "wb_loopback_seconds", map[string]string{"route": c.route})
		e.do(t, c.method, c.path)
		if d := series(t, "wb_loopback_requests_total", labels) - before; d != 1 {
			t.Errorf("%s %s: wb_loopback_requests_total%v grew by %v, want 1", c.method, c.path, labels, d)
		}
		if d := series(t, "wb_loopback_seconds", map[string]string{"route": c.route}) - seconds; d != 1 {
			t.Errorf("%s %s: wb_loopback_seconds{route=%s} grew by %v, want 1", c.method, c.path, c.route, d)
		}
	}
}
