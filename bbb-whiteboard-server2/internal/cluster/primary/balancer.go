package primary

import (
	"errors"
	"log/slog"
	"net"
	"sync"
	"syscall"
)

// Balancer hands the accepted TCP connections to the edges that are up, round-robin
// (listenMode cluster).
type Balancer struct {
	edges func() []Child
	log   *slog.Logger

	mu   sync.Mutex
	next uint64
}

// NewBalancer passes over the edges that edges returns (Supervisor.UpEdges).
func NewBalancer(edges func() []Child, log *slog.Logger) *Balancer {
	if log == nil {
		log = slog.Default()
	}
	return &Balancer{edges: edges, log: log}
}

// Pass hands c to the next up edge; an edge whose socket fails is skipped for the next one. False
// when no edge took it. The caller closes its own c either way.
func (b *Balancer) Pass(c syscall.Conn) bool {
	edges := b.edges()
	if len(edges) == 0 {
		return false
	}
	b.mu.Lock()
	start := b.next
	b.next++
	b.mu.Unlock()
	for i := range uint64(len(edges)) {
		e := edges[(start+i)%uint64(len(edges))]
		if err := e.PassConn(c); err != nil {
			b.log.Warn("passing a connection to an edge failed", "pid", e.Pid(), "error", err.Error())
			continue
		}
		return true
	}
	return false
}

// Serve accepts on ln until it is closed and passes every connection; one that no edge takes is
// closed.
func (b *Balancer) Serve(ln net.Listener) error {
	for {
		c, err := ln.Accept()
		if err != nil {
			if errors.Is(err, net.ErrClosed) {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		sc, ok := c.(syscall.Conn)
		if !ok || !b.Pass(sc) {
			b.log.Warn("no edge up, connection closed", "remote", c.RemoteAddr().String())
		}
		_ = c.Close()
	}
}
