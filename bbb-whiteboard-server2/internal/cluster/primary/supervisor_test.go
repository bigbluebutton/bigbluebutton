package primary

import (
	"encoding/binary"
	"slices"
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/metrics"
)

// startCluster runs Start with every child ready as it starts; it returns the processors and edges.
func startCluster(t *testing.T, sup *Supervisor, fs *fakeStarter, edges, processors int) ([]*fakeChild, []*fakeChild) {
	t.Helper()
	done := make(chan struct{})
	go func() {
		sup.Start()
		close(done)
	}()
	var procs, eds []*fakeChild
	for range processors {
		c := fs.next(t)
		if c.spec.Role != cluster.RoleProcessor {
			t.Fatalf("%s started before the processors", c.spec.Worker)
		}
		procs = append(procs, c)
	}
	fs.none(t)
	for _, c := range procs {
		c.ready()
	}
	for range edges {
		c := fs.next(t)
		if c.spec.Role != cluster.RoleEdge {
			t.Fatalf("%s started as an edge", c.spec.Worker)
		}
		eds = append(eds, c)
		c.ready()
	}
	<-done
	return procs, eds
}

func TestStartProcessorsThenEdges(t *testing.T) {
	fs := newFakeStarter()
	sup := NewSupervisor(settings(2, 2), fs.start, clock.NewFake(t0), discard())
	procs, edges := startCluster(t, sup, fs, 2, 2)
	if procs[0].spec.Worker != "p0" || procs[1].spec.Worker != "p1" || edges[0].spec.Worker != "e0" || edges[1].spec.Worker != "e1" {
		t.Fatalf("workers %s %s %s %s", procs[0].spec.Worker, procs[1].spec.Worker, edges[0].spec.Worker, edges[1].spec.Worker)
	}
	st := sup.Statuses()
	if len(st) != 4 {
		t.Fatalf("%d statuses", len(st))
	}
	for _, s := range st {
		if !s.Up || s.Pid == 0 || s.Restarts != 0 {
			t.Fatalf("status %+v", s)
		}
	}
	if sup.Up(cluster.RoleProcessor, 1) != procs[1] {
		t.Fatal("Up(processor, 1) is not p1")
	}
	if got := sup.UpEdges(); len(got) != 2 || got[0] != edges[0] || got[1] != edges[1] {
		t.Fatalf("UpEdges %v", got)
	}
}

// Processors that do not get ready within ReadyWait do not hold the edges back.
func TestStartEdgesAfterTheReadyWait(t *testing.T) {
	fs := newFakeStarter()
	clk := clock.NewFake(t0)
	sup := NewSupervisor(settings(1, 1), fs.start, clk, discard())
	done := make(chan struct{})
	go func() {
		sup.Start()
		close(done)
	}()
	fs.next(t)
	eventually(t, "the ready timer", func() bool { return clk.Waiters() == 1 })
	clk.Advance(ReadyWait - time.Millisecond)
	fs.none(t)
	clk.Advance(time.Millisecond)
	e := fs.next(t)
	if e.spec.Worker != "e0" {
		t.Fatalf("started %s", e.spec.Worker)
	}
	e.ready()
	<-done
}

func TestRespawnBackoff(t *testing.T) {
	fs := newFakeStarter()
	clk := clock.NewFake(t0)
	sup := NewSupervisor(settings(1, 1), fs.start, clk, discard())
	_, edges := startCluster(t, sup, fs, 1, 1)
	restarts := func() float64 {
		var m dto.Metric
		if err := metrics.WorkerRestarts.WithLabelValues("edge").Write(&m); err != nil {
			t.Fatal(err)
		}
		return m.GetCounter().GetValue()
	}
	before := restarts()

	cur := edges[0]
	// Exits in a row: 1 s, 2 s, 4 s, then the maximum 4 s.
	for i, want := range []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 4 * time.Second} {
		cur.exit()
		eventually(t, "the respawn timer", func() bool { return clk.Waiters() == 1 })
		if st := sup.Statuses()[1]; st.Up || st.Pid != 0 || st.Restarts != i+1 {
			t.Fatalf("after exit %d: %+v", i+1, st)
		}
		clk.Advance(want - time.Millisecond)
		fs.none(t)
		clk.Advance(time.Millisecond)
		cur = fs.next(t)
		if cur.spec.Worker != "e0" {
			t.Fatalf("respawned %s", cur.spec.Worker)
		}
	}
	if got := restarts() - before; got != 4 {
		t.Fatalf("wb_worker_restarts_total{role=edge} +%v, want +4", got)
	}

	// Up for StableAfter: the next respawn starts at the base delay again.
	cur.ready()
	clk.Advance(StableAfter)
	cur.exit()
	eventually(t, "the respawn timer", func() bool { return clk.Waiters() == 1 })
	clk.Advance(time.Second)
	cur = fs.next(t)
	if sup.Statuses()[1].Restarts != 5 {
		t.Fatalf("restarts %d", sup.Statuses()[1].Restarts)
	}
	cur.ready()
	if !sup.Statuses()[1].Up {
		t.Fatal("the respawned edge is not up after its ready")
	}
}

