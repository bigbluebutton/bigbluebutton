package meeting_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
)

func perms(canWrite, canEditOthers, hideOthers bool) []byte {
	return meeting.EncodePermissions(model.Permissions{CanWrite: canWrite, CanEditOthers: canEditOthers, HideOthers: hideOthers})
}

// TestPresenterAssigned: the new presenter gains, the old one loses; only changed permissions are
// sent (refreshPermissions).
func TestPresenterAssigned(t *testing.T) {
	h := newHarness(t)
	p := h.connect("presenter")
	v := h.connect("viewer")
	w := h.connect("writer")
	h.route(akka.PresenterAssigned, map[string]any{"presenterId": "viewer"})
	wantFrame(t, "new presenter", v.nextRaw(), perms(true, true, false))
	wantFrame(t, "old presenter", p.nextRaw(), perms(false, false, false))
	w.quiet("unchanged permissions are not sent")
	v.quiet("one permissions frame")
}

// TestWriteAccess: whiteboardWriteAccess === true grants; anything else revokes.
func TestWriteAccess(t *testing.T) {
	h := newHarness(t)
	v := h.connect("viewer")
	h.route(akka.WriteAccess, map[string]any{"userId": "viewer", "whiteboardWriteAccess": true})
	wantFrame(t, "granted", v.nextRaw(), perms(true, false, false))
	h.route(akka.WriteAccess, map[string]any{"userId": "viewer", "whiteboardWriteAccess": "true"})
	wantFrame(t, "a string is not true", v.nextRaw(), perms(false, false, false))
	// A user not connected: nothing to send, no error.
	h.route(akka.WriteAccess, map[string]any{"userId": "nobody", "whiteboardWriteAccess": true})
	v.quiet("another user's change")
}

// TestRoleChanged: a writer made moderator may edit others' elements.
func TestRoleChanged(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	h.route(akka.RoleChanged, map[string]any{"userId": "writer", "role": "MODERATOR"})
	wantFrame(t, "moderator", w.nextRaw(), perms(true, true, false))
	h.route(akka.RoleChanged, map[string]any{"userId": "writer", "role": "VIEWER"})
	wantFrame(t, "viewer again", w.nextRaw(), perms(true, false, false))
}

// TestHideViewersAnnotation: lock settings and user locks change what a locked viewer sees: a
// permissions frame, then a full page answer (reason visibility) for each subscribed page, in
// subscription order; later elements are filtered for it.
func TestHideViewersAnnotation(t *testing.T) {
	memoryModes(t, func(t *testing.T, mod func(*meeting.Options)) {
		h := newHarness(t, mod)
		rows := seedPage1(h)
		v := h.connect("viewer")
		w := h.connect("writer")
		m := h.connect("mod")
		v.subscribed(page1)
		v.subscribed(page2)
		w.subscribed(page1)
		m.subscribed(page1)

		h.route(akka.LockSettings, map[string]any{"hideViewersAnnotation": true})
		wantFrame(t, "hidden permissions", v.nextRaw(), perms(false, false, true))
		wantFrame(t, "visibility page 1", v.nextRaw(), pageFrame(page1, 5, true, true, []model.Stored{rows[2], rows[3]}))
		wantFrame(t, "visibility page 2", v.nextRaw(), pageFrame(page2, 5, true, true, nil))
		w.quiet("not locked: nothing changes")

		// A writer's element is not sent to the locked viewer; a moderator's is.
		w.send(commitText("tx-w", page1, createChange("w1", "a6")))
		w.quiet("before the COMMIT")
		h.st.PersistAll()
		if f := w.next(); f["t"] != "ack" {
			t.Fatalf("writer expected its ack, got %v", f)
		}
		if f := m.next(); f["t"] != "elements" {
			t.Fatalf("moderator expected the writer's elements, got %v", f)
		}
		m.send(commitText("tx-m", page1, createChange("m1", "a7")))
		m.quiet("before the COMMIT")
		h.st.PersistAll()
		if f := m.next(); f["t"] != "ack" {
			t.Fatalf("moderator expected its ack, got %v", f)
		}
		f := v.next()
		if f["t"] != "elements" || num(f, "seq") != 7 || f["by"] != "mod" {
			t.Fatalf("locked viewer got %v, want the moderator's element at seq 7", f)
		}
		wantIDs(t, "filtered", f, "m1")
		v.quiet("the writer's element is hidden")
		if f := w.next(); f["t"] != "elements" || f["by"] != "mod" {
			t.Fatalf("writer expected the moderator's elements, got %v", f)
		}

		// Unlocked: everything is visible again.
		h.route(akka.UserLocked, map[string]any{"userId": "viewer", "locked": false})
		wantFrame(t, "unlocked permissions", v.nextRaw(), perms(false, false, false))
		g := v.next()
		if g["t"] != "page" || g["full"] != true || num(g, "seq") != 7 {
			t.Fatalf("unlocked page answer %v", g)
		}
		wantIDs(t, "unlocked page", g, "e1", "e2", "e3", "e4", "w1", "m1")
		if g := v.next(); g["t"] != "page" || g["pageId"] != page2 {
			t.Fatalf("second page answer %v", g)
		}

		// A writer locked under hideViewersAnnotation is restricted too.
		h.route(akka.UserLocked, map[string]any{"userId": "writer", "locked": true})
		wantFrame(t, "locked writer", w.nextRaw(), perms(true, false, true))
		g = w.next()
		if g["t"] != "page" || g["full"] != true {
			t.Fatalf("locked writer page answer %v", g)
		}
		// Its own, the presenter's and the moderator's.
		wantIDs(t, "locked writer page", g, "e1", "e2", "e3", "e4", "w1", "m1")
		h.route(akka.UserLocked, map[string]any{"userId": "writer2", "locked": true})
		w.quiet("another user's lock")

		// Lock settings off: the locked writer sees everything again.
		h.route(akka.LockSettings, map[string]any{"hideViewersAnnotation": false})
		wantFrame(t, "settings off", w.nextRaw(), perms(true, false, false))
	})
}

