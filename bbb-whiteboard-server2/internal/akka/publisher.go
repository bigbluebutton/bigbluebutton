package akka

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"strconv"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/metrics"
)

// envelope is the message of publish() in src/redis/clients.ts; the field order is its key order.
type envelope struct {
	Envelope struct {
		Name    string `json:"name"`
		Routing struct {
			Sender string `json:"sender"`
		} `json:"routing"`
		Timestamp int64 `json:"timestamp"`
	} `json:"envelope"`
	Core struct {
		Header struct {
			Name      string `json:"name"`
			MeetingID string `json:"meetingId"`
		} `json:"header"`
		Body any `json:"body"`
	} `json:"core"`
}

// Envelope is the message of publish() in src/redis/clients.ts, byte for byte:
// {"envelope":{"name":N,"routing":{"sender":"bbb-whiteboard-server"},"timestamp":ts},
// "core":{"header":{"name":N,"meetingId":M},"body":B}}, B as body marshals (encoding/json, no
// HTML escaping). A CommittedBody, published for every commit, is written directly to the same bytes
// (committedEnvelope).
func Envelope(name, meetingID string, body any, timestampMs int64) []byte {
	if c, ok := body.(CommittedBody); ok {
		if b, ok := committedEnvelope(name, meetingID, c, timestampMs); ok {
			return b
		}
	}
	var e envelope
	e.Envelope.Name = name
	e.Envelope.Routing.Sender = Sender
	e.Envelope.Timestamp = timestampMs
	e.Core.Header.Name = name
	e.Core.Header.MeetingID = meetingID
	e.Core.Body = body
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(e); err != nil {
		// A body that does not marshal is a programming error; publish the envelope with a null body
		// rather than nothing, so the failure is visible on the channel.
		e.Core.Body = nil
		buf.Reset()
		_ = enc.Encode(e)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})
}

// committedEnvelope is Envelope of a commit's body written directly, the same bytes: encoding/json
// scans and re-writes every byte of each element (a RawMessage), and for a model.AppendJSON text
// (valid JSON, no whitespace outside strings, no HTML escaping) the only change it makes is to escape
// U+2028 and U+2029 as \u2028 and \u2029. Which elements hold either one is read from the flags kept
// with the texts (LineSeparators), never from the bytes: missing flags, an element flagged, or an
// empty element (which encoding/json refuses) answer false and the caller marshals the body as before.
func committedEnvelope(name, meetingID string, c CommittedBody, timestampMs int64) ([]byte, bool) {
	if len(c.LineSeparators) != len(c.Elements) {
		return nil, false
	}
	// The fixed text, the sender, two numbers and the quotes take under 256 bytes.
	size := 256 + 2*len(name) + len(meetingID) + len(c.PageID) + len(c.UserID)
	for i, el := range c.Elements {
		if el != nil && len(el) == 0 || c.LineSeparators[i] {
			return nil, false
		}
		size += len(el) + 1
	}
	b := make([]byte, 0, size)
	b = append(b, `{"envelope":{"name":`...)
	b = appendString(b, name)
	b = append(b, `,"routing":{"sender":`...)
	b = appendString(b, Sender)
	b = append(b, `},"timestamp":`...)
	b = strconv.AppendInt(b, timestampMs, 10)
	b = append(b, `},"core":{"header":{"name":`...)
	b = appendString(b, name)
	b = append(b, `,"meetingId":`...)
	b = appendString(b, meetingID)
	b = append(b, `},"body":{"pageId":`...)
	b = appendString(b, c.PageID)
	b = append(b, `,"userId":`...)
	b = appendString(b, c.UserID)
	b = append(b, `,"seq":`...)
	b = strconv.AppendInt(b, c.Seq, 10)
	b = append(b, `,"elements":`...)
	if c.Elements == nil {
		b = append(b, "null"...)
	} else {
		b = append(b, '[')
		for i, el := range c.Elements {
			if i > 0 {
				b = append(b, ',')
			}
			if el == nil {
				b = append(b, "null"...)
			} else {
				b = append(b, el...)
			}
		}
		b = append(b, ']')
	}
	return append(b, '}', '}', '}'), true
}

