package remote

import (
	"bytes"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

func TestInternOneFramePerChannel(t *testing.T) {
	s := newProcSide(t, testOptions("p0", "e3"))
	const sockets = 8
	conns := make([]*Conn, sockets)
	for i := range conns {
		conns[i] = s.open(t, uint32(i+1))
	}
	shared := bytes.Repeat([]byte("s"), 4096)
	// Concurrent writers of the same slice: one frame, a ref per socket, every ref after the frame.
	var wg sync.WaitGroup
	for _, c := range conns {
		wg.Go(func() {
			for range 3 {
				if _, err := c.Write(shared); err != nil {
					t.Error(err)
				}
			}
		})
	}
	wg.Wait()
	frames, refs := 0, 0
	var frameID uint32
	for refs < sockets*3 {
		m := s.edge.next(5 * time.Second)
		switch m.Type {
		case wire.Frame:
			id, p, err := wire.DecodeFrame(m.Body)
			if err != nil || !bytes.Equal(p, shared) {
				t.Fatalf("frame %v", err)
			}
			frames++
			frameID = id
		case wire.Ref:
			_, _, id, err := wire.DecodeRef(m.Body)
			if err != nil {
				t.Fatal(err)
			}
			if frames == 0 || id != frameID {
				t.Fatalf("ref %d before its frame (frames %d)", id, frames)
			}
			refs++
		case wire.Out:
			t.Fatal("a shared slice went as data")
		}
	}
	if frames != 1 {
		t.Fatalf("%d frame messages, want 1", frames)
	}
	// Another slice with the same bytes is another frame (the key is the slice, not the content).
	other := bytes.Clone(shared)
	if _, err := conns[0].Write(other); err != nil {
		t.Fatal(err)
	}
	m := s.edge.until(wire.Frame)
	if id, _, _ := wire.DecodeFrame(m.Body); id == frameID || id == 0 {
		t.Fatalf("second frame id %d", id)
	}
	// A shorter view of the same memory is another key too.
	if _, err := conns[0].Write(shared[:2048]); err != nil {
		t.Fatal(err)
	}
	s.edge.until(wire.Frame)
}

func TestInternBelowMinimumIsData(t *testing.T) {
	opts := testOptions("p0", "e3")
	s := newProcSide(t, opts)
	c := s.open(t, 1)
	small := make([]byte, opts.InternMinBytes-1)
	for range 3 {
		if _, err := c.Write(small); err != nil {
			t.Fatal(err)
		}
	}
	for range 3 {
		if m := s.edge.next(5 * time.Second); m.Type != wire.Out {
			t.Fatalf("type %d, want data", m.Type)
		}
	}
	// InternMinBytes 0: never interned.
	opts.InternMinBytes = 0
	s2 := newProcSide(t, opts)
	c2 := s2.open(t, 1)
	large := make([]byte, 1<<20)
	for i := range 2 {
		if _, err := c2.Write(large); err != nil {
			t.Fatal(err)
		}
		if m := s2.edge.next(5 * time.Second); m.Type != wire.Out {
			t.Fatalf("type %d, want data", m.Type)
		}
		// The window: the fake edge confirms it.
		s2.edge.send(wire.Written, wire.AppendTotal(nil, 1, uint64((i+1)<<20)))
	}
}

func TestInternDropAfterIdle(t *testing.T) {
	opts := testOptions("p0", "e3")
	opts.InternIdle = 80 * time.Millisecond
	s := newProcSide(t, opts)
	c := s.open(t, 1)
	shared := bytes.Repeat([]byte("d"), 2048)
	kept := bytes.Repeat([]byte("k"), 2048)
	if _, err := c.Write(shared); err != nil {
		t.Fatal(err)
	}
	m := s.edge.until(wire.Frame)
	id, _, _ := wire.DecodeFrame(m.Body)
	// kept stays in use, shared does not.
	stop := make(chan struct{})
	var wg sync.WaitGroup
	wg.Go(func() {
		for {
			select {
			case <-stop:
				return
			case <-time.After(10 * time.Millisecond):
				if _, err := c.Write(kept); err != nil {
					t.Error(err)
					return
				}
				// The window: the fake edge confirms everything.
				c.mu.Lock()
				sent := c.sent
				c.mu.Unlock()
				s.edge.send(wire.Written, wire.AppendTotal(nil, 1, sent))
			}
		}
	})
	var keptID uint32
	start := time.Now()
	for {
		m := s.edge.next(5 * time.Second)
		if m.Type == wire.Frame {
			keptID, _, _ = wire.DecodeFrame(m.Body)
		}
		if m.Type != wire.Drop {
			continue
		}
		ids, err := wire.DecodeDrop(m.Body)
		if err != nil {
			t.Fatal(err)
		}
		if len(ids) != 1 || ids[0] != id {
			t.Fatalf("dropped %v, want [%d] (kept %d)", ids, id, keptID)
		}
		break
	}
	if d := time.Since(start); d < 50*time.Millisecond {
		t.Fatalf("dropped after %v", d)
	}
	close(stop)
	wg.Wait()
	// Written again after the drop: a new frame first.
	if _, err := c.Write(shared); err != nil {
		t.Fatal(err)
	}
	for {
		m := s.edge.next(5 * time.Second)
		if m.Type == wire.Ref {
			if _, _, rid, _ := wire.DecodeRef(m.Body); rid != keptID {
				t.Fatalf("ref %d before a new frame", rid)
			}
			continue
		}
		if m.Type == wire.Frame {
			nid, p, _ := wire.DecodeFrame(m.Body)
			if !bytes.Equal(p, shared) {
				continue
			}
			if nid == id {
				t.Fatalf("frame id %d reused right after its drop", nid)
			}
			break
		}
	}
	s.e.table.mu.Lock()
	n := len(s.e.table.byID)
	s.e.table.mu.Unlock()
	if n > 2 {
		t.Fatalf("%d frames kept", n)
	}
}
