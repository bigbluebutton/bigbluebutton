package meeting_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
)

const (
	mID   = "meeting-1"
	page1 = "slide-1/1"
	page2 = "slide-1/2"
)

var t0 = time.Date(2026, 10, 1, 12, 0, 0, 0, time.UTC)

// testOptions are the Go server's defaults (config/default.yml of bbb-whiteboard-server2).
func testOptions() meeting.Options {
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
		LoadTimeout:            30 * time.Second,
	}
}

// baseSnapshot is the users of the Node tests (test/helpers.ts): a presenter, two writers, a locked
// viewer and a moderator.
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

type counter struct {
	mu   sync.Mutex
	next int64
}

func (c *counter) nonce() int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.next++
	return c.next
}

type harness struct {
	t     *testing.T
	opts  meeting.Options
	reg   *meeting.Registry
	st    *meetingtest.Store
	snaps *meetingtest.Snapshots
	pub   *meetingtest.Publisher
	clk   *clock.Fake
	ctx   context.Context
}

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// newHarness is a registry over the fakes; mod changes the options first.
func newHarness(t *testing.T, mod ...func(*meeting.Options)) *harness {
	t.Helper()
	opts := testOptions()
	for _, m := range mod {
		m(&opts)
	}
	h := &harness{
		t:     t,
		opts:  opts,
		st:    meetingtest.NewStore(),
		snaps: meetingtest.NewSnapshots(baseSnapshot()),
		pub:   meetingtest.NewPublisher(),
		clk:   clock.NewFake(t0),
	}
	n := &counter{next: 1000}
	h.reg = meeting.NewRegistry(opts, meeting.Deps{
		Store: h.st, Snapshots: h.snaps, Publisher: h.pub, Clock: h.clk, Nonce: n.nonce, Log: discardLog(),
	})
	h.st.SetListener(h.reg)
	ctx, cancel := context.WithCancel(context.Background())
	h.ctx = ctx
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = h.reg.Run(ctx)
	}()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(meetingtest.Wait):
			t.Errorf("Registry.Run did not return after its context ended")
		}
	})
	return h
}

// refBoard is a board with the same access, nonce and clock as the actor's, to compute the
// expected elements of a sequence of commits.
func (h *harness) refBoard(users ...string) *model.Board {
	access := model.NewAccess()
	meeting.ApplySnapshot(access, baseSnapshot())
	for _, u := range users {
		access.EnsureUser(u, u == "mod", u == "presenter")
	}
	n := &counter{next: 1000}
	return model.NewBoard(mID, access, h.opts.Limits, n.nonce, func() int64 { return t0.UnixMilli() })
}

type client struct {
	t        *testing.T
	h        *harness
	user     string
	clientID string
	peer     *meetingtest.Peer
	sess     *meeting.Session
}

func identity(user string) meeting.Identity {
	return meeting.Identity{
		MeetingID: mID, UserID: user, UserName: "User " + user,
		IsModerator: user == "mod", IsPresenter: user == "presenter", SessionToken: "token-" + user,
	}
}

// join attaches a peer of user without a hello.
func (h *harness) join(user string) *client {
	h.t.Helper()
	peer := meetingtest.NewPeer(user)
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	sess, err := h.reg.Join(ctx, identity(user), peer)
	if err != nil {
		h.t.Fatalf("Join(%s): %v", user, err)
	}
	return &client{t: h.t, h: h, user: user, clientID: "client-" + user, peer: peer, sess: sess}
}

// connect is join and hello; the welcome is read.
func (h *harness) connect(user string) *client {
	h.t.Helper()
	c := h.join(user)
	c.hello()
	return c
}

func (c *client) decode(text string) protocol.ClientMessage {
	c.t.Helper()
	m, perr := protocol.DecodeClientMessage([]byte(text), protocol.Limits{MaxChangesPerCommit: c.h.opts.MaxChangesPerCommit})
	if perr != nil {
		c.t.Fatalf("test message %s does not decode: %v", text, perr)
	}
	return m
}

func (c *client) post(in meeting.Inbound) {
	c.t.Helper()
	ctx, cancel := context.WithTimeout(c.h.ctx, meetingtest.Wait)
	defer cancel()
	if err := c.sess.Post(ctx, in); err != nil {
		c.t.Fatalf("Post by %s: %v", c.user, err)
	}
}

func (c *client) send(text string) {
	c.t.Helper()
	c.post(meeting.Inbound{Msg: c.decode(text)})
}

func (c *client) sendRateLimited(text string) {
	c.t.Helper()
	c.post(meeting.Inbound{Msg: c.decode(text), RateLimited: true})
}

// hello sends a hello and returns the welcome, failing on anything else first.
func (c *client) hello() map[string]any {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, c.clientID))
	f := c.next()
	if f["t"] != "welcome" {
		c.t.Fatalf("%s: expected welcome, got %v", c.user, f)
	}
	return f
}

// sync is a barrier: a hello goes through the actor after everything posted before it; the
// frames that came before its welcome are returned.
func (c *client) sync() [][]byte {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, c.clientID))
	var before [][]byte
	for {
		raw := c.peer.Next(c.t)
		if decodeFrame(c.t, raw)["t"] == "welcome" {
			return before
		}
		before = append(before, raw)
	}
}

