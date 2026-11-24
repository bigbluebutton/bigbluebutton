package meeting_test

// The order guard under a page turn (I1, wb_order_violations_total{kind="ack"} seen under load): a
// writer turns to a page, its page answer is queued but not yet written, and while it waits the
// writer's own commit and another writer's later commit are released in two different ticks. What
// waited behind the answer must reach the writer without an ack below a seq already announced.

import (
	"testing"

	"bbb-whiteboard-server2/internal/metrics"
)

func TestOrderHeldAcrossTicksBehindAnAnswer(t *testing.T) {
	for _, tc := range []struct {
		name string
		caps []string
	}{
		{"batch", []string{"batch"}},
		{"level 0", nil},
	} {
		t.Run(tc.name, func(t *testing.T) {
			h := m3Harness(t)
			v0 := stCounterTotal(t, metrics.OrderViolations)
			author := h.stConnect("writer", stCaps(tc.caps...))
			other := h.stConnect("writer2", stCaps("batch"))
			other.subscribed(page2)
			other.forget()

			// The turn: the answer of page2 is queued in the next tick, written only on release.
			author.peer.HoldTicks(true)
			author.send(`{"t":"subscribe","pageId":"slide-1/2"}`)
			h.settle()
			h.advance()
			h.settle()
			// Tick A: the author's own commit (its elements and its ack wait behind the answer).
			author.send(commitText("a-1", page2, createChange("a1", "a1")))
			h.st.WaitWrites(t, 1)
			h.flush()
			h.advance()
			h.settle()
			// Tick B: another writer's later commit (its elements wait too).
			other.send(commitText("o-1", page2, createChange("o1", "o1")))
			h.st.WaitWrites(t, 2)
			h.flush()
			h.advance()
			h.settle()
			author.peer.ReleaseTicks()
			for i := 0; i < 3; i++ {
				h.advance()
				h.settle()
			}

			parts := stPartsOf(t, author.peer.Ticks())
			var ack *stPart
			for _, a := range stOfType(parts, "ack") {
				if a.m["txId"] == "a-1" {
					ack = &a
				}
			}
			if ack == nil {
				t.Fatalf("the author's ack never came: %v", stTypesOf(parts))
			}
			// What waited behind the answer is one elements frame of page2.
			els := stOfType(parts, "elements")
			if len(els) != 1 {
				t.Fatalf("elements frames after the answer: %v", stTypesOf(parts))
			}
			want := []string{"a1", "o1"}
			if tc.caps == nil {
				// A legacy author gets its own elements in its ack, and the frame announces below it.
				want = []string{"o1"}
				if els[0].seq() >= ack.seq() {
					t.Fatalf("a legacy author's frame announces %d, its ack %d", els[0].seq(), ack.seq())
				}
			}
			if got := stElementIDsOf(els); !stEqualStrings(got, want) {
				t.Fatalf("the author's elements of page2: %v, want %v", got, want)
			}
			if d := stCounterTotal(t, metrics.OrderViolations) - v0; d != 0 {
				t.Fatalf("the order guard counted %v violations: %v", d, stTypesOf(parts))
			}
		})
	}
}
