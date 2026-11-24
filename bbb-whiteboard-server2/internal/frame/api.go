package frame

import "github.com/gobwas/ws"

// Compiled is one server message framed once (the B0 decision, B4B5-SPEC section 1 item 7): the
// websocket header and the payload in one byte slice (ws.CompileFrame of a final, unmasked text or
// binary frame), shared by pointer and written as it is to every socket that gets the message.
// Read-only after it is made; safe for concurrent use.
type Compiled struct {
	wire    []byte
	payload int
	binary  bool
}

func compile(f ws.Frame, binary bool) *Compiled {
	wire, err := ws.CompileFrame(f)
	if err != nil {
		// CompileFrame only fails on a header it cannot write (a control frame over 125 bytes); a
		// data frame of any length always compiles.
		panic("frame: " + err.Error())
	}
	return &Compiled{wire: wire, payload: len(f.Payload), binary: binary}
}

// CompileText frames payload as a text message.
func CompileText(payload []byte) *Compiled { return compile(ws.NewTextFrame(payload), false) }

// CompileBinary frames payload as a binary message (a 0x00 or 0x01 frame of shared compression).
func CompileBinary(payload []byte) *Compiled { return compile(ws.NewBinaryFrame(payload), true) }

// Wire is the header and the payload, ready for net.Conn.Write (or one entry of net.Buffers).
func (c *Compiled) Wire() []byte { return c.wire }

// PayloadLen is the length of the payload (the message bytes the metrics count).
func (c *Compiled) PayloadLen() int { return c.payload }

// Binary says the message is a binary frame.
func (c *Compiled) Binary() bool { return c.binary }
