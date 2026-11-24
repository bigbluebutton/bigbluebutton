package gateway_test

import (
	"io"
	"net/http"
	"testing"

	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

// TestUpgradeRefused: without an identity, or on another path, the upgrade is answered
// 401 Unauthorized with Connection: close before any websocket handshake (server.ts upgrade).
func TestUpgradeRefused(t *testing.T) {
	e := newEnv(t, nil, nil)
	without := func(name string) http.Header {
		h := identityHeaders("writer")
		h.Del(name)
		return h
	}
	offline := identityHeaders("writer")
	offline.Set("User-Currently-Online", "false")
	cases := []struct {
		name string
		path string
		h    http.Header
	}{
		{"no Meeting-Id", "/ws", without("Meeting-Id")},
		{"no User-Id", "/ws", without("User-Id")},
		{"not online", "/ws", offline},
		{"online header missing", "/ws", without("User-Currently-Online")},
		{"hint differs", "/ws?meetingId=other", identityHeaders("writer")},
		{"other path", "/other", identityHeaders("writer")},
		{"trailing slash", "/ws/", identityHeaders("writer")},
		// url.pathname keeps the escapes: "/%77s" is not "/ws".
		{"escaped path", "/%77s", identityHeaders("writer")},
		{"no headers", "/ws", http.Header{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			resp, closed := e.rawUpgrade(c.path, c.h, true)
			if resp.StatusCode != http.StatusUnauthorized {
				t.Fatalf("status %d, want 401", resp.StatusCode)
			}
			// resp.Close is the Connection: close header (ReadResponse consumes it).
			if !resp.Close || !closed {
				t.Fatalf("Connection: close %v, closed %v, want both", resp.Close, closed)
			}
			if resp.Header.Get("Upgrade") != "" || resp.Header.Get("Sec-WebSocket-Accept") != "" {
				t.Fatalf("a refused request was upgraded: %v", resp.Header)
			}
		})
	}
	if n := e.srv.Connections(); n != 0 {
		t.Fatalf("Connections %d after refusals", n)
	}
	if len(e.snaps.Calls()) != 0 {
		t.Fatalf("a refused socket loaded its meeting")
	}
}

// TestUpgradeAccepted: a valid identity is upgraded (101, the accept key of RFC 6455).
func TestUpgradeAccepted(t *testing.T) {
	e := newEnv(t, nil, nil)
	resp, _ := e.rawUpgrade("/ws?meetingId="+mID+"&sessionToken=tok", identityHeaders("writer"), true)
	if resp.StatusCode != http.StatusSwitchingProtocols {
		t.Fatalf("status %d, want 101", resp.StatusCode)
	}
	if got := resp.Header.Get("Sec-WebSocket-Accept"); got != "s3pPLMBiTxaQ9kYGzzhZRbK+xOo=" {
		t.Fatalf("Sec-WebSocket-Accept %q", got)
	}
	if ext := resp.Header.Get("Sec-WebSocket-Extensions"); ext != "" {
		t.Fatalf("an extension was negotiated: %q", ext)
	}
}

// TestBadHandshake: a valid identity with a broken handshake is 400 (as ws answers it).
func TestBadHandshake(t *testing.T) {
	e := newEnv(t, nil, nil)
	resp, _ := e.rawUpgrade("/ws", identityHeaders("writer"), false)
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("status %d, want 400", resp.StatusCode)
	}
}

// TestNotAnUpgrade: plain HTTP requests go to the next handler, /ws included.
func TestNotAnUpgrade(t *testing.T) {
	e := newEnv(t, nil, nil)
	for _, path := range []string{"/health", "/ws", "/loopback/meetings/m/elements"} {
		resp, err := http.Get(e.ts.URL + path)
		if err != nil {
			t.Fatalf("GET %s: %v", path, err)
		}
		body, _ := io.ReadAll(resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusTeapot || string(body) != "next "+path {
			t.Fatalf("GET %s: %d %q, want the next handler", path, resp.StatusCode, body)
		}
	}
}

// TestTooManyConnections: past maxConnectionsPerSessionToken open sockets of one token (the
// sessionToken, else the user id) the new socket is upgraded and closed with 4008; a closed socket
// frees its place.
func TestTooManyConnections(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) { o.MaxConnectionsPerSessionToken = 2 }, nil)
	a := e.dial("writer", "?sessionToken=tok")
	b := e.dial("writer2", "?sessionToken=tok")
	a.hello()
	b.hello()
	c := e.dial("viewer", "?sessionToken=tok")
	c.expectClose(4008, "too many connections")

	// No sessionToken: the user id is the token.
	u1 := e.dial("mod", "")
	u2 := e.dial("mod", "")
	u1.hello()
	u2.hello()
	e.dial("mod", "").expectClose(4008, "too many connections")
	// Another token is not counted with the first.
	e.dial("presenter", "?sessionToken=other").hello()

	meetingtest.Eventually(t, "five open sockets", func() bool { return e.srv.Connections() == 5 })
	_ = a.conn.Close()
	meetingtest.Eventually(t, "the closed socket", func() bool { return e.srv.Connections() == 4 })
	e.dial("viewer", "?sessionToken=tok").hello()
}
