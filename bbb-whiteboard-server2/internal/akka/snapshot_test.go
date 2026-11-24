// The coalesced snapshot request (meetings.ts requestSnapshot): one request in flight per meeting,
// joins wait for it, a fresh request waits for the next one, every waiter times out together.
package akka_test

import (
	"context"
	"errors"
	"fmt"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
)

const snapshotTimeout = 5 * time.Second // server.snapshotTimeoutMs

type snapResult struct {
	snap akka.Snapshot
	err  error
}

type snapshotHarness struct {
	t     *testing.T
	pub   *fakePublisher
	clk   *clock.Fake
	snaps *akka.Snapshotter
	ids   int
}

func newSnapshotHarness(t *testing.T) *snapshotHarness {
	t.Helper()
	h := &snapshotHarness{t: t, pub: &fakePublisher{}, clk: clock.NewFake(time.Unix(1700000000, 0))}
	h.snaps = akka.NewSnapshotter(h.pub, snapshotTimeout, h.clk, func() string {
		h.ids++
		return fmt.Sprintf("id-%d", h.ids)
	})
	return h
}

// request starts one Request on its own goroutine and returns the channel its result lands on.
func (h *snapshotHarness) request(ctx context.Context, meetingID string, fresh bool) <-chan snapResult {
	out := make(chan snapResult, 1)
	go func() {
		snap, err := h.snaps.Request(ctx, meetingID, fresh)
		out <- snapResult{snap, err}
	}()
	return out
}

// response is a WhiteboardAccessSnapshotRespMsg for one request id; engine tells responses apart.
func response(id, engine string) akka.Message {
	return akka.Message{Name: akka.SnapshotResp, MeetingID: "m", Body: map[string]any{
		"requestId":        id,
		"whiteboardEngine": engine,
		"users": []any{map[string]any{
			"userId": "u1", "role": "MODERATOR", "presenter": true, "whiteboardWriteAccess": false, "locked": false,
		}},
		"hideViewersAnnotation":      true,
		"multiUserWhiteboardEnabled": false,
	}}
}

func (h *snapshotHarness) got(ch <-chan snapResult, what string) snapResult {
	h.t.Helper()
	select {
	case r := <-ch:
		return r
	case <-time.After(waitTimeout):
		h.t.Fatalf("%s: no result", what)
		return snapResult{}
	}
}

func (h *snapshotHarness) engine(ch <-chan snapResult, what string) string {
	h.t.Helper()
	r := h.got(ch, what)
	if r.err != nil {
		h.t.Fatalf("%s: %v", what, r.err)
	}
	return r.snap.WhiteboardEngine
}

func (h *snapshotHarness) stillWaiting(ch <-chan snapResult, what string) {
	h.t.Helper()
	select {
	case r := <-ch:
		h.t.Fatalf("%s: got a result %+v, want it to wait", what, r)
	case <-time.After(settleTime):
	}
}

// waitArmed waits until n request timers are armed, so the test can advance the clock past them.
func (h *snapshotHarness) waitArmed(n int) {
	h.t.Helper()
	waitFor(h.t, fmt.Sprintf("%d armed timers", n), func() bool { return h.clk.Waiters() == n })
}

func TestSnapshotRequestPublishesAndResolves(t *testing.T) {
	h := newSnapshotHarness(t)
	ch := h.request(context.Background(), "meeting-1", false)
	reqs := h.pub.waitCount(t, 1)
	if reqs[0].name != akka.SnapshotReq || reqs[0].meetingID != "meeting-1" {
		t.Fatalf("published %+v, want WhiteboardAccessSnapshotReqMsg for meeting-1", reqs[0])
	}
	if id := reqs[0].bodyField(t, "requestId"); id != "id-1" {
		t.Fatalf("requestId %q, want id-1 (from newID)", id)
	}
	if string(reqs[0].body) != `{"requestId":"id-1"}` {
		t.Errorf("request body %s, want {\"requestId\":\"id-1\"}", reqs[0].body)
	}
	h.waitArmed(1)
	h.stillWaiting(ch, "before the response")

	if !h.snaps.Resolve(response("id-1", "excalidraw")) {
		t.Fatal("Resolve of the pending id returned false")
	}
	r := h.got(ch, "after the response")
	if r.err != nil {
		t.Fatalf("Request: %v", r.err)
	}
	want := akka.Snapshot{RequestID: "id-1", WhiteboardEngine: "excalidraw",
		Users: []akka.SnapshotUser{{UserID: "u1", Role: "MODERATOR", Presenter: true}}, HideViewersAnnotation: true}
	if r.snap.RequestID != want.RequestID || r.snap.WhiteboardEngine != want.WhiteboardEngine ||
		r.snap.HideViewersAnnotation != want.HideViewersAnnotation || r.snap.MultiUserWhiteboardEnabled ||
		len(r.snap.Users) != 1 || r.snap.Users[0] != want.Users[0] {
		t.Fatalf("snapshot %+v, want %+v", r.snap, want)
	}
	if h.snaps.Resolve(response("id-1", "excalidraw")) {
		t.Error("Resolve of an answered id returned true")
	}
	if h.clk.Waiters() != 0 {
		t.Errorf("%d timers still armed after the answer, want 0 (clearTimeout)", h.clk.Waiters())
	}
	if h.pub.count() != 1 {
		t.Errorf("%d requests published, want 1", h.pub.count())
	}
}

