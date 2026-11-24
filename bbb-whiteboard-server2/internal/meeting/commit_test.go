package meeting_test

import (
	"fmt"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

func memoryModes(t *testing.T, run func(t *testing.T, mod func(*meeting.Options))) {
	for _, mode := range []struct {
		name    string
		enabled bool
	}{{"memory", true}, {"rows", false}} {
		t.Run(mode.name, func(t *testing.T) {
			run(t, func(o *meeting.Options) { o.MemoryEnabled = mode.enabled })
		})
	}
}

// TestWelcome: {"t":"welcome","userId","seq","permissions"}, seq min(lastSeq, persisted), the
// permissions of the access mirror (the snapshot, then the identity for a user akka did not list).
func TestWelcome(t *testing.T) {
	h := newHarness(t)
	h.st.Seed(mID, 7, storedRect("old", page1, "writer", 7, "a0", false))
	cases := []struct {
		user string
		want model.Permissions
	}{
		{"writer", model.Permissions{CanWrite: true}},
		{"viewer", model.Permissions{}},
		{"presenter", model.Permissions{CanWrite: true, CanEditOthers: true}},
		{"mod", model.Permissions{CanWrite: true, CanEditOthers: true}},
		// Not in the snapshot: EnsureUser from the headers, a viewer without write access.
		{"guest", model.Permissions{}},
	}
	for _, c := range cases {
		cl := h.join(c.user)
		cl.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, cl.clientID))
		wantFrame(t, "welcome of "+c.user, cl.nextRaw(), meeting.EncodeWelcome(c.user, 7, c.want))
	}
	if n := h.st.Calls("EnsureMeeting"); n != 1 {
		t.Errorf("EnsureMeeting ran %d times for one meeting, want 1", n)
	}
	if seq, ok := h.st.PersistedSeq(mID); !ok || seq != 7 {
		t.Errorf("SetPersisted after the load: %d %v, want 7", seq, ok)
	}

	// An uncommitted write does not raise the seq a welcome announces.
	w := h.connect("writer")
	w.subscribed(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.quiet("before the flush")
	late := h.join("writer2")
	late.send(`{"t":"hello","protocol":1,"clientId":"late"}`)
	wantFrame(t, "welcome before the flush", late.nextRaw(), meeting.EncodeWelcome("writer2", 7, model.Permissions{CanWrite: true}))
	h.st.PersistAll()
	if f := w.next(); f["t"] != "ack" {
		t.Fatalf("expected the ack, got %v", f)
	}
	late.send(`{"t":"hello","protocol":1,"clientId":"late"}`)
	wantFrame(t, "welcome after the flush", late.nextRaw(), meeting.EncodeWelcome("writer2", 8, model.Permissions{CanWrite: true}))
}

