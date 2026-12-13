package websrv

// Tests for what a connection can do before connection_init is authorized. The real
// ConnectionHandler is served by an httptest server on loopback and the test is the only client.

import (
	"context"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"

	"github.com/coder/websocket"
)

type preauthHarness struct {
	srv      *httptest.Server
	returned atomic.Int64 // ConnectionHandler invocations that returned
}

func newPreauthHarness(t *testing.T) *preauthHarness {
	t.Helper()
	h := &preauthHarness{}
	h.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer h.returned.Add(1)
		ConnectionHandler(w, r)
	}))
	t.Cleanup(h.srv.Close)

	return h
}

func connectionIds() map[string]bool {
	BrowserConnectionsMutex.RLock()
	defer BrowserConnectionsMutex.RUnlock()
	ids := map[string]bool{}
	for id := range BrowserConnections {
		ids[id] = true
	}

	return ids
}

// dial opens a websocket to the handler and returns it with the browser connection it created.
func (h *preauthHarness) dial(t *testing.T) (*websocket.Conn, *common.BrowserConnection) {
	t.Helper()
	before := connectionIds()
	c, _, err := websocket.Dial(context.Background(), "ws"+strings.TrimPrefix(h.srv.URL, "http"),
		&websocket.DialOptions{Subprotocols: []string{"graphql-transport-ws"}})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	deadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(deadline) {
		BrowserConnectionsMutex.RLock()
		for id, bc := range BrowserConnections {
			if !before[id] {
				BrowserConnectionsMutex.RUnlock()
				return c, bc
			}
		}
		BrowserConnectionsMutex.RUnlock()
		time.Sleep(10 * time.Millisecond)
	}
	t.Fatal("the handler did not register the connection")

	return nil, nil
}

func waitFor(d time.Duration, cond func() bool) bool {
	deadline := time.Now().Add(d)
	for time.Now().Before(deadline) {
		if cond() {
			return true
		}
		time.Sleep(20 * time.Millisecond)
	}

	return cond()
}

func write(t *testing.T, c *websocket.Conn, msg string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if err := c.Write(ctx, websocket.MessageText, []byte(msg)); err != nil {
		t.Fatalf("write: %v", err)
	}
}

// Before connection_init, subscriptions to the streams the middleware serves itself are not
// registered on the connection.
func TestPreInitStreamSubscriptionsAreNotRegistered(t *testing.T) {
	h := newPreauthHarness(t)
	c, bc := h.dial(t)
	defer c.CloseNow()

	const n = 2000
	operation := config.StreamingSubscriptionsManagedByMiddleware[0]
	for i := 0; i < n; i++ {
		write(t, c, fmt.Sprintf(`{"type":"subscribe","id":"s%d","payload":{"operationName":%q,"query":"subscription %s"}}`, i, operation, operation))
	}
	// A message after the burst, so that the reader has handled every subscription before counting.
	write(t, c, `{"type":"ping"}`)

	registered := func() int {
		bc.ActiveStreamingsMutex.RLock()
		defer bc.ActiveStreamingsMutex.RUnlock()
		total := 0
		for _, ids := range bc.ActiveStreamings {
			total += len(ids)
		}

		return total
	}
	waitFor(time.Second, func() bool { return registered() >= n })
	if got := registered(); got != 0 {
		t.Fatalf("a connection without connection_init registered %d stream subscriptions", got)
	}
}

// A connection that never sends connection_init but sends a burst of mutations is released once
// the client goes away.
func TestPreInitMutationBurstDoesNotPinTheConnection(t *testing.T) {
	h := newPreauthHarness(t)
	c, _ := h.dial(t)

	for i := 0; i < 150; i++ { // the channel towards graphql-actions holds 100
		write(t, c, fmt.Sprintf(`{"type":"subscribe","id":"m%d","payload":{"query":"mutation m"}}`, i))
	}
	time.Sleep(300 * time.Millisecond)
	c.CloseNow()

	if !waitFor(5*time.Second, func() bool { return h.returned.Load() == 1 }) {
		t.Fatal("the handler was still running 5s after the client without connection_init left")
	}
}
