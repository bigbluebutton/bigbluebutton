package gateway_test

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
)

const (
	mID   = "meeting-1"
	page1 = "slide-1/1"
)

var t0 = time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// gatewayOptions are the Node defaults (config/default.yml limits and server sections).
func gatewayOptions() gateway.Options {
	return gateway.Options{
		MaxMessageBytes:               8388608,
		MaxConnectionsPerSessionToken: 3,
		HeartbeatInterval:             15 * time.Second,
		MaxCommitsPerSecond:           20,
		MaxPreviewsPerSecond:          30,
		MaxElementBytes:               262144,
		MaxChangesPerCommit:           500,
		MaxQueuedBytes:                2 * 33554432,
		PreviewMaxBufferedBytes:       1048576,
		WriteTimeout:                  10 * time.Second,
	}
}

func meetingOptions() meeting.Options {
	return meeting.Options{
		Limits:                 model.Limits{MaxElementsPerPage: 300, MaxElementBytes: 262144},
		MaxChangesPerCommit:    500,
		PageChunkSize:          500,
		MaxBufferedBytes:       33554432,
		BatchElements:          true,
		PreviewBatch:           50 * time.Millisecond,
		PublishCommits:         true,
		SnapshotTimeout:        5 * time.Second,
		MemoryEnabled:          true,
		PageIdle:               10 * time.Minute,
		MaxResidentElements:    30000,
		TombstoneHorizon:       30 * time.Minute,
		TombstoneHorizonFactor: 2,
		SnapshotEntries:        256,
		MailboxSize:            4096,
		AkkaBacklog:            4096,
		EndedMemory:            10000,
	}
}

func baseSnapshot() akka.Snapshot {
	return akka.Snapshot{
		WhiteboardEngine: "excalidraw",
		Users: []akka.SnapshotUser{
			{UserID: "presenter", Role: model.Viewer, Presenter: true},
			{UserID: "writer", Role: model.Viewer, WhiteboardWriteAccess: true},
			{UserID: "writer2", Role: model.Viewer, WhiteboardWriteAccess: true},
			{UserID: "viewer", Role: model.Viewer, Locked: true},
			{UserID: "mod", Role: model.Moderator, WhiteboardWriteAccess: true},
		},
	}
}

// env is a gateway in front of a real registry over the meeting fakes, behind an httptest server.
type env struct {
	t     *testing.T
	gopts gateway.Options
	mopts meeting.Options
	reg   *meeting.Registry
	st    *meetingtest.Store
	snaps *meetingtest.Snapshots
	pub   *meetingtest.Publisher
	mclk  *clock.Fake // the meetings' clock (preview interval)
	gclk  *clock.Fake // the gateway's clock (heartbeat, token buckets)
	srv   *gateway.Server
	ts    *httptest.Server
	ctx   context.Context
}

type nonces struct {
	mu sync.Mutex
	n  int64
}

func (c *nonces) next() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n++
	return c.n
}

func newEnv(t *testing.T, gmod func(*gateway.Options), mmod func(*meeting.Options)) *env {
	t.Helper()
	e := &env{
		t: t, gopts: gatewayOptions(), mopts: meetingOptions(),
		st: meetingtest.NewStore(), snaps: meetingtest.NewSnapshots(baseSnapshot()), pub: meetingtest.NewPublisher(),
		mclk: clock.NewFake(t0), gclk: clock.NewFake(t0),
	}
	if gmod != nil {
		gmod(&e.gopts)
	}
	if mmod != nil {
		mmod(&e.mopts)
	}
	n := &nonces{n: 1000}
	e.reg = meeting.NewRegistry(e.mopts, meeting.Deps{Store: e.st, Snapshots: e.snaps, Publisher: e.pub, Clock: e.mclk, Nonce: n.next, Log: discardLog()})
	e.st.SetListener(e.reg)
	e.srv = gateway.NewServer(e.gopts, e.reg, e.gclk, discardLog())
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Next", "1")
		w.WriteHeader(http.StatusTeapot)
		_, _ = w.Write([]byte("next " + r.URL.Path))
	})
	e.ts = httptest.NewServer(e.srv.Handler(next))
	ctx, cancel := context.WithCancel(context.Background())
	e.ctx = ctx
	var wg sync.WaitGroup
	wg.Add(2)
	go func() { defer wg.Done(); _ = e.reg.Run(ctx) }()
	go func() { defer wg.Done(); _ = e.srv.Run(ctx) }()
	t.Cleanup(func() {
		sctx, scancel := context.WithTimeout(context.Background(), meetingtest.Wait)
		defer scancel()
		_ = e.srv.Shutdown(sctx, meeting.CloseRestart, "restart")
		cancel()
		e.ts.Close()
		done := make(chan struct{})
		go func() { wg.Wait(); close(done) }()
		select {
		case <-done:
		case <-time.After(meetingtest.Wait):
			t.Errorf("Run did not return after its context ended")
		}
	})
	return e
}

func (e *env) url(query string) string {
	return "ws" + strings.TrimPrefix(e.ts.URL, "http") + gateway.Path + query
}

