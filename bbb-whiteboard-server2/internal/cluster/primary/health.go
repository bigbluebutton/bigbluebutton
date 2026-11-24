package primary

import (
	"context"
	"encoding/json"
	"net/http"
	"sync"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
)

// WorkerHealth is one entry of `workers` in the /health body; the last three only for a child that
// answered.
type WorkerHealth struct {
	Worker      string       `json:"worker"`
	Role        cluster.Role `json:"role"`
	Pid         *int         `json:"pid"`
	Up          bool         `json:"up"`
	Restarts    int          `json:"restarts"`
	Meetings    *int         `json:"meetings,omitempty"`
	Connections *int         `json:"connections,omitempty"`
	Channels    *[]int       `json:"channels,omitempty"`
}

// HealthBody is the /health body of a cluster: the single process's fields plus the workers.
type HealthBody struct {
	Status      string         `json:"status"`
	Postgres    bool           `json:"postgres"`
	Redis       bool           `json:"redis"`
	Meetings    int            `json:"meetings"`
	Connections int            `json:"connections"`
	Workers     []WorkerHealth `json:"workers"`
}

// ComposeHealth is /health (B6-SPEC section 4): 200 when Postgres answers (ping), the subscriber is
// up, every processor is up and answered with storage and Redis healthy, and at least one edge is
// up; else 503. postgres and redis keep the single process's meaning, the state of the dependency
// as the primary and the processors that answered see it: a processor down or silent makes the
// status unhealthy without blaming Postgres or Redis. meetings and connections are summed over the
// processors that answered. reports are by worker; only an up child's report counts.
func ComposeHealth(ping, subscriber bool, statuses []Status, reports map[string]control.HealthReport) (int, HealthBody) {
	body := HealthBody{Workers: make([]WorkerHealth, 0, len(statuses))}
	postgres, redis := ping, subscriber
	processors, answered, edgesUp := 0, 0, false
	for _, st := range statuses {
		w := WorkerHealth{Worker: st.Worker, Role: st.Role, Up: st.Up, Restarts: st.Restarts}
		if st.Pid != 0 {
			pid := st.Pid
			w.Pid = &pid
		}
		rep, ok := reports[st.Worker]
		ok = ok && st.Up
		if ok {
			meetings, connections := rep.Meetings, rep.Connections
			w.Meetings, w.Connections = &meetings, &connections
			channels := append([]int{}, rep.Channels...)
			w.Channels = &channels
		}
		switch st.Role {
		case cluster.RoleProcessor:
			processors++
			if ok {
				answered++
				postgres = postgres && rep.Storage
				redis = redis && rep.Redis
				body.Meetings += rep.Meetings
				body.Connections += rep.Connections
			}
		case cluster.RoleEdge:
			edgesUp = edgesUp || st.Up
		}
		body.Workers = append(body.Workers, w)
	}
	body.Postgres, body.Redis = postgres, redis
	if postgres && redis && processors > 0 && answered == processors && edgesUp {
		body.Status = "ok"
		return http.StatusOK, body
	}
	body.Status = "unhealthy"
	return http.StatusServiceUnavailable, body
}

// AskHealth asks every up child for its HealthReport (each within ctx); the ones that answered.
func AskHealth(ctx context.Context, statuses []Status) map[string]control.HealthReport {
	var mu sync.Mutex
	out := map[string]control.HealthReport{}
	var wg sync.WaitGroup
	for _, st := range statuses {
		if !st.Up || st.Child == nil {
			continue
		}
		wg.Add(1)
		go func(st Status) {
			defer wg.Done()
			b, err := st.Child.Request(ctx, control.HealthReq, nil)
			if err != nil {
				return
			}
			var rep control.HealthReport
			if json.Unmarshal(b, &rep) != nil {
				return
			}
			mu.Lock()
			out[st.Worker] = rep
			mu.Unlock()
		}(st)
	}
	wg.Wait()
	return out
}