// TestUserJoined: the access is updated from the event, then a fresh snapshot is requested and
// applied (the multi-user whiteboard gives write access without an event of its own).
func TestUserJoined(t *testing.T) {
	h := newHarness(t)
	n := h.connect("newbie")
	snap := baseSnapshot()
	snap.Users = append(snap.Users, akka.SnapshotUser{UserID: "newbie", Role: model.Viewer, WhiteboardWriteAccess: true})
	h.snaps.SetFresh(mID, snap)
	h.route(akka.UserJoined, map[string]any{"intId": "newbie", "role": "VIEWER", "presenter": false, "locked": false})
	wantFrame(t, "after the refresh", n.nextRaw(), perms(true, false, false))
	var fresh int
	for _, c := range h.snaps.Calls() {
		if c.Fresh {
			fresh++
			if c.MeetingID != mID {
				t.Fatalf("refresh for %s", c.MeetingID)
			}
		}
	}
	if fresh != 1 {
		t.Fatalf("fresh snapshot requests %d, want 1 (%+v)", fresh, h.snaps.Calls())
	}

	// The event's own fields apply even when the refresh fails.
	h.snaps.Fail(errors.New("no answer"))
	v := h.connect("viewer")
	h.route(akka.UserJoined, map[string]any{"intId": "viewer", "role": "VIEWER", "presenter": true, "locked": false})
	wantFrame(t, "from the event", v.nextRaw(), perms(true, true, false))
}

// TestUserLeft: every socket of the user is closed with 4002 "user left", the others stay.
func TestUserLeft(t *testing.T) {
	h := newHarness(t)
	a := h.connect("writer")
	b := h.connect("writer")
	other := h.connect("viewer")
	h.route(akka.UserLeft, map[string]any{"intId": "writer"})
	for _, c := range []*client{a, b} {
		code, reason := c.peer.WaitClosed(t)
		if code != meeting.CloseUserLeft || reason != "user left" {
			t.Fatalf("closed %d %q, want 4002 user left", code, reason)
		}
	}
	other.quiet("another user left")
	if _, _, closed := other.peer.Closed(); closed {
		t.Fatalf("another user's socket was closed")
	}
}

