package primary

import (
	"encoding/json"
	"net/http"
	"testing"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
)

func st(role cluster.Role, index, pid int, up bool, restarts int) Status {
	return Status{Spec: Spec{Role: role, Index: index, Worker: cluster.WorkerName(role, index)}, Pid: pid, Up: up, Restarts: restarts}
}

func TestComposeHealth(t *testing.T) {
	healthy := func() []Status {
		return []Status{
			st(cluster.RoleProcessor, 0, 11, true, 0), st(cluster.RoleProcessor, 1, 12, true, 1),
			st(cluster.RoleEdge, 0, 21, true, 0), st(cluster.RoleEdge, 1, 22, true, 0),
		}
	}
	reports := func() map[string]control.HealthReport {
		return map[string]control.HealthReport{
			"p0": {Meetings: 2, Connections: 5, Channels: []int{0, 1}, Storage: true, Redis: true},
			"p1": {Meetings: 1, Connections: 3, Channels: []int{0, 1}, Storage: true, Redis: true},
			"e0": {Connections: 4, Channels: []int{0, 1}, Storage: true, Redis: true},
			"e1": {Connections: 4, Channels: []int{1}, Storage: true, Redis: true},
		}
	}
	cases := []struct {
		name            string
		ping, sub       bool
		mod             func([]Status, map[string]control.HealthReport) []Status
		code            int
		postgres, redis bool
		meetings, conns int
	}{
		{"healthy", true, true, nil, 200, true, true, 3, 8},
		{"postgres down", false, true, nil, 503, false, true, 3, 8},
		{"subscriber down", true, false, nil, 503, true, false, 3, 8},
		{"a processor's storage", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			rep := r["p1"]
			rep.Storage = false
			r["p1"] = rep
			return s
		}, 503, false, true, 3, 8},
		{"a processor's redis", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			rep := r["p0"]
			rep.Redis = false
			r["p0"] = rep
			return s
		}, 503, true, false, 3, 8},
		{"a processor silent", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			delete(r, "p1")
			return s
		}, 503, true, true, 2, 5},
		{"a processor down (its old report ignored)", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			s[1].Up, s[1].Pid = false, 0
			return s
		}, 503, true, true, 2, 5},
		{"one edge up is enough", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			s[2].Up = false
			return s
		}, 200, true, true, 3, 8},
		{"no edge up", true, true, func(s []Status, r map[string]control.HealthReport) []Status {
			s[2].Up, s[3].Up = false, false
			return s
		}, 503, true, true, 3, 8},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, r := healthy(), reports()
			if c.mod != nil {
				s = c.mod(s, r)
			}
			code, body := ComposeHealth(c.ping, c.sub, s, r)
			wantStatus := "ok"
			if c.code != http.StatusOK {
				wantStatus = "unhealthy"
			}
			if code != c.code || body.Status != wantStatus || body.Postgres != c.postgres || body.Redis != c.redis ||
				body.Meetings != c.meetings || body.Connections != c.conns {
				t.Fatalf("got %d %+v", code, body)
			}
			if len(body.Workers) != 4 {
				t.Fatalf("%d workers", len(body.Workers))
			}
		})
	}
}

// The JSON of /health: the single process's fields, then workers with pid null for a slot without a
// process and the reported numbers only for a child that answered.
func TestHealthBodyJSON(t *testing.T) {
	s := []Status{st(cluster.RoleProcessor, 0, 11, true, 2), st(cluster.RoleEdge, 0, 0, false, 1)}
	r := map[string]control.HealthReport{"p0": {Meetings: 1, Connections: 2, Channels: nil, Storage: true, Redis: true}}
	_, body := ComposeHealth(true, true, s, r)
	b, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	want := `{"status":"unhealthy","postgres":true,"redis":true,"meetings":1,"connections":2,"workers":[` +
		`{"worker":"p0","role":"processor","pid":11,"up":true,"restarts":2,"meetings":1,"connections":2,"channels":[]},` +
		`{"worker":"e0","role":"edge","pid":null,"up":false,"restarts":1}]}`
	if string(b) != want {
		t.Fatalf("body\n%s\nwant\n%s", b, want)
	}
}
