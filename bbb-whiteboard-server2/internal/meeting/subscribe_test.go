package meeting_test

import (
	"fmt"
	"testing"

	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
)

// seedPage1 is a page an earlier run left: two writer elements, one of the presenter, one of the
// moderator and a tombstone, seqs 1 to 5.
func seedPage1(h *harness) []model.Stored {
	rows := []model.Stored{
		storedRect("e1", page1, "writer", 1, "a1", false),
		storedRect("e2", page1, "writer", 2, "a2", false),
		storedRect("e3", page1, "presenter", 3, "a3", false),
		storedRect("e4", page1, "mod", 4, "a4", false),
		storedRect("t5", page1, "writer", 5, "a5", true),
	}
	h.st.Seed(mID, 5, rows...)
	return rows
}

// TestSubscribeAnswers: the three answers of subscribeAnswer (M6-SPEC 1.1 item 1) at the
// announced seq: full (no sinceSeq, ahead), empty (sinceSeq = seq), since (sinceSeq below seq:
// tombstones included, a fractional sinceSeq compared as JavaScript does).
func TestSubscribeAnswers(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		rows := seedPage1(h)
		live := rows[:4]
		c := h.connect("writer")
		cases := []struct {
			name, msg string
			want      []byte
		}{
			{"no sinceSeq", fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1), pageFrame(page1, 5, true, true, live)},
			{"negative sinceSeq", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":-1}`, page1), pageFrame(page1, 5, true, true, live)},
			{"string sinceSeq", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":"2"}`, page1), pageFrame(page1, 5, true, true, live)},
			{"ahead", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":9}`, page1), pageFrame(page1, 5, true, true, live)},
			{"equal", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":5}`, page1), pageFrame(page1, 5, false, true, nil)},
			{"since", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":2}`, page1), pageFrame(page1, 5, false, true, rows[2:])},
			{"since zero", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":0}`, page1), pageFrame(page1, 5, false, true, rows)},
			{"fraction", fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":1.5}`, page1), pageFrame(page1, 5, false, true, rows[1:])},
			{"empty page", fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page2), pageFrame(page2, 5, true, true, nil)},
		}
		for _, tc := range cases {
			c.send(tc.msg)
			wantFrame(t, tc.name, c.nextRaw(), tc.want)
		}
	})
}

// TestSubscribeHorizon: a sinceSeq below the page's horizon (tombstones that left) answers full.
func TestSubscribeHorizon(t *testing.T) {
	h := newHarness(t)
	rows := seedPage1(h)
	h.st.SetHorizon(mID, page1, 3)
	c := h.connect("writer")
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":2}`, page1))
	wantFrame(t, "below the horizon", c.nextRaw(), pageFrame(page1, 5, true, true, rows[:4]))
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":3}`, page1))
	wantFrame(t, "at the horizon", c.nextRaw(), pageFrame(page1, 5, false, true, rows[3:]))
}

// TestSubscribeChunks: pageChunkSize elements per frame, the last complete:true, all at the same
// seq and full flag.
func TestSubscribeChunks(t *testing.T) {
	h := newHarness(t, func(o *meeting.Options) { o.PageChunkSize = 2 })
	rows := seedPage1(h)
	c := h.connect("writer")
	c.subscribe(page1)
	wantFrame(t, "chunk 1", c.nextRaw(), pageFrame(page1, 5, true, false, rows[0:2]))
	wantFrame(t, "chunk 2", c.nextRaw(), pageFrame(page1, 5, true, true, rows[2:4]))
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":0}`, page1))
	wantFrame(t, "since chunk 1", c.nextRaw(), pageFrame(page1, 5, false, false, rows[0:2]))
	wantFrame(t, "since chunk 2", c.nextRaw(), pageFrame(page1, 5, false, false, rows[2:4]))
	wantFrame(t, "since chunk 3", c.nextRaw(), pageFrame(page1, 5, false, true, rows[4:5]))
	c.quiet("after the answers")
}

// TestSubscribeAnnouncesCommitted: a page answer announces min(lastSeq, persisted) and holds the
// page as it was at that seq (an element whose newer version is not committed is sent in its
// committed version; one with no committed version is not sent). The newer writes follow as
// elements once committed.
func TestSubscribeAnnouncesCommitted(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		e1 := storedRect("e1", page1, "writer", 1, "a1", false)
		h.st.Seed(mID, 1, e1)
		w := h.connect("writer")
		w.subscribed(page1)
		w.send(commitText("tx-1", page1, patchChange("e1", 1, `{"x":5}`), createChange("e2", "a2")))
		w.quiet("before the COMMIT")

		r := h.connect("viewer")
		r.subscribe(page1)
		wantFrame(t, "full answer", r.nextRaw(), pageFrame(page1, 1, true, true, []model.Stored{e1}))
		r.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":0}`, page1))
		wantFrame(t, "since answer", r.nextRaw(), pageFrame(page1, 1, false, true, []model.Stored{e1}))
		r.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":1}`, page1))
		wantFrame(t, "empty answer", r.nextRaw(), pageFrame(page1, 1, false, true, nil))
		// The client is ahead of what is committed: a full answer at the committed seq.
		r.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q,"sinceSeq":3}`, page1))
		wantFrame(t, "ahead answer", r.nextRaw(), pageFrame(page1, 1, true, true, []model.Stored{e1}))

		h.st.PersistAll()
		f := r.next()
		if f["t"] != "elements" || num(f, "seq") != 3 {
			t.Fatalf("after the COMMIT the reader got %v", f)
		}
		wantIDs(t, "released", f, "e1", "e2")
		if v := f["elements"].([]any)[0].(map[string]any)["x"]; fmt.Sprint(v) != "5" {
			t.Fatalf("e1 released without the patch: x=%v", v)
		}
		r.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
		g := r.next()
		if num(g, "seq") != 3 || g["full"] != true {
			t.Fatalf("answer after the COMMIT %v", g)
		}
		wantIDs(t, "full after the COMMIT", g, "e1", "e2")
	})
}

// TestFullAnswersShared: every socket that sees the whole page gets the same full answer; a
// restricted viewer (hideViewersAnnotation) gets its own.
func TestFullAnswersShared(t *testing.T) {
	h := newHarness(t)
	snap := baseSnapshot()
	snap.HideViewersAnnotation = true
	h.snaps.Set(mID, snap)
	rows := seedPage1(h)
	a := h.connect("writer")
	b := h.connect("mod")
	v := h.connect("viewer")
	a.subscribe(page1)
	b.subscribe(page1)
	v.subscribe(page1)
	want := pageFrame(page1, 5, true, true, rows[:4])
	wantFrame(t, "writer", a.nextRaw(), want)
	wantFrame(t, "mod", b.nextRaw(), want)
	// The locked viewer sees the presenter's and the moderator's elements only.
	wantFrame(t, "locked viewer", v.nextRaw(), pageFrame(page1, 5, true, true, []model.Stored{rows[2], rows[3]}))
	if n := h.st.Calls("LoadPage"); n != 1 {
		t.Fatalf("LoadPage ran %d times for one page, want 1", n)
	}
}