func TestSnapshotResolveUnknownID(t *testing.T) {
	h := newSnapshotHarness(t)
	if h.snaps.Resolve(response("never-asked", "excalidraw")) {
		t.Fatal("Resolve of an unknown id returned true")
	}
	if h.snaps.Resolve(akka.Message{Name: akka.SnapshotResp, MeetingID: "m", Body: map[string]any{}}) {
		t.Fatal("Resolve without a requestId returned true")
	}
	if h.snaps.Resolve(akka.Message{Name: akka.SnapshotResp, MeetingID: "m", Body: map[string]any{"requestId": 5}}) {
		t.Fatal("Resolve with a non string requestId returned true")
	}
}

// TestSnapshotCoalescesJoins: 500 joins, one request.
func TestSnapshotCoalescesJoins(t *testing.T) {
	h := newSnapshotHarness(t)
	first := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)
	const joins = 500
	others := make([]<-chan snapResult, joins)
	for i := range others {
		others[i] = h.request(context.Background(), "m", false)
	}
	time.Sleep(settleTime)
	if n := h.pub.count(); n != 1 {
		t.Fatalf("%d requests published for %d concurrent joins, want 1", n, joins+1)
	}
	h.stillWaiting(first, "first before the response")
	if !h.snaps.Resolve(response("id-1", "excalidraw")) {
		t.Fatal("Resolve returned false")
	}
	if e := h.engine(first, "first"); e != "excalidraw" {
		t.Fatalf("first got engine %q", e)
	}
	for i, ch := range others {
		if e := h.engine(ch, fmt.Sprintf("join %d", i)); e != "excalidraw" {
			t.Fatalf("join %d got engine %q", i, e)
		}
	}
	if n := h.pub.count(); n != 1 {
		t.Fatalf("%d requests published at the end, want 1", n)
	}
	// With nothing in flight the next Request is a new one.
	next := h.request(context.Background(), "m", false)
	reqs := h.pub.waitCount(t, 2)
	if id := reqs[1].bodyField(t, "requestId"); id != "id-2" {
		t.Fatalf("second request id %q, want id-2", id)
	}
	h.snaps.Resolve(response("id-2", "excalidraw"))
	h.engine(next, "next")
}

func TestSnapshotOneRequestPerMeeting(t *testing.T) {
	h := newSnapshotHarness(t)
	a := h.request(context.Background(), "A", false)
	b := h.request(context.Background(), "B", false)
	reqs := h.pub.waitCount(t, 2)
	byMeeting := map[string]string{}
	for _, r := range reqs {
		byMeeting[r.meetingID] = r.bodyField(t, "requestId")
	}
	if byMeeting["A"] == "" || byMeeting["B"] == "" || byMeeting["A"] == byMeeting["B"] {
		t.Fatalf("requests %+v, want one per meeting with distinct ids", reqs)
	}
	if !h.snaps.Resolve(response(byMeeting["B"], "tldraw")) {
		t.Fatal("Resolve B returned false")
	}
	if e := h.engine(b, "B"); e != "tldraw" {
		t.Fatalf("B got engine %q", e)
	}
	h.stillWaiting(a, "A after B's response")
	if !h.snaps.Resolve(response(byMeeting["A"], "excalidraw")) {
		t.Fatal("Resolve A returned false")
	}
	if e := h.engine(a, "A"); e != "excalidraw" {
		t.Fatalf("A got engine %q", e)
	}
}

