package meeting

import (
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/model"
)

// The preview and commit stamps keep the monotonic reading of the clock (Sweep, the bytes window
// and openedBy compare them with the tick's time; Node uses performance.now()), so a step of the
// wall clock neither freezes nor expires the streams; and they stay strictly increasing.
func TestStampsAreMonotonic(t *testing.T) {
	a := newActor(NewRegistry(Options{}, Deps{Clock: clock.Real{}}), "m", model.NewAccess())
	s1 := a.stamp()
	if !strings.Contains(s1.String(), "m=") {
		t.Fatalf("the stamp %v lost the monotonic reading", s1)
	}
	if s2 := a.stamp(); !s2.After(s1) {
		t.Fatalf("not strictly increasing: %v then %v", s1, s2)
	}
	// The fake clock (no monotonic reading): increasing stamps that follow it.
	fake := clock.NewFake(time.Unix(1000, 0))
	b := newActor(NewRegistry(Options{}, Deps{Clock: fake}), "m", model.NewAccess())
	f1, f2 := b.stamp(), b.stamp()
	if !f2.After(f1) {
		t.Fatalf("not strictly increasing: %v then %v", f1, f2)
	}
	fake.Advance(5 * time.Second)
	if f3 := b.stamp(); f3.Sub(f1) < 4*time.Second || f3.Sub(fake.Now()) > time.Millisecond {
		t.Fatalf("the stamps follow the clock: %v after %v, clock %v", f3, f1, fake.Now())
	}
}