// TestCommitReleasedAfterPersisted: the ack and the elements wait for the COMMIT (B2B3-SPEC 2 item
// 2); then the author gets its ack, a reader the shared elements frame, and the commit is published.
func TestCommitReleasedAfterPersisted(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		w := h.connect("writer")
		r := h.connect("viewer")
		w.subscribed(page1)
		r.subscribed(page1)

		changes := []string{createChange("e1", "a1"), createChange("e2", "a2")}
		w.send(commitText("tx-1", page1, changes...))
		w.quiet("no ack before the COMMIT")
		if got := r.peer.Unread(); len(got) > 0 {
			t.Fatalf("a reader got frames before the COMMIT: %s", joinFrames(got))
		}
		if got := h.pub.Named(akka.Committed); len(got) > 0 {
			t.Fatalf("published before the COMMIT: %+v", got)
		}

		ref := h.refBoard()
		out := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, changes...))

		writes := h.st.Writes()
		if len(writes) != 1 {
			t.Fatalf("store writes %d, want 1", len(writes))
		}
		wr := writes[0]
		if wr.MeetingID != mID || wr.Seq != 2 || len(wr.Rows) != 2 {
			t.Fatalf("write %+v, want meeting %s seq 2 with 2 rows", wr, mID)
		}
		for i, s := range out.Written {
			want := store.Row{ElementID: idsOf(out.Written)[i], PageID: page1, Seq: s.Seq, Version: 1, VersionNonce: 1001 + int64(i),
				CreatedBy: "writer", UpdatedBy: "writer", JSON: model.AppendJSON(nil, map[string]any(s.Element))}
			got := wr.Rows[i]
			if got.ElementID != want.ElementID || got.PageID != want.PageID || got.Seq != want.Seq || got.Version != want.Version ||
				got.VersionNonce != want.VersionNonce || got.IsDeleted || got.CreatedBy != want.CreatedBy || got.UpdatedBy != want.UpdatedBy ||
				string(got.JSON) != string(want.JSON) {
				t.Fatalf("row %d\n got %+v\nwant %+v", i, got, want)
			}
		}

		h.st.PersistAll()
		wantFrame(t, "author", w.nextRaw(), meeting.EncodeAck(out.Ack))
		wantFrame(t, "reader", r.nextRaw(), elementsFrame(page1, out.Written))

		pubs := h.pub.WaitNamed(t, akka.Committed, 1)
		wantBody := fmt.Sprintf(`{"pageId":%q,"userId":"writer","seq":2,"elements":[%s,%s]}`, page1,
			model.AppendJSON(nil, map[string]any(out.Written[0].Element)), model.AppendJSON(nil, map[string]any(out.Written[1].Element)))
		if pubs[0].MeetingID != mID || string(pubs[0].Body) != wantBody {
			t.Fatalf("published %s %s\nwant %s", pubs[0].MeetingID, pubs[0].Body, wantBody)
		}
		w.quiet("one ack")
		r.quiet("one elements frame")
	})
}

// TestReleaseOrder: one flush releasing three commits of two authors is one batch (src/batch.ts):
// a reader gets one shared frame; each author the others' elements and its own acks interleaved in
// seq order; the commits are published in seq order.
func TestReleaseOrder(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w2 := h.connect("writer2")
	r := h.connect("viewer")
	for _, c := range []*client{w, w2, r} {
		c.subscribed(page1)
	}
	ref := h.refBoard()
	steps := []struct {
		c      *client
		tx, id string
	}{{w, "tx-1", "e1"}, {w2, "tx-2", "e2"}, {w, "tx-3", "e3"}}
	var outs []model.CommitOutcome
	for i, s := range steps {
		change := createChange(s.id, fmt.Sprintf("a%d", i+1))
		s.c.send(commitText(s.tx, page1, change))
		s.c.quiet("before the COMMIT")
		outs = append(outs, ref.Commit(s.c.user, s.c.clientID, s.tx, page1, changesOf(t, change)))
	}
	if got := r.peer.Unread(); len(got) > 0 {
		t.Fatalf("reader got frames before the COMMIT: %s", joinFrames(got))
	}
	h.st.PersistAll()

	all := append(append(append([]model.Stored{}, outs[0].Written...), outs[1].Written...), outs[2].Written...)
	wantFrame(t, "reader", r.nextRaw(), elementsFrame(page1, all))
	wantFrame(t, "writer 1", w.nextRaw(), meeting.EncodeAck(outs[0].Ack))
	wantFrame(t, "writer 2", w.nextRaw(), elementsFrame(page1, outs[1].Written))
	wantFrame(t, "writer 3", w.nextRaw(), meeting.EncodeAck(outs[2].Ack))
	wantFrame(t, "writer2 1", w2.nextRaw(), elementsFrame(page1, outs[0].Written))
	wantFrame(t, "writer2 2", w2.nextRaw(), meeting.EncodeAck(outs[1].Ack))
	wantFrame(t, "writer2 3", w2.nextRaw(), elementsFrame(page1, outs[2].Written))

	pubs := h.pub.WaitNamed(t, akka.Committed, 3)
	for i, want := range []struct {
		seq  int64
		user string
	}{{1, "writer"}, {2, "writer2"}, {3, "writer"}} {
		f := decodeFrame(t, pubs[i].Body)
		if num(f, "seq") != want.seq || f["userId"] != want.user {
			t.Fatalf("publish %d: %s, want seq %d by %s", i, pubs[i].Body, want.seq, want.user)
		}
	}
	for _, c := range []*client{w, w2, r} {
		c.quiet("after the batch")
	}
}

