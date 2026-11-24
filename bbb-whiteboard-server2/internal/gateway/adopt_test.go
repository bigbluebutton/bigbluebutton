package gateway_test

// The upgrade split of B6 (B6-SPEC section 1 item 2): a processor adopts a socket an edge upgraded,
// as a net.Conn whose bytes cross a channel. Here the conn is one end of a net.Pipe.

import (
	"bytes"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
)

func identityOf(user, token string) meeting.Identity {
	return meeting.Identity{
		MeetingID: mID, UserID: user, UserName: "User " + user,
		IsModerator: user == "mod", IsPresenter: user == "presenter", SessionToken: token,
	}
}

// pipeClient adopts the server end of a pipe and reads the client end; pre is what was read of the
// socket before (nil: nothing).
func (e *env) pipeClient(user, token string, pre io.Reader) *wsClient {
	e.t.Helper()
	server, client := net.Pipe()
	var br io.Reader
	if pre != nil {
		br = io.MultiReader(pre, server)
	}
	e.t.Cleanup(func() { _ = client.Close(); _ = server.Close() })
	c := &wsClient{t: e.t, user: user, conn: client, r: client, pong: true, change: make(chan struct{})}
	go c.read()
	e.srv.Adopt(server, br, identityOf(user, token))
	return c
}

func TestAdoptStartsTheConnection(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.pipeClient("writer", "tok-w", nil)
	c.hello()
	if got := e.srv.Connections(); got != 1 {
		t.Fatalf("Connections %d, want 1", got)
	}
}

// br reads the socket: bytes read past the handshake come before the conn's own bytes.
func TestAdoptReadsTheBufferedBytesFirst(t *testing.T) {
	e := newEnv(t, nil, nil)
	var pre bytes.Buffer
	if err := ws.WriteFrame(&pre, ws.MaskFrame(ws.NewTextFrame([]byte(`{"t":"hello","protocol":1,"clientId":"client-writer"}`)))); err != nil {
		t.Fatal(err)
	}
	c := e.pipeClient("writer", "tok-w", &pre)
	if f := c.next(); f["t"] != "welcome" {
		t.Fatalf("expected welcome, got %v", f)
	}
}

// The per token limit is Adopt's: past maxConnectionsPerSessionToken the new socket gets 4008.
func TestAdoptTooManyPerToken(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) { o.MaxConnectionsPerSessionToken = 1 }, nil)
	first := e.pipeClient("writer", "tok", nil)
	first.hello()
	second := e.pipeClient("writer", "tok", nil)
	second.expectClose(4008, "too many connections")
	if got := e.srv.Connections(); got != 1 {
		t.Fatalf("Connections %d, want 1", got)
	}
	// Another token is not limited by this one.
	e.pipeClient("mod", "other", nil).hello()
}

func TestAdmit(t *testing.T) {
	t.Run("life off", func(t *testing.T) {
		e := newEnv(t, nil, nil)
		for range 5 {
			if !e.srv.Admit() {
				t.Fatal("Admit false with the connection life off")
			}
		}
	})
	t.Run("rate", func(t *testing.T) {
		life := lifeOn()
		life.AdmissionPerSecond = 2
		e := newEnv(t, func(o *gateway.Options) { o.Protocol.Lifecycle = life }, nil)
		got := []bool{e.srv.Admit(), e.srv.Admit(), e.srv.Admit()}
		if !got[0] || !got[1] || got[2] {
			t.Fatalf("Admit %v, want true true false", got)
		}
	})
}

// Refuse closes an upgraded socket with its code (here without the connection life: no bye).
func TestRefuse(t *testing.T) {
	e := newEnv(t, nil, nil)
	server, client := net.Pipe()
	t.Cleanup(func() { _ = client.Close() })
	c := &wsClient{t: t, user: "writer", conn: client, r: client, pong: true, change: make(chan struct{})}
	go c.read()
	e.srv.Refuse(server, nil, meeting.CloseUnavailable, "unavailable")
	c.expectClose(4006, "unavailable")
}

// Upgrade answers 401 without an identity and hands back the hijacked conn with one.
func TestUpgradeSplit(t *testing.T) {
	e := newEnv(t, nil, nil)
	got := make(chan meeting.Identity, 1)
	ts := httptest.NewServer(gatewayUpgradeOnly(e.srv, got))
	t.Cleanup(ts.Close)
	e.ts = ts
	if resp, _ := e.rawUpgrade(gateway.Path, identityHeaders("writer"), true); resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("not upgraded: %v", resp.Status)
	}
	id := <-got
	if id.MeetingID != mID || id.UserID != "writer" || id.UserName != "User writer" {
		t.Fatalf("identity %+v", id)
	}
	if resp, closed := e.rawUpgrade(gateway.Path, nil, true); resp.StatusCode != http.StatusUnauthorized || !closed {
		t.Fatalf("without identity: %v, closed %v", resp.Status, closed)
	}
}

// gatewayUpgradeOnly upgrades and reports the identity, then closes the socket.
func gatewayUpgradeOnly(s *gateway.Server, got chan<- meeting.Identity) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !gateway.IsUpgrade(r) {
			http.NotFound(w, r)
			return
		}
		nc, _, id, ok := s.Upgrade(w, r)
		if !ok {
			return
		}
		got <- id
		_ = nc.Close()
	})
}