func identityHeaders(user string) http.Header {
	h := http.Header{}
	h.Set("Meeting-Id", mID)
	h.Set("User-Id", user)
	h.Set("User-Name", "User+"+user)
	h.Set("User-Is-Moderator", fmt.Sprint(user == "mod"))
	h.Set("User-Is-Presenter", fmt.Sprint(user == "presenter"))
	h.Set("User-Currently-Online", "true")
	return h
}

// ---------------------------------------------------------------------------------------------
// A minimal websocket client: it reads every frame itself so a test sees the close code, the pings
// and a termination without a close frame.

type wsClient struct {
	t      *testing.T
	user   string
	conn   net.Conn
	r      io.Reader
	wmu    sync.Mutex
	pong   bool
	mu     sync.Mutex
	change chan struct{}
	msgs   [][]byte
	binary []bool
	cursor int
	pings  int
	closed bool
	// closeFrame: the server sent a close frame (code and reason); false with closed: terminated.
	closeFrame bool
	code       int
	reason     string
}

// dial opens a socket with the identity of user; query is appended to the path.
func (e *env) dial(user, query string) *wsClient {
	e.t.Helper()
	c, err := e.tryDial(identityHeaders(user), query)
	if err != nil {
		e.t.Fatalf("dial %s: %v", user, err)
	}
	c.user = user
	return c
}

func (e *env) tryDial(h http.Header, query string) (*wsClient, error) {
	d := ws.Dialer{Header: ws.HandshakeHeaderHTTP(h), Timeout: meetingtest.Wait}
	conn, br, _, err := d.Dial(context.Background(), e.url(query))
	if err != nil {
		return nil, err
	}
	c := &wsClient{t: e.t, conn: conn, r: conn, pong: true, change: make(chan struct{})}
	if br != nil {
		c.r = io.MultiReader(br, conn)
	}
	e.t.Cleanup(func() { _ = conn.Close() })
	go c.read()
	return c, nil
}

func (c *wsClient) notify() {
	close(c.change)
	c.change = make(chan struct{})
}

func (c *wsClient) read() {
	var partial []byte
	var partialBinary bool
	for {
		f, err := ws.ReadFrame(c.r)
		if err != nil {
			c.mu.Lock()
			c.closed = true
			c.notify()
			c.mu.Unlock()
			return
		}
		if f.Header.Masked {
			ws.Cipher(f.Payload, f.Header.Mask, 0)
		}
		switch f.Header.OpCode {
		case ws.OpPing:
			c.mu.Lock()
			c.pings++
			pong := c.pong
			c.notify()
			c.mu.Unlock()
			if pong {
				c.write(ws.NewPongFrame(f.Payload))
			}
		case ws.OpPong:
		case ws.OpClose:
			code, reason := ws.ParseCloseFrameData(f.Payload)
			c.mu.Lock()
			c.closeFrame, c.code, c.reason = true, int(code), reason
			c.mu.Unlock()
			c.write(ws.NewCloseFrame(ws.NewCloseFrameBody(code, "")))
			// The server closes the TCP connection next; the read error ends the loop.
		case ws.OpText, ws.OpBinary, ws.OpContinuation:
			if f.Header.OpCode != ws.OpContinuation {
				partial = partial[:0]
				partialBinary = f.Header.OpCode == ws.OpBinary
			}
			partial = append(partial, f.Payload...)
			if f.Header.Fin {
				c.mu.Lock()
				c.msgs = append(c.msgs, append([]byte(nil), partial...))
				c.binary = append(c.binary, partialBinary)
				c.notify()
				c.mu.Unlock()
			}
		}
	}
}

func (c *wsClient) write(f ws.Frame) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	return ws.WriteFrame(c.conn, ws.MaskFrame(f))
}

func (c *wsClient) send(text string) {
	c.t.Helper()
	if err := c.write(ws.NewTextFrame([]byte(text))); err != nil {
		c.t.Fatalf("%s: send: %v", c.user, err)
	}
}

func (c *wsClient) sendBinary(data []byte) {
	c.t.Helper()
	if err := c.write(ws.NewBinaryFrame(data)); err != nil {
		c.t.Fatalf("%s: send binary: %v", c.user, err)
	}
}

// tryNext waits for the next message.
func (c *wsClient) tryNext(wait time.Duration) ([]byte, bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		c.mu.Lock()
		if c.cursor < len(c.msgs) {
			m := c.msgs[c.cursor]
			binary := c.binary[c.cursor]
			c.cursor++
			c.mu.Unlock()
			if binary {
				c.t.Errorf("%s: the server sent a binary frame to a client without features: %x", c.user, m)
			}
			return m, true
		}
		ch := c.change
		closed := c.closed
		c.mu.Unlock()
		if closed {
			return nil, false
		}
		select {
		case <-ch:
		case <-timer.C:
			return nil, false
		}
	}
}

func (c *wsClient) nextRaw() []byte {
	c.t.Helper()
	m, ok := c.tryNext(meetingtest.Wait)
	if !ok {
		c.mu.Lock()
		closed, code, reason := c.closed, c.code, c.reason
		c.mu.Unlock()
		c.t.Fatalf("%s: no message (closed %v, code %d %q)", c.user, closed, code, reason)
	}
	return m
}

