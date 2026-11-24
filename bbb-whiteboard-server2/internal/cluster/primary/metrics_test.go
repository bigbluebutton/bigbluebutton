package primary

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/wire"
)

// familiesOf is a page with one counter wb_test_total{w=worker} of value v and wb_connections v.
func familiesOf(t *testing.T, worker string, v float64) []*dto.MetricFamily {
	t.Helper()
	reg := prometheus.NewRegistry()
	c := prometheus.NewCounterVec(prometheus.CounterOpts{Name: "wb_test_total", Help: "h"}, []string{"w"})
	g := prometheus.NewGauge(prometheus.GaugeOpts{Name: "wb_connections", Help: "h"})
	reg.MustRegister(c, g)
	c.WithLabelValues(worker).Add(v)
	g.Set(v)
	fams, err := reg.Gather()
	if err != nil {
		t.Fatal(err)
	}
	return fams
}

// answering makes c answer MetricsReq with fams (nil: never answers).
func answering(t *testing.T, c *fakeChild, fams []*dto.MetricFamily) {
	t.Helper()
	b, err := control.EncodeFamilies(fams)
	if err != nil {
		t.Fatal(err)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	c.answer = func(typ wire.Type, _ []byte) ([]byte, error) {
		if typ != control.MetricsReq {
			return nil, errors.New("unexpected request")
		}
		if fams == nil {
			return nil, context.DeadlineExceeded
		}
		return b, nil
	}
}

func workersOf(pages []cluster.Page) []string {
	var out []string
	for _, p := range pages {
		out = append(out, p.Worker)
	}
	return out
}

func TestMetricsPagesOfLiveChildrenOnly(t *testing.T) {
	clk := clock.NewFake(t0)
	m := NewMetrics(time.Second, clk, discard())
	p0 := &fakeChild{spec: Spec{Role: cluster.RoleProcessor, Worker: "p0"}, pid: 11, exited: make(chan struct{})}
	e0 := &fakeChild{spec: Spec{Role: cluster.RoleEdge, Worker: "e0"}, pid: 21, exited: make(chan struct{})}
	answering(t, p0, familiesOf(t, "p0", 5))
	answering(t, e0, familiesOf(t, "e0", 2))
	statuses := []Status{
		{Spec: p0.spec, Pid: 11, Up: true, StartedAt: t0, Child: p0},
		{Spec: e0.spec, Pid: 21, Up: true, StartedAt: t0, Child: e0},
	}
	if got := workersOf(m.Collect(context.Background(), statuses)); !slices.Equal(got, []string{"p0", "e0"}) {
		t.Fatalf("pages %v", got)
	}

	// e0 stops answering: its last page of this life stands in for it, up to MaxPageAge.
	answering(t, e0, nil)
	clk.Advance(MaxPageAge)
	if got := workersOf(m.Collect(context.Background(), statuses)); !slices.Equal(got, []string{"p0", "e0"}) {
		t.Fatalf("pages at the age limit %v", got)
	}
	clk.Advance(time.Millisecond)
	if got := workersOf(m.Collect(context.Background(), statuses)); !slices.Equal(got, []string{"p0"}) {
		t.Fatalf("pages past the age limit %v, want the stale e0 dropped", got)
	}

	// p0 exits: its page is gone at once; respawned, its old page does not come back.
	statuses[0].Up, statuses[0].Pid, statuses[0].Child = false, 0, nil
	if got := workersOf(m.Current(statuses)); len(got) != 0 {
		t.Fatalf("pages with p0 dead %v", got)
	}
	answering(t, p0, nil)
	statuses[0] = Status{Spec: p0.spec, Pid: 12, Up: true, StartedAt: clk.Now(), Child: p0}
	if got := workersOf(m.Collect(context.Background(), statuses)); len(got) != 0 {
		t.Fatalf("pages with p0 respawned and silent %v, want none (its page was of the old life)", got)
	}
}

func TestMetricsEndpoint(t *testing.T) {
	clk := clock.NewFake(t0)
	p0 := &fakeChild{spec: Spec{Role: cluster.RoleProcessor, Worker: "p0"}, pid: 11, exited: make(chan struct{})}
	p1 := &fakeChild{spec: Spec{Role: cluster.RoleProcessor, Index: 1, Worker: "p1"}, pid: 12, exited: make(chan struct{})}
	answering(t, p0, familiesOf(t, "p0", 5))
	answering(t, p1, familiesOf(t, "p1", 7))
	statuses := []Status{
		{Spec: p0.spec, Pid: 11, Up: true, StartedAt: t0, Child: p0},
		{Spec: p1.spec, Pid: 0, Up: false, StartedAt: t0},
	}
	h := NewHandler(HTTPDeps{
		Statuses: func() []Status { return statuses },
		Metrics:  NewMetrics(time.Second, clk, discard()),
		Own:      func() []*dto.MetricFamily { return familiesOf(t, "main", 1) },
		Log:      discard(),
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body, _ := io.ReadAll(rec.Body)
	text := string(body)
	if rec.Code != 200 || !strings.HasPrefix(rec.Header().Get("Content-Type"), "text/plain; version=0.0.4") {
		t.Fatalf("%d %q", rec.Code, rec.Header().Get("Content-Type"))
	}
	for _, want := range []string{`wb_test_total{w="main"} 1`, `wb_test_total{w="p0"} 5`, "wb_connections 5"} {
		if !strings.Contains(text, want) {
			t.Fatalf("no %q in\n%s", want, text)
		}
	}
	// The dead p1 and the primary's own gauge (not its family) are not on the page.
	if strings.Contains(text, `w="p1"`) || strings.Contains(text, "wb_connections 6") {
		t.Fatalf("a dead child's page or the primary's gauge counted:\n%s", text)
	}
}

// /health through the handler: the primary first in workers, then the children.
func TestHealthEndpoint(t *testing.T) {
	p0 := &fakeChild{spec: Spec{Role: cluster.RoleProcessor, Worker: "p0"}, pid: 11, exited: make(chan struct{})}
	e0 := &fakeChild{spec: Spec{Role: cluster.RoleEdge, Worker: "e0"}, pid: 21, exited: make(chan struct{})}
	p0.answer = func(typ wire.Type, _ []byte) ([]byte, error) {
		return []byte(`{"meetings":3,"connections":4,"channels":[0],"storage":true,"redis":true}`), nil
	}
	e0.answer = func(typ wire.Type, _ []byte) ([]byte, error) {
		return []byte(`{"meetings":0,"connections":4,"channels":[0],"storage":true,"redis":true}`), nil
	}
	statuses := []Status{
		{Spec: p0.spec, Pid: 11, Up: true, Child: p0},
		{Spec: e0.spec, Pid: 21, Up: true, Child: e0},
	}
	h := NewHandler(HTTPDeps{
		Statuses:       func() []Status { return statuses },
		Ping:           func(context.Context) bool { return true },
		Subscribed:     func() bool { return true },
		ControlTimeout: time.Second,
		Log:            discard(),
	})
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/health", nil))
	var body HealthBody
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil {
		t.Fatal(err)
	}
	if rec.Code != 200 || body.Status != "ok" || body.Meetings != 3 || body.Connections != 4 || len(body.Workers) != 3 {
		t.Fatalf("%d %s", rec.Code, rec.Body.String())
	}
	if w := body.Workers[0]; w.Worker != "main" || w.Role != cluster.RolePrimary || !w.Up || w.Pid == nil || w.Meetings != nil {
		t.Fatalf("first worker %s", rec.Body.String())
	}
}
