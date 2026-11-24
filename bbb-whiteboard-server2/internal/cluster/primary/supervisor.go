// Package primary is the primary process of a cluster (B6-SPEC sections 1, 4 and 5): the children it
// starts and respawns, the akka routing to the processors, the HTTP the edges relay (/health,
// /metrics, /loopback, pprof) and the TCP connections it hands to the edges. The wiring of the
// process is in cmd/bbb-whiteboard-server2.
package primary

import (
	"context"
	"encoding/binary"
	"log/slog"
	"sync"
	"syscall"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/metrics"
)

const (
	// StableAfter: a child up this long starts its next respawn delay at restart.baseMs again.
	StableAfter = 60 * time.Second
	// ReadyWait bounds the wait for the ready of the processors (then of the edges) at start.
	ReadyWait = 10 * time.Second
)

// Spec names one child.
type Spec struct {
	Role   cluster.Role
	Index  int
	Worker string
}

// Child is one running child process.
type Child interface {
	// Pid is the process id.
	Pid() int
	// Send queues a control message; false when the control socket is gone or full.
	Send(t wire.Type, body []byte) bool
	// Request sends a control request and waits for its answer (the body after the id).
	Request(ctx context.Context, t wire.Type, body []byte) ([]byte, error)
	// PassConn hands a TCP connection to an edge (listenMode cluster).
	PassConn(c syscall.Conn) error
	// Exited is closed when the process has exited.
	Exited() <-chan struct{}
	// Kill sends SIGKILL.
	Kill()
}

// Starter starts the process of spec; recv gets its control messages that are not answers, on its
// reader goroutine.
type Starter func(spec Spec, recv func(wire.Msg)) (Child, error)

// Status is one child as /health and /metrics see it.
type Status struct {
	Spec
	// Pid is 0 while no process runs for the slot.
	Pid int
	// Up: ready came and the process has not exited since.
	Up        bool
	Restarts  int
	StartedAt time.Time
	// Child is the running process (nil when none).
	Child Child
}

type slot struct {
	Spec
	child     Child
	life      int
	pid       int
	up        bool
	restarts  int
	failures  int
	startedAt time.Time
}

// Supervisor starts the processors, then the edges, and respawns a child that exits after
// cluster.RestartDelay(failures) (failures back to 1 for a child that was up StableAfter).
type Supervisor struct {
	settings cluster.Settings
	start    Starter
	clk      clock.Clock
	log      *slog.Logger

	mu           sync.Mutex
	slots        []*slot
	stopping     bool
	edgesStarted bool
	changed      chan struct{}
	stop         chan struct{}
}

// NewSupervisor prepares the slots: processors p0..pM-1, then edges e0..eN-1.
func NewSupervisor(s cluster.Settings, start Starter, clk clock.Clock, log *slog.Logger) *Supervisor {
	if clk == nil {
		clk = clock.Real{}
	}
	if log == nil {
		log = slog.Default()
	}
	sup := &Supervisor{settings: s, start: start, clk: clk, log: log, changed: make(chan struct{}), stop: make(chan struct{})}
	for j := range s.Processors {
		sup.slots = append(sup.slots, &slot{Spec: Spec{Role: cluster.RoleProcessor, Index: j, Worker: cluster.WorkerName(cluster.RoleProcessor, j)}})
	}
	for i := range s.Edges {
		sup.slots = append(sup.slots, &slot{Spec: Spec{Role: cluster.RoleEdge, Index: i, Worker: cluster.WorkerName(cluster.RoleEdge, i)}})
	}
	return sup
}

func (s *Supervisor) notifyLocked() {
	close(s.changed)
	s.changed = make(chan struct{})
}

func (s *Supervisor) byRole(role cluster.Role) []*slot {
	var out []*slot
	for _, sl := range s.slots {
		if sl.Role == role {
			out = append(out, sl)
		}
	}
	return out
}

// Start starts every processor, waits for their ready (at most ReadyWait), then every edge, and
// waits for theirs (at most ReadyWait).
func (s *Supervisor) Start() {
	s.mu.Lock()
	procs, edges := s.byRole(cluster.RoleProcessor), s.byRole(cluster.RoleEdge)
	s.mu.Unlock()
	for _, sl := range procs {
		s.spawn(sl)
	}
	if late := s.waitReady(procs, ReadyWait); len(late) > 0 {
		s.log.Warn("processors not ready in time, starting the edges anyway", "late", late)
	}
	s.mu.Lock()
	s.edgesStarted = true
	s.mu.Unlock()
	for _, sl := range edges {
		s.spawn(sl)
	}
	if late := s.waitReady(edges, ReadyWait); len(late) > 0 {
		s.log.Warn("edges not ready in time", "late", late)
	}
}

// waitReady waits until every slot is up, at most d; it returns the workers still not up.
func (s *Supervisor) waitReady(slots []*slot, d time.Duration) []string {
	t := s.clk.NewTimer(d)
	defer t.Stop()
	for {
		s.mu.Lock()
		var late []string
		for _, sl := range slots {
			if !sl.up {
				late = append(late, sl.Worker)
			}
		}
		ch := s.changed
		stopping := s.stopping
		s.mu.Unlock()
		if len(late) == 0 || stopping {
			return late
		}
		select {
		case <-ch:
		case <-t.C():
			return late
		case <-s.stop:
			return late
		}
	}
}

