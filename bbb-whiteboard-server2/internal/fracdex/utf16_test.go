package fracdex_test

import (
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/fracdex"
)

// TestNonASCIIKeysAsJS: a client chooses the index, so keys with characters outside ASCII reach the
// port. The library works on UTF-16 code units (length, slicing, comparison), not on UTF-8 bytes.
// Expected values are fractional-indexing 3.2.0 under Node 20. A result the library builds with a
// lone surrogate (half of a character outside the BMP) cannot be held in a Go string: it is U+FFFD,
// which is also what a Go JSON decoder makes of the "\udXXX" escape JSON.stringify writes for it.
func TestNonASCIIKeysAsJS(t *testing.T) {
	cases := []struct {
		a, b       string
		hasA, hasB bool
		want, err  string
	}{
		// "é" is one code unit: "bé" is too short for the head b (integer part of 3).
		{a: "bé", hasA: true, err: "invalid order key: bé"},
		{a: "a0", b: "a0é", hasA: true, hasB: true, want: "a00V"},
		{b: "a0é", hasB: true, want: "a0"},
		{a: "a0é", b: "a1", hasA: true, hasB: true, want: "a0V"},
		{a: "a0中", hasA: true, want: "a1"},
		{a: "a0", b: "a0中文", hasA: true, hasB: true, want: "a0中"},
		// A character outside the BMP is two code units.
		{a: "a1\U0001F600", hasA: true, want: "a2"},
		{a: "a\U0001F600", hasA: true, want: "a0"},
		{a: "b\U0001F600", hasA: true, want: "b\uFFFD0"},
		{b: "b\U0001F600", hasB: true, want: "b\uFFFD"},
		{a: "b\uFFFF\uFFFF", hasA: true, want: "b\uFFFF0"},
		{a: "a1\U0001F600", b: "a1\U0001F600V", hasA: true, hasB: true, want: "a1\U0001F600G"},
		// UTF-16 order: a surrogate (0xD83D) sorts below U+FFFF, the reverse of the code point order.
		{a: "a1\U0001F600", b: "a1\uFFFF", hasA: true, hasB: true, want: "a1undefinedV"},
		{a: "a1\uFFFF", b: "a1\U0001F600", hasA: true, hasB: true, err: "a1\uFFFF >= a1\U0001F600"},
		{a: "\U0001F600", hasA: true, err: "invalid order key head: \uFFFD"},
	}
	for _, c := range cases {
		key, err := fracdex.KeyBetween(c.a, c.b, c.hasA, c.hasB)
		got := key
		if err != nil {
			got = "error " + err.Error()
		}
		want := c.want
		if c.err != "" {
			want = "error " + c.err
		}
		if got != want {
			t.Errorf("KeyBetween(%q, %q, %v, %v) = %q, want %q", c.a, c.b, c.hasA, c.hasB, got, want)
		}
	}
	keys, err := fracdex.NKeysBetween("b\uFFFF\uFFFF", "", true, false, 3)
	if err != nil || strings.Join(keys, ",") != "b\uFFFF0,b\uFFFF1,b\uFFFF2" {
		t.Errorf("NKeysBetween(b\\uFFFF\\uFFFF, null, 3) = %q, %v; want [b\\uFFFF0 b\\uFFFF1 b\\uFFFF2]", keys, err)
	}
}

// TestLongFractionLinear: the key above the largest integer followed by a long run of "z" walks the
// whole run; the walk must stay linear (a client may send an index of hundreds of KB, and the board
// validates every index it counts). Allocations stand in for time: the recursive version allocated
// one string per digit.
func TestLongFractionLinear(t *testing.T) {
	const run = 20000
	a := strings.Repeat("z", 27+run)
	want := a + "V"
	var key string
	var err error
	allocs := testing.AllocsPerRun(3, func() {
		key, err = fracdex.KeyBetween(a, "", true, false)
	})
	if err != nil || key != want {
		t.Fatalf("KeyBetween(z*%d, null) = %d bytes, %v; want z*%d + V", 27+run, len(key), err, 27+run)
	}
	if allocs > 64 {
		t.Errorf("KeyBetween over a run of %d digits made %.0f allocations, want a constant few", run, allocs)
	}
}
