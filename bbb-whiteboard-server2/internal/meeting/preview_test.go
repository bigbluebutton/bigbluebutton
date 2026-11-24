package meeting_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

// tick moves the fake clock by one preview interval at a time until the peer gets a previews frame.
func (h *harness) tick(t *testing.T, c *client) []byte {
	t.Helper()
	deadline := time.Now().Add(meetingtest.Wait)
	for time.Now().Before(deadline) {
		h.clk.Advance(h.opts.PreviewBatch)
		if f, ok := c.peer.TryNextPreview(5 * time.Millisecond); ok {
			return f
		}
	}
	t.Fatalf("%s got no previews frame", c.user)
	return nil
}

func previewsFrame(pageID string, items ...string) string {
	s := fmt.Sprintf(`{"t":"previews","pageId":%q,"previews":[`, pageID)
	for i, it := range items {
		if i > 0 {
			s += ","
		}
		s += it
	}
	return s + "]}"
}

func item(by, element string) string { return fmt.Sprintf(`{"by":%q,"element":%s}`, by, element) }

// TestCanPreview: subscribed to the page and allowed to write (onPreview's first two checks), from
// the view the actor publishes.
func TestCanPreview(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	v := h.connect("viewer")
	w.subscribed(page1)
	v.subscribed(page1)
	meetingtest.Eventually(t, "writer may preview", func() bool { return w.sess.CanPreview(page1) })
	if w.sess.CanPreview(page2) {
		t.Fatalf("preview allowed on a page not subscribed")
	}
	if v.sess.CanPreview(page1) {
		t.Fatalf("preview allowed to a viewer without write access")
	}
	h.route(akka.WriteAccess, map[string]any{"userId": "writer", "whiteboardWriteAccess": false})
	meetingtest.Eventually(t, "revoked preview", func() bool { return !w.sess.CanPreview(page1) })
	h.route(akka.WriteAccess, map[string]any{"userId": "viewer", "whiteboardWriteAccess": true})
	meetingtest.Eventually(t, "granted preview", func() bool { return v.sess.CanPreview(page1) })
}

// TestPreviewRelay: previews of a page go out once per interval, the latest state per element, one
// frame per subscribed peer without its own (batch.ts flushPreviews); nothing before the interval.
func TestPreviewRelay(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w2 := h.connect("writer2")
	r := h.connect("mod")
	x := h.connect("presenter")
	slow := h.connect("viewer")
	for _, c := range []*client{w, w2, r, slow} {
		c.subscribed(page1)
	}
	x.subscribed(page2)
	slow.peer.SkipPreviews(true)

	w.sess.Preview(page1, "p1", []byte(`{"id":"p1","v":1}`))
	w.sess.Preview(page1, "p1", []byte(`{"id":"p1","v":2}`))
	w2.sess.Preview(page1, "p2", []byte(`{"id":"p2"}`))
	if f, ok := r.peer.TryNextPreview(meetingtest.Quiet); ok {
		t.Fatalf("previews sent before the interval: %s", f)
	}

	wantFrame(t, "reader", h.tick(t, r), []byte(previewsFrame(page1, item("writer", `{"id":"p1","v":2}`), item("writer2", `{"id":"p2"}`))))
	wantFrame(t, "writer", h.tick(t, w), []byte(previewsFrame(page1, item("writer2", `{"id":"p2"}`))))
	wantFrame(t, "writer2", h.tick(t, w2), []byte(previewsFrame(page1, item("writer", `{"id":"p1","v":2}`))))
	if f, ok := x.peer.TryNextPreview(meetingtest.Quiet); ok {
		t.Fatalf("a peer of another page got %s", f)
	}
	if f, ok := slow.peer.TryNextPreview(0); ok {
		t.Fatalf("a skipping peer got %s", f)
	}
	if f, ok := r.peer.TryNextPreview(0); ok {
		t.Fatalf("the reader got a second frame %s", f)
	}
	// Previews are not on the reliable lane.
	for _, c := range []*client{w, w2, r} {
		c.quiet("previews only")
	}

	// Throttled: the next preview waits for the next interval, and comes alone.
	w.sess.Preview(page1, "p3", []byte(`{"id":"p3"}`))
	if f, ok := r.peer.TryNextPreview(meetingtest.Quiet); ok {
		t.Fatalf("a preview sent before its interval: %s", f)
	}
	wantFrame(t, "next interval", h.tick(t, r), []byte(previewsFrame(page1, item("writer", `{"id":"p3"}`))))
}

// TestPreviewVisibility: under hideViewersAnnotation a locked viewer gets only the previews of
// moderators, the presenter and its own.
func TestPreviewVisibility(t *testing.T) {
	h := newHarness(t)
	snap := baseSnapshot()
	snap.HideViewersAnnotation = true
	h.snaps.Set(mID, snap)
	v := h.connect("viewer")
	w := h.connect("writer")
	p := h.connect("presenter")
	for _, c := range []*client{v, w, p} {
		c.subscribed(page1)
	}
	w.sess.Preview(page1, "w1", []byte(`{"id":"w1"}`))
	p.sess.Preview(page1, "p1", []byte(`{"id":"p1"}`))
	sleepMs(20)
	wantFrame(t, "locked viewer", h.tick(t, v), []byte(previewsFrame(page1, item("presenter", `{"id":"p1"}`))))
	wantFrame(t, "writer", h.tick(t, w), []byte(previewsFrame(page1, item("presenter", `{"id":"p1"}`))))
	wantFrame(t, "presenter", h.tick(t, p), []byte(previewsFrame(page1, item("writer", `{"id":"w1"}`))))
}

