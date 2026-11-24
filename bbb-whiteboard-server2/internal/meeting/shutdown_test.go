package meeting_test

import (
	"context"
	"errors"
	"runtime"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
)

// TestJoinAfterRun: once Run returned (shutdown), a Join is refused at once, whether its meeting's
// actor already stopped or the meeting was never loaded; it does not spin until its context ends.
func TestJoinAfterRun(t *testing.T) {
	st := meetingtest.NewStore()
	reg := meeting.NewRegistry(testOptions(), meeting.Deps{
		Store: st, Snapshots: meetingtest.NewSnapshots(baseSnapshot()), Publisher: meetingtest.NewPublisher(),
		Clock: clock.NewFake(t0), Log: discardLog(),
	})
	st.SetListener(reg)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = reg.Run(ctx)
	}()
	jctx, jcancel := context.WithTimeout(context.Background(), meetingtest.Wait)
	if _, err := reg.Join(jctx, identity("writer"), meetingtest.NewPeer("writer")); err != nil {
		t.Fatalf("first Join: %v", err)
	}
	jcancel()
	cancel()
	<-done

	for _, m := range []string{mID, "meeting-never-loaded"} {
		id := identity("viewer")
		id.MeetingID = m
		jctx, jcancel := context.WithTimeout(context.Background(), 2*time.Second)
		started := time.Now()
		_, err := reg.Join(jctx, id, meetingtest.NewPeer("viewer"))
		jcancel()
		var le *meeting.LoadError
		if !errors.As(err, &le) || le.CloseCode != meeting.CloseUnavailable {
			t.Fatalf("%s: Join after Run: %v, want a LoadError with %d", m, err, meeting.CloseUnavailable)
		}
		if took := time.Since(started); took > time.Second {
			t.Fatalf("%s: Join after Run took %v", m, took)
		}
	}
}

// TestEndedWhileLoading: a MeetingEndingEvtMsg that arrives while this process loads the meeting
// ends it (end() of meetings.ts records the id): the joins waiting on the load and every later one
// get meetingEnded, no board stays loaded, and the meeting is marked ended.
func TestEndedWhileLoading(t *testing.T) {
	for _, name := range []string{akka.MeetingEnding, akka.MeetingDestroyed} {
		t.Run(name, func(t *testing.T) {
			h := newHarness(t)
			release := h.st.GateShell()
			errs := make(chan error, 1)
			go func() {
				ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
				defer cancel()
				_, err := h.reg.Join(ctx, identity("writer"), meetingtest.NewPeer("writer"))
				errs <- err
			}()
			meetingtest.Eventually(t, "the load", func() bool { return h.st.Calls("EnsureMeeting") == 1 })
			h.route(name, map[string]any{})
			release()
			var le *meeting.LoadError
			if err := <-errs; !errors.As(err, &le) || le.Code != meeting.CodeMeetingEnded || le.CloseCode != meeting.CloseMeetingEnded {
				t.Fatalf("the join waiting on the load: %v, want meetingEnded", err)
			}
			if le := joinErr(t, h, "viewer"); le.Code != meeting.CodeMeetingEnded {
				t.Fatalf("a later join: %+v, want meetingEnded", le)
			}
			if n := h.reg.Meetings(); n != 0 {
				t.Fatalf("%d meetings loaded after the end", n)
			}
			meetingtest.Eventually(t, "marked ended", func() bool { return len(h.st.Ended()) == 1 })
		})
	}
}

func settledGoroutines() int {
	n := runtime.NumGoroutine()
	for i := 0; i < 50; i++ {
		time.Sleep(10 * time.Millisecond)
		m := runtime.NumGoroutine()
		if m == n {
			return m
		}
		n = m
	}
	return n
}

// TestMeetingEndLeavesNoGoroutine: a meeting that ends after a committed write stops its actor, its
// preview relay and its helpers.
func TestMeetingEndLeavesNoGoroutine(t *testing.T) {
	h := newHarness(t)
	base := settledGoroutines()
	clients := make([]*client, 5)
	for i, u := range []string{"writer", "writer2", "mod", "presenter", "viewer"} {
		clients[i] = h.connect(u)
		clients[i].subscribed(page1)
	}
	clients[0].send(commitText("tx-1", page1, createChange("n1", "b1")))
	h.st.WaitWrites(t, 1)
	h.st.PersistAll()
	if f := clients[0].next(); f["t"] != "ack" {
		t.Fatalf("expected the ack, got %v", f)
	}
	h.route(akka.MeetingEnding, map[string]any{})
	meetingtest.Eventually(t, "the end", func() bool { return h.reg.Meetings() == 0 && len(h.st.Ended()) == 1 })
	for _, c := range clients {
		c.sess.Leave()
	}
	if got := settledGoroutines(); got > base {
		t.Fatalf("%d goroutines after the end, %d before the meeting loaded", got, base)
	}
}