// TestMeetingEnded: MeetingEndingEvtMsg and MeetingDestroyedEvtMsg close every socket with 4003;
// the meeting is marked ended once its writes are committed and forgotten; a later Join is
// meetingEnded.
func TestMeetingEnded(t *testing.T) {
	for _, name := range []string{akka.MeetingEnding, akka.MeetingDestroyed} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			w := h.connect("writer")
			v := h.connect("viewer")
			w.subscribed(page1)
			w.send(commitText("tx-1", page1, createChange("e1", "a1")))
			w.quiet("before the COMMIT")
			h.route(name, map[string]any{})
			for _, c := range []*client{w, v} {
				code, reason := c.peer.WaitClosed(t)
				if code != meeting.CloseMeetingEnded || reason != "meeting ended" {
					t.Fatalf("closed %d %q, want 4003 meeting ended", code, reason)
				}
			}
			_, err := h.reg.Join(h.ctx, identity("mod"), meetingtest.NewPeer("mod"))
			var le *meeting.LoadError
			if !errors.As(err, &le) || le.Code != meeting.CodeMeetingEnded || le.CloseCode != meeting.CloseMeetingEnded || le.Message != "meeting ended" {
				t.Fatalf("Join after the end: %v, want meetingEnded 4003", err)
			}
			sleepMs(20)
			if n := h.st.Calls("MarkEnded"); n != 0 {
				t.Fatalf("MarkEnded before the queued write was committed")
			}
			h.st.PersistAll()
			meetingtest.Eventually(t, "MarkEnded", func() bool { return len(h.st.Ended()) == 1 })
			if got := h.st.Ended(); got[0] != mID {
				t.Fatalf("ended %v", got)
			}
			meetingtest.Eventually(t, "Forget", func() bool { return len(h.st.Forgotten()) == 1 })
			meetingtest.Eventually(t, "the meeting leaves the registry", func() bool { return h.reg.Meetings() == 0 })
			if err := w.sess.Post(h.ctx, meeting.Inbound{Msg: w.decode(`{"t":"hello","protocol":1,"clientId":"x"}`)}); err != meeting.ErrClosed {
				t.Fatalf("Post after the end: %v, want ErrClosed", err)
			}
		})
	}
}

// TestUnloadedMeetingIgnored: a meeting this process has not loaded ignores every event but a poll
// result (TestPollResultLoadsTheMeeting): no load, no end.
func TestUnloadedMeetingIgnored(t *testing.T) {
	h := newHarness(t)
	other := "meeting-2"
	bodies := map[string]map[string]any{
		akka.PresenterAssigned: {"presenterId": "u"},
		akka.WriteAccess:       {"userId": "u", "whiteboardWriteAccess": true},
		akka.RoleChanged:       {"userId": "u", "role": "MODERATOR"},
		akka.UserLocked:        {"userId": "u", "locked": true},
		akka.LockSettings:      {"hideViewersAnnotation": true},
		akka.UserJoined:        {"intId": "u", "role": "VIEWER", "presenter": false, "locked": false},
		akka.UserLeft:          {"intId": "u"},
		akka.MeetingEnding:     {},
		akka.MeetingDestroyed:  {},
	}
	for name, body := range bodies {
		h.reg.Route(akka.Message{Name: name, MeetingID: other, Body: body})
	}
	sleepMs(50)
	for _, call := range []string{"EnsureMeeting", "LoadShell", "LoadMeeting", "LoadPage", "Write", "MarkEnded"} {
		if n := h.st.Calls(call); n != 0 {
			t.Errorf("%s ran %d times for a meeting not loaded here", call, n)
		}
	}
	if n := len(h.snaps.Calls()); n != 0 {
		t.Errorf("snapshot requested for a meeting not loaded here")
	}
	if n := h.reg.Meetings(); n != 0 {
		t.Errorf("Meetings %d after events of an unloaded meeting", n)
	}
	// The end of a meeting this process did not hold is not remembered: it can be joined.
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	if _, err := h.reg.Join(ctx, meeting.Identity{MeetingID: other, UserID: "writer"}, meetingtest.NewPeer("writer")); err != nil {
		t.Fatalf("Join after an ignored end: %v", err)
	}
}

func pollBody(pageID string) map[string]any {
	return map[string]any{
		"pageId": pageID, "requesterId": "presenter", "pollId": "poll-1", "questionText": "Ready?",
		"questionType": "YN",
		"answers": []any{
			map[string]any{"id": json.Number("0"), "key": "Yes", "numVotes": json.Number("3"), "isCorrectAnswer": false},
			map[string]any{"id": json.Number("1"), "key": "No", "numVotes": json.Number("1"), "isCorrectAnswer": false},
		},
		"numRespondents": json.Number("4"), "numResponders": json.Number("4"),
		"x": json.Number("10"), "y": json.Number("20"), "width": json.Number("300"), "height": json.Number("200"),
	}
}

func pollResult() model.PollResult {
	return model.PollResult{
		PollID: "poll-1", QuestionText: "Ready?", QuestionType: "YN",
		Answers: []model.PollAnswer{
			{ID: 0, Key: "Yes", NumVotes: 3},
			{ID: 1, Key: "No", NumVotes: 1},
		},
		NumRespondents: 4, NumResponders: 4, X: 10, Y: 20, Width: 300, Height: 200,
	}
}

