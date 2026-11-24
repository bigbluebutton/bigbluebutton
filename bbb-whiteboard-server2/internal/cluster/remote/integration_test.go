package remote

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/gobwas/ws/wsutil"

	"bbb-whiteboard-server2/internal/cluster/wire"
)

// tapConn counts the messages written on a channel (the processor's end).
type tapConn struct {
	net.Conn
	mu     sync.Mutex
	dec    wire.Decoder
	counts map[wire.Type]int
}

func (t *tapConn) Write(p []byte) (int, error) {
	t.mu.Lock()
	msgs, _ := t.dec.Push(p)
	for _, m := range msgs {
		t.counts[m.Type]++
	}
	t.mu.Unlock()
	return t.Conn.Write(p)
}

func (t *tapConn) count(typ wire.Type) int {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.counts[typ]
}

// cluster is the whole path of one channel: a TCP listener upgraded with gobwas, a Pump, a unix
// socket pair, an Edge whose adopt runs handler on each Conn.
type cluster struct {
	t        *testing.T
	addr     string
	pump     *Pump
	edge     *Edge
	tap      *tapConn
	edgeEnd  net.Conn // the pump's end of the channel
	pumpDone chan error
	edgeDone chan error
}

func newCluster(t *testing.T, opts Options, handler func(*Conn, wire.Identity)) *cluster {
	t.Helper()
	a, b := socketPair(t)
	tap := &tapConn{Conn: a, counts: map[wire.Type]int{}}
	popts, eopts := opts, opts
	popts.From, popts.To = "e0", "p0"
	eopts.From, eopts.To = "p0", "e0"
	cl := &cluster{t: t, tap: tap, edgeEnd: b, pumpDone: make(chan error, 1), edgeDone: make(chan error, 1)}
	cl.edge = NewEdge(tap, eopts, func(c *Conn, id wire.Identity) { go handler(c, id) })
	cl.pump = NewPump(b, 0, 0, popts)
	ctx := runCtx(t)
	go func() { cl.edgeDone <- cl.edge.Run(ctx) }()
	go func() { cl.pumpDone <- cl.pump.Run(ctx) }()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	cl.addr = ln.Addr().String()
	srv := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		nc, rw, _, err := ws.UpgradeHTTP(r, w)
		if err != nil {
			return
		}
		id := wire.Identity{Remote: nc.RemoteAddr().String(), MeetingID: r.URL.Query().Get("m"), UserID: "u"}
		if !cl.pump.Open(nc, rw.Reader, id) {
			nc.Close()
		}
	})}
	go func() { _ = srv.Serve(ln) }()
	t.Cleanup(func() {
		srv.Close()
		cl.pump.Close()
		cl.edge.Close()
	})
	return cl
}

type client struct {
	nc net.Conn
	r  io.Reader
}

func (cl *cluster) dial(query string) *client {
	cl.t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	nc, br, _, err := ws.Dialer{}.Dial(ctx, "ws://"+cl.addr+"/ws?"+query)
	if err != nil {
		cl.t.Fatal(err)
	}
	c := &client{nc: nc, r: nc}
	if br != nil {
		c.r = br
	}
	cl.t.Cleanup(func() { nc.Close() })
	return c
}

func (c *client) send(p []byte) error { return wsutil.WriteClientMessage(c.nc, ws.OpText, p) }

func (c *client) recv() ([]byte, error) {
	_ = c.nc.SetReadDeadline(time.Now().Add(20 * time.Second))
	data, _, err := wsutil.ReadServerData(struct {
		io.Reader
		io.Writer
	}{c.r, c.nc})
	return data, err
}

// frames reads raw server frames until the connection ends.
func (c *client) frames() ([]ws.Frame, error) {
	_ = c.nc.SetReadDeadline(time.Now().Add(20 * time.Second))
	var out []ws.Frame
	for {
		f, err := ws.ReadFrame(c.r)
		if err != nil {
			return out, err
		}
		out = append(out, f)
	}
}

// echo answers every client message with itself.
func echo(c *Conn, _ wire.Identity) {
	defer c.Close()
	for {
		data, op, err := wsutil.ReadClientData(c)
		if err != nil {
			return
		}
		_ = c.SetWriteDeadline(time.Now().Add(10 * time.Second))
		if err := wsutil.WriteServerMessage(c, op, data); err != nil {
			return
		}
	}
}