// TestPartialPersist: only what is committed is released; the rest waits for its own flush.
func TestPartialPersist(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	r := h.connect("viewer")
	w.subscribed(page1)
	r.subscribed(page1)
	ref := h.refBoard()
	c1, c2 := createChange("e1", "a1"), createChange("e2", "a2")
	w.send(commitText("tx-1", page1, c1))
	w.send(commitText("tx-2", page1, c2))
	w.quiet("before the COMMIT")
	o1 := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c1))
	o2 := ref.Commit("writer", w.clientID, "tx-2", page1, changesOf(t, c2))

	h.st.PersistThrough(mID, 1)
	wantFrame(t, "first ack", w.nextRaw(), meeting.EncodeAck(o1.Ack))
	wantFrame(t, "first elements", r.nextRaw(), elementsFrame(page1, o1.Written))
	w.quiet("tx-2 not committed yet")
	r.quiet("e2 not committed yet")
	if n := len(h.pub.Named(akka.Committed)); n != 1 {
		t.Fatalf("published %d commits, want 1", n)
	}

	h.st.PersistAll()
	wantFrame(t, "second ack", w.nextRaw(), meeting.EncodeAck(o2.Ack))
	wantFrame(t, "second elements", r.nextRaw(), elementsFrame(page1, o2.Written))
}

// TestAuthorAndPages: an author not subscribed to the page still gets its ack (and nothing else);
// a socket subscribed to another page gets nothing.
func TestAuthorAndPages(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	other := h.connect("viewer")
	reader := h.connect("mod")
	other.subscribed(page2)
	reader.subscribed(page1)
	ref := h.refBoard()
	c := createChange("e1", "a1")
	w.send(commitText("tx-1", page1, c))
	w.quiet("before the COMMIT")
	out := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c))
	h.st.PersistAll()
	wantFrame(t, "author", w.nextRaw(), meeting.EncodeAck(out.Ack))
	wantFrame(t, "reader", reader.nextRaw(), elementsFrame(page1, out.Written))
	w.quiet("only the ack")
	other.quiet("another page")
}

// TestRefusals: too many changes, then rate limited, are answered at once at sentSeq (which never
// announces an element not yet sent), without a write; a rate-limited clearPage is an empty ack.
func TestRefusals(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.MaxChangesPerCommit = 2 })
	w := h.connect("writer")
	w.subscribed(page1)
	ref := h.refBoard()
	c1 := createChange("e1", "a1")
	w.send(commitText("tx-1", page1, c1))
	w.quiet("before the COMMIT")
	o1 := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c1))

	many := []string{createChange("m1", "b1"), createChange("m2", "b2"), createChange("m3", "b3")}
	w.send(commitText("tx-2", page1, many...))
	wantFrame(t, "too many changes", w.nextRaw(), meeting.EncodeRefusal("tx-2", changesOf(t, many...), "too-many-changes", 0))
	w.sendRateLimited(commitText("tx-3", page1, createChange("r1", "c1")))
	wantFrame(t, "rate limited", w.nextRaw(), meeting.EncodeRefusal("tx-3", changesOf(t, createChange("r1", "c1")), "rate-limited", 0))
	w.sendRateLimited(fmt.Sprintf(`{"t":"clearPage","txId":"tx-4","pageId":%q}`, page1))
	wantFrame(t, "rate limited clearPage", w.nextRaw(), []byte(`{"t":"ack","txId":"tx-4","seq":0,"results":[]}`))
	if n := len(h.st.Writes()); n != 1 {
		t.Fatalf("refused commits wrote: %d writes, want 1", n)
	}

	h.st.PersistAll()
	wantFrame(t, "ack of tx-1", w.nextRaw(), meeting.EncodeAck(o1.Ack))
	w.sendRateLimited(commitText("tx-5", page1, createChange("r2", "c2")))
	wantFrame(t, "rate limited after the release", w.nextRaw(), meeting.EncodeRefusal("tx-5", changesOf(t, createChange("r2", "c2")), "rate-limited", 1))
}