// TestPreviewUnbatched: with previewBatchMs 0 every preview is relayed at once as
// {"t":"preview","pageId","element","by"} to the other subscribed peers (onPreview of
// connection.ts), and a frame over maxElementBytes is dropped.
func TestPreviewUnbatched(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) {
		o.PreviewBatch = 0
		o.Limits.MaxElementBytes = 80
	})
	w := h.connect("writer")
	r := h.connect("mod")
	x := h.connect("presenter")
	w.subscribed(page1)
	r.subscribed(page1)
	x.subscribed(page2)
	meetingtest.Eventually(t, "writer may preview", func() bool { return w.sess.CanPreview(page1) })

	w.sess.Preview(page1, "p1", []byte(`{"id":"p1","v":1}`))
	w.sess.Preview(page1, "p1", []byte(`{"id":"p1","v":2}`))
	want := func(v int) string {
		return fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"p1","v":%d},"by":"writer"}`, page1, v)
	}
	wantFrame(t, "reader 1", r.peer.NextPreview(t), []byte(want(1)))
	wantFrame(t, "reader 2", r.peer.NextPreview(t), []byte(want(2)))
	// 60 bytes of element, 120 of frame: over 80.
	w.sess.Preview(page1, "p2", []byte(`{"id":"p2","pad":"`+strings.Repeat("x", 40)+`"}`))
	if f, ok := r.peer.TryNextPreview(meetingtest.Quiet); ok {
		t.Fatalf("a frame over maxElementBytes went out: %s", f)
	}
	if f, ok := w.peer.TryNextPreview(0); ok {
		t.Fatalf("the author got its own preview: %s", f)
	}
	if f, ok := x.peer.TryNextPreview(0); ok {
		t.Fatalf("a peer of another page got %s", f)
	}
}

// TestPreviewNotAfterItsCommit: a preview the relay still holds when a later commit of that element
// by that author is released is dropped, so no socket gets the element's older preview after the
// elements frame of the commit (spec-protocolo-saida I7: the commit replaces the preview; Node
// writes both from one thread, in order). The author's pending preview of another element, another
// author's preview, and a preview that came after the commit still go out.
func TestPreviewNotAfterItsCommit(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w2 := h.connect("writer2")
	r := h.connect("mod")
	for _, c := range []*client{w, w2, r} {
		c.subscribed(page1)
	}
	w.send(commitText("tx-1", page1, createChange("e1", "a1"), createChange("e2", "a2")))
	h.st.WaitWrites(t, 1)
	h.st.PersistAll()
	if f := w.next(); f["t"] != "ack" {
		t.Fatalf("expected the ack of tx-1, got %v", f)
	}
	for _, c := range []*client{w2, r} {
		if f := c.next(); f["t"] != "elements" {
			t.Fatalf("%s: expected the elements of tx-1, got %v", c.user, f)
		}
	}

	// The relay holds the previews: its timer is armed once the first one (e1) is in.
	base := h.clk.Waiters()
	w.sess.Preview(page1, "e1", []byte(`{"id":"e1","v":"old"}`))
	w.sess.Preview(page1, "e2", []byte(`{"id":"e2","v":"kept"}`))
	w2.sess.Preview(page1, "e3", []byte(`{"id":"e3","v":"other"}`))
	meetingtest.Eventually(t, "the relay holds the previews", func() bool { return h.clk.Waiters() > base })

	// The writer commits e1 after its preview; the commit is released before the preview interval.
	w.send(commitText("tx-2", page1, patchChange("e1", 1, `{"x":5}`)))
	h.st.WaitWrites(t, 2)
	h.st.PersistAll()
	if f := w.next(); f["t"] != "ack" {
		t.Fatalf("expected the ack of tx-2, got %v", f)
	}
	for _, c := range []*client{w2, r} {
		f := c.next()
		if f["t"] != "elements" {
			t.Fatalf("%s: expected the elements of tx-2, got %v", c.user, f)
		}
		wantIDs(t, c.user+" elements of tx-2", f, "e1")
	}
	h.previewsUntil(t, r, item("writer", `{"id":"e2","v":"kept"}`), item("writer2", `{"id":"e3","v":"other"}`))
	h.previewsUntil(t, w2, item("writer", `{"id":"e2","v":"kept"}`))

	// Previews after the commit are newer than it.
	w.sess.Preview(page1, "e1", []byte(`{"id":"e1","v":"after"}`))
	w.sess.Preview(page1, "e4", []byte(`{"id":"e4","v":"new"}`))
	h.previewsUntil(t, r, item("writer", `{"id":"e1","v":"after"}`), item("writer", `{"id":"e4","v":"new"}`))
	h.previewsUntil(t, w2, item("writer", `{"id":"e1","v":"after"}`), item("writer", `{"id":"e4","v":"new"}`))
}

// previewsUntil ticks until c got every item, in order, over one or more previews frames of page1;
// any other item fails.
func (h *harness) previewsUntil(t *testing.T, c *client, items ...string) {
	t.Helper()
	var got []string
	for len(got) < len(items) {
		var f struct {
			Previews []json.RawMessage `json:"previews"`
		}
		raw := h.tick(t, c)
		if err := json.Unmarshal(raw, &f); err != nil {
			t.Fatalf("%s: previews frame %s: %v", c.user, raw, err)
		}
		for _, p := range f.Previews {
			got = append(got, string(p))
		}
		if !strings.HasPrefix(strings.Join(items, ","), strings.Join(got, ",")) {
			t.Fatalf("%s got previews\n  %s\nwant\n  %s", c.user, strings.Join(got, ","), strings.Join(items, ","))
		}
	}
}