func TestIntegrationEchoOrderLargeAndMany(t *testing.T) {
	cl := newCluster(t, testOptions("", ""), echo)
	const sockets = 24
	var wg sync.WaitGroup
	for i := range sockets {
		c := cl.dial(fmt.Sprintf("m=m%d", i))
		wg.Go(func() {
			go func() {
				for j := range 60 {
					size := 1 + (i*131+j*977)%5000
					if j == 30 && i%6 == 0 {
						size = 5 << 20 // several MiB in one frame
					}
					p := bytes.Repeat([]byte{byte('a' + j%26)}, size)
					p[0] = byte(j)
					_ = c.send(p)
				}
			}()
			for j := range 60 {
				size := 1 + (i*131+j*977)%5000
				if j == 30 && i%6 == 0 {
					size = 5 << 20
				}
				got, err := c.recv()
				if err != nil {
					t.Errorf("socket %d message %d: %v", i, j, err)
					return
				}
				if len(got) != size || got[0] != byte(j) {
					t.Errorf("socket %d message %d: %d bytes first %d, want %d bytes first %d", i, j, len(got), got[0], size, j)
					return
				}
			}
		})
	}
	wg.Wait()
	if n := cl.pump.Sockets(); n != sockets {
		t.Fatalf("pump sockets %d", n)
	}
	if n := cl.edge.Conns(); n != sockets {
		t.Fatalf("edge conns %d", n)
	}
}

func TestIntegrationInterning(t *testing.T) {
	var mu sync.Mutex
	var conns []*Conn
	adopted := make(chan struct{}, 64)
	cl := newCluster(t, testOptions("", ""), func(c *Conn, id wire.Identity) {
		mu.Lock()
		conns = append(conns, c)
		mu.Unlock()
		adopted <- struct{}{}
		_, _ = io.Copy(io.Discard, c)
	})
	const sockets = 10
	clients := make([]*client, sockets)
	for i := range clients {
		clients[i] = cl.dial("m=shared")
		<-adopted
	}
	// One frame compiled once, written as the same slice to every socket (writeTick's writev of
	// net.Buffers falls back to one Write per buffer on a Conn).
	payload := bytes.Repeat([]byte("{\"t\":\"x\"}"), 1000)
	var hdr bytes.Buffer
	_ = ws.WriteHeader(&hdr, ws.Header{Fin: true, OpCode: ws.OpText, Length: int64(len(payload))})
	compiled := append(hdr.Bytes(), payload...)
	mu.Lock()
	targets := append([]*Conn(nil), conns...)
	mu.Unlock()
	var wg sync.WaitGroup
	for _, c := range targets {
		wg.Go(func() {
			for range 2 {
				bufs := net.Buffers{[]byte{0x81, 2, 'h', 'i'}, compiled}
				_ = c.SetWriteDeadline(time.Now().Add(5 * time.Second))
				if _, err := bufs.WriteTo(c); err != nil {
					t.Error(err)
				}
			}
		})
	}
	wg.Wait()
	for i, c := range clients {
		for range 2 {
			if got, err := c.recv(); err != nil || string(got) != "hi" {
				t.Fatalf("socket %d: %q %v", i, got, err)
			}
			if got, err := c.recv(); err != nil || !bytes.Equal(got, payload) {
				t.Fatalf("socket %d: shared frame %d bytes %v", i, len(got), err)
			}
		}
	}
	if n := cl.tap.count(wire.Frame); n != 1 {
		t.Fatalf("%d frame messages, want 1", n)
	}
	if n := cl.tap.count(wire.Ref); n != 2*sockets {
		t.Fatalf("%d ref messages, want %d", n, 2*sockets)
	}
}