// A start that fails is an exit: the slot is retried after the delay.
func TestRespawnAfterAFailedStart(t *testing.T) {
	fs := newFakeStarter()
	clk := clock.NewFake(t0)
	sup := NewSupervisor(settings(1, 1), fs.start, clk, discard())
	procs, _ := startCluster(t, sup, fs, 1, 1)
	fs.mu.Lock()
	fs.fail["p0"] = 1
	fs.mu.Unlock()
	procs[0].exit()
	eventually(t, "the respawn timer", func() bool { return clk.Waiters() == 1 })
	clk.Advance(time.Second) // this start fails
	eventually(t, "the second respawn timer", func() bool { return clk.Waiters() == 1 && sup.Statuses()[0].Restarts == 2 })
	clk.Advance(2 * time.Second)
	if c := fs.next(t); c.spec.Worker != "p0" {
		t.Fatalf("started %s", c.spec.Worker)
	}
}

// A processor that is ready again (respawned) makes every edge connect to it at once.
func TestProcessorUpToTheEdges(t *testing.T) {
	fs := newFakeStarter()
	clk := clock.NewFake(t0)
	sup := NewSupervisor(settings(2, 2), fs.start, clk, discard())
	procs, edges := startCluster(t, sup, fs, 2, 2)
	procs[1].exit()
	eventually(t, "the respawn timer", func() bool { return clk.Waiters() == 1 })
	if sup.Up(cluster.RoleProcessor, 1) != nil {
		t.Fatal("an exited processor is up")
	}
	clk.Advance(time.Second)
	p1 := fs.next(t)
	p1.ready()
	for _, e := range edges {
		e.mu.Lock()
		var got []uint16
		for _, m := range e.sent {
			if m.Type == control.ProcessorUp {
				got = append(got, binary.BigEndian.Uint16(m.Body))
			}
		}
		e.mu.Unlock()
		if !slices.Equal(got, []uint16{1}) {
			t.Fatalf("%s processorUp %v, want [1]", e.spec.Worker, got)
		}
	}
	// A stale message of an old life changes nothing.
	procs[1].ready()
	if sup.Up(cluster.RoleProcessor, 1) != p1 {
		t.Fatal("an old life's ready replaced the current child")
	}
}

func TestStop(t *testing.T) {
	fs := newFakeStarter()
	clk := clock.NewFake(t0)
	sup := NewSupervisor(settings(1, 2), fs.start, clk, discard())
	procs, edges := startCluster(t, sup, fs, 1, 2)
	result := make(chan []string, 1)
	go func() { result <- sup.Stop(19 * time.Second) }()
	all := append(procs, edges...)
	for _, c := range all {
		eventually(t, "shutdown sent to "+c.spec.Worker, func() bool { return slices.Contains(c.sentTypes(), control.Shutdown) })
	}
	// p0 and e0 exit; p1 hangs and is killed at the end of the budget.
	procs[0].exit()
	edges[0].exit()
	eventually(t, "the stop timer", func() bool { return clk.Waiters() >= 1 })
	clk.Advance(19 * time.Second)
	killed := <-result
	if !slices.Equal(killed, []string{"p1"}) {
		t.Fatalf("killed %v, want [p1]", killed)
	}
	// No respawn after Stop.
	clk.Advance(time.Minute)
	fs.none(t)
}