func (c *wsClient) next() map[string]any {
	c.t.Helper()
	return decode(c.t, c.nextRaw())
}

func (c *wsClient) expect(want string) {
	c.t.Helper()
	got := c.nextRaw()
	if string(got) != want {
		c.t.Fatalf("%s got\n  %s\nwant\n  %s", c.user, got, want)
	}
}

// waitClosed waits for the end of the connection: the close frame's code and reason, or
// frame false for a connection terminated without one.
func (c *wsClient) waitClosed() (code int, reason string, frame bool) {
	c.t.Helper()
	deadline := time.After(meetingtest.Wait)
	for {
		c.mu.Lock()
		if c.closed || c.closeFrame {
			code, reason, frame = c.code, c.reason, c.closeFrame
			c.mu.Unlock()
			return
		}
		ch := c.change
		c.mu.Unlock()
		select {
		case <-ch:
		case <-deadline:
			c.t.Fatalf("%s: still open", c.user)
		}
	}
}

func (c *wsClient) expectClose(code int, reason string) {
	c.t.Helper()
	got, gotReason, frame := c.waitClosed()
	if !frame || got != code || gotReason != reason {
		c.t.Fatalf("%s closed with frame %v code %d %q, want %d %q", c.user, frame, got, gotReason, code, reason)
	}
}

func (c *wsClient) pingCount() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.pings
}

func (c *wsClient) isClosed() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed || c.closeFrame
}

// hello sends the v1 hello and returns the welcome.
func (c *wsClient) hello() map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":"client-%s"}`, c.user))
	f := c.next()
	if f["t"] != "welcome" {
		c.t.Fatalf("%s: expected welcome, got %v", c.user, f)
	}
	return f
}

// subscribe subscribes and reads the page answer.
func (c *wsClient) subscribe(pageID string) map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, pageID))
	f := c.next()
	if f["t"] != "page" || f["complete"] != true {
		c.t.Fatalf("%s: expected a complete page, got %v", c.user, f)
	}
	return f
}

// sync is a barrier: an unknown message is answered after everything sent before it.
func (c *wsClient) sync() [][]byte {
	c.t.Helper()
	c.send(`{"t":"sync-barrier"}`)
	var before [][]byte
	for {
		m := c.nextRaw()
		if string(m) == `{"t":"error","code":"unknown-message","message":"unknown message type sync-barrier"}` {
			return before
		}
		before = append(before, m)
	}
}

func (c *wsClient) quiet(why string) {
	c.t.Helper()
	if got := c.sync(); len(got) > 0 {
		parts := make([]string, len(got))
		for i, g := range got {
			parts[i] = string(g)
		}
		c.t.Fatalf("%s: %s got %s", why, c.user, strings.Join(parts, " | "))
	}
}

func decode(t testing.TB, raw []byte) map[string]any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("message %q is not a JSON object: %v", raw, err)
	}
	return m
}

func rectJSON(id, index string) string {
	return fmt.Sprintf(`{"id":%q,"type":"rectangle","x":0,"y":0,"version":1,"versionNonce":1,"isDeleted":false,"index":%q}`, id, index)
}

func commitText(txID, pageID string, changes ...string) string {
	return fmt.Sprintf(`{"t":"commit","txId":%q,"pageId":%q,"changes":[%s]}`, txID, pageID, strings.Join(changes, ","))
}

func createChange(id, index string) string {
	return fmt.Sprintf(`{"id":%q,"baseVersion":null,"element":%s}`, id, rectJSON(id, index))
}

// rawUpgrade sends an upgrade request by hand and returns the response (and whether the server
// closed the connection after it).
func (e *env) rawUpgrade(path string, h http.Header, withKey bool) (*http.Response, bool) {
	e.t.Helper()
	conn, err := net.Dial("tcp", strings.TrimPrefix(e.ts.URL, "http://"))
	if err != nil {
		e.t.Fatalf("dial: %v", err)
	}
	defer conn.Close()
	var b strings.Builder
	fmt.Fprintf(&b, "GET %s HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n", path)
	if withKey {
		b.WriteString("Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n")
	}
	for k, vs := range h {
		for _, v := range vs {
			fmt.Fprintf(&b, "%s: %s\r\n", k, v)
		}
	}
	b.WriteString("\r\n")
	if _, err := conn.Write([]byte(b.String())); err != nil {
		e.t.Fatalf("write: %v", err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(meetingtest.Wait))
	br := bufio.NewReader(conn)
	resp, err := http.ReadResponse(br, nil)
	if err != nil {
		e.t.Fatalf("read response: %v", err)
	}
	if resp.StatusCode == http.StatusSwitchingProtocols {
		return resp, false
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	var one [1]byte
	_, err = br.Read(one[:])
	closed := errors.Is(err, io.EOF) || (err != nil && !isTimeout(err))
	return resp, closed
}

func isTimeout(err error) bool {
	var ne net.Error
	return errors.As(err, &ne) && ne.Timeout()
}
