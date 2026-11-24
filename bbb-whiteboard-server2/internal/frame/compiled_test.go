package frame_test

import (
	"bytes"
	"testing"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/frame"
)

// Compiled (the B0 decision, B4B5-SPEC section 1 item 7): one message framed once, header and
// payload in one slice, read back by ws.ReadFrame as a final unmasked frame with the payload given,
// text or binary, for every header length (payloads under 126 bytes, under 65536, above).

func payloadOf(n int) []byte {
	b := make([]byte, n)
	for i := range b {
		b[i] = byte('a' + i%26)
	}
	return b
}

func TestCompiledText(t *testing.T) {
	for _, n := range []int{0, 1, 125, 126, 127, 65535, 65536, 1 << 20} {
		payload := payloadOf(n)
		c := frame.CompileText(payload)
		if c.Binary() {
			t.Fatalf("n=%d: a text message says binary", n)
		}
		if c.PayloadLen() != n {
			t.Fatalf("n=%d: PayloadLen %d", n, c.PayloadLen())
		}
		f, err := ws.ReadFrame(bytes.NewReader(c.Wire()))
		if err != nil {
			t.Fatalf("n=%d: ReadFrame: %v", n, err)
		}
		if f.Header.OpCode != ws.OpText || !f.Header.Fin || f.Header.Masked || f.Header.Length != int64(n) {
			t.Fatalf("n=%d: header %+v, want a final unmasked text frame of %d bytes", n, f.Header, n)
		}
		if !bytes.Equal(f.Payload, payload) {
			t.Fatalf("n=%d: payload differs", n)
		}
		want, err := ws.CompileFrame(ws.NewTextFrame(payload))
		if err != nil {
			t.Fatalf("CompileFrame: %v", err)
		}
		if !bytes.Equal(c.Wire(), want) {
			t.Fatalf("n=%d: Wire differs from ws.CompileFrame (%d bytes, want %d)", n, len(c.Wire()), len(want))
		}
		if len(c.Wire()) != n+ws.HeaderSize(f.Header) {
			t.Fatalf("n=%d: Wire is %d bytes, want %d + header %d", n, len(c.Wire()), n, ws.HeaderSize(f.Header))
		}
	}
}

func TestCompiledBinary(t *testing.T) {
	for _, n := range []int{1, 200, 70000} {
		payload := append([]byte{0x01}, payloadOf(n-1)...)
		c := frame.CompileBinary(payload)
		if !c.Binary() || c.PayloadLen() != n {
			t.Fatalf("n=%d: Binary %v, PayloadLen %d", n, c.Binary(), c.PayloadLen())
		}
		f, err := ws.ReadFrame(bytes.NewReader(c.Wire()))
		if err != nil {
			t.Fatalf("n=%d: ReadFrame: %v", n, err)
		}
		if f.Header.OpCode != ws.OpBinary || !f.Header.Fin || f.Header.Masked || !bytes.Equal(f.Payload, payload) {
			t.Fatalf("n=%d: header %+v, want a final unmasked binary frame with the payload", n, f.Header)
		}
	}
}

func TestCompiledIsACopy(t *testing.T) {
	payload := []byte(`{"t":"batch","ts":1,"items":[]}`)
	c := frame.CompileText(payload)
	payload[2] = 'X'
	f, err := ws.ReadFrame(bytes.NewReader(c.Wire()))
	if err != nil {
		t.Fatalf("ReadFrame: %v", err)
	}
	if string(f.Payload) != `{"t":"batch","ts":1,"items":[]}` {
		t.Fatalf("the compiled frame shares the caller's buffer: %s", f.Payload)
	}
	// Two reads of Wire give the same bytes: the frame is read-only.
	if !bytes.Equal(c.Wire(), c.Wire()) {
		t.Fatalf("Wire differs between calls")
	}
}

func TestCompiledTwoFramesBackToBack(t *testing.T) {
	a := frame.CompileText([]byte(`{"t":"a"}`))
	b := frame.CompileBinary([]byte{0x00, 'b'})
	stream := bytes.NewReader(append(append([]byte(nil), a.Wire()...), b.Wire()...))
	fa, err := ws.ReadFrame(stream)
	if err != nil || string(fa.Payload) != `{"t":"a"}` {
		t.Fatalf("first frame %+v (%v)", fa, err)
	}
	fb, err := ws.ReadFrame(stream)
	if err != nil || fb.Header.OpCode != ws.OpBinary || !bytes.Equal(fb.Payload, []byte{0x00, 'b'}) {
		t.Fatalf("second frame %+v (%v)", fb, err)
	}
	if stream.Len() != 0 {
		t.Fatalf("%d bytes left after two frames", stream.Len())
	}
}
