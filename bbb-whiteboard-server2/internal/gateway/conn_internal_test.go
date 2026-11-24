package gateway

import (
	"bytes"
	"net"
	"testing"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/meeting"
)

func idleConn(t *testing.T, opts Options) *conn {
	t.Helper()
	a, b := net.Pipe()
	t.Cleanup(func() { _ = a.Close(); _ = b.Close() })
	return newConn(NewServer(opts, nil, nil, nil), a, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
}

// TestPreviewsAllWritten: every previews frame the relay hands over is written, in the order it was
// queued among the lane's frames, as ws sends each one in send order (connection.ts sends unless
// bufferedAmount is over previewMaxBufferedBytes); two flushes before the writer wakes (two pages
// due on one tick, or one page during a backlog) lose nothing, and an elements frame queued after a
// preview never overtakes it (the meeting releases a commit after the previews it replaces).
func TestPreviewsAllWritten(t *testing.T) {
	c := idleConn(t, Options{PreviewMaxBufferedBytes: 1 << 20})
	frames := []string{
		`{"t":"previews","pageId":"a","previews":[]}`,
		`{"t":"previews","pageId":"b","previews":[]}`,
		`{"t":"previews","pageId":"a","previews":[{}]}`,
	}
	for _, f := range frames {
		if !c.SendPreview([]byte(f)) {
			t.Fatalf("SendPreview(%s) refused on an idle socket", f)
		}
	}
	if !c.Send(meeting.Outbound{Frame: []byte(`{"t":"elements"}`)}) {
		t.Fatalf("Send refused")
	}
	if !c.SendPreview([]byte(`{"t":"previews","pageId":"c","previews":[]}`)) {
		t.Fatalf("SendPreview refused on an idle socket")
	}
	want := append(append([]string(nil), frames...), `{"t":"elements"}`, `{"t":"previews","pageId":"c","previews":[]}`)
	for i, w := range want {
		it, ok := c.next()
		if !ok || string(it.frame) != w {
			t.Fatalf("write %d: %q (%v), want %q", i, it.frame, ok, w)
		}
		c.written(len(it.frame))
	}
	if it, ok := c.next(); ok {
		t.Fatalf("extra write %q", it.frame)
	}
	if q := c.QueuedBytes(); q != 0 {
		t.Fatalf("queued %d after every write, want 0", q)
	}
}

// TestPreviewsBoundedByBuffer: past previewMaxBufferedBytes queued, previews are refused (the bound
// that keeps the preview queue small).
func TestPreviewsBoundedByBuffer(t *testing.T) {
	c := idleConn(t, Options{PreviewMaxBufferedBytes: 100})
	f := make([]byte, 60)
	if !c.SendPreview(f) || !c.SendPreview(f) {
		t.Fatalf("previews refused below the bound")
	}
	if c.SendPreview(f) {
		t.Fatalf("a preview accepted with %d bytes queued over a bound of 100", c.QueuedBytes())
	}
}

// TestCloseEcho: the client's close frame is answered with its code and reason (receiverOnConclude
// of ws: websocket.close(code, reason)), or an empty close for one without a code, and the
// connection ends.
func TestCloseEcho(t *testing.T) {
	cases := []struct {
		name string
		body []byte
		want []byte
	}{
		{"code and reason", ws.NewCloseFrameBody(4000, "bye"), ws.NewCloseFrameBody(4000, "bye")},
		{"code only", ws.NewCloseFrameBody(1000, ""), ws.NewCloseFrameBody(1000, "")},
		{"no code", nil, []byte{}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			server, client := net.Pipe()
			defer client.Close()
			c := newConn(NewServer(Options{WriteTimeout: time.Second}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
			go c.writeLoop()
			go c.readLoop()
			go func() {
				_ = ws.WriteFrame(client, ws.MaskFrame(ws.NewCloseFrame(tc.body)))
			}()
			_ = client.SetReadDeadline(time.Now().Add(2 * time.Second))
			f, err := ws.ReadFrame(client)
			if err != nil {
				t.Fatalf("no close answer: %v", err)
			}
			if f.Header.OpCode != ws.OpClose || !bytes.Equal(f.Payload, tc.want) {
				t.Fatalf("answer %v %q, want close %q", f.Header.OpCode, f.Payload, tc.want)
			}
			select {
			case <-c.done:
			case <-time.After(2 * time.Second):
				t.Fatalf("the connection did not end after the close echo")
			}
		})
	}
}

// TestWriteDeadlinePerProgress: WriteTimeout bounds how long the socket may take to accept the next
// piece of a frame, not the whole frame: a large page chunk to a slow but reading client goes
// through (Node buffers it), a client that stops reading is still cut.
func TestWriteDeadlinePerProgress(t *testing.T) {
	server, client := net.Pipe()
	defer client.Close()
	defer server.Close()
	c := newConn(NewServer(Options{WriteTimeout: 100 * time.Millisecond}, nil, nil, nil), server, nil, meeting.Identity{MeetingID: "m-1", UserID: "u-1"}, "u-1")
	payload := bytes.Repeat([]byte("x"), 1<<20)
	read := make(chan int, 1)
	go func() {
		buf := make([]byte, 64<<10)
		total := 0
		for total < len(payload)+10 {
			n, err := client.Read(buf)
			total += n
			if err != nil {
				break
			}
			time.Sleep(40 * time.Millisecond)
		}
		read <- total
	}()
	if err := c.write(ws.NewTextFrame(payload)); err != nil {
		t.Fatalf("a slow but reading client was cut: %v", err)
	}
	if err := c.write(ws.NewTextFrame([]byte("next"))); err == nil {
		t.Fatalf("a client that stopped reading was not cut")
	}
	if n := <-read; n < len(payload) {
		t.Fatalf("client read %d bytes", n)
	}
}

// TestCloseTimerStoppedWhenTheSocketEnds: the timer that cuts a socket not answering its close
// frame is stopped once the socket ends; an armed timer would hold the socket, its server and the
// meetings behind it (page texts included) for closeTimeout after it is gone.
func TestCloseTimerStoppedWhenTheSocketEnds(t *testing.T) {
	c := idleConn(t, Options{})
	c.Close(meeting.CloseSlowConsumer, "slow consumer")
	c.mu.Lock()
	timer := c.closeTimer
	c.mu.Unlock()
	if timer == nil {
		t.Fatalf("no close timer after a close frame was queued")
	}
	c.terminate()
	if timer.Stop() {
		t.Fatalf("the close timer was still armed after the socket ended")
	}
}
