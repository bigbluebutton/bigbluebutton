package meeting_test

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
)

// TestLoadShared: concurrent first joins of a meeting share one load (getOrLoad): one snapshot
// request (not fresh), one EnsureMeeting, one LoadShell.
func TestLoadShared(t *testing.T) {
	h := newHarness(t)
	release := h.snaps.Gate()
	var wg sync.WaitGroup
	errs := make(chan error, 5)
	for i := 0; i < 5; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
			defer cancel()
			_, err := h.reg.Join(ctx, identity(fmt.Sprintf("user-%d", i)), meetingtest.NewPeer(fmt.Sprintf("user-%d", i)))
			errs <- err
		}(i)
	}
	meetingtest.Eventually(t, "the snapshot request", func() bool { return len(h.snaps.Calls()) > 0 })
	sleepMs(20)
	release()
	wg.Wait()
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatalf("Join: %v", err)
		}
	}
	calls := h.snaps.Calls()
	if len(calls) != 1 || calls[0].Fresh || calls[0].MeetingID != mID {
		t.Fatalf("snapshot requests %+v, want one, not fresh", calls)
	}
	if h.st.Calls("EnsureMeeting") != 1 || h.st.Calls("LoadShell") != 1 || h.st.Calls("LoadMeeting") != 0 {
		t.Fatalf("loads: ensure %d shell %d meeting %d", h.st.Calls("EnsureMeeting"), h.st.Calls("LoadShell"), h.st.Calls("LoadMeeting"))
	}
	if n := h.reg.Peers(); n != 5 {
		t.Fatalf("Peers %d, want 5", n)
	}
}

// TestMemoryDisabled: memory.enabled false loads every row at once (LoadMeeting), never a page.
func TestMemoryDisabled(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.MemoryEnabled = false })
	rows := seedPage1(h)
	c := h.connect("writer")
	c.subscribe(page1)
	wantFrame(t, "page", c.nextRaw(), pageFrame(page1, 5, true, true, rows[:4]))
	if h.st.Calls("LoadMeeting") != 1 || h.st.Calls("LoadShell") != 0 || h.st.Calls("LoadPage") != 0 {
		t.Fatalf("loads: meeting %d shell %d page %d", h.st.Calls("LoadMeeting"), h.st.Calls("LoadShell"), h.st.Calls("LoadPage"))
	}
	// The sweep does nothing without memory.enabled.
	c.sess.Leave()
	h.reg.Sweep(h.ctx, t0.Add(time.Hour))
	r := h.connect("viewer")
	r.subscribe(page1)
	r.next()
	if h.st.Calls("LoadPage") != 0 || h.st.Calls("LoadMeeting") != 1 {
		t.Fatalf("a sweep without memory.enabled reloaded")
	}
}

// TestPageLoadedOnce: a page with rows is read on its first subscribe only; an empty page is
// adopted without a query.
func TestPageLoadedOnce(t *testing.T) {
	h := newHarness(t)
	seedPage1(h)
	a := h.connect("writer")
	b := h.connect("viewer")
	a.subscribed(page1)
	b.subscribed(page1)
	a.subscribed(page2)
	if got := h.st.PageLoads(); len(got) != 1 || got[0] != mID+"/"+page1 {
		t.Fatalf("page loads %v, want only %s", got, page1)
	}
}

