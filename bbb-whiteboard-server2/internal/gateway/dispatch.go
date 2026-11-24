package gateway

import (
	"errors"
	"math/rand/v2"
	"strconv"
	"time"

	"bbb-whiteboard-server2/internal/jstext"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/protocol"
)

// dispatch is the joiner: it waits for the meeting, applies the connection rules to the messages
// that came meanwhile, in order, then hands the dispatcher to the reader and ends.
func (c *conn) dispatch() {
	sess, err := c.srv.joiner.Join(c.ctx, c.id, c)
	if err != nil {
		var le *meeting.LoadError
		if !errors.As(err, &le) {
			le = &meeting.LoadError{Code: meeting.CodeUnavailable, Message: err.Error(), CloseCode: meeting.CloseUnavailable}
		}
		if c.ctx.Err() == nil {
			c.srv.log.Warn("cannot open board", "meetingId", c.id.MeetingID, "userId", c.id.UserID, "error", err.Error())
			c.reply(meeting.EncodeError(le.Code, le.Message))
			c.Close(le.CloseCode, le.Code)
		}
		c.dropInput()
		return
	}
	c.sess.Store(sess)
	select {
	case <-c.done:
		sess.Leave()
	default:
	}
	now := c.srv.clk.Now()
	d := &dispatcher{c: c, sess: sess, subscribed: map[string]bool{},
		commits:  NewTokenBucket(c.srv.opts.MaxCommitsPerSecond, now),
		previews: NewTokenBucket(c.srv.opts.MaxPreviewsPerSecond, now),
	}
	for {
		c.inMu.Lock()
		if c.discard {
			c.inMu.Unlock()
			return
		}
		if len(c.pending) == 0 {
			// Everything queued is handled: from now on the reader handles each message.
			c.d, c.direct = d, true
			c.inCond.Broadcast()
			c.inMu.Unlock()
			return
		}
		in := c.pending[0]
		c.pending[0] = inbound{}
		c.pending = c.pending[1:]
		c.inCond.Broadcast()
		c.inMu.Unlock()
		if err := d.handle(in); err != nil {
			c.dropInput()
			return
		}
	}
}

type dispatcher struct {
	c        *conn
	sess     *meeting.Session
	helloed  bool
	commits  *TokenBucket
	previews *TokenBucket
	// subscribed: the pages this socket posted a subscribe for (and no unsubscribe since).
	subscribed map[string]bool

	// What the hello granted (lifecycle.Offer and GrantFeatures).
	caps       meeting.Caps
	negotiated bool
	statsGate  *lifecycle.StatsGate
	lastPing   time.Time
	pinged     bool
	// resyncAt is when a previewResync of a page and handle was last answered.
	resyncAt map[string]time.Time
}

func (d *dispatcher) post(in meeting.Inbound) error {
	err := d.sess.Post(d.c.ctx, in)
	if err != nil {
		return errClosed
	}
	return nil
}

func (d *dispatcher) answer(e *protocol.ProtocolError) error {
	return d.post(meeting.Inbound{Reply: errorFrame(e)})
}

func (d *dispatcher) unknown(t string) error {
	return d.answer(&protocol.ProtocolError{Code: "unknown-message", Message: "unknown message type " + t})
}