// spawn starts the process of sl (unless stopping); a start that fails counts as an exit.
func (s *Supervisor) spawn(sl *slot) {
	s.mu.Lock()
	if s.stopping {
		s.mu.Unlock()
		return
	}
	sl.life++
	life := sl.life
	s.mu.Unlock()
	child, err := s.start(sl.Spec, func(m wire.Msg) { s.received(sl, life, m) })
	s.mu.Lock()
	if err != nil {
		s.mu.Unlock()
		s.log.Error("starting a child failed", "child", sl.Worker, "error", err.Error())
		s.exited(sl, life, nil)
		return
	}
	sl.child = child
	sl.pid = child.Pid()
	sl.startedAt = s.clk.Now()
	s.notifyLocked()
	stopping := s.stopping
	s.mu.Unlock()
	s.log.Info("started", "child", sl.Worker, "pid", child.Pid())
	if stopping {
		child.Send(control.Shutdown, nil)
	}
	go func() {
		<-child.Exited()
		s.exited(sl, life, child)
	}()
}

// received is a control message of life `life` of sl.
func (s *Supervisor) received(sl *slot, life int, m wire.Msg) {
	switch m.Type {
	case control.Ready:
		s.mu.Lock()
		if sl.life != life {
			s.mu.Unlock()
			return
		}
		sl.up = true
		if len(m.Body) >= 4 {
			sl.pid = int(binary.BigEndian.Uint32(m.Body))
		}
		s.notifyLocked()
		var edges []Child
		if sl.Role == cluster.RoleProcessor && s.edgesStarted {
			for _, e := range s.byRole(cluster.RoleEdge) {
				if e.child != nil {
					edges = append(edges, e.child)
				}
			}
		}
		pid := sl.pid
		s.mu.Unlock()
		s.log.Info("child ready", "child", sl.Worker, "pid", pid)
		// A (re)started processor: every edge connects its channel to it at once.
		body := binary.BigEndian.AppendUint16(nil, uint16(sl.Index))
		for _, e := range edges {
			e.Send(control.ProcessorUp, body)
		}
	default:
		s.log.Warn("unexpected control message", "child", sl.Worker, "type", int(m.Type))
	}
}

// exited is the end of life `life` of sl (child nil: it did not start): respawn after the delay.
func (s *Supervisor) exited(sl *slot, life int, child Child) {
	s.mu.Lock()
	if sl.life != life {
		s.mu.Unlock()
		return
	}
	sl.child = nil
	sl.up = false
	sl.pid = 0
	s.notifyLocked()
	if s.stopping {
		s.mu.Unlock()
		return
	}
	if child != nil && s.clk.Now().Sub(sl.startedAt) >= StableAfter {
		sl.failures = 0
	}
	sl.failures++
	sl.restarts++
	delay := cluster.RestartDelay(sl.failures, s.settings.RestartBase, s.settings.RestartMax)
	restarts := sl.restarts
	s.mu.Unlock()
	metrics.WorkerRestarts.WithLabelValues(string(sl.Role)).Inc()
	s.log.Error("child exited, respawning", "child", sl.Worker, "delayMs", delay.Milliseconds(), "restarts", restarts)
	go func() {
		t := s.clk.NewTimer(delay)
		defer t.Stop()
		select {
		case <-t.C():
			s.spawn(sl)
		case <-s.stop:
		}
	}()
}

// Statuses is every slot, processors first.
func (s *Supervisor) Statuses() []Status {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]Status, len(s.slots))
	for i, sl := range s.slots {
		out[i] = Status{Spec: sl.Spec, Pid: sl.pid, Up: sl.up, Restarts: sl.restarts, StartedAt: sl.startedAt, Child: sl.child}
	}
	return out
}

// Up is the child of a slot when it is up.
func (s *Supervisor) Up(role cluster.Role, index int) Child {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, sl := range s.slots {
		if sl.Role == role && sl.Index == index && sl.up {
			return sl.child
		}
	}
	return nil
}

// UpEdges is the edges that are up, in index order.
func (s *Supervisor) UpEdges() []Child {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []Child
	for _, sl := range s.slots {
		if sl.Role == cluster.RoleEdge && sl.up && sl.child != nil {
			out = append(out, sl.child)
		}
	}
	return out
}

// Halt stops the respawns (the first step of the shutdown).
func (s *Supervisor) Halt() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.haltLocked()
}

func (s *Supervisor) haltLocked() {
	if !s.stopping {
		s.stopping = true
		close(s.stop)
	}
}

// Stop stops the respawns, sends shutdown to every child and waits until all exited, at most wait;
// the ones still running then are killed. It returns the workers that had to be killed.
func (s *Supervisor) Stop(wait time.Duration) []string {
	s.mu.Lock()
	s.haltLocked()
	type running struct {
		worker string
		child  Child
	}
	var alive []running
	for _, sl := range s.slots {
		if sl.child != nil {
			alive = append(alive, running{sl.Worker, sl.child})
		}
	}
	s.mu.Unlock()
	for _, r := range alive {
		r.child.Send(control.Shutdown, nil)
	}
	t := s.clk.NewTimer(wait)
	defer t.Stop()
	var killed []string
	for _, r := range alive {
		select {
		case <-r.child.Exited():
		case <-t.C():
			// The budget is spent: every child still running is killed.
			for _, k := range alive {
				select {
				case <-k.child.Exited():
				default:
					killed = append(killed, k.worker)
					k.child.Kill()
				}
			}
			return killed
		}
	}
	return nil
}
