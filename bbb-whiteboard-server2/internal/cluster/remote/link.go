package remote

import (
	"errors"
	"net"
	"sync"
	"sync/atomic"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/metrics"
)

// errClosedLocally: this end closed the channel (Close, or its context ended).
var errClosedLocally = errors.New("remote: channel closed")

// link is one end of a channel: encoded messages queued by any goroutine and written by one, every
// queued message a buffer of one writev, so what piles up while a write is in flight leaves in the
// next single syscall.
type link struct {
	nc net.Conn

	mu      sync.Mutex
	queue   [][]byte
	closed  bool
	err     error
	waiting bool
	drained chan struct{} // closed and replaced after a write when someone waits for room

	// queued counts the bytes queued and being written (wb_ipc_queue_bytes); emptied says it was 0
	// at some point since the last backlog sample.
	queued  atomic.Int64
	emptied atomic.Bool

	wake chan struct{}
	done chan struct{}

	queueGauge, backlogGauge prometheus.Gauge
}

func newLink(nc net.Conn, opts Options) *link {
	l := &link{
		nc:           nc,
		drained:      make(chan struct{}),
		wake:         make(chan struct{}, 1),
		done:         make(chan struct{}),
		queueGauge:   metrics.IPCQueueBytes.WithLabelValues(opts.From, opts.To),
		backlogGauge: metrics.IPCBacklogTicks.WithLabelValues(opts.From, opts.To),
	}
	l.queueGauge.Set(0)
	l.backlogGauge.Set(0)
	tick := opts.TickLength
	if tick == nil {
		tick = func() time.Duration { return 50 * time.Millisecond }
	}
	go l.writeLoop()
	go l.sample(tick)
	return l
}

// send queues messages in order; false once the channel is closed.
func (l *link) send(msgs ...[]byte) bool {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return false
	}
	n := 0
	for _, m := range msgs {
		l.queue = append(l.queue, m)
		n += len(m)
	}
	l.queueGauge.Set(float64(l.queued.Add(int64(n))))
	l.mu.Unlock()
	select {
	case l.wake <- struct{}{}:
	default:
	}
	return true
}

// room is closed after the next write (or at the close): the edge's readers wait on it while the
// queue is above the high water mark.
func (l *link) room() <-chan struct{} {
	l.mu.Lock()
	defer l.mu.Unlock()
	if !l.closed {
		l.waiting = true
	}
	return l.drained
}

func (l *link) writeLoop() {
	var batch [][]byte
	for {
		l.mu.Lock()
		for len(l.queue) == 0 && !l.closed {
			l.mu.Unlock()
			select {
			case <-l.wake:
			case <-l.done:
			}
			l.mu.Lock()
		}
		if l.closed {
			l.mu.Unlock()
			return
		}
		batch, l.queue = l.queue, batch[:0]
		l.mu.Unlock()
		size := 0
		for _, b := range batch {
			size += len(b)
		}
		bufs := net.Buffers(batch)
		_, err := bufs.WriteTo(l.nc)
		clear(batch)
		l.mu.Lock()
		if !l.closed {
			left := l.queued.Add(-int64(size))
			if left == 0 {
				l.emptied.Store(true)
			}
			l.queueGauge.Set(float64(left))
			if l.waiting {
				close(l.drained)
				l.drained = make(chan struct{})
				l.waiting = false
			}
		}
		l.mu.Unlock()
		if err != nil {
			l.close(err)
			return
		}
	}
}

// sample sets wb_ipc_backlog_ticks every tick length: how many ticks in a row the queue stayed
// non-empty.
func (l *link) sample(tick func() time.Duration) {
	streak := 0
	t := time.NewTimer(tick())
	defer t.Stop()
	for {
		select {
		case <-l.done:
			return
		case <-t.C:
		}
		if emptied := l.emptied.Swap(false); l.queued.Load() > 0 && !emptied {
			streak++
		} else {
			streak = 0
		}
		l.backlogGauge.Set(float64(streak))
		t.Reset(tick())
	}
}

// close ends the channel: what is queued is dropped, the connection closed. The first reason wins.
func (l *link) close(err error) {
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return
	}
	l.closed = true
	l.err = err
	l.queue = nil
	l.queued.Store(0)
	// The series stay (a channel to the same worker comes back with the same labels), at 0.
	l.queueGauge.Set(0)
	l.backlogGauge.Set(0)
	close(l.drained)
	l.waiting = false
	l.mu.Unlock()
	close(l.done)
	_ = l.nc.Close()
}

func (l *link) isClosed() bool {
	select {
	case <-l.done:
		return true
	default:
		return false
	}
}

// reason is why the channel closed (nil while open).
func (l *link) reason() error {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.err
}

// readLoop reads the channel and hands each message to handle, in order, until the connection
// fails, a message is over max, or handle returns an error.
func (l *link) readLoop(max int, handle func(wire.Msg) error) error {
	d := wire.Decoder{Max: max}
	buf := make([]byte, 64<<10)
	for {
		n, err := l.nc.Read(buf)
		if n > 0 {
			msgs, derr := d.Push(buf[:n])
			for _, m := range msgs {
				if herr := handle(m); herr != nil {
					return herr
				}
			}
			if derr != nil {
				return derr
			}
		}
		if err != nil {
			return err
		}
	}
}

// scratch holds the bodies being encoded: a message is its body appended to its header, so the
// body is built in a reused buffer first.
var scratch = sync.Pool{New: func() any { b := make([]byte, 0, 64<<10); return &b }}

// encode is one message of type t whose body body appends.
func encode(t wire.Type, body func([]byte) []byte) []byte {
	bp := scratch.Get().(*[]byte)
	b := body((*bp)[:0])
	msg := wire.Append(make([]byte, 0, wire.HeaderSize+len(b)), t, b)
	if cap(b) <= 256<<10 {
		*bp = b[:0]
		scratch.Put(bp)
	}
	return msg
}

func nowUs() int64 { return time.Now().UnixMicro() }

// lag is now minus a sender's stamp, negative clamped to 0.
func lag(at int64) float64 { return max(0, float64(nowUs()-at)/1e6) }

// The observers of wb_ipc_lag_seconds, made on first use so a single process has no hop series.
var (
	lagEdgeToProc = sync.OnceValue(func() prometheus.Observer { return metrics.IPCLagSeconds.WithLabelValues("edge->proc") })
	lagProcToEdge = sync.OnceValue(func() prometheus.Observer { return metrics.IPCLagSeconds.WithLabelValues("proc->edge") })
)