// TestSnapshotFreshWaitsForTheNextRequest: a refresh after UserJoined must see akka's state after
// the event, so it never takes a request sent before it; all fresh requests made meanwhile share the
// next one, and a plain join arriving then joins it too.
func TestSnapshotFreshWaitsForTheNextRequest(t *testing.T) {
	h := newSnapshotHarness(t)
	load := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)

	fresh1 := h.request(context.Background(), "m", true)
	fresh2 := h.request(context.Background(), "m", true)
	time.Sleep(settleTime)
	if n := h.pub.count(); n != 1 {
		t.Fatalf("%d requests published while one is in flight, want 1", n)
	}
	h.stillWaiting(fresh1, "fresh1 while id-1 is in flight")

	if !h.snaps.Resolve(response("id-1", "first")) {
		t.Fatal("Resolve id-1 returned false")
	}
	if e := h.engine(load, "load"); e != "first" {
		t.Fatalf("load got engine %q, want first", e)
	}
	reqs := h.pub.waitCount(t, 2)
	if id := reqs[1].bodyField(t, "requestId"); id != "id-2" || reqs[1].meetingID != "m" {
		t.Fatalf("follow-up request %+v, want id-2 for m", reqs[1])
	}
	h.stillWaiting(fresh1, "fresh1 after id-1's answer")
	h.stillWaiting(fresh2, "fresh2 after id-1's answer")

	// A join arriving now shares the follow-up.
	join := h.request(context.Background(), "m", false)
	time.Sleep(settleTime)
	if n := h.pub.count(); n != 2 {
		t.Fatalf("%d requests published, want 2", n)
	}
	if h.snaps.Resolve(response("id-1", "stale")) {
		t.Fatal("id-1 resolved twice")
	}
	if !h.snaps.Resolve(response("id-2", "second")) {
		t.Fatal("Resolve id-2 returned false")
	}
	for name, ch := range map[string]<-chan snapResult{"fresh1": fresh1, "fresh2": fresh2, "join": join} {
		if e := h.engine(ch, name); e != "second" {
			t.Errorf("%s got engine %q, want second", name, e)
		}
	}
	if n := h.pub.count(); n != 2 {
		t.Fatalf("%d requests published at the end, want 2", n)
	}
}

func TestSnapshotFreshWithNothingInFlight(t *testing.T) {
	h := newSnapshotHarness(t)
	fresh := h.request(context.Background(), "m", true)
	reqs := h.pub.waitCount(t, 1)
	if id := reqs[0].bodyField(t, "requestId"); id != "id-1" {
		t.Fatalf("request id %q, want id-1", id)
	}
	if !h.snaps.Resolve(response("id-1", "excalidraw")) {
		t.Fatal("Resolve returned false")
	}
	h.engine(fresh, "fresh")
}

// TestSnapshotTimeout: after snapshotTimeoutMs every waiter of the request gets ErrSnapshotTimeout,
// the id is forgotten, and the next Request sends a new one.
func TestSnapshotTimeout(t *testing.T) {
	h := newSnapshotHarness(t)
	waiters := []<-chan snapResult{
		h.request(context.Background(), "m", false),
	}
	h.pub.waitCount(t, 1)
	waiters = append(waiters, h.request(context.Background(), "m", false), h.request(context.Background(), "m", false))
	h.waitArmed(1)
	time.Sleep(settleTime)

	h.clk.Advance(snapshotTimeout - time.Millisecond)
	for i, ch := range waiters {
		h.stillWaiting(ch, fmt.Sprintf("waiter %d just before the timeout", i))
	}
	h.clk.Advance(2 * time.Millisecond)
	for i, ch := range waiters {
		r := h.got(ch, fmt.Sprintf("waiter %d after the timeout", i))
		if !errors.Is(r.err, akka.ErrSnapshotTimeout) {
			t.Errorf("waiter %d: err = %v, want ErrSnapshotTimeout", i, r.err)
		}
	}
	if h.snaps.Resolve(response("id-1", "late")) {
		t.Error("a late response resolved a timed out request")
	}
	if n := h.pub.count(); n != 1 {
		t.Fatalf("%d requests published, want 1 (no retry by itself)", n)
	}
	next := h.request(context.Background(), "m", false)
	reqs := h.pub.waitCount(t, 2)
	if id := reqs[1].bodyField(t, "requestId"); id != "id-2" {
		t.Fatalf("request after the timeout has id %q, want id-2", id)
	}
	if !h.snaps.Resolve(response("id-2", "excalidraw")) {
		t.Fatal("Resolve id-2 returned false")
	}
	h.engine(next, "next")
}

