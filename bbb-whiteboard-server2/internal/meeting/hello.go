package meeting

import (
	"strconv"

	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/tiers"
)

// refuse is an ack of a refused commit at sentSeq: at once, or with the tick in the next tick.
func (a *actor) refuse(ps *peerState, pageID string, ack []byte) {
	if a.tk != nil {
		a.addAck(ps, pageID, ack, a.sentSeq)
		return
	}
	ps.peer.Send(Outbound{Frame: ack})
}

// countChanges is wb_changes_total: {status} alone, or {status="rejected",reason}.
func countChanges(status, reason string, n int) {
	if n <= 0 {
		return
	}
	if c := metrics.Changes.With(status, reason); c != nil {
		c.Add(float64(n))
	}
}

// hello is onHello of connection.ts: the welcome with what the socket was granted, the supersede
// of an older socket of the same clientId (connection life on), the first layer.
func (a *actor) hello(ps *peerState, m protocol.ClientMessage, caps *Caps) {
	metrics.Hello.WithLabelValues("ok").Inc()
	if caps != nil {
		ps.caps = *caps
	}
	pr := a.reg.opts.Protocol
	if pr.Lifecycle.Enabled {
		for _, other := range a.peers {
			if other == ps || other.left || closing(other) || other.id.UserID != ps.id.UserID || other.clientID != m.ClientID {
				continue
			}
			metrics.Superseded.WithLabelValues(strconv.Itoa(CloseTooManyConnections)).Inc()
			other.superseded = true
			other.peer.Close(CloseTooManyConnections, "superseded")
		}
	}
	if ps.clientID == "" {
		a.reconnectCheck(ps, m.ClientID)
	}
	ps.clientID = m.ClientID
	perms := a.access.PermissionsFor(ps.id.UserID)
	ps.lastPerms = &perms
	ps.peer.Send(Outbound{Frame: a.welcome(ps, perms)})
	for _, f := range ps.caps.Granted {
		metrics.FeaturesGranted.WithLabelValues(f).Inc()
	}
	// The first layer, in the personal message of the next tick.
	ps.layerSet = false
	a.tierChanged(ps)
}

// closing says the socket is on its way out (peer.closing of supersede): superseded already, or a
// peer that tells it has a close queued (the gateway's connection).
func closing(ps *peerState) bool {
	if ps.superseded {
		return true
	}
	c, ok := ps.peer.(interface{ Closing() bool })
	return ok && c.Closing()
}

// reconnectCheck remembers the clientIds of the meeting (bounded); a socket whose clientId the
// meeting saw before counts as a reconnect at its first subscribe.
func (a *actor) reconnectCheck(ps *peerState, clientID string) {
	if a.clientIDs == nil {
		a.clientIDs = map[string]bool{}
	}
	if a.clientIDs[clientID] {
		ps.reconnect = true
		return
	}
	if len(a.clientIDs) >= 10000 {
		clear(a.clientIDs)
	}
	a.clientIDs[clientID] = true
}

// welcome is the welcome of onHello, its keys in that order: the v1 fields, then features,
// idleTimeoutMs and reconnect (connection life on), tickMs (tick on), previewIntervalMs
// (preview-delta) and telemetry.
func (a *actor) welcome(ps *peerState, perms model.Permissions) []byte {
	b := EncodeWelcome(ps.id.UserID, a.announced(), perms)
	b = b[:len(b)-1]
	pr := a.reg.opts.Protocol
	if ps.caps.Granted != nil {
		b = append(b, `,"features":[`...)
		for i, f := range ps.caps.Granted {
			if i > 0 {
				b = append(b, ',')
			}
			b = model.AppendJSON(b, f)
		}
		b = append(b, ']')
	}
	if pr.Lifecycle.Enabled {
		b = append(b, `,"idleTimeoutMs":`...)
		b = strconv.AppendInt(b, pr.Lifecycle.IdleTimeoutMs, 10)
		b = append(b, `,"reconnect":{"baseMs":`...)
		b = strconv.AppendInt(b, pr.Lifecycle.ReconnectBaseMs, 10)
		b = append(b, `,"maxMs":`...)
		b = strconv.AppendInt(b, pr.Lifecycle.ReconnectMaxMs, 10)
		b = append(b, '}')
	}
	if pr.Tick.Enabled {
		b = append(b, `,"tickMs":`...)
		b = strconv.AppendInt(b, int64(a.reg.TickMs()), 10)
	}
	if ps.caps.PreviewDelta {
		b = append(b, `,"previewIntervalMs":`...)
		b = strconv.AppendInt(b, int64(tiers.PreviewIntervalMs(a.reg.TickMs())), 10)
	}
	if ps.caps.Telemetry {
		b = append(b, `,"telemetry":{"sampled":`...)
		b = appendBool(b, ps.caps.Sampled)
		b = append(b, `,"intervalS":`...)
		b = strconv.AppendInt(b, int64(pr.TelemetryIntervalS), 10)
		b = append(b, '}')
	}
	return append(b, '}')
}

// unsubscribe (spec 5.9 item 1): nothing more of the page reaches this socket.
func (a *actor) unsubscribe(ps *peerState, pageID string) {
	if !ps.subscribed[pageID] {
		return
	}
	ps.unsubscribe(pageID)
	if a.board.Paged() {
		a.board.Touch(pageID)
	}
	if a.tk != nil {
		a.unsubscribedTick(ps, pageID)
	}
	a.tierChanged(ps)
	a.publishView()
}