// TestInputQueueBehindLoad: while a page of a session loads, that session's later messages wait
// behind it, in order (connection.ts inputQueue); other sessions are not held.
func TestInputQueueBehindLoad(t *testing.T) {
	h := newHarness(t)
	rows := seedPage1(h)
	w := h.connect("writer")
	other := h.connect("viewer")
	release := h.st.GatePages()
	w.subscribe(page1)
	w.send(commitText("tx-1", page1, createChange("n1", "a6")))
	w.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, w.clientID))
	if f, ok := w.peer.TryNext(meetingtest.Quiet); ok {
		t.Fatalf("a frame before the page loaded: %s", f)
	}
	// Another socket of the meeting is answered meanwhile.
	other.send(`{"t":"hello","protocol":1,"clientId":"other"}`)
	if f := other.next(); f["t"] != "welcome" {
		t.Fatalf("other socket got %v", f)
	}
	release()
	wantFrame(t, "page after the load", w.nextRaw(), pageFrame(page1, 5, true, true, rows[:4]))
	if f := w.next(); f["t"] != "welcome" {
		t.Fatalf("the hello was not answered after the page: %v", f)
	}
	writes := h.st.WaitWrites(t, 1)
	if writes[0].Seq != 6 {
		t.Fatalf("the queued commit wrote at %d, want 6", writes[0].Seq)
	}
	h.st.PersistAll()
	if f := w.next(); f["t"] != "ack" || num(f, "seq") != 6 {
		t.Fatalf("ack %v", f)
	}
}

// TestPageLoadFailure: a page that cannot be read answers error storage-unavailable and closes the
// socket with 4006 "storage unavailable".
func TestPageLoadFailure(t *testing.T) {
	for _, msg := range []string{
		fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1),
		commitText("tx-1", page1, createChange("n1", "b1")),
	} {
		h := newHarness(t)
		seedPage1(h)
		h.st.FailPage(meetingtest.ErrInjected)
		w := h.connect("writer")
		w.send(msg)
		wantFrame(t, "load failure", w.nextRaw(),
			[]byte(`{"t":"error","code":"storage-unavailable","message":"the page could not be loaded; changes are kept by the client and sent again later"}`))
		code, reason := w.peer.WaitClosed(t)
		if code != meeting.CloseUnavailable || reason != "storage unavailable" {
			t.Fatalf("closed %d %q, want 4006 storage unavailable", code, reason)
		}
		if n := len(h.st.Writes()); n != 0 {
			t.Fatalf("wrote after a failed load")
		}
	}
}

// TestMissingRecalled: a commit naming an element memory does not hold (it lives on a page not in
// memory) reads it back first; the merge then answers wrong-page with the stored element.
func TestMissingRecalled(t *testing.T) {
	h := newHarness(t)
	other := storedRect("x1", page2, "writer", 2, "a0", false)
	h.st.Seed(mID, 2, storedRect("e1", page1, "writer", 1, "a1", false), other)
	w := h.connect("writer")
	w.subscribed(page1)
	w.send(commitText("tx-1", page1, patchChange("x1", 1, `{"x":5}`)))
	ack := model.CommitAck{TxID: "tx-1", Seq: 2, Results: []model.ChangeResult{
		{ID: "x1", Status: model.StatusRejected, Reason: model.ReasonWrongPage, Element: other.Element},
	}}
	wantFrame(t, "wrong-page ack", w.nextRaw(), meeting.EncodeAck(ack))
	loads := h.st.ElementLoads()
	if len(loads) != 1 || strings.Join(loads[0], ",") != "x1" {
		t.Fatalf("element loads %v, want [[x1]]", loads)
	}
	if got := h.st.PageLoads(); len(got) != 1 {
		t.Fatalf("page loads %v: the recall must not load page 2", got)
	}
}

