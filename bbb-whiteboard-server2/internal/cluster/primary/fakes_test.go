package primary

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"io"
	"log/slog"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/wire"
)

var t0 = time.Date(2026, 10, 27, 12, 0, 0, 0, time.UTC)

func discard() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// fakeChild is a child process that does what the test says.
type fakeChild struct {
	spec Spec
	pid  int
	recv func(wire.Msg)

	mu     sync.Mutex
	sent   []wire.Msg
	killed bool
	pass   func(c syscall.Conn) error
	answer func(t wire.Type, body []byte) ([]byte, error)

	exited chan struct{}
	once   sync.Once
}

func (c *fakeChild) Pid() int { return c.pid }

func (c *fakeChild) Send(t wire.Type, body []byte) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	select {
	case <-c.exited:
		return false
	default:
	}
	c.sent = append(c.sent, wire.Msg{Type: t, Body: append([]byte(nil), body...)})
	return true
}

func (c *fakeChild) Request(ctx context.Context, t wire.Type, body []byte) ([]byte, error) {
	c.mu.Lock()
	answer := c.answer
	c.mu.Unlock()
	if answer == nil {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	return answer(t, body)
}

func (c *fakeChild) PassConn(conn syscall.Conn) error {
	c.mu.Lock()
	pass := c.pass
	c.mu.Unlock()
	if pass == nil {
		return errors.New("no conns socket")
	}
	return pass(conn)
}

func (c *fakeChild) Exited() <-chan struct{} { return c.exited }

func (c *fakeChild) Kill() {
	c.mu.Lock()
	c.killed = true
	c.mu.Unlock()
	c.exit()
}

func (c *fakeChild) exit() { c.once.Do(func() { close(c.exited) }) }

func (c *fakeChild) ready() {
	c.recv(wire.Msg{Type: 64, Body: binary.BigEndian.AppendUint32(nil, uint32(c.pid))})
}

func (c *fakeChild) sentTypes() []wire.Type {
	c.mu.Lock()
	defer c.mu.Unlock()
	var out []wire.Type
	for _, m := range c.sent {
		out = append(out, m.Type)
	}
	return out
}

// fakeStarter starts fakeChildren; each start is reported on started.
type fakeStarter struct {
	mu      sync.Mutex
	pid     int
	all     []*fakeChild
	started chan *fakeChild
	fail    map[string]int // starts of a worker that fail
}

func newFakeStarter() *fakeStarter {
	return &fakeStarter{pid: 100, started: make(chan *fakeChild, 64), fail: map[string]int{}}
}

func (f *fakeStarter) start(spec Spec, recv func(wire.Msg)) (Child, error) {
	f.mu.Lock()
	if f.fail[spec.Worker] > 0 {
		f.fail[spec.Worker]--
		f.mu.Unlock()
		return nil, errors.New("exec failed")
	}
	f.pid++
	c := &fakeChild{spec: spec, pid: f.pid, recv: recv, exited: make(chan struct{})}
	f.all = append(f.all, c)
	f.mu.Unlock()
	f.started <- c
	return c, nil
}

// next is the next started child (fails after 5 s).
func (f *fakeStarter) next(t *testing.T) *fakeChild {
	t.Helper()
	select {
	case c := <-f.started:
		return c
	case <-time.After(5 * time.Second):
		t.Fatal("no child started")
		return nil
	}
}

// none checks no child starts within a short wait.
func (f *fakeStarter) none(t *testing.T) {
	t.Helper()
	select {
	case c := <-f.started:
		t.Fatalf("%s started", c.spec.Worker)
	case <-time.After(50 * time.Millisecond):
	}
}

func eventually(t *testing.T, what string, f func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !f() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

func settings(edges, processors int) cluster.Settings {
	return cluster.Settings{
		Edges: edges, Processors: processors, MetricsTimeout: time.Second, ControlTimeout: 2 * time.Second,
		RestartBase: time.Second, RestartMax: 4 * time.Second, ListenMode: cluster.ListenCluster,
	}
}

// syncBuf is a log sink a test reads while the code writes.
type syncBuf struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuf) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuf) count(s string) int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return strings.Count(b.buf.String(), s)
}

func logTo(w io.Writer) *slog.Logger { return slog.New(slog.NewTextHandler(w, nil)) }