// quiet syncs and fails when anything came before the welcome.
func (c *client) quiet(why string) {
	c.t.Helper()
	if got := c.sync(); len(got) > 0 {
		c.t.Fatalf("%s: %s got %d frames, want none: %s", why, c.user, len(got), joinFrames(got))
	}
}

func (c *client) next() map[string]any {
	c.t.Helper()
	return decodeFrame(c.t, c.peer.Next(c.t))
}

func (c *client) nextRaw() []byte {
	c.t.Helper()
	return c.peer.Next(c.t)
}

func (c *client) subscribe(pageID string) {
	c.t.Helper()
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, pageID))
}

// subscribed subscribes and reads the whole page answer (every chunk); returns its frames.
func (c *client) subscribed(pageID string) []map[string]any {
	c.t.Helper()
	c.subscribe(pageID)
	return c.readPage()
}

func (c *client) readPage() []map[string]any {
	c.t.Helper()
	var out []map[string]any
	for {
		f := c.next()
		if f["t"] != "page" {
			c.t.Fatalf("%s: expected a page frame, got %v", c.user, f)
		}
		out = append(out, f)
		if f["complete"] == true {
			return out
		}
	}
}

func decodeFrame(t testing.TB, raw []byte) map[string]any {
	t.Helper()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("frame %q is not a JSON object: %v", raw, err)
	}
	return m
}

func joinFrames(fs [][]byte) string {
	parts := make([]string, len(fs))
	for i, f := range fs {
		parts[i] = string(f)
	}
	return strings.Join(parts, " | ")
}

// rectJSON is a client element (the rect of the Node tests).
func rectJSON(id, index string) string {
	return fmt.Sprintf(`{"id":%q,"type":"rectangle","x":0,"y":0,"version":1,"versionNonce":1,"isDeleted":false,"index":%q}`, id, index)
}

func createChange(id, index string) string {
	return fmt.Sprintf(`{"id":%q,"baseVersion":null,"element":%s}`, id, rectJSON(id, index))
}

func patchChange(id string, base int, patch string) string {
	return fmt.Sprintf(`{"id":%q,"baseVersion":%d,"patch":%s}`, id, base, patch)
}

func commitText(txID, pageID string, changes ...string) string {
	return fmt.Sprintf(`{"t":"commit","txId":%q,"pageId":%q,"changes":[%s]}`, txID, pageID, strings.Join(changes, ","))
}

func changesOf(t testing.TB, changes ...string) []model.Change {
	t.Helper()
	m, perr := protocol.DecodeClientMessage([]byte(commitText("x", page1, changes...)), protocol.Limits{MaxChangesPerCommit: 1 << 20})
	if perr != nil {
		t.Fatalf("changes do not decode: %v", perr)
	}
	return m.Changes
}

// storedRect is a row an earlier run left in Postgres.
func storedRect(id, pageID, owner string, seq int64, index string, deleted bool) model.Stored {
	el := map[string]any{
		"id": id, "type": "rectangle", "x": json.Number("0"), "y": json.Number("0"),
		"version": json.Number("1"), "versionNonce": json.Number("7"), "isDeleted": deleted, "index": index,
		"updated":    json.Number("1700000000000"),
		"customData": map[string]any{"bbb": map[string]any{"createdBy": owner, "pageId": pageID}},
	}
	return model.Stored{Element: el, PageID: pageID, Seq: seq, CreatedBy: owner, UpdatedBy: owner}
}

func elementsFrame(pageID string, list []model.Stored) []byte {
	last := list[len(list)-1]
	return frame.EncodeElements("elements", map[string]any{"pageId": pageID, "seq": last.Seq, "by": last.UpdatedBy}, list)
}

func pageFrame(pageID string, seq int64, full, complete bool, list []model.Stored) []byte {
	return frame.EncodeElements("page", map[string]any{"pageId": pageID, "seq": seq, "full": full, "complete": complete}, list)
}

func ids(f map[string]any) []string {
	list, _ := f["elements"].([]any)
	out := make([]string, 0, len(list))
	for _, e := range list {
		m, _ := e.(map[string]any)
		id, _ := m["id"].(string)
		out = append(out, id)
	}
	return out
}

func idsOf(list []model.Stored) []string {
	out := make([]string, 0, len(list))
	for _, s := range list {
		id, _ := s.Element["id"].(string)
		out = append(out, id)
	}
	return out
}

func num(f map[string]any, key string) int64 {
	n, ok := f[key].(json.Number)
	if !ok {
		return -1
	}
	v, err := n.Int64()
	if err != nil {
		return -1
	}
	return v
}

func wantFrame(t testing.TB, who string, got, want []byte) {
	t.Helper()
	if !bytes.Equal(got, want) {
		t.Fatalf("%s got\n  %s\nwant\n  %s", who, got, want)
	}
}

func wantIDs(t testing.TB, who string, f map[string]any, want ...string) {
	t.Helper()
	got := strings.Join(ids(f), ",")
	if got != strings.Join(want, ",") {
		t.Fatalf("%s: elements %q, want %q (frame %v)", who, got, strings.Join(want, ","), f)
	}
}

func sleepMs(n int) { time.Sleep(time.Duration(n) * time.Millisecond) }

// route hands an akka message to the registry, as the subscriber does.
func (h *harness) route(name string, body map[string]any) {
	h.reg.Route(akka.Message{Name: name, MeetingID: mID, Body: body})
}