// TestOverloaded: past maxQueuedRows a commit or clearPage gets error storage-unavailable and the
// socket is closed with 4006, without an ack or a write; too many changes is checked first.
func TestOverloaded(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.MaxChangesPerCommit = 1 })
	h.st.SetOverloaded(true)
	wantErr := []byte(`{"t":"error","code":"storage-unavailable","message":"changes are kept by the client and sent again later"}`)

	refused := h.connect("writer2")
	many := []string{createChange("m1", "b1"), createChange("m2", "b2")}
	refused.send(commitText("tx-0", page1, many...))
	wantFrame(t, "too many before overloaded", refused.nextRaw(), meeting.EncodeRefusal("tx-0", changesOf(t, many...), "too-many-changes", 0))

	for _, msg := range []string{
		commitText("tx-1", page1, createChange("e1", "a1")),
		fmt.Sprintf(`{"t":"clearPage","txId":"tx-2","pageId":%q}`, page1),
	} {
		w := h.join("writer")
		w.hello()
		w.send(msg)
		wantFrame(t, "overloaded", w.nextRaw(), wantErr)
		code, reason := w.peer.WaitClosed(t)
		if code != meeting.CloseUnavailable || reason != "storage unavailable" {
			t.Fatalf("closed %d %q, want 4006 storage unavailable", code, reason)
		}
	}
	if n := len(h.st.Writes()); n != 0 {
		t.Fatalf("overloaded commits wrote %d times", n)
	}
	if _, _, closed := refused.peer.Closed(); closed {
		t.Fatalf("the too-many-changes socket was closed")
	}
}

// TestDuplicateResend: a re-sent txId is answered from memory with the remembered ack, without a
// write or a publish; while the original is not committed the duplicate's ack waits behind it.
func TestDuplicateResend(t *testing.T) {
	t.Run("after the release", func(t *testing.T) {
		h := newHarness(t)
		w := h.connect("writer")
		r := h.connect("viewer")
		w.subscribed(page1)
		r.subscribed(page1)
		ref := h.refBoard()
		c := createChange("e1", "a1")
		out := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c))
		w.send(commitText("tx-1", page1, c))
		w.quiet("before the COMMIT")
		h.st.PersistAll()
		ack := meeting.EncodeAck(out.Ack)
		wantFrame(t, "ack", w.nextRaw(), ack)
		wantFrame(t, "reader", r.nextRaw(), elementsFrame(page1, out.Written))

		w.send(commitText("tx-1", page1, c))
		wantFrame(t, "duplicate ack", w.nextRaw(), ack)
		r.quiet("a duplicate sends no elements")
		if n := len(h.st.Writes()); n != 1 {
			t.Fatalf("the duplicate wrote: %d writes", n)
		}
		if n := len(h.pub.Named(akka.Committed)); n != 1 {
			t.Fatalf("the duplicate was published: %d", n)
		}
	})
	t.Run("before the release", func(t *testing.T) {
		h := newHarness(t)
		w := h.connect("writer")
		r := h.connect("viewer")
		w.subscribed(page1)
		r.subscribed(page1)
		ref := h.refBoard()
		c := createChange("e1", "a1")
		out := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c))
		w.send(commitText("tx-1", page1, c))
		w.send(commitText("tx-1", page1, c))
		w.quiet("the duplicate's ack must not overtake the original's elements")
		h.st.PersistAll()
		ack := meeting.EncodeAck(out.Ack)
		wantFrame(t, "ack", w.nextRaw(), ack)
		wantFrame(t, "late duplicate ack", w.nextRaw(), ack)
		wantFrame(t, "reader", r.nextRaw(), elementsFrame(page1, out.Written))
		r.quiet("elements once")
		w.quiet("two acks")
	})
}