func TestIntegrationProcessorLost(t *testing.T) {
	opts := testOptions("", "")
	opts.Lifecycle = true
	opts.DrainWindowMs = 2000
	partial := make(chan struct{}, 1)
	cl := newCluster(t, opts, func(c *Conn, id wire.Identity) {
		if id.MeetingID == "partial" {
			// The header of a 1000 byte frame and 10 bytes of it.
			_ = ws.WriteHeader(c, ws.Header{Fin: true, OpCode: ws.OpText, Length: 1000})
			_, _ = c.Write(make([]byte, 10))
			partial <- struct{}{}
			_, _ = io.Copy(io.Discard, c)
			return
		}
		echo(c, id)
	})
	var clients []*client
	for range 4 {
		c := cl.dial("m=ok")
		if err := c.send([]byte("ping")); err != nil {
			t.Fatal(err)
		}
		if got, err := c.recv(); err != nil || string(got) != "ping" {
			t.Fatalf("echo %q %v", got, err)
		}
		clients = append(clients, c)
	}
	mid := cl.dial("m=partial")
	<-partial
	time.Sleep(50 * time.Millisecond)
	// The processor goes.
	cl.edge.Close()
	select {
	case <-cl.pumpDone:
	case <-time.After(5 * time.Second):
		t.Fatal("the pump did not see the loss")
	}
	seen := map[int64]bool{}
	for i, c := range clients {
		frames, _ := c.frames()
		if len(frames) != 2 {
			t.Fatalf("socket %d: %d frames", i, len(frames))
		}
		var bye byeMsg
		if err := json.Unmarshal(frames[0].Payload, &bye); err != nil || bye.T != "bye" || bye.Code != 4006 {
			t.Fatalf("socket %d: bye %q", i, frames[0].Payload)
		}
		seen[bye.RetryAfterMs] = true
		if code, reason := ws.ParseCloseFrameData(frames[1].Payload); frames[1].Header.OpCode != ws.OpClose || code != 4006 || reason != "unavailable" {
			t.Fatalf("socket %d: close %d %q", i, code, reason)
		}
		c.nc.Close()
	}
	if len(seen) != len(clients) {
		t.Fatalf("retryAfterMs not spread: %v", seen)
	}
	// In the middle of a frame: closed at once, no close frame (1006 for the client).
	_ = mid.nc.SetReadDeadline(time.Now().Add(5 * time.Second))
	h, err := ws.ReadHeader(mid.r)
	if err != nil || h.Length != 1000 {
		t.Fatalf("partial header %+v %v", h, err)
	}
	n, err := io.Copy(io.Discard, mid.r)
	if n != 10 || err != nil {
		t.Fatalf("partial frame: %d bytes then %v, want 10 then EOF", n, err)
	}
	eventually(t, 5*time.Second, "sockets closed", func() bool { return cl.pump.Sockets() == 0 })
}

func TestIntegrationEdgeLost(t *testing.T) {
	readErr := make(chan error, 1)
	writeErr := make(chan error, 1)
	cl := newCluster(t, testOptions("", ""), func(c *Conn, id wire.Identity) {
		_, err := io.Copy(io.Discard, c)
		readErr <- err
		_, err = c.Write([]byte("late"))
		writeErr <- err
	})
	cl.dial("m=x")
	eventually(t, 5*time.Second, "adopted", func() bool { return cl.edge.Conns() == 1 })
	// The edge's end of the channel goes (the edge process died).
	cl.edgeEnd.Close()
	select {
	case err := <-readErr:
		if err != nil {
			t.Fatalf("Read after the edge lost: %v, want EOF", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the server-side Conn did not end")
	}
	if err := <-writeErr; !errors.Is(err, net.ErrClosed) {
		t.Fatalf("Write after the edge lost: %v", err)
	}
	select {
	case err := <-cl.edgeDone:
		if err == nil {
			t.Fatal("Edge.Run returned nil")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Edge.Run did not end")
	}
	if cl.edge.Conns() != 0 {
		t.Fatal("conns left after the loss")
	}
}

func TestIntegrationSlowClient(t *testing.T) {
	old := closeFlush
	closeFlush = 300 * time.Millisecond
	defer func() { closeFlush = old }()
	var written atomic.Int64
	result := make(chan error, 1)
	cl := newCluster(t, testOptions("", ""), func(c *Conn, id wire.Identity) {
		defer c.Close()
		chunk := bytes.Repeat([]byte("y"), 64<<10)
		var hdr bytes.Buffer
		_ = ws.WriteHeader(&hdr, ws.Header{Fin: true, OpCode: ws.OpBinary, Length: int64(len(chunk))})
		h := hdr.Bytes()
		for written.Load() < 1<<30 {
			// The gateway's write: a deadline, then the frame.
			_ = c.SetWriteDeadline(time.Now().Add(300 * time.Millisecond))
			if _, err := c.Write(h); err != nil {
				result <- err
				return
			}
			_ = c.SetWriteDeadline(time.Now().Add(300 * time.Millisecond))
			if _, err := c.Write(chunk); err != nil {
				result <- err
				return
			}
			written.Add(int64(len(chunk)))
		}
		result <- nil
	})
	c := cl.dial("m=slow")
	_ = c.nc.(*net.TCPConn).SetReadBuffer(16 << 10)
	select {
	case err := <-result:
		if !isTimeout(err) {
			t.Fatalf("Write to a client that does not read: %v after %d bytes", err, written.Load())
		}
	case <-time.After(60 * time.Second):
		t.Fatalf("no timeout after %d bytes", written.Load())
	}
	t.Logf("the window held after %d bytes", written.Load())
	// The Conn closed: the edge cuts the socket once closeFlush passed.
	eventually(t, 5*time.Second, "socket closed", func() bool { return cl.pump.Sockets() == 0 })
}
