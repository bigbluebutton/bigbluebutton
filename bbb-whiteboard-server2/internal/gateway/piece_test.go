package gateway

import (
	"net"
	"testing"
	"unsafe"
)

// TestNextPieceCutsSharedFramesAtTheirOwnOffsets: a shared frame written after different personal
// texts is cut at the same offsets of its own bytes for every socket (interning keys on the slice),
// every piece is at most the limit, and the bytes come out whole and in order.
func TestNextPieceCutsSharedFramesAtTheirOwnOffsets(t *testing.T) {
	const limit = 1000
	shared := make([]byte, 2500)
	for i := range shared {
		shared[i] = byte(i)
	}
	type cut struct {
		at  uintptr
		len int
	}
	cutsOf := func(prefix int) []cut {
		head := make([]byte, prefix)
		b := net.Buffers{head, shared, []byte("tail")}
		var out []cut
		total := 0
		for len(b) > 0 {
			var piece net.Buffers
			piece, b = nextPiece(b, limit)
			n := 0
			for _, e := range piece {
				n += len(e)
				if len(e) > 0 && uintptr(unsafe.Pointer(unsafe.SliceData(e))) >= uintptr(unsafe.Pointer(&shared[0])) &&
					uintptr(unsafe.Pointer(unsafe.SliceData(e))) < uintptr(unsafe.Pointer(&shared[0]))+uintptr(len(shared)) {
					out = append(out, cut{uintptr(unsafe.Pointer(unsafe.SliceData(e))) - uintptr(unsafe.Pointer(&shared[0])), len(e)})
				}
			}
			if n == 0 || n > limit {
				t.Fatalf("prefix %d: a piece of %d bytes (limit %d)", prefix, n, limit)
			}
			total += n
		}
		if total != prefix+len(shared)+4 {
			t.Fatalf("prefix %d: %d bytes written, want %d", prefix, total, prefix+len(shared)+4)
		}
		return out
	}
	want := []cut{{0, 1000}, {1000, 1000}, {2000, 500}}
	for _, prefix := range []int{0, 10, 999, 1000, 1500} {
		got := cutsOf(prefix)
		if len(got) != len(want) {
			t.Fatalf("prefix %d: cuts %v, want %v", prefix, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("prefix %d: cuts %v, want %v", prefix, got, want)
			}
		}
	}
}

func TestNextPieceKeepsSmallBuffersTogether(t *testing.T) {
	b := net.Buffers{make([]byte, 300), make([]byte, 300), make([]byte, 300), make([]byte, 300)}
	piece, rest := nextPiece(b, 1000)
	if len(piece) != 3 || len(rest) != 1 {
		t.Fatalf("piece %d buffers, rest %d; want 3 and 1", len(piece), len(rest))
	}
}