// TestAllRejectedWaits: a commit whose changes were all rejected wrote nothing; its ack (at the
// board's seq) still waits until that seq is committed (design decision 5), then comes alone.
func TestAllRejectedWaits(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w.subscribed(page1)
	ref := h.refBoard()
	c1 := createChange("e1", "a1")
	o1 := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c1))
	w.send(commitText("tx-1", page1, c1))
	// A patch of an unknown element: rejected unknown-element, nothing written, ack at seq 1.
	bad := patchChange("nope", 1, `{"x":5}`)
	o2 := ref.Commit("writer", w.clientID, "tx-2", page1, changesOf(t, bad))
	if len(o2.Written) != 0 || o2.Ack.Seq != 1 {
		t.Fatalf("test setup: the rejected commit wrote %d at seq %d", len(o2.Written), o2.Ack.Seq)
	}
	w.send(commitText("tx-2", page1, bad))
	w.quiet("the empty ack at seq 1 must not overtake e1")
	h.st.PersistAll()
	wantFrame(t, "ack 1", w.nextRaw(), meeting.EncodeAck(o1.Ack))
	wantFrame(t, "ack 2", w.nextRaw(), meeting.EncodeAck(o2.Ack))
}

// TestClearPage: tombstones of what the user may edit, as one commit, released after the COMMIT.
func TestClearPage(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w2 := h.connect("writer2")
	r := h.connect("viewer")
	for _, c := range []*client{w, w2, r} {
		c.subscribed(page1)
	}
	ref := h.refBoard()
	c1 := []string{createChange("e1", "a1"), createChange("e2", "a2")}
	c2 := createChange("e3", "a3")
	ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c1...))
	ref.Commit("writer2", w2.clientID, "tx-2", page1, changesOf(t, c2))
	w.send(commitText("tx-1", page1, c1...))
	w.quiet("before the COMMIT")
	w2.send(commitText("tx-2", page1, c2))
	w2.quiet("before the COMMIT")
	h.st.PersistAll()
	for _, c := range []*client{w, w2, r} {
		c.sync()
	}

	out := ref.ClearPage("writer", w.clientID, "tx-9", page1)
	if len(out.Written) != 2 {
		t.Fatalf("test setup: clearPage wrote %d", len(out.Written))
	}
	w.send(fmt.Sprintf(`{"t":"clearPage","txId":"tx-9","pageId":%q}`, page1))
	w.quiet("before the COMMIT")
	h.st.PersistAll()
	wantFrame(t, "clearPage ack", w.nextRaw(), meeting.EncodeAck(out.Ack))
	wantFrame(t, "reader", r.nextRaw(), elementsFrame(page1, out.Written))
	wantFrame(t, "other writer", w2.nextRaw(), elementsFrame(page1, out.Written))
	f := decodeFrame(t, elementsFrame(page1, out.Written))
	for _, e := range f["elements"].([]any) {
		if e.(map[string]any)["isDeleted"] != true {
			t.Fatalf("clearPage wrote a live element: %v", e)
		}
	}
}

// TestRepairExtra: the elements an index repair changed beside the commit's own reach the author
// in a second frame after its ack ({pageId, seq: ack seq, by: author}, connection.ts enqueue); the
// readers get everything written in one frame.
func TestRepairExtra(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		// A row with an index that is not a valid fractional key: the next write on the page repairs it.
		h.st.Seed(mID, 1, storedRect("e1", page1, "writer", 1, "!!", false))
		w2 := h.connect("writer2")
		r := h.connect("viewer")
		w2.subscribed(page1)
		r.subscribed(page1)
		w2.send(commitText("tx-2", page1, createChange("e2", "a2")))
		w2.quiet("before the COMMIT")
		h.st.PersistAll()

		ack := w2.next()
		if ack["t"] != "ack" || ack["txId"] != "tx-2" || num(ack, "seq") != 3 {
			t.Fatalf("ack %v, want tx-2 at seq 3", ack)
		}
		extra := w2.next()
		if extra["t"] != "elements" || extra["pageId"] != page1 || num(extra, "seq") != 3 || extra["by"] != "writer2" {
			t.Fatalf("repair frame %v, want elements at seq 3 by writer2", extra)
		}
		wantIDs(t, "repair frame", extra, "e1")
		if idx := extra["elements"].([]any)[0].(map[string]any)["index"]; idx == "!!" {
			t.Fatalf("e1 not re-indexed: %v", idx)
		}
		f := r.next()
		if f["t"] != "elements" || num(f, "seq") != 3 {
			t.Fatalf("reader got %v", f)
		}
		wantIDs(t, "reader", f, "e2", "e1")
		w2.quiet("ack and the repair only")
	})
}

