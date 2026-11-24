package edge

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/primary"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
)

func discard() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// fakeOpener records the sockets it takes and holds them open.
type fakeOpener struct {
	mu    sync.Mutex
	ok    bool
	ids   []wire.Identity
	conns []net.Conn
}

func (o *fakeOpener) Open(nc net.Conn, br io.Reader, id wire.Identity) bool {
	o.mu.Lock()
	defer o.mu.Unlock()
	if !o.ok {
		return false
	}
	o.ids = append(o.ids, id)
	o.conns = append(o.conns, nc)
	return true
}

func (o *fakeOpener) opened() []wire.Identity {
	o.mu.Lock()
	defer o.mu.Unlock()
	return append([]wire.Identity(nil), o.ids...)
}

func headers(meetingID, user string) http.Header {
	h := http.Header{}
	h.Set("Meeting-Id", meetingID)
	h.Set("User-Id", user)
	h.Set("User-Name", "User+"+user)
	h.Set("User-Is-Moderator", "true")
	h.Set("User-Currently-Online", "true")
	return h
}

// dial opens a websocket; it returns the conn and its reader.
func dial(t *testing.T, url string, h http.Header) (net.Conn, io.Reader, error) {
	t.Helper()
	d := ws.Dialer{Header: ws.HandshakeHeaderHTTP(h), Timeout: 5 * time.Second}
	conn, br, _, err := d.Dial(context.Background(), url)
	if err != nil {
		return nil, nil, err
	}
	t.Cleanup(func() { _ = conn.Close() })
	var r io.Reader = conn
	if br != nil {
		r = io.MultiReader(br, conn)
	}
	return conn, r, nil
}

// closeOf reads frames up to the close; it returns the texts before it and the close code and reason.
func closeOf(t *testing.T, conn net.Conn, r io.Reader) ([]string, int, string) {
	t.Helper()
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	var texts []string
	for {
		f, err := ws.ReadFrame(r)
		if err != nil {
			t.Fatalf("no close frame: %v", err)
		}
		switch f.Header.OpCode {
		case ws.OpText:
			texts = append(texts, string(f.Payload))
		case ws.OpClose:
			code, reason := ws.ParseCloseFrameData(f.Payload)
			return texts, int(code), reason
		}
	}
}

func lifeOn(admission int) meeting.ProtocolOptions {
	return meeting.ProtocolOptions{Lifecycle: lifecycle.Settings{
		Enabled: true, OutputBudgetBytes: 1 << 29, AdmissionPerSecond: admission, AdmissionRetryAfterMs: 2000, DrainWindowMs: 10000,
		Limits: lifecycle.Limits{IdleTimeout: time.Minute, CongestedBytes: 262144, RecoveredBytes: 65536, DeadBytes: 8388608, CongestedDead: 30 * time.Second},
	}}
}

// edgeServer is an edge's handler over a gateway with the given protocol, M = 2 processors.
func edgeServer(t *testing.T, proto meeting.ProtocolOptions, openers []*fakeOpener, relay http.Handler) string {
	t.Helper()
	gw := gateway.NewServer(gateway.Options{MaxMessageBytes: 1 << 20, MaxConnectionsPerSessionToken: 3, WriteTimeout: 5 * time.Second, Protocol: proto}, nil, nil, discard())
	if relay == nil {
		relay = http.NotFoundHandler()
	}
	h := NewHandler(gw, len(openers), func(j int) Opener {
		if openers[j] == nil {
			return nil
		}
		return openers[j]
	}, relay, discard())
	ts := httptest.NewServer(h)
	t.Cleanup(ts.Close)
	return "ws" + strings.TrimPrefix(ts.URL, "http") + gateway.Path
}

// meetingOn is a meeting id whose processor (of 2) is j.
func meetingOn(j int) string {
	for i := 0; ; i++ {
		id := fmt.Sprintf("meeting-%d", i)
		if cluster.ProcessorOf(id, 2) == j {
			return id
		}
	}
}

func TestUpgradeToTheMeetingsProcessor(t *testing.T) {
	o0, o1 := &fakeOpener{ok: true}, &fakeOpener{ok: true}
	url := edgeServer(t, meeting.ProtocolOptions{}, []*fakeOpener{o0, o1}, nil)
	m1 := meetingOn(1)
	if _, _, err := dial(t, url+"?sessionToken=tok", headers(m1, "u1")); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "the open", func() bool { return len(o1.opened()) == 1 })
	id := o1.opened()[0]
	if id.MeetingID != m1 || id.UserID != "u1" || id.UserName != "User u1" || !id.IsModerator || id.SessionToken != "tok" || !strings.HasPrefix(id.Remote, "127.0.0.1:") {
		t.Fatalf("identity %+v", id)
	}
	if len(o0.opened()) != 0 {
		t.Fatal("p0 got a socket of p1's meeting")
	}
}

