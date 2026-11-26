// Package remote is the channel between an edge and a processor (B6-SPEC sections 2.2 to 2.4): on the
// processor, an Edge serves one channel and gives the gateway a Conn (a net.Conn) per socket of that
// edge; on the edge, a Pump moves the raw bytes of its sockets to and from one processor.
//
// Each end of a channel has one writer goroutine with a queue (everything queued leaves in one
// writev) and one reader goroutine. Everything of one socket crosses its channel in order, both ways.
// Flow control mirrors a local socket: a Conn's Write blocks while SocketWindow bytes are not yet
// confirmed written to the kernel by the edge (written), and the edge stops reading a socket while
// InboundWindow bytes of it are not confirmed read by the gateway (consumed).
package remote

import (
	"log/slog"
	"time"
)

const (
	// SocketWindow: a Conn's Write blocks while this many written bytes are not confirmed by the
	// edge (the kernel buffer of a local socket).
	SocketWindow = 256 << 10
	// InboundWindow: the edge stops reading a socket while this many of its bytes are not confirmed
	// as consumed by the processor.
	InboundWindow = 1 << 20
	// ReadChunk is the edge's read size per socket.
	ReadChunk = 32 << 10
	// ConsumedEvery: the processor confirms consumed bytes when this many were read since the last
	// confirmation, or when the inbox is empty.
	ConsumedEvery = 16 << 10
	// CloseFlush bounds how long the edge writes what is queued before a close.
	CloseFlush = 5 * time.Second
)

// closeFlush is CloseFlush (shorter in tests).
var closeFlush = CloseFlush

// defaultInternIdle applies when Options.InternIdle is not set (2 x the default stateIntervalMs).
const defaultInternIdle = 10 * time.Second

// Options of both ends.
type Options struct {
	// InternMinBytes: writes at least this large are interned (0: never).
	InternMinBytes int
	// InternIdle: interned frames unused this long are dropped (2 x cluster.stateIntervalMs).
	InternIdle time.Duration
	// HighWaterBytes: the edge stops reading the sockets of this channel while more is queued on it.
	HighWaterBytes int
	// MaxFrameBytes: a longer message closes the channel.
	MaxFrameBytes int
	// From and To are the worker names of this end and the other (the labels of wb_ipc_*).
	From, To string
	// TickLength is the tick length for wb_ipc_backlog_ticks (nil: 50 ms).
	TickLength func() time.Duration
	// Lifecycle and DrainWindowMs: the edge's answers when the processor is lost (bye 4006 with a
	// retryAfterMs spread over the window when Lifecycle is on).
	Lifecycle     bool
	DrainWindowMs int64
	Log           *slog.Logger
}

func (o Options) logger() *slog.Logger {
	if o.Log != nil {
		return o.Log
	}
	return slog.Default()
}
