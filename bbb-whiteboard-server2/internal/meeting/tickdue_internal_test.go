package meeting

import (
	"testing"

	"bbb-whiteboard-server2/internal/tiers"
)

// An actor whose tick signals were coalesced runs one tick for the ticks (last, now]: a viewer due
// tick among them is not skipped (Node does not count a tick it overran, so its next one is due).
func TestDueTickNo(t *testing.T) {
	cases := []struct {
		last, now uint64
		every     int
		due       bool
	}{
		{0, 1, 3, false},
		{2, 3, 3, true},
		{3, 4, 3, false},
		{2, 4, 3, true},  // tick 3 was coalesced into 4
		{5, 7, 3, true},  // 6
		{6, 8, 3, false}, // nothing due in 7, 8
		{4, 5, 3, false},
		{1, 9, 3, true},
		{7, 8, 1, true},
		{7, 8, 0, true},
		{0, 6, 3, true},
	}
	for _, c := range cases {
		n := dueTickNo(c.last, c.now, c.every)
		if got := tiers.PreviewsDue(tiers.Viewer, n, c.every); got != c.due {
			t.Fatalf("last %d now %d every %d: tick %d due %v, want %v", c.last, c.now, c.every, n, got, c.due)
		}
		if n > c.now || (n <= c.last && c.now > c.last) {
			t.Fatalf("last %d now %d: tick %d outside (last, now]", c.last, c.now, n)
		}
	}
}