// TestPollResultDrawn: the poll is drawn on its page by the requester, written, released after its
// COMMIT to everyone on the page (no author: one shared frame) and published at the board's seq.
func TestPollResultDrawn(t *testing.T) {
	h := newHarness(t)
	p := h.connect("presenter")
	r := h.connect("viewer")
	p.subscribed(page1)
	r.subscribed(page1)
	ref := h.refBoard()
	written := ref.CommitPoll("presenter", page1, pollResult())
	if len(written) == 0 {
		t.Fatalf("test setup: the poll drew nothing")
	}

	h.route(akka.PollResult, pollBody(page1))
	writes := h.st.WaitWrites(t, 1)
	if writes[0].Seq != int64(len(written)) || len(writes[0].Rows) != len(written) {
		t.Fatalf("poll write seq %d rows %d, want %d", writes[0].Seq, len(writes[0].Rows), len(written))
	}
	p.quiet("before the COMMIT")
	if got := r.peer.Unread(); len(got) > 0 {
		t.Fatalf("poll released before the COMMIT: %s", joinFrames(got))
	}
	h.st.PersistAll()
	want := elementsFrame(page1, written)
	wantFrame(t, "viewer", r.nextRaw(), want)
	wantFrame(t, "requester", p.nextRaw(), want)

	pubs := h.pub.WaitNamed(t, akka.Committed, 1)
	parts := make([]string, len(written))
	for i, s := range written {
		parts[i] = string(model.AppendJSON(nil, map[string]any(s.Element)))
	}
	wantBody := fmt.Sprintf(`{"pageId":%q,"userId":"presenter","seq":%d,"elements":[%s]}`, page1, len(written), strings.Join(parts, ","))
	if string(pubs[0].Body) != wantBody {
		t.Fatalf("published %s\nwant %s", pubs[0].Body, wantBody)
	}
}

// TestPollResultInvalid: a pageId that is not a page id, or answers that are not a list, draw
// nothing.
func TestPollResultInvalid(t *testing.T) {
	h := newHarness(t)
	p := h.connect("presenter")
	p.subscribed(page1)
	bad := pollBody("no-slash")
	h.route(akka.PollResult, bad)
	noAnswers := pollBody(page1)
	noAnswers["answers"] = "Yes,No"
	h.route(akka.PollResult, noAnswers)
	p.quiet("an invalid poll")
	sleepMs(20)
	if n := len(h.st.Writes()); n != 0 {
		t.Fatalf("an invalid poll wrote %d times", n)
	}
}