func (d *dispatcher) handle(in inbound) error {
	m, perr := in.msg, in.perr
	if !d.helloed && m.T != "hello" {
		return d.answer(protocol.ErrHelloFirst)
	}
	pr := d.c.srv.opts.Protocol
	switch m.T {
	case "hello":
		if perr != nil {
			metrics.Hello.WithLabelValues("rejected").Inc()
			if perr.Message == "protocol 1 required" {
				return d.post(meeting.Inbound{Reply: errorFrame(perr), CloseCode: meeting.CloseProtocol, CloseReason: "protocol"})
			}
			return d.answer(perr)
		}
		d.helloed = true
		caps := d.grant(m)
		return d.post(meeting.Inbound{Msg: m, Caps: &caps})
	case "subscribe":
		if perr != nil {
			return d.answer(perr)
		}
		d.subscribed[m.PageID] = true
		return d.post(meeting.Inbound{Msg: m})
	case "commit", "clearPage":
		if perr != nil {
			return d.answer(perr)
		}
		if m.T == "commit" && m.TooManyChanges {
			return d.post(meeting.Inbound{Msg: m})
		}
		limited := !d.commits.Take(d.c.srv.clk.Now())
		return d.post(meeting.Inbound{Msg: m, RateLimited: limited})
	case "preview":
		return d.preview(in)
	case "previewResync":
		if d.caps.PreviewDelta {
			d.resync(m)
			return nil
		}
	case "view":
		if d.caps.View && pr.TiersOn() {
			if m.Dropped {
				return nil
			}
			return d.post(meeting.Inbound{Msg: m})
		}
	case "unsubscribe":
		// Any socket whose welcome carried features, while the tiers are on (spec 5.9 item 1).
		if d.caps.Granted != nil && pr.TiersOn() {
			if m.Dropped {
				return nil
			}
			delete(d.subscribed, m.PageID)
			return d.post(meeting.Inbound{Msg: m})
		}
	case "hb":
		if d.caps.HB {
			return nil
		}
	case "ping":
		if d.caps.Telemetry {
			return d.ping(m)
		}
	case "stats":
		if d.caps.Telemetry {
			d.stats(m)
			return nil
		}
	}
	// The capability messages are unknown to a socket that was not granted them, malformed or not;
	// the decoder answers the other types.
	if perr != nil {
		return d.answer(perr)
	}
	return d.unknown(m.T)
}

// grant is the capability part of onHello: the offer this server can grant now, negotiated when it
// is not empty or the connection life is on; the telemetry sample of the socket.
func (d *dispatcher) grant(m protocol.ClientMessage) meeting.Caps {
	pr := d.c.srv.opts.Protocol
	offer := lifecycle.Offer(pr.Offered, pr.Tick.Enabled, pr.TiersOn(), pr.SharedCompression())
	var granted []string
	if len(offer) > 0 || pr.Lifecycle.Enabled {
		granted = lifecycle.GrantFeatures(m.Features, m.HasFeatures, offer)
	}
	caps := meeting.CapsOf(granted, m.HasFeatures, false)
	if caps.Telemetry {
		caps.Sampled = rand.Float64() < pr.TelemetrySampleRate
		d.statsGate = lifecycle.NewStatsGate(pr.TelemetryIntervalS)
	}
	d.caps = caps
	d.c.helloSeen.Store(true)
	d.c.asked.Store(m.HasFeatures)
	return caps
}

// ping is onClientPing: answered with the client's id and ts, at most once per second.
func (d *dispatcher) ping(m protocol.ClientMessage) error {
	if m.Dropped {
		return nil
	}
	now := d.c.srv.clk.Now()
	if d.pinged && now.Sub(d.lastPing) < lifecycle.ClientPingInterval {
		return nil
	}
	d.lastPing, d.pinged = now, true
	return d.post(meeting.Inbound{Reply: protocol.EncodePong(m)})
}

// stats is onStats: a sampled socket's valid report, at most one per intervalS / 2, merged into
// the wb_client_* families under the socket's tier.
func (d *dispatcher) stats(m protocol.ClientMessage) {
	if !d.caps.Sampled || m.Dropped || m.Stats == nil {
		metrics.ClientStats.WithLabelValues("invalid").Inc()
		return
	}
	if !d.statsGate.Allow(d.c.srv.clk.Now()) {
		metrics.ClientStats.WithLabelValues("rate-limited").Inc()
		return
	}
	metrics.ClientStats.WithLabelValues("accepted").Inc()
	s := m.Stats
	conv := func(in map[string]protocol.HistogramCounts) map[string]metrics.ClientHistogram {
		out := make(map[string]metrics.ClientHistogram, len(in))
		for k, h := range in {
			out[k] = metrics.ClientHistogram{Counts: h.Counts, Sum: h.Sum}
		}
		return out
	}
	var rtt *metrics.ClientHistogram
	if s.RTT != nil {
		rtt = &metrics.ClientHistogram{Counts: s.RTT.Counts, Sum: s.RTT.Sum}
	}
	metrics.MergeClientStats(string(d.sess.Tier()), conv(s.Apply), conv(s.Delivery), rtt, s.Longtasks, s.Reconnects, s.Previews.Applied, s.Previews.Dropped)
}

