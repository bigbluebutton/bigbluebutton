// Package wire is the framing of the channels of a cluster (B6-SPEC section 2.1): every message is
// [length u32 BE][type u8][body], the length counting the body. Pure: no I/O.
package wire

import (
	"encoding/binary"
	"encoding/json"
	"errors"
)

// Type is the type byte of a message.
type Type uint8

// The messages of a channel between an edge and a processor. Control messages between the primary
// and a child use types from 64 up (cmd/bbb-whiteboard-server2).
const (
	// From the edge.
	Hello   Type = 1
	Open    Type = 2
	Data    Type = 3
	Written Type = 4
	Ended   Type = 5
	// From the processor.
	Out        Type = 16
	Frame      Type = 17
	Ref        Type = 18
	Drop       Type = 19
	Consumed   Type = 20
	CloseWrite Type = 21
	Close      Type = 22
)

// HeaderSize is the length and type bytes before a body.
const HeaderSize = 5

// DefaultMax is cluster.maxFrameBytes' default (64 MiB).
const DefaultMax = 64 << 20

var (
	// ErrTooLarge: a length above the decoder's Max.
	ErrTooLarge = errors.New("wire: message over the maximum length")
	// ErrShort: a body shorter than its fields.
	ErrShort = errors.New("wire: body too short")
)

// Append appends one message to dst.
func Append(dst []byte, t Type, body []byte) []byte {
	dst = binary.BigEndian.AppendUint32(dst, uint32(len(body)))
	dst = append(dst, byte(t))
	return append(dst, body...)
}

// Msg is one decoded message; Body is owned by the caller (never a view of a later Push).
type Msg struct {
	Type Type
	Body []byte
}

// Decoder splits a stream into messages. The zero value uses DefaultMax.
type Decoder struct {
	// Max is the largest body accepted; 0 means DefaultMax.
	Max int
	buf []byte
	err error
}

// Push adds a chunk of the stream and returns the messages it completes, in order. A length above
// Max returns ErrTooLarge (the stream is then unusable).
func (d *Decoder) Push(chunk []byte) ([]Msg, error) {
	if d.err != nil {
		return nil, d.err
	}
	max := d.Max
	if max <= 0 {
		max = DefaultMax
	}
	var out []Msg
	// Whole messages of the chunk are cut from it directly when nothing is held, so a large read of
	// many messages is not copied twice.
	src := chunk
	if len(d.buf) > 0 {
		d.buf = append(d.buf, chunk...)
		src = d.buf
	}
	off := 0
	for len(src)-off >= HeaderSize {
		n := binary.BigEndian.Uint32(src[off:])
		if uint64(n) > uint64(max) {
			d.err = ErrTooLarge
			d.buf = nil
			return out, d.err
		}
		end := off + HeaderSize + int(n)
		if end > len(src) {
			break
		}
		// A copy per body: the caller owns it and the source is reused by later pushes.
		body := make([]byte, n)
		copy(body, src[off+HeaderSize:end])
		out = append(out, Msg{Type: Type(src[off+4]), Body: body})
		off = end
	}
	rest := src[off:]
	switch {
	case len(rest) == 0:
		d.buf = d.buf[:0]
	case len(d.buf) > 0 && off == 0:
		// Still the same incomplete message: d.buf already holds it.
	default:
		// Keep the rest in a buffer of our own (never the caller's chunk).
		d.buf = append(make([]byte, 0, len(rest)), rest...)
	}
	if len(d.buf) == 0 && cap(d.buf) > 64<<10 {
		// Do not keep the memory of one large message for the life of the channel.
		d.buf = nil
	}
	return out, nil
}

// Identity is the body of Open after the conn id (JSON).
type Identity struct {
	Remote       string `json:"remote"`
	MeetingID    string `json:"meetingId"`
	UserID       string `json:"userId"`
	UserName     string `json:"userName"`
	IsModerator  bool   `json:"isModerator"`
	IsPresenter  bool   `json:"isPresenter"`
	SessionToken string `json:"sessionToken"`
}

// The bodies. Each Append* appends one body to dst; each Decode* reads one (ErrShort when too short).
// at is microseconds since the Unix epoch.

func AppendHello(dst []byte, edge uint16, pid uint32) []byte {
	dst = binary.BigEndian.AppendUint16(dst, edge)
	return binary.BigEndian.AppendUint32(dst, pid)
}