// TestSlowConsumer: a peer with more than maxBufferedBytes queued is closed with 4009 instead of
// getting elements; the others are served.
func TestSlowConsumer(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.MaxBufferedBytes = 1000 })
	w := h.connect("writer")
	slow := h.connect("viewer")
	fine := h.connect("mod")
	for _, c := range []*client{w, slow, fine} {
		c.subscribed(page1)
	}
	slow.peer.SetQueuedBytes(1001)
	fine.peer.SetQueuedBytes(1000)
	ref := h.refBoard()
	c := createChange("e1", "a1")
	out := ref.Commit("writer", w.clientID, "tx-1", page1, changesOf(t, c))
	w.send(commitText("tx-1", page1, c))
	w.quiet("before the COMMIT")
	h.st.PersistAll()
	wantFrame(t, "author", w.nextRaw(), meeting.EncodeAck(out.Ack))
	wantFrame(t, "reader at the limit", fine.nextRaw(), elementsFrame(page1, out.Written))
	code, reason := slow.peer.WaitClosed(t)
	if code != meeting.CloseSlowConsumer || reason != "slow consumer" {
		t.Fatalf("slow peer closed %d %q, want 4009 slow consumer", code, reason)
	}
	if got := slow.peer.Unread(); len(got) > 0 {
		t.Fatalf("the slow peer got %s", joinFrames(got))
	}
}

// TestStorageFailed: each socket of the meeting gets the storage-unavailable error (index.ts), the
// sockets stay open; a meeting not loaded here is ignored.
func TestStorageFailed(t *testing.T) {
	h := newHarness(t)
	a := h.connect("writer")
	b := h.connect("viewer")
	h.reg.StorageFailed([]string{mID, "not-loaded"})
	want := []byte(`{"t":"error","code":"storage-unavailable","message":"changes are kept and retried"}`)
	wantFrame(t, "writer", a.nextRaw(), want)
	wantFrame(t, "viewer", b.nextRaw(), want)
	if _, _, closed := a.peer.Closed(); closed {
		t.Fatalf("StorageFailed closed a socket")
	}
}

// TestPublishCommitsOff: events.publishCommits false publishes nothing.
func TestPublishCommitsOff(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.PublishCommits = false })
	w := h.connect("writer")
	w.subscribed(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.quiet("before the COMMIT")
	h.st.PersistAll()
	if f := w.next(); f["t"] != "ack" {
		t.Fatalf("expected the ack, got %v", f)
	}
	w.quiet("after the ack")
	if got := h.pub.Named(akka.Committed); len(got) > 0 {
		t.Fatalf("published with publishCommits off: %+v", got)
	}
}

// TestPostAfterLeave: Post after Leave is ErrClosed; Leave twice is fine; the peer count drops.
func TestPostAfterLeave(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	h.connect("viewer")
	if n := h.reg.Peers(); n != 2 {
		t.Fatalf("Peers %d, want 2", n)
	}
	if n := h.reg.Meetings(); n != 1 {
		t.Fatalf("Meetings %d, want 1", n)
	}
	w.sess.Leave()
	w.sess.Leave()
	err := w.sess.Post(h.ctx, meeting.Inbound{Msg: w.decode(`{"t":"hello","protocol":1,"clientId":"x"}`)})
	if err != meeting.ErrClosed {
		t.Fatalf("Post after Leave: %v, want ErrClosed", err)
	}
	waitPeers(t, h, 1)
}

func waitPeers(t *testing.T, h *harness, n int) {
	t.Helper()
	deadline := 0
	for h.reg.Peers() != n {
		deadline++
		if deadline > 5000 {
			t.Fatalf("Peers %d, want %d", h.reg.Peers(), n)
		}
		sleepMs(1)
	}
}

// TestRefusalAtLoadedSeq: a loaded meeting starts with sentSeq at its lastSeq (fromRows and
// fromShell), so a refusal right after the load announces it.
func TestRefusalAtLoadedSeq(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		seedPage1(h)
		w := h.connect("writer")
		c := createChange("r1", "c1")
		w.sendRateLimited(commitText("tx-1", page1, c))
		wantFrame(t, "refusal", w.nextRaw(), meeting.EncodeRefusal("tx-1", changesOf(t, c), "rate-limited", 5))
	})
}
