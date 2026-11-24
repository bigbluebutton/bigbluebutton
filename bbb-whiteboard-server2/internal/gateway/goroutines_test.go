package gateway_test

import (
	"runtime"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

// settle waits until the goroutine count stops changing; returns it.
func settle() int {
	n := runtime.NumGoroutine()
	for i := 0; i < 50; i++ {
		time.Sleep(10 * time.Millisecond)
		m := runtime.NumGoroutine()
		if m == n {
			return m
		}
		n = m
	}
	return n
}

// TestGoroutinesPerConnection: an open socket runs its reader and its writer and nothing else
// (spec B 4.1 item 2); once the sockets end, by a close frame or by a cut connection, every
// goroutine they started is gone.
func TestGoroutinesPerConnection(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) { o.MaxConnectionsPerSessionToken = 1000 }, nil)
	warm := e.dial("writer", "")
	warm.hello()
	base := settle()

	const n = 20
	clients := make([]*wsClient, n)
	for i := range clients {
		clients[i] = e.dial("writer", "")
		clients[i].hello()
	}
	// Each test client runs one reading goroutine of its own.
	if got, limit := settle()-base, 3*n; got > limit {
		t.Fatalf("%d sockets added %d goroutines, want at most %d (reader and writer, plus the test client's reader)", n, got, limit)
	}
	for i, c := range clients {
		if i%2 == 0 {
			_ = c.write(ws.NewCloseFrame(ws.NewCloseFrameBody(1000, "")))
		} else {
			_ = c.conn.Close()
		}
	}
	meetingtest.Eventually(t, "sockets gone", func() bool { return e.srv.Connections() == 1 })
	if got := settle(); got > base {
		t.Fatalf("%d goroutines after the sockets ended, %d before", got, base)
	}
}
