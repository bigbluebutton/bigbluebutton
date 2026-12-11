package websrv

import (
	"context"
	"fmt"
	"io"
	stdlog "log"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/coder/websocket"
)

// ---------------------------------------------------------------------------------------------
// Harness: the real ConnectionHandler behind an in-process httptest server. Every panic that
// escapes the handler is recorded before being re-raised to net/http, which recovers it
// (net/http/server.go:1956 in Go 1.27.3). Nothing here leaves the test process.
// ---------------------------------------------------------------------------------------------

type handlerHarness struct {
	server *httptest.Server
	mu     sync.Mutex
	panics []string
	done   chan struct{}
}

func newHandlerHarness(t *testing.T) *handlerHarness {
	t.Helper()
	h := &handlerHarness{done: make(chan struct{}, 16)}
	h.server = httptest.NewUnstartedServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		defer func() { h.done <- struct{}{} }()
		defer func() {
			if rec := recover(); rec != nil {
				h.mu.Lock()
				h.panics = append(h.panics, fmt.Sprint(rec))
				h.mu.Unlock()
				panic(rec) // let net/http do what it does in production
			}
		}()
		ConnectionHandler(w, r)
	}))
	h.server.Config.ErrorLog = stdlog.New(io.Discard, "", 0)
	h.server.Start()
	t.Cleanup(h.server.Close)

	return h
}

func (h *handlerHarness) recordedPanics() []string {
	h.mu.Lock()
	defer h.mu.Unlock()

	return append([]string(nil), h.panics...)
}

func (h *handlerHarness) waitHandlerReturn(t *testing.T) {
	t.Helper()
	select {
	case <-h.done:
	case <-time.After(10 * time.Second):
		t.Fatal("ConnectionHandler did not return")
	}
}

// dialAndSend opens a browser-side websocket, sends the frames and reads until the server closes.
func (h *handlerHarness) dialAndSend(t *testing.T, frames ...string) []string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	url := "ws" + strings.TrimPrefix(h.server.URL, "http")
	conn, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{Subprotocols: []string{"graphql-transport-ws"}})
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	defer conn.CloseNow()

	for _, frame := range frames {
		if err := conn.Write(ctx, websocket.MessageText, []byte(frame)); err != nil {
			break
		}
	}
	if len(frames) == 0 {
		conn.Close(websocket.StatusNormalClosure, "bye")
	}

	var received []string
	for {
		_, data, err := conn.Read(ctx)
		if err != nil {
			return received
		}
		received = append(received, string(data))
	}
}

// A connection_init without payload, without payload.headers, or with either of another JSON type
// is refused with param_missing, without a panic in the handler.
func TestConnectionInitWithoutPayloadOrHeaders(t *testing.T) {
	for name, frame := range map[string]string{
		"payload absent":      `{"type":"connection_init"}`,
		"payload null":        `{"type":"connection_init","payload":null}`,
		"payload not object":  `{"type":"connection_init","payload":"x"}`,
		"headers absent":      `{"type":"connection_init","payload":{}}`,
		"headers not object":  `{"type":"connection_init","payload":{"headers":[]}}`,
		"header not a string": `{"type":"connection_init","payload":{"headers":{"X-Session-Token":123}}}`,
	} {
		t.Run(name, func(t *testing.T) {
			h := newHandlerHarness(t)
			received := h.dialAndSend(t, frame)
			h.waitHandlerReturn(t)

			if panics := h.recordedPanics(); len(panics) > 0 {
				t.Fatalf("ConnectionHandler panicked: %s", panics[0])
			}
			if !strings.Contains(strings.Join(received, "\n"), "param_missing") {
				t.Fatalf("expected the connection to be refused with param_missing, received %q", received)
			}
		})
	}
}

// Passes before and after the fix: a panic in the handler stays in the goroutine net/http started
// for that request, and the same server keeps accepting connections.
func TestConnectionInitPanicIsContainedPerConnection(t *testing.T) {
	h := newHandlerHarness(t)

	h.dialAndSend(t, `{"type":"connection_init"}`)
	h.waitHandlerReturn(t)

	// Second connection on the same server, after the first handler returned.
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	url := "ws" + strings.TrimPrefix(h.server.URL, "http")
	conn, _, err := websocket.Dial(ctx, url, &websocket.DialOptions{Subprotocols: []string{"graphql-transport-ws"}})
	if err != nil {
		t.Fatalf("server stopped accepting after the first connection's handler returned: %v", err)
	}
	conn.Close(websocket.StatusNormalClosure, "bye")
	h.waitHandlerReturn(t)
	t.Logf("panics recorded and recovered by net/http: %d (process still serving)", len(h.recordedPanics()))
}

// A client that keeps the socket open and sends messages, but never connection_init, is closed
// once the time for connection_init runs out, with the code graphql-transport-ws clients retry.
func TestConnectionWithoutInitIsReleasedAfterTheInitTimeout(t *testing.T) {
	previous := connectionInitTimeout
	connectionInitTimeout = time.Second
	t.Cleanup(func() { connectionInitTimeout = previous })

	h := newPreauthHarness(t)
	c, _ := h.dial(t)
	defer c.CloseNow()

	closed := make(chan websocket.StatusCode, 1)
	go func() {
		for {
			if _, _, err := c.Read(context.Background()); err != nil {
				closed <- websocket.CloseStatus(err)
				return
			}
		}
	}()

	stop := time.After(4 * time.Second)
	for {
		select {
		case code := <-closed:
			if code != 4408 {
				t.Fatalf("closed with code %d, want 4408", code)
			}
			if !waitFor(2*time.Second, func() bool { return h.returned.Load() == 1 }) {
				t.Fatal("the handler was still running after the connection was closed")
			}
			return
		case <-stop:
			t.Fatal("the connection was still open 4s into a client that never sent connection_init")
		case <-time.After(200 * time.Millisecond):
			_ = c.Write(context.Background(), websocket.MessageText, []byte(`{"type":"ping"}`))
		}
	}
}