// TestSweep: residency (Meetings.sweep): a page leaves memory once idle with no subscriber, no
// answer in progress and nothing unpersisted; it is read again on its next subscribe.
func TestSweep(t *testing.T) {
	idle := testOptions().PageIdle
	cases := []struct {
		name     string
		setup    func(h *harness) (cleanup func())
		at       time.Duration
		unloaded bool
	}{
		{"idle", func(h *harness) func() { return nil }, idle, true},
		{"not idle yet", func(h *harness) func() { return nil }, idle - time.Millisecond, false},
		{"subscribed", func(h *harness) func() {
			c := h.connect("mod")
			c.subscribed(page1)
			return nil
		}, 3 * idle, false},
		{"unpersisted", func(h *harness) func() {
			c := h.connect("writer2")
			c.send(commitText("tx-u", page1, createChange("u1", "b9")))
			c.quiet("before the COMMIT")
			c.sess.Leave()
			waitPeers(h.t, h, 0)
			return nil
		}, 3 * idle, false},
		{"answer in progress", func(h *harness) func() {
			c := h.join("mod")
			c.hello()
			c.peer.HoldPages(true)
			c.subscribe(page1)
			meetingtest.Eventually(h.t, "the held answer", func() bool { return c.peer.PageAnswers() == 1 })
			c.sess.Leave()
			waitPeers(h.t, h, 0)
			return c.peer.ReleasePages
		}, 3 * idle, false},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t)
			seedPage1(h)
			w := h.connect("writer")
			w.subscribed(page1)
			w.sess.Leave()
			waitPeers(t, h, 0)
			cleanup := tc.setup(h)
			h.reg.Sweep(h.ctx, t0.Add(tc.at))
			if cleanup != nil {
				cleanup()
			}
			r := h.connect("viewer")
			r.subscribed(page1)
			loads := len(h.st.PageLoads())
			if tc.unloaded && loads != 2 {
				t.Fatalf("page loads %d: the idle page was not unloaded", loads)
			}
			if !tc.unloaded && loads != 1 {
				t.Fatalf("page loads %d: the page was unloaded", loads)
			}
		})
	}
}

// TestSweepLRU: above maxResidentElements the least recently used eligible pages leave first,
// whatever order they became resident in.
func TestSweepLRU(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.MaxResidentElements = 4 })
	seedPage1(h)
	h.st.Seed(mID, 6, storedRect("q1", page2, "writer", 6, "a0", false))
	a := h.connect("writer")
	b := h.connect("writer2")
	a.subscribed(page2)
	b.subscribed(page1)
	b.sess.Leave()
	waitPeers(t, h, 1)
	h.clk.Advance(time.Second)
	a.sess.Leave()
	waitPeers(t, h, 0)
	// The first sweep drops page1's old tombstone (the horizon), so page1 holds 4 elements (last used
	// first) and page2 1: 5 > 4, page1 leaves; then 1 <= 4.
	h.reg.Sweep(h.ctx, h.clk.Now())
	r := h.connect("viewer")
	r.subscribed(page2)
	r.subscribed(page1)
	got := h.st.PageLoads()
	want := []string{mID + "/" + page2, mID + "/" + page1, mID + "/" + page1}
	if strings.Join(got, " ") != strings.Join(want, " ") {
		t.Fatalf("page loads %v, want %v", got, want)
	}
}

// TestLoadTimeout: a read that hangs (a Postgres connection gone without an RST) ends after
// LoadTimeout like any failed read: storage-unavailable and 4006 for a page, a 4006 load error for
// the meeting.
func TestLoadTimeout(t *testing.T) {
	short := func(o *meeting.Options) { o.LoadTimeout = 100 * time.Millisecond }
	t.Run("page", func(t *testing.T) {
		h := newHarness(t, short)
		seedPage1(h)
		w := h.connect("writer")
		release := h.st.GatePages()
		defer release()
		w.subscribe(page1)
		wantFrame(t, "load timeout", w.nextRaw(),
			[]byte(`{"t":"error","code":"storage-unavailable","message":"the page could not be loaded; changes are kept by the client and sent again later"}`))
		if code, _ := w.peer.WaitClosed(t); code != meeting.CloseUnavailable {
			t.Fatalf("closed %d, want 4006", code)
		}
	})
	t.Run("meeting", func(t *testing.T) {
		h := newHarness(t, short)
		release := h.st.GateShell()
		defer release()
		if le := joinErr(t, h, "writer"); le.CloseCode != meeting.CloseUnavailable {
			t.Fatalf("load error %+v, want 4006", le)
		}
	})
}
