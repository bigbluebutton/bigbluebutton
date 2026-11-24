package meetingtest

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

type listener struct {
	mu        sync.Mutex
	persisted []string
	failed    [][]string
}

func (l *listener) Persisted(m string, seq int64) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.persisted = append(l.persisted, fmt.Sprintf("%s:%d", m, seq))
}

func (l *listener) StorageFailed(ms []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failed = append(l.failed, ms)
}

// TestStoreFake: writes wait for PersistAll/PersistThrough, which commit the rows, raise the
// persisted seq, release WhenPersisted and tell the listener.
func TestStoreFake(t *testing.T) {
	s := NewStore()
	l := &listener{}
	s.SetListener(l)
	s.SetPersisted("m", 0)
	row := func(id string, seq int64) store.Row {
		return store.Row{ElementID: id, PageID: "p/1", Seq: seq, CreatedBy: "u", UpdatedBy: "u", JSON: []byte(`{"id":"` + id + `","x":1}`)}
	}
	_ = s.Write(store.PendingWrite{MeetingID: "m", Seq: 1, Rows: []store.Row{row("a", 1)}})
	_ = s.Write(store.PendingWrite{MeetingID: "m", Seq: 2, Rows: []store.Row{row("b", 2)}})
	_ = s.Write(store.PendingWrite{MeetingID: "m", Seq: 3})
	if len(s.Pending()) != 2 {
		t.Fatalf("pending %d", len(s.Pending()))
	}
	done := make(chan error, 1)
	go func() { done <- s.WhenPersisted(context.Background(), "m", 2) }()
	s.PersistThrough("m", 1)
	if seq, _ := s.PersistedSeq("m"); seq != 1 {
		t.Fatalf("persisted %d", seq)
	}
	select {
	case <-done:
		t.Fatalf("WhenPersisted(2) returned at 1")
	case <-time.After(10 * time.Millisecond):
	}
	s.PersistAll()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	if got := l.persisted; len(got) != 2 || got[0] != "m:1" || got[1] != "m:2" {
		t.Fatalf("listener %v", got)
	}
	r, ok := s.Row("m", "b")
	if !ok || r.Seq != 2 || r.Element["x"] != json.Number("1") {
		t.Fatalf("row %+v", r)
	}
	shell, _ := s.LoadShell(context.Background(), "m")
	if shell.LastSeq != 2 || shell.Directory["a"] != "p/1" {
		t.Fatalf("shell %+v", shell)
	}
	s.Seed("m", 5, model.Stored{Element: map[string]any{"id": "t", "isDeleted": true}, PageID: "p/1", Seq: 4})
	s.SetHorizon("m", "p/1", 4)
	load, _ := s.LoadPage(context.Background(), "m", "p/1", time.Minute)
	if len(load.Rows) != 2 || load.CompactedBelowSeq != 4 {
		t.Fatalf("page load %+v", load)
	}
	s.FailFlush("m")
	if len(l.failed) != 1 {
		t.Fatalf("StorageFailed not relayed")
	}
	s.Forget("m")
	if _, ok := s.PersistedSeq("m"); ok {
		t.Fatalf("Forget kept the seq")
	}
}

// TestPeerFake: frames in order, closed once, nothing after the close.
func TestPeerFake(t *testing.T) {
	p := NewPeer("u")
	if !p.Send(meeting.Outbound{Frame: []byte("a")}) {
		t.Fatal("send refused")
	}
	if string(p.Next(t)) != "a" {
		t.Fatal("wrong frame")
	}
	if _, ok := p.TryNext(time.Millisecond); ok {
		t.Fatal("a frame from nowhere")
	}
	p.Close(4002, "user left")
	p.Close(4003, "meeting ended")
	if code, reason := p.WaitClosed(t); code != 4002 || reason != "user left" {
		t.Fatalf("close %d %q", code, reason)
	}
	if p.Send(meeting.Outbound{Frame: []byte("b")}) {
		t.Fatal("send after close accepted")
	}
	if p.SendPreview([]byte("x")) {
		t.Fatal("preview after close accepted")
	}
}

// TestSnapshotsFake: per meeting answers, fresh answers, the gate and the error.
func TestSnapshotsFake(t *testing.T) {
	s := NewSnapshots(akka.Snapshot{WhiteboardEngine: "excalidraw"})
	s.Set("m2", akka.Snapshot{WhiteboardEngine: "tldraw"})
	s.SetFresh("m", akka.Snapshot{WhiteboardEngine: "fresh"})
	ctx := context.Background()
	if got, _ := s.Request(ctx, "m", false); got.WhiteboardEngine != "excalidraw" {
		t.Fatal(got)
	}
	if got, _ := s.Request(ctx, "m", true); got.WhiteboardEngine != "fresh" {
		t.Fatal(got)
	}
	if got, _ := s.Request(ctx, "m2", false); got.WhiteboardEngine != "tldraw" {
		t.Fatal(got)
	}
	release := s.Gate()
	done := make(chan struct{})
	go func() { _, _ = s.Request(ctx, "m", false); close(done) }()
	select {
	case <-done:
		t.Fatal("not gated")
	case <-time.After(10 * time.Millisecond):
	}
	release()
	<-done
	s.Fail(akka.ErrSnapshotTimeout)
	if _, err := s.Request(ctx, "m", false); err != akka.ErrSnapshotTimeout {
		t.Fatal(err)
	}
	if n := len(s.Calls()); n != 5 {
		t.Fatalf("calls %d", n)
	}
}

// TestPublisherFake: bodies as the envelope writes them, without HTML escaping.
func TestPublisherFake(t *testing.T) {
	p := NewPublisher()
	p.Publish(akka.Committed, "m", akka.CommittedBody{PageID: "p/1", UserID: "u", Seq: 3, Elements: []json.RawMessage{json.RawMessage(`{"a":"<b>"}`)}})
	got := p.Named(akka.Committed)
	if len(got) != 1 || string(got[0].Body) != `{"pageId":"p/1","userId":"u","seq":3,"elements":[{"a":"<b>"}]}` {
		t.Fatalf("published %+v %s", got, got[0].Body)
	}
}
