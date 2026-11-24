package gateway_test

import (
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

// beat advances the gateway clock by one heartbeat and waits for the ping to reach the client.
func (e *env) beat(t *testing.T, c *wsClient, pings int) {
	t.Helper()
	e.gclk.Advance(e.gopts.HeartbeatInterval)
	meetingtest.Eventually(t, "a ping", func() bool { return c.pingCount() >= pings })
}

// TestHeartbeatTerminates: the V0 rule of connection.ts ping(): a ping per heartbeat, and a socket
// with two pings unanswered is terminated at the next one, without a close frame.
func TestHeartbeatTerminates(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.hello()
	c.mu.Lock()
	c.pong = false
	c.mu.Unlock()
	meetingtest.Eventually(t, "the heartbeat ticker", func() bool { return e.gclk.Waiters() > 0 })
	e.beat(t, c, 1)
	e.beat(t, c, 2)
	if c.isClosed() {
		t.Fatalf("terminated after two pings")
	}
	e.gclk.Advance(e.gopts.HeartbeatInterval)
	_, _, frame := c.waitClosed()
	if frame {
		t.Fatalf("terminated with a close frame, want none")
	}
	if n := c.pingCount(); n != 2 {
		t.Fatalf("pings %d before the termination, want 2", n)
	}
	meetingtest.Eventually(t, "the connection gone", func() bool { return e.srv.Connections() == 0 && e.reg.Peers() == 0 })
}

// TestHeartbeatAnswered: a socket that answers its pings stays open.
func TestHeartbeatAnswered(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.hello()
	meetingtest.Eventually(t, "the heartbeat ticker", func() bool { return e.gclk.Waiters() > 0 })
	for i := 1; i <= 5; i++ {
		e.beat(t, c, i)
		// Let the pong reach the server before the next heartbeat.
		time.Sleep(meetingtest.Quiet)
	}
	if c.isClosed() {
		t.Fatalf("a socket answering its pings was closed")
	}
	c.quiet("still served")
}
