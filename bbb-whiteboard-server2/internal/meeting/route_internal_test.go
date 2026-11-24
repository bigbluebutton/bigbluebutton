package meeting

import (
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
)

func busyRejections(t *testing.T) float64 {
	t.Helper()
	var m dto.Metric
	if err := metrics.BusyRejections.Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetCounter().GetValue()
}

// event is the n-th akka event of a test (its number in the body).
func event(meetingID string, n int) akka.Message {
	return akka.Message{Name: akka.PresenterAssigned, MeetingID: meetingID, Body: map[string]any{"n": n}}
}

// TestRouteNeverWaitsForABusyMeeting: the subscriber's one goroutine routes every meeting's events.
// A meeting whose actor does not read its mailbox (here: never started) must not hold the events of
// the others: Route returns at once, the busy meeting's events wait in its own backlog, in order,
// and only past the backlog an event is dropped and counted (wb_busy_rejections_total). Before, Route
// waited up to 2 s per event for the full mailbox, so every other meeting waited too.
func TestRouteNeverWaitsForABusyMeeting(t *testing.T) {
	const mailbox, backlog = 2, 3
	r := NewRegistry(Options{MailboxSize: mailbox, AkkaBacklog: backlog}, Deps{})
	defer r.cancel()
	busy := newActor(r, "busy", model.NewAccess())
	other := newActor(r, "other", model.NewAccess())
	r.actors["busy"] = busy
	r.actors["other"] = other

	before := busyRejections(t)
	started := time.Now()
	// 2 fill the mailbox, 3 wait in the backlog, the 6th is dropped.
	for n := 1; n <= mailbox+backlog+1; n++ {
		r.Route(event("busy", n))
	}
	r.Route(event("other", 1))
	if took := time.Since(started); took > 200*time.Millisecond {
		t.Fatalf("routing 7 events took %v with a meeting's mailbox full: Route waited", took)
	}
	if got := busyRejections(t) - before; got != 1 {
		t.Fatalf("wb_busy_rejections_total rose by %v, want 1 (only past the backlog)", got)
	}
	select {
	case m := <-other.mailbox:
		if rm, ok := m.(routeMsg); !ok || rm.m.MeetingID != "other" {
			t.Fatalf("other meeting got %#v", m)
		}
	default:
		t.Fatal("the other meeting's event is not in its mailbox: it waited behind the busy meeting")
	}

	// The busy meeting reads again: its events arrive in order, the backlog moved behind the mailbox.
	for want := 1; want <= mailbox+backlog; want++ {
		select {
		case m := <-busy.mailbox:
			rm := m.(routeMsg)
			if got := rm.m.Body["n"]; got != want {
				t.Fatalf("busy meeting's event %v, want %d (order lost)", got, want)
			}
		case <-time.After(5 * time.Second):
			t.Fatalf("event %d never reached the mailbox", want)
		}
	}
	// With the backlog empty, the next event goes straight to the mailbox again.
	deadline := time.Now().Add(5 * time.Second)
	for {
		busy.backlogMu.Lock()
		forwarding := busy.forwarding
		busy.backlogMu.Unlock()
		if !forwarding {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the backlog's forwarder did not end")
		}
		time.Sleep(time.Millisecond)
	}
	r.Route(event("busy", 99))
	select {
	case m := <-busy.mailbox:
		if got := m.(routeMsg).m.Body["n"]; got != 99 {
			t.Fatalf("got event %v, want 99", got)
		}
	default:
		t.Fatal("an event after the backlog drained did not go straight to the mailbox")
	}
}

// TestRouteBacklogOfAStoppedActor: the backlog's forwarder ends with its actor instead of waiting
// for a mailbox nobody reads.
func TestRouteBacklogOfAStoppedActor(t *testing.T) {
	r := NewRegistry(Options{MailboxSize: 1, AkkaBacklog: 4}, Deps{})
	defer r.cancel()
	a := newActor(r, "m", model.NewAccess())
	r.actors["m"] = a
	for n := 1; n <= 3; n++ {
		r.Route(event("m", n))
	}
	a.stop()
	deadline := time.Now().Add(5 * time.Second)
	for {
		a.backlogMu.Lock()
		forwarding, left := a.forwarding, len(a.backlog)
		a.backlogMu.Unlock()
		if !forwarding && left == 0 {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("forwarding %v with %d events left after the actor stopped", forwarding, left)
		}
		time.Sleep(time.Millisecond)
	}
}