// TestSnapshotFreshAfterTimeout: the in-flight request ends by timing out; the fresh waiters get the
// follow-up request, not the error of the one they refused.
func TestSnapshotFreshAfterTimeout(t *testing.T) {
	h := newSnapshotHarness(t)
	load := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)
	fresh := h.request(context.Background(), "m", true)
	h.waitArmed(1)
	time.Sleep(settleTime)

	h.clk.Advance(snapshotTimeout + time.Millisecond)
	if r := h.got(load, "load after the timeout"); !errors.Is(r.err, akka.ErrSnapshotTimeout) {
		t.Fatalf("load: err = %v, want ErrSnapshotTimeout", r.err)
	}
	reqs := h.pub.waitCount(t, 2)
	id := reqs[1].bodyField(t, "requestId")
	h.stillWaiting(fresh, "fresh after id-1 timed out")
	if !h.snaps.Resolve(response(id, "excalidraw")) {
		t.Fatalf("Resolve %s returned false", id)
	}
	if e := h.engine(fresh, "fresh"); e != "excalidraw" {
		t.Fatalf("fresh got engine %q", e)
	}
	// The follow-up has its own timeout, counted from when it was sent.
	h.waitArmed(0)
}

func TestSnapshotFollowUpTimesOutOnItsOwn(t *testing.T) {
	h := newSnapshotHarness(t)
	load := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)
	fresh := h.request(context.Background(), "m", true)
	h.waitArmed(1)
	time.Sleep(settleTime)
	h.clk.Advance(snapshotTimeout - time.Second)
	h.snaps.Resolve(response("id-1", "first"))
	h.engine(load, "load")
	h.pub.waitCount(t, 2)
	h.waitArmed(1)
	h.clk.Advance(time.Second + time.Millisecond) // 5 s after id-1, 1 s after id-2
	h.stillWaiting(fresh, "fresh 1 s after its request")
	h.clk.Advance(snapshotTimeout)
	if r := h.got(fresh, "fresh after its own timeout"); !errors.Is(r.err, akka.ErrSnapshotTimeout) {
		t.Fatalf("fresh: err = %v, want ErrSnapshotTimeout", r.err)
	}
}

// TestSnapshotContextCancel: a waiter whose context ends leaves with ctx.Err(); the request stays in
// flight for the others.
func TestSnapshotContextCancel(t *testing.T) {
	h := newSnapshotHarness(t)
	load := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)
	ctx, cancel := context.WithCancel(context.Background())
	join := h.request(ctx, "m", false)
	time.Sleep(settleTime)
	cancel()
	if r := h.got(join, "join after cancel"); !errors.Is(r.err, context.Canceled) {
		t.Fatalf("join: err = %v, want context.Canceled", r.err)
	}
	h.stillWaiting(load, "load after the join left")
	if !h.snaps.Resolve(response("id-1", "excalidraw")) {
		t.Fatal("Resolve returned false after a waiter left")
	}
	if e := h.engine(load, "load"); e != "excalidraw" {
		t.Fatalf("load got engine %q", e)
	}
	if h.pub.count() != 1 {
		t.Errorf("%d requests published, want 1", h.pub.count())
	}
}

// TestSnapshotWrongTypedFields: a field of the wrong type in akka's JSON is its zero value, the
// request is still answered.
func TestSnapshotWrongTypedFields(t *testing.T) {
	h := newSnapshotHarness(t)
	ch := h.request(context.Background(), "m", false)
	h.pub.waitCount(t, 1)
	msg := akka.Message{Name: akka.SnapshotResp, MeetingID: "m", Body: map[string]any{
		"requestId":        "id-1",
		"whiteboardEngine": 5,
		"users": []any{
			map[string]any{"userId": "u1", "role": "VIEWER", "presenter": "yes", "whiteboardWriteAccess": 1, "locked": nil},
			map[string]any{"userId": 7, "role": true, "presenter": true},
		},
		"hideViewersAnnotation":      "true",
		"multiUserWhiteboardEnabled": true,
	}}
	if !h.snaps.Resolve(msg) {
		t.Fatal("Resolve returned false for a response with wrong typed fields")
	}
	r := h.got(ch, "response")
	if r.err != nil {
		t.Fatalf("Request: %v", r.err)
	}
	if r.snap.WhiteboardEngine != "" || r.snap.HideViewersAnnotation || !r.snap.MultiUserWhiteboardEnabled {
		t.Errorf("snapshot %+v: engine %q hide %v multi %v, want \"\" false true", r.snap, r.snap.WhiteboardEngine, r.snap.HideViewersAnnotation, r.snap.MultiUserWhiteboardEnabled)
	}
	if len(r.snap.Users) != 2 {
		t.Fatalf("users %+v, want 2 entries", r.snap.Users)
	}
	if u := r.snap.Users[0]; u != (akka.SnapshotUser{UserID: "u1", Role: "VIEWER"}) {
		t.Errorf("users[0] = %+v, want {u1 VIEWER false false false}", u)
	}
	if u := r.snap.Users[1]; u != (akka.SnapshotUser{Presenter: true}) {
		t.Errorf("users[1] = %+v, want {\"\" \"\" true false false}", u)
	}
}
