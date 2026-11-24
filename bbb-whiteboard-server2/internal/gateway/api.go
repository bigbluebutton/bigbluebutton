package gateway

// The B4 surface of the gateway (B4B5-SPEC section 1 item 1, section 2): Options.Protocol (filled
// by OptionsFrom), admission and bye in Handler, the connection life in the writer and the
// heartbeat, the capability messages in the dispatcher, the drain in Shutdown, and the census.

import (
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/tiers"
)

var tierIndex = map[tiers.Tier]int{tiers.Editor: 0, tiers.Viewer: 1, tiers.Passive: 2}

var stateIndex = map[lifecycle.State]int{lifecycle.OK: 0, lifecycle.Congested: 1, lifecycle.Dead: 2}

// Census counts the open sockets for /metrics: by tier and state (wb_sockets, wb_conn_state), the
// legacy ones (wb_legacy_sockets) and the sum of their queues (wb_global_queued_bytes). With the
// connection life off a socket queued over limits.previewMaxBufferedBytes counts as congested, as
// census() of server.ts does.
func (s *Server) Census() metrics.SocketCensus {
	var out metrics.SocketCensus
	for _, c := range s.snapshot() {
		c.mu.Lock()
		state := lifecycle.OK
		if c.life != nil {
			state = c.life.State()
		} else if c.queued > s.opts.PreviewMaxBufferedBytes {
			state = lifecycle.Congested
		}
		queued := c.queued
		c.mu.Unlock()
		out.Open++
		out.ByTierState[tierIndex[c.tierOf()]][stateIndex[state]]++
		if c.helloSeen.Load() && !c.asked.Load() {
			out.Legacy++
		}
		out.QueuedBytes += queued
	}
	return out
}

// MaxQueued is the largest queue of an open socket (the summary's socketBufferedMaxKb).
func (s *Server) MaxQueued() int64 {
	var m int64
	for _, c := range s.snapshot() {
		m = max(m, c.QueuedBytes())
	}
	return m
}

// States counts the open sockets by state (the summary's sockets).
func (s *Server) States() map[string]int {
	out := map[string]int{"ok": 0, "congested": 0, "dead": 0}
	for _, c := range s.snapshot() {
		c.mu.Lock()
		state := lifecycle.OK
		if c.life != nil {
			state = c.life.State()
		}
		c.mu.Unlock()
		out[string(state)]++
	}
	return out
}