func DecodeHello(b []byte) (edge uint16, pid uint32, err error) {
	if len(b) < 6 {
		return 0, 0, ErrShort
	}
	return binary.BigEndian.Uint16(b), binary.BigEndian.Uint32(b[2:]), nil
}

func AppendOpen(dst []byte, conn uint32, id Identity) []byte {
	dst = binary.BigEndian.AppendUint32(dst, conn)
	j, err := json.Marshal(id)
	if err != nil {
		// Identity has only strings and booleans: Marshal cannot fail.
		panic(err)
	}
	return append(dst, j...)
}

func DecodeOpen(b []byte) (conn uint32, id Identity, err error) {
	if len(b) < 4 {
		return 0, id, ErrShort
	}
	if err := json.Unmarshal(b[4:], &id); err != nil {
		return 0, Identity{}, err
	}
	return binary.BigEndian.Uint32(b), id, nil
}

// AppendData is the body of Data and Out: conn, at, the bytes.
func AppendData(dst []byte, conn uint32, at int64, p []byte) []byte {
	dst = binary.BigEndian.AppendUint32(dst, conn)
	dst = binary.BigEndian.AppendUint64(dst, uint64(at))
	return append(dst, p...)
}

// DecodeData returns p as a view of b.
func DecodeData(b []byte) (conn uint32, at int64, p []byte, err error) {
	if len(b) < 12 {
		return 0, 0, nil, ErrShort
	}
	return binary.BigEndian.Uint32(b), int64(binary.BigEndian.Uint64(b[4:])), b[12:], nil
}

// AppendTotal is the body of Written and Consumed: conn, a running total.
func AppendTotal(dst []byte, conn uint32, total uint64) []byte {
	dst = binary.BigEndian.AppendUint32(dst, conn)
	return binary.BigEndian.AppendUint64(dst, total)
}

func DecodeTotal(b []byte) (conn uint32, total uint64, err error) {
	if len(b) < 12 {
		return 0, 0, ErrShort
	}
	return binary.BigEndian.Uint32(b), binary.BigEndian.Uint64(b[4:]), nil
}

// AppendConn is the body of Ended, CloseWrite and Close: the conn id only.
func AppendConn(dst []byte, conn uint32) []byte { return binary.BigEndian.AppendUint32(dst, conn) }

func DecodeConn(b []byte) (conn uint32, err error) {
	if len(b) < 4 {
		return 0, ErrShort
	}
	return binary.BigEndian.Uint32(b), nil
}

// AppendFrame is the body of Frame: id, the bytes.
func AppendFrame(dst []byte, id uint32, p []byte) []byte {
	dst = binary.BigEndian.AppendUint32(dst, id)
	return append(dst, p...)
}

// DecodeFrame returns p as a view of b.
func DecodeFrame(b []byte) (id uint32, p []byte, err error) {
	if len(b) < 4 {
		return 0, nil, ErrShort
	}
	return binary.BigEndian.Uint32(b), b[4:], nil
}

// AppendRef is the body of Ref: conn, at, id.
func AppendRef(dst []byte, conn uint32, at int64, id uint32) []byte {
	dst = binary.BigEndian.AppendUint32(dst, conn)
	dst = binary.BigEndian.AppendUint64(dst, uint64(at))
	return binary.BigEndian.AppendUint32(dst, id)
}

func DecodeRef(b []byte) (conn uint32, at int64, id uint32, err error) {
	if len(b) < 16 {
		return 0, 0, 0, ErrShort
	}
	return binary.BigEndian.Uint32(b), int64(binary.BigEndian.Uint64(b[4:])), binary.BigEndian.Uint32(b[12:]), nil
}

// AppendDrop is the body of Drop: the ids, u32 each.
func AppendDrop(dst []byte, ids []uint32) []byte {
	for _, id := range ids {
		dst = binary.BigEndian.AppendUint32(dst, id)
	}
	return dst
}

// DecodeDrop reads the ids; a length that is not a multiple of 4 is ErrShort (the last id cut).
func DecodeDrop(b []byte) ([]uint32, error) {
	if len(b)%4 != 0 {
		return nil, ErrShort
	}
	ids := make([]uint32, len(b)/4)
	for i := range ids {
		ids[i] = binary.BigEndian.Uint32(b[4*i:])
	}
	return ids, nil
}

// NextID is the id after id on a channel: u32, wrapping, skipping 0.
func NextID(id uint32) uint32 {
	id++
	if id == 0 {
		id = 1
	}
	return id
}
