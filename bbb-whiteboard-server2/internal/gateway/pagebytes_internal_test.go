package gateway

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"net"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
)

// TestPageAnswersCountAsQueued: page answers waiting in the lane count in QueuedBytes (ws's
// bufferedAmount holds every chunk Node has sent), so a socket that subscribes again and again
// without reading reaches the hard bound and is closed with 4009 instead of growing without limit.
func TestPageAnswersCountAsQueued(t *testing.T) {
	ctx, reg := pageRegistry(t, 500)

	// The writer is not started: nothing leaves the lane, as with a client that does not read.
	c := idleConn(t, Options{MaxQueuedBytes: 1 << 20, PreviewMaxBufferedBytes: 1 << 20})
	post := joinPoster(t, ctx, reg, c)
	post(`{"t":"hello","protocol":1,"clientId":"c-1"}`)
	post(`{"t":"subscribe","pageId":"slide-1/1"}`)
	meetingtest.Eventually(t, "a page answer counted", func() bool { return c.QueuedBytes() > 300*64 })
	for i := 0; i < 200; i++ {
		c.mu.Lock()
		closing := c.closing
		c.mu.Unlock()
		if closing {
			break
		}
		post(`{"t":"subscribe","pageId":"slide-1/1"}`)
	}
	meetingtest.Eventually(t, "closed as a slow consumer", func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		last := len(c.lane) - 1
		return last >= 0 && c.lane[last].kind == itemClose &&
			string(c.lane[last].frame[:2]) == "\x0f\xa9" // 4009
	})
}

// TestPageAnswerCountsUntilWritten: a page answer keeps its EstimatedBytes in QueuedBytes until it
// is written, each chunk's bytes taking the place of as much of it, so the queue does not look empty
// while the writer encodes the chunks (a heartbeat then would ping a socket that does not read and
// leave it out of the output budget). The client reads the first chunk and stops: the chunks not
// written still count.
func TestPageAnswerCountsUntilWritten(t *testing.T) {
	ctx, reg := pageRegistry(t, 10)
	server, client := net.Pipe()
	t.Cleanup(func() { _ = server.Close(); _ = client.Close() })
	c := newConn(NewServer(Options{WriteTimeout: time.Minute}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	t.Cleanup(c.terminate)
	post := joinPoster(t, ctx, reg, c)
	post(`{"t":"hello","protocol":1,"clientId":"c-1"}`)
	post(`{"t":"subscribe","pageId":"slide-1/1"}`)
	var estimate int64
	meetingtest.Eventually(t, "the page answer queued", func() bool {
		c.mu.Lock()
		defer c.mu.Unlock()
		for _, it := range c.lane {
			if it.kind == itemPage {
				estimate = it.size
				return true
			}
		}
		return false
	})
	go c.writeLoop()
	_ = client.SetReadDeadline(time.Now().Add(meetingtest.Wait))
	for {
		f, err := ws.ReadFrame(client)
		if err != nil {
			t.Fatalf("read: %v", err)
		}
		if !bytes.HasPrefix(f.Payload, []byte(`{"t":"page"`)) {
			continue
		}
		if q, want := c.QueuedBytes(), estimate-int64(len(f.Payload)); q < want {
			t.Fatalf("queued %d after the first of 30 chunks, want at least %d (estimate %d)", q, want, estimate)
		}
		return
	}
}

// pageRegistry runs a registry whose meeting m-1 has 300 small elements on slide-1/1, answered in
// chunks of chunkSize.
func pageRegistry(t *testing.T, chunkSize int) (context.Context, *meeting.Registry) {
	t.Helper()
	st := meetingtest.NewStore()
	const pageID = "slide-1/1"
	var rows []model.Stored
	for i := 0; i < 300; i++ {
		id := fmt.Sprintf("e%03d", i)
		rows = append(rows, model.Stored{Element: model.Element{
			"id": id, "type": "rectangle", "x": json.Number("0"), "y": json.Number("0"), "version": json.Number("1"),
			"versionNonce": json.Number("7"), "isDeleted": false, "index": fmt.Sprintf("a%03d", i),
			"customData": map[string]any{"bbb": map[string]any{"createdBy": "writer", "pageId": pageID}},
		}, PageID: pageID, Seq: int64(i + 1), CreatedBy: "writer", UpdatedBy: "writer"})
	}
	st.Seed("m-1", 300, rows...)
	reg := meeting.NewRegistry(meeting.Options{
		Limits: model.Limits{MaxElementsPerPage: 300, MaxElementBytes: 262144}, MaxChangesPerCommit: 500,
		PageChunkSize: chunkSize, MaxBufferedBytes: 1 << 25, BatchElements: true, MemoryEnabled: true,
		PageIdle: 10 * time.Minute, MaxResidentElements: 30000, TombstoneHorizon: 30 * time.Minute,
		TombstoneHorizonFactor: 2, SnapshotEntries: 256,
	}, meeting.Deps{
		Store: st, Snapshots: meetingtest.NewSnapshots(akka.Snapshot{WhiteboardEngine: "excalidraw",
			Users: []akka.SnapshotUser{{UserID: "writer", Role: model.Viewer, WhiteboardWriteAccess: true}}}),
		Publisher: meetingtest.NewPublisher(), Clock: clock.NewFake(time.Now()),
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)),
	})
	st.SetListener(reg)
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	go func() { _ = reg.Run(ctx) }()
	return ctx, reg
}

// joinPoster joins c to m-1 as writer and returns what posts a client message on its session.
func joinPoster(t *testing.T, ctx context.Context, reg *meeting.Registry, c *conn) func(string) {
	t.Helper()
	jctx, jcancel := context.WithTimeout(ctx, meetingtest.Wait)
	t.Cleanup(jcancel)
	sess, err := reg.Join(jctx, meeting.Identity{MeetingID: "m-1", UserID: "writer"}, c)
	if err != nil {
		t.Fatal(err)
	}
	return func(text string) {
		t.Helper()
		m, perr := protocol.DecodeClientMessage([]byte(text), protocol.Limits{MaxChangesPerCommit: 500})
		if perr != nil {
			t.Fatal(perr)
		}
		if err := sess.Post(jctx, meeting.Inbound{Msg: m}); err != nil {
			t.Fatal(err)
		}
	}
}