// appendString is s as encoding/json writes a string with HTML escaping off: printable ASCII other
// than the quote and the backslash as it is, anything else through encoding/json itself.
func appendString(b []byte, s string) []byte {
	for i := 0; i < len(s); i++ {
		if c := s[i]; c < 0x20 || c > 0x7e || c == '"' || c == '\\' {
			var buf bytes.Buffer
			enc := json.NewEncoder(&buf)
			enc.SetEscapeHTML(false)
			_ = enc.Encode(s)
			return append(b, bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})...)
		}
	}
	b = append(b, '"')
	b = append(b, s...)
	return append(b, '"')
}

// CommittedBody is the body of WhiteboardElementsCommittedEvtMsg, in the key order of connection.ts
// report(): the elements as model.AppendJSON writes them.
type CommittedBody struct {
	PageID   string            `json:"pageId"`
	UserID   string            `json:"userId"`
	Seq      int64             `json:"seq"`
	Elements []json.RawMessage `json:"elements"`
	// LineSeparators says, element by element, that its text holds U+2028 or U+2029 (the flag the
	// meeting kept when it wrote the text). With one flag per element the envelope is written without
	// reading the element bytes; without them it goes through encoding/json. Not part of the message.
	LineSeparators []bool `json:"-"`
}

// SnapshotReqBody is the body of WhiteboardAccessSnapshotReqMsg.
type SnapshotReqBody struct {
	RequestID string `json:"requestId"`
}

// Publisher is one ordered queue to the publish channel: messages leave in the order Publish was
// called, so a meeting actor publishing its commits in seq order keeps that order on Redis.
// Publish never blocks: with the queue full the message is dropped and counted (Node's publish is
// fire and forget too). A failed write is retried a bounded number of times before the message is
// given up (RedisPublisher.SetRetry). Safe for concurrent use.
type Publisher interface {
	Publish(name, meetingID string, body any)
}

// PublishFunc writes one payload to a channel (go-redis Publish in production, a fake in tests).
type PublishFunc func(ctx context.Context, channel string, payload []byte) error

// RedisPublisher is the Publisher over Redis.
type RedisPublisher struct {
	publish PublishFunc
	channel string
	clk     clock.Clock
	log     *slog.Logger
	queue   chan queued
	dropped atomic.Int64
	// dropping is set on a drop and cleared by Run on the next write, so a full queue is logged once
	// per episode, not once per message.
	dropping atomic.Bool
	healthy  atomic.Bool
	// pending counts the payloads queued or being written; idle is signalled when it drops to zero,
	// which is what Drain waits for.
	pending atomic.Int64
	idle    chan struct{}
	// ping and pingEvery (SetPing) let Run notice that Redis is back after a failed write without
	// waiting for the next Publish.
	ping      func(ctx context.Context) error
	pingEvery time.Duration
	// retries, retryBase and retryMax (SetRetry): a failed write is tried again up to retries times,
	// after retryBase, doubling up to retryMax.
	retries   int
	retryBase time.Duration
	retryMax  time.Duration
}

// The default retry of a failed write: 4 more attempts after 100, 200, 400 and 800 ms (1.5 s in
// all), enough for a Redis restart or a dropped connection that go-redis re-dials. The queue keeps
// filling meanwhile (publishQueue messages) and keeps its order.
const (
	DefaultPublishRetries   = 4
	DefaultPublishRetryBase = 100 * time.Millisecond
	DefaultPublishRetryMax  = time.Second
)

// queued is one payload and the message name it is counted under.
type queued struct {
	name    string
	payload []byte
}

// NewPublisher is a publisher to channel with a queue of queueSize messages; the envelope timestamp
// is clk's time at Publish.
func NewPublisher(publish PublishFunc, channel string, queueSize int, clk clock.Clock, log *slog.Logger) *RedisPublisher {
	if queueSize < 1 {
		queueSize = 1
	}
	p := &RedisPublisher{publish: publish, channel: channel, clk: clk, log: log, queue: make(chan queued, queueSize), idle: make(chan struct{}, 1),
		retries: DefaultPublishRetries, retryBase: DefaultPublishRetryBase, retryMax: DefaultPublishRetryMax}
	p.healthy.Store(true)
	return p
}

// SetRetry sets how a failed write is retried: up to retries more attempts, the first after base,
// each wait doubling up to max (0 retries: a failed write is given up at once). Call it before Run.
func (p *RedisPublisher) SetRetry(retries int, base, max time.Duration) {
	p.retries, p.retryBase, p.retryMax = retries, base, max
}

