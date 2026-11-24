package meeting_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

func joinErr(t *testing.T, h *harness, user string) *meeting.LoadError {
	t.Helper()
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	sess, err := h.reg.Join(ctx, identity(user), meetingtest.NewPeer(user))
	if err == nil {
		t.Fatalf("Join succeeded (%v), want a load error", sess)
	}
	var le *meeting.LoadError
	if !errors.As(err, &le) {
		t.Fatalf("Join error %v (%T), want *meeting.LoadError", err, err)
	}
	return le
}

// TestLoadErrors: the load failures of getOrLoad and their close codes (attach of connection.ts).
func TestLoadErrors(t *testing.T) {
	cases := []struct {
		name    string
		setup   func(h *harness)
		code    string
		close   int
		message string
	}{
		{"snapshot timeout", func(h *harness) { h.snaps.Fail(akka.ErrSnapshotTimeout) }, meeting.CodeUnavailable, 4006, ""},
		{"wrong engine", func(h *harness) {
			s := baseSnapshot()
			s.WhiteboardEngine = "tldraw"
			h.snaps.Set(mID, s)
		}, meeting.CodeWrongEngine, 4004, "meeting runs the tldraw whiteboard"},
		{"ensure fails", func(h *harness) { h.st.FailEnsure(meetingtest.ErrInjected) }, meeting.CodeUnavailable, 4006, ""},
		{"shell fails", func(h *harness) { h.st.FailShell(meetingtest.ErrInjected) }, meeting.CodeUnavailable, 4006, ""},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h := newHarness(t)
			tc.setup(h)
			le := joinErr(t, h, "writer")
			if le.Code != tc.code || le.CloseCode != tc.close {
				t.Fatalf("load error %+v, want %s %d", le, tc.code, tc.close)
			}
			if tc.message != "" && le.Message != tc.message {
				t.Fatalf("message %q, want %q", le.Message, tc.message)
			}
			if n := h.reg.Meetings(); n != 0 {
				t.Fatalf("a failed load left a meeting: %d", n)
			}
			// A failed load is not remembered: the next join tries again.
			h.snaps.Fail(nil)
			h.snaps.Set(mID, baseSnapshot())
			h.st.FailEnsure(nil)
			h.st.FailShell(nil)
			h.connect("writer")
			if n := len(h.snaps.Calls()); n != 2 {
				t.Fatalf("snapshot requests %d after a retry, want 2", n)
			}
		})
	}
}

// TestLoadMeetingEnded: a meeting ended in this process refuses joins with meetingEnded.
func TestLoadMeetingEnded(t *testing.T) {
	h := newHarness(t)
	h.connect("writer")
	h.route(akka.MeetingEnding, map[string]any{})
	meetingtest.Eventually(t, "the end", func() bool { return h.reg.Meetings() == 0 })
	le := joinErr(t, h, "viewer")
	if le.Code != meeting.CodeMeetingEnded || le.CloseCode != meeting.CloseMeetingEnded || le.Message != "meeting ended" {
		t.Fatalf("load error %+v", le)
	}
	if n := len(h.snaps.Calls()); n != 1 {
		t.Fatalf("an ended meeting asked for a snapshot again")
	}
}

// TestJoinContext: a join whose context ends while the load waits returns, and the load still
// serves the next join.
func TestJoinContext(t *testing.T) {
	h := newHarness(t)
	release := h.snaps.Gate()
	ctx, cancel := context.WithTimeout(h.ctx, 50*time.Millisecond)
	defer cancel()
	_, err := h.reg.Join(ctx, identity("writer"), meetingtest.NewPeer("writer"))
	if err == nil {
		t.Fatalf("Join returned without the load")
	}
	release()
	h.connect("viewer")
	if n := h.reg.Peers(); n != 1 {
		t.Fatalf("Peers %d: the abandoned join was attached", n)
	}
}

// TestCloseAll: shutdown closes every peer with the code and reason given.
func TestCloseAll(t *testing.T) {
	h := newHarness(t)
	a := h.connect("writer")
	b := h.connect("viewer")
	h.reg.CloseAll(meeting.CloseRestart, "restart")
	for _, c := range []*client{a, b} {
		code, reason := c.peer.WaitClosed(t)
		if code != 1012 || reason != "restart" {
			t.Fatalf("closed %d %q", code, reason)
		}
	}
}

// TestWhenPersisted: the loopback's wait returns at once for a meeting not loaded here, and for a
// loaded one when its lastSeq at the call is committed.
func TestWhenPersisted(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	if err := h.reg.WhenPersisted(ctx, "not-loaded"); err != nil {
		t.Fatalf("WhenPersisted of an unloaded meeting: %v", err)
	}
	w := h.connect("writer")
	w.subscribed(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.quiet("before the COMMIT")
	done := make(chan error, 1)
	go func() { done <- h.reg.WhenPersisted(ctx, mID) }()
	select {
	case err := <-done:
		t.Fatalf("WhenPersisted returned before the COMMIT: %v", err)
	case <-time.After(meetingtest.Quiet):
	}
	h.st.PersistAll()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("WhenPersisted: %v", err)
		}
	case <-time.After(meetingtest.Wait):
		t.Fatalf("WhenPersisted did not return after the COMMIT")
	}
}