func TestUpgradeWithoutIdentity(t *testing.T) {
	url := edgeServer(t, meeting.ProtocolOptions{}, []*fakeOpener{{ok: true}, {ok: true}}, nil)
	h := headers("m", "u")
	h.Del("User-Currently-Online")
	_, _, err := dial(t, url, h)
	if err == nil || !strings.Contains(err.Error(), "401") {
		t.Fatalf("dial without identity: %v, want a 401", err)
	}
}

func TestUpgradeBusy(t *testing.T) {
	o := &fakeOpener{ok: true}
	url := edgeServer(t, lifeOn(1), []*fakeOpener{o, o}, nil)
	if _, _, err := dial(t, url, headers("m-1", "u1")); err != nil {
		t.Fatal(err)
	}
	conn, r, err := dial(t, url, headers("m-1", "u2"))
	if err != nil {
		t.Fatal(err)
	}
	texts, code, reason := closeOf(t, conn, r)
	if code != meeting.CloseBusy || reason != "busy" || len(texts) != 1 || !strings.Contains(texts[0], `"t":"bye"`) {
		t.Fatalf("busy: texts %v, close %d %q", texts, code, reason)
	}
	if n := len(o.opened()); n != 1 {
		t.Fatalf("%d sockets opened, want 1", n)
	}
}

func TestUpgradeWithoutChannel(t *testing.T) {
	for _, c := range []struct {
		name    string
		openers []*fakeOpener
		proto   meeting.ProtocolOptions
		bye     bool
	}{
		{"no pump", []*fakeOpener{nil, nil}, meeting.ProtocolOptions{}, false},
		{"pump down", []*fakeOpener{{ok: false}, {ok: false}}, meeting.ProtocolOptions{}, false},
		{"no pump, life on", []*fakeOpener{nil, nil}, lifeOn(100), true},
	} {
		t.Run(c.name, func(t *testing.T) {
			url := edgeServer(t, c.proto, c.openers, nil)
			conn, r, err := dial(t, url, headers("m-1", "u1"))
			if err != nil {
				t.Fatal(err)
			}
			texts, code, reason := closeOf(t, conn, r)
			if code != meeting.CloseUnavailable || reason != "unavailable" {
				t.Fatalf("close %d %q, want 4006 unavailable", code, reason)
			}
			if got := len(texts) == 1 && strings.Contains(texts[0], `"code":4006`); got != c.bye {
				t.Fatalf("texts %v, bye wanted %v", texts, c.bye)
			}
		})
	}
}

// The relay keeps the primary's loopback-only routes loopback-only: the primary sees the client's
// address as the edge saw it, never what the client claims.
func TestRelayRemoteAddr(t *testing.T) {
	// A short folder: a unix socket path has at most 107 bytes.
	dir, err := os.MkdirTemp("", "wb-edge")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.RemoveAll(dir) })
	sock := filepath.Join(dir, "primary.sock")
	ln, err := net.Listen("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	seen := make(chan string, 8)
	ph := primary.NewHandler(primary.HTTPDeps{
		Loopback: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			seen <- r.RemoteAddr
			_, _ = w.Write([]byte("loopback " + r.URL.Path))
		}),
		Log: discard(),
	})
	srv := &http.Server{Handler: ph}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() { _ = srv.Close() })

	relay := NewRelay(sock, discard())
	edgeH := NewHandler(nil, 2, func(int) Opener { return nil }, relay, discard())
	get := func(path, remote, claimed string) (int, string) {
		req := httptest.NewRequest(http.MethodGet, path, nil)
		req.RemoteAddr = remote
		if claimed != "" {
			req.Header.Set(primary.RemoteAddrHeader, claimed)
		}
		rec := httptest.NewRecorder()
		edgeH.ServeHTTP(rec, req)
		return rec.Code, rec.Body.String()
	}

	if code, _ := get("/debug/pprof/", "192.0.2.7:4000", "127.0.0.1:1"); code != http.StatusForbidden {
		t.Fatalf("pprof from a remote client claiming loopback: %d, want 403", code)
	}
	if code, _ := get("/debug/pprof/", "192.0.2.7:4000", ""); code != http.StatusForbidden {
		t.Fatalf("pprof from a remote client: %d, want 403", code)
	}
	if code, body := get("/debug/pprof/", "127.0.0.1:4000", ""); code != http.StatusOK || !strings.Contains(body, "goroutine") {
		t.Fatalf("pprof from loopback: %d", code)
	}
	if code, body := get("/loopback/meetings/m/elements", "192.0.2.7:4000", "127.0.0.1:1"); code != 200 || body != "loopback /loopback/meetings/m/elements" {
		t.Fatalf("loopback route: %d %q", code, body)
	}
	if got := <-seen; got != "192.0.2.7:4000" {
		t.Fatalf("the primary saw the client as %q", got)
	}

	// The primary down: 502.
	_ = srv.Close()
	if code, _ := get("/health", "127.0.0.1:4000", ""); code != http.StatusBadGateway {
		t.Fatalf("primary down: %d, want 502", code)
	}
}

func waitFor(t *testing.T, what string, f func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !f() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}