// resync is onPreviewResync: a keyframe of one stream in the next tick, at most once per stream
// per resyncMinIntervalMs.
func (d *dispatcher) resync(m protocol.ClientMessage) {
	metrics.PreviewResync.Inc()
	pr := d.c.srv.opts.Protocol
	if m.Dropped || !d.subscribed[m.PageID] || !pr.StreamsOn() {
		return
	}
	key := m.PageID + ":" + strconv.FormatInt(m.S, 10)
	now := d.c.srv.clk.Now()
	interval := time.Duration(pr.Preview.ResyncMinIntervalMs) * time.Millisecond
	if last, ok := d.resyncAt[key]; ok && now.Sub(last) < interval {
		return
	}
	if !d.sess.PreviewResync(m.PageID, int(m.S)) {
		return
	}
	if d.resyncAt == nil {
		d.resyncAt = map[string]time.Time{}
	}
	// Bounded: the entries of streams long ended go once the table grows.
	if len(d.resyncAt) > 256 {
		for k, at := range d.resyncAt {
			if now.Sub(at) >= interval {
				delete(d.resyncAt, k)
			}
		}
	}
	d.resyncAt[key] = now
}

// preview is onPreview of connection.ts. The checks read the view the actor published; a whole
// element that follows a subscribe of this socket the view does not show yet goes through the
// mailbox, behind that subscribe. With the streams on (M3) a whole element is a keyframe of its
// stream and the delta, set and end forms come from preview-delta writers only; otherwise the
// element is the v1 preview (batched, or relayed by the tick).
func (d *dispatcher) preview(in inbound) error {
	m := in.msg
	if m.Dropped {
		return nil
	}
	streams := d.c.srv.opts.Protocol.StreamsOn()
	can := d.sess.CanPreview(m.PageID)
	behind := !can && d.subscribed[m.PageID] && !d.sess.ViewSubscribed(m.PageID)
	if !can && !behind {
		return nil
	}
	if m.Form != "element" {
		if !streams || !d.caps.PreviewDelta || behind {
			return nil
		}
		switch m.Form {
		case "end":
			d.sess.PreviewEnd(m.PageID, m.ID)
		case "delta":
			// The bytes of the deltas as they travel (a JSON array of integers).
			bytes := 2
			for i, v := range m.Pts {
				if i > 0 {
					bytes++
				}
				bytes += len(strconv.FormatInt(v, 10))
			}
			switch r := d.sess.PreviewDelta(m.PageID, m.ID, int(m.From), m.Pts, bytes); r {
			case preview.DeltaOutOfOrder, preview.DeltaBytesRate, preview.DeltaTooLarge:
				metrics.PreviewsDropped.WithLabelValues(string(r)).Inc()
			}
		case "set":
			if !d.previews.Take(d.c.srv.clk.Now()) {
				metrics.PreviewsDropped.WithLabelValues("rate-limited").Inc()
				return nil
			}
			v, err := jstext.Parse(in.text)
			if err != nil {
				return nil
			}
			set, ok := v.Member("set")
			if !ok {
				return nil
			}
			fields, ok := preview.ParseMembers(set.Append(nil))
			if !ok {
				return nil
			}
			d.sess.PreviewSet(m.PageID, m.ID, fields)
		}
		return nil
	}
	if !d.previews.Take(d.c.srv.clk.Now()) {
		metrics.PreviewsDropped.WithLabelValues("rate-limited").Inc()
		return nil
	}
	// JSON.stringify(element): the client's key order, written as V8 writes it.
	v, err := jstext.Parse(in.text)
	if err != nil {
		return nil
	}
	element, ok := v.Member("element")
	if !ok {
		return nil
	}
	json := element.Append(nil)
	if len(json) > d.c.srv.opts.MaxElementBytes {
		metrics.PreviewsDropped.WithLabelValues("too-large").Inc()
		return nil
	}
	if behind {
		return d.post(meeting.Inbound{Msg: m, Preview: json})
	}
	if streams {
		if el, ok := preview.ParseElement(json); ok {
			d.sess.PreviewKeyframe(m.PageID, el)
		}
		return nil
	}
	id, _ := m.Element["id"].(string)
	d.sess.Preview(m.PageID, id, json)
	return nil
}
