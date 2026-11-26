package remote

import (
	"bytes"
	"testing"

	"github.com/gobwas/ws"
)

func frameBytes(t *testing.T, f ws.Frame) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := ws.WriteFrame(&b, f); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func TestBoundary(t *testing.T) {
	masked := ws.NewTextFrame([]byte("masked payload"))
	masked.Header.Masked = true
	masked.Header.Mask = [4]byte{1, 2, 3, 4}
	cases := []struct {
		name  string
		frame ws.Frame
	}{
		{"empty text (2 byte header)", ws.NewTextFrame(nil)},
		{"short text", ws.NewTextFrame([]byte("hello"))},
		{"125 bytes", ws.NewTextFrame(bytes.Repeat([]byte("a"), 125))},
		{"126 bytes (4 byte header)", ws.NewTextFrame(bytes.Repeat([]byte("b"), 126))},
		{"65535 bytes", ws.NewBinaryFrame(bytes.Repeat([]byte("c"), 65535))},
		{"65536 bytes (10 byte header)", ws.NewBinaryFrame(bytes.Repeat([]byte("d"), 65536))},
		{"close", ws.NewCloseFrame(ws.NewCloseFrameBody(4006, "unavailable"))},
		{"ping", ws.NewPingFrame(nil)},
		{"masked", masked},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			raw := frameBytes(t, tc.frame)
			// Every split point, and the frame twice in a row.
			for cut := 0; cut <= len(raw); cut += max(1, len(raw)/97) {
				var b Boundary
				if !b.AtBoundary() {
					t.Fatal("a new tracker is not at a boundary")
				}
				b.Feed(raw[:cut])
				if want := cut == 0; b.AtBoundary() != want && cut != len(raw) {
					t.Fatalf("cut %d of %d: AtBoundary %v", cut, len(raw), b.AtBoundary())
				}
				b.Feed(raw[cut:])
				if !b.AtBoundary() {
					t.Fatalf("cut %d: not at a boundary after the whole frame", cut)
				}
				b.Feed(raw)
				if !b.AtBoundary() {
					t.Fatal("not at a boundary after a second frame")
				}
			}
			// Byte by byte.
			var b Boundary
			for i := range raw {
				b.Feed(raw[i : i+1])
				if b.AtBoundary() != (i == len(raw)-1) {
					t.Fatalf("byte %d of %d: AtBoundary %v", i, len(raw), b.AtBoundary())
				}
			}
		})
	}
}

func TestBoundaryManyFramesInOneFeed(t *testing.T) {
	var all []byte
	for i := range 50 {
		all = append(all, frameBytes(t, ws.NewTextFrame(bytes.Repeat([]byte("x"), i*37)))...)
	}
	var b Boundary
	b.Feed(all)
	if !b.AtBoundary() {
		t.Fatal("not at a boundary after whole frames")
	}
	b.Feed(all[:len(all)-1])
	if b.AtBoundary() {
		t.Fatal("at a boundary one byte short")
	}
	b.Feed(all[len(all)-1:])
	if !b.AtBoundary() {
		t.Fatal("not at a boundary after the last byte")
	}
}

func TestBoundaryCountsCloseFrames(t *testing.T) {
	ping := ws.NewPingFrame([]byte("p"))
	ping.Header.Masked = true
	closeFrame := ws.NewCloseFrame(ws.NewCloseFrameBody(1000, "bye"))
	closeFrame.Header.Masked = true
	empty := ws.NewCloseFrame(nil)
	raw := append(frameBytes(t, ping), frameBytes(t, closeFrame)...)
	var b Boundary
	b.Feed(raw[:len(raw)-1])
	if b.closes != 0 {
		t.Fatal("a close frame counted before its last byte")
	}
	b.Feed(raw[len(raw)-1:])
	if b.closes != 1 {
		t.Fatalf("closes %d, want 1", b.closes)
	}
	b.Feed(frameBytes(t, empty))
	if b.closes != 2 {
		t.Fatalf("closes %d after an empty close frame, want 2", b.closes)
	}
}