// TestPollResultOrder: a poll joins the release order: behind an earlier commit's elements, in one
// batch, on a page that had to be loaded first.
func TestPollResultOrder(t *testing.T) {
	h := newHarness(t)
	h.st.Seed(mID, 1, storedRect("old", page1, "writer", 1, "a0", false))
	w := h.connect("writer")
	r := h.connect("viewer")
	w.subscribed(page1)
	r.subscribed(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.quiet("before the COMMIT")
	h.route(akka.PollResult, pollBody(page1))
	h.st.WaitWrites(t, 2)
	h.st.PersistAll()

	ack := w.next()
	if ack["t"] != "ack" || num(ack, "seq") != 2 {
		t.Fatalf("writer first gets its ack at seq 2, got %v", ack)
	}
	poll := w.next()
	if poll["t"] != "elements" || poll["by"] != "presenter" {
		t.Fatalf("writer then gets the poll, got %v", poll)
	}
	f := r.next()
	if f["t"] != "elements" || f["by"] != "presenter" {
		t.Fatalf("reader got %v", f)
	}
	got := ids(f)
	if got[0] != "e1" || len(got) < 2 {
		t.Fatalf("reader frame %v: e1 then the poll", got)
	}
	var wantIDs []string
	for _, d := range model.PollResultElements(pollResult()) {
		wantIDs = append(wantIDs, d["id"].(string))
	}
	gotPoll := append([]string(nil), got[1:]...)
	sort.Strings(gotPoll)
	sort.Strings(wantIDs)
	if strings.Join(gotPoll, ",") != strings.Join(wantIDs, ",") {
		t.Fatalf("poll elements %v, want %v", gotPoll, wantIDs)
	}
	pubs := h.pub.WaitNamed(t, akka.Committed, 2)
	if num(decodeFrame(t, pubs[0].Body), "seq") != 2 || decodeFrame(t, pubs[1].Body)["userId"] != "presenter" {
		t.Fatalf("publish order %s then %s", pubs[0].Body, pubs[1].Body)
	}
}

// TestPollOnUnloadedPage: the page of a poll is loaded first (memory.enabled), and the poll is
// drawn above what the page holds.
func TestPollOnUnloadedPage(t *testing.T) {
	h := newHarness(t)
	h.st.Seed(mID, 1, storedRect("old", page2, "writer", 1, "a0", false))
	p := h.connect("presenter")
	h.route(akka.PollResult, pollBody(page2))
	writes := h.st.WaitWrites(t, 1)
	if n := h.st.Calls("LoadPage"); n != 1 {
		t.Fatalf("LoadPage %d before the poll, want 1", n)
	}
	for _, row := range writes[0].Rows {
		if row.PageID != page2 || row.Seq <= 1 {
			t.Fatalf("poll row %+v", row)
		}
	}
	h.st.PersistAll()
	p.subscribe(page2)
	f := p.next()
	if len(ids(f)) != 1+len(writes[0].Rows) {
		t.Fatalf("page after the poll %v", ids(f))
	}
}

// TestPollResultLoadsTheMeeting: as drawPollResult of meetings.ts (getOrLoad), a poll result of a
// meeting nobody joined here yet loads the meeting (snapshot, EnsureMeeting, the shell, the page)
// and draws the poll; it is written, published after its COMMIT, and a socket that joins later sees
// it on the page.
func TestPollResultLoadsTheMeeting(t *testing.T) {
	h := newHarness(t)
	other := "meeting-2"
	h.st.Seed(other, 1, storedRect("old", page1, "writer", 1, "a0", false))
	h.reg.Route(akka.Message{Name: akka.PollResult, MeetingID: other, Body: pollBody(page1)})
	writes := h.st.WaitWrites(t, 1)
	if writes[0].MeetingID != other {
		t.Fatalf("poll written to %q, want %q", writes[0].MeetingID, other)
	}
	want := len(model.PollResultElements(pollResult()))
	if len(writes[0].Rows) != want {
		t.Fatalf("poll wrote %d rows, want %d", len(writes[0].Rows), want)
	}
	for _, row := range writes[0].Rows {
		if row.PageID != page1 || row.Seq <= 1 {
			t.Fatalf("poll row %+v: on %s above the stored seq 1", row, page1)
		}
	}
	if n := h.reg.Meetings(); n != 1 {
		t.Fatalf("Meetings %d after the poll, want 1 (loaded)", n)
	}
	if calls := h.snaps.Calls(); len(calls) != 1 || calls[0].MeetingID != other {
		t.Fatalf("snapshot requests %+v, want one for %s", calls, other)
	}
	h.st.PersistAll()
	pubs := h.pub.WaitNamed(t, akka.Committed, 1)
	if body := decodeFrame(t, pubs[0].Body); body["userId"] != "presenter" || body["pageId"] != page1 {
		t.Fatalf("published %s", pubs[0].Body)
	}
	// The meeting stays loaded: a socket that joins now gets the poll with the page.
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	peer := meetingtest.NewPeer("viewer")
	if _, err := h.reg.Join(ctx, meeting.Identity{MeetingID: other, UserID: "viewer"}, peer); err != nil {
		t.Fatalf("Join: %v", err)
	}
	if n := len(h.snaps.Calls()); n != 1 {
		t.Fatalf("%d snapshot requests after the join, want 1 (the poll's load is reused)", n)
	}
}

// TestPollResultOfAnEndedMeetingIsNotDrawn: a meeting that ended here is not loaded again for a
// late poll result.
func TestPollResultOfAnEndedMeetingIsNotDrawn(t *testing.T) {
	h := newHarness(t)
	h.connect("presenter")
	h.route(akka.MeetingEnding, map[string]any{})
	for deadline := time.Now().Add(meetingtest.Wait); h.reg.Meetings() != 0; sleepMs(5) {
		if time.Now().After(deadline) {
			t.Fatalf("the ended meeting is still loaded")
		}
	}
	h.route(akka.PollResult, pollBody(page1))
	sleepMs(50)
	if n := len(h.st.Writes()); n != 0 {
		t.Fatalf("a poll of an ended meeting wrote %d times", n)
	}
	if n := h.reg.Meetings(); n != 0 {
		t.Fatalf("Meetings %d: the ended meeting was loaded again", n)
	}
}