// Publish implements Publisher.
func (p *RedisPublisher) Publish(name, meetingID string, body any) {
	payload := Envelope(name, meetingID, body, clock.Millis(p.clk))
	p.pending.Add(1)
	select {
	case p.queue <- queued{name: name, payload: payload}:
	default:
		metrics.RedisPublish.WithLabelValues(name, "dropped").Inc()
		p.done()
		n := p.dropped.Add(1)
		if p.dropping.CompareAndSwap(false, true) {
			p.log.Warn("publish queue full, dropping", "name", name, "meetingId", meetingID, "dropped", n)
		}
	}
}

// SetPing makes Run, while the last write failed, try ping every interval and count Redis healthy
// again once it answers (go-redis rdb.Ping in production). Call it before Run.
func (p *RedisPublisher) SetPing(ping func(ctx context.Context) error, every time.Duration) {
	p.ping, p.pingEvery = ping, every
}

// Run writes the queue until ctx is done, then returns ctx.Err(). A failed write is retried (SetRetry,
// counted as wb_redis_publish_total{outcome="retry"}); the messages behind it wait, so the order
// holds. When every attempt failed the message is logged and given up (outcome="error").
func (p *RedisPublisher) Run(ctx context.Context) error {
	var tick <-chan time.Time
	if p.ping != nil && p.pingEvery > 0 {
		t := p.clk.NewTicker(p.pingEvery)
		defer t.Stop()
		tick = t.C()
	}
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case q := <-p.queue:
			p.dropping.Store(false)
			attempts, err := p.write(ctx, q)
			outcome := "ok"
			if err != nil {
				outcome = "error"
			}
			metrics.RedisPublish.WithLabelValues(q.name, outcome).Inc()
			if err != nil && ctx.Err() == nil {
				p.log.Error("publish failed, message given up", "name", q.name, "attempts", attempts, "error", err.Error())
			}
			p.done()
		case <-tick:
			if p.healthy.Load() {
				continue
			}
			pctx, cancel := context.WithTimeout(ctx, p.pingEvery)
			if p.ping(pctx) == nil {
				p.healthy.Store(true)
			}
			cancel()
		}
	}
}

// write publishes q, retrying a failed write as SetRetry says; the attempts made and the last error.
// Returns early, with the error, when ctx ends.
func (p *RedisPublisher) write(ctx context.Context, q queued) (int, error) {
	delay := p.retryBase
	for attempt := 1; ; attempt++ {
		started := time.Now()
		err := p.publish(ctx, p.channel, q.payload)
		metrics.RedisPublishSeconds.WithLabelValues(q.name).Observe(time.Since(started).Seconds())
		p.healthy.Store(err == nil)
		if err == nil || attempt > p.retries || ctx.Err() != nil {
			return attempt, err
		}
		metrics.RedisPublish.WithLabelValues(q.name, "retry").Inc()
		p.log.Warn("publish failed, retrying", "name", q.name, "attempt", attempt, "retryInMs", delay.Milliseconds(), "error", err.Error())
		t := p.clk.NewTimer(delay)
		select {
		case <-ctx.Done():
			t.Stop()
			return attempt, err
		case <-t.C():
		}
		delay = min(2*delay, p.retryMax)
	}
}

// done ends one pending payload (written or dropped) and wakes Drain at zero.
func (p *RedisPublisher) done() {
	if p.pending.Add(-1) == 0 {
		select {
		case p.idle <- struct{}{}:
		default:
		}
	}
}

// Drain waits until every payload published so far has been written (or failed) by Run, or ctx
// is done; true when the queue emptied. Run must be running. At shutdown it goes after the meeting
// actors stopped and before Run is stopped, so the commits the store drain released reach akka-apps.
func (p *RedisPublisher) Drain(ctx context.Context) bool {
	for p.pending.Load() > 0 {
		select {
		case <-p.idle:
		case <-ctx.Done():
			return p.pending.Load() == 0
		}
	}
	return true
}

// Dropped is the number of messages dropped because the queue was full.
func (p *RedisPublisher) Dropped() int64 { return p.dropped.Load() }

// Healthy says the last write succeeded, or, after a failed one, that a ping (SetPing) has answered
// since (true before the first write).
func (p *RedisPublisher) Healthy() bool { return p.healthy.Load() }
