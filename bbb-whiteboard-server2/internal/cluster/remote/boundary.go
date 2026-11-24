package remote

import "encoding/binary"

// Boundary follows the websocket frames of a server's outbound byte stream (unmasked frames).
// A masked frame is followed too (its 4 mask bytes are part of the header), so the edge also uses
// it on a client's stream to see its close frame.
type Boundary struct {
	hdr  [14]byte
	hn   int    // header bytes held
	need int    // the header's size once its second byte is known
	left uint64 // payload bytes of the current frame still to come
	op   byte   // the current frame's opcode
	// closes counts the complete close frames.
	closes int
}

// Feed adds the next bytes of the stream.
func (b *Boundary) Feed(p []byte) {
	for len(p) > 0 {
		if b.left > 0 {
			k := min(uint64(len(p)), b.left)
			b.left -= k
			p = p[k:]
			if b.left == 0 {
				b.complete()
			}
			continue
		}
		b.hdr[b.hn] = p[0]
		b.hn++
		p = p[1:]
		if b.hn == 2 {
			b.need = 2
			switch b.hdr[1] & 0x7f {
			case 126:
				b.need += 2
			case 127:
				b.need += 8
			}
			if b.hdr[1]&0x80 != 0 {
				b.need += 4
			}
		}
		if b.hn < 2 || b.hn < b.need {
			continue
		}
		switch n := b.hdr[1] & 0x7f; n {
		case 126:
			b.left = uint64(binary.BigEndian.Uint16(b.hdr[2:4]))
		case 127:
			b.left = binary.BigEndian.Uint64(b.hdr[2:10])
		default:
			b.left = uint64(n)
		}
		b.op = b.hdr[0] & 0x0f
		b.hn, b.need = 0, 0
		if b.left == 0 {
			b.complete()
		}
	}
}

func (b *Boundary) complete() {
	if b.op == 0x8 {
		b.closes++
	}
}

// AtBoundary: every byte fed so far belongs to a complete frame.
func (b *Boundary) AtBoundary() bool { return b.hn == 0 && b.left == 0 }
