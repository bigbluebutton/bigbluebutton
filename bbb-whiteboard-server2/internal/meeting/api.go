package meeting

// The B4 surface of the meeting actors (B4B5-SPEC section 1). The wiring is in INTERFACES.md: the
// registry runs the tick loop (tick.Clock); each actor keeps the pending state of its meeting (the
// Ticker of src/tick/ticker.ts for one meeting) and a preview hub (preview.PagePreviews per page under
// a mutex); the gateway's reader feeds the hub through the Session methods below without the mailbox.

import (
	"slices"
	"time"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tick"
	"bbb-whiteboard-server2/internal/tiers"
)

// ProtocolOptions are the output protocol settings the gateway and the actors both read (the flags
// lifecycle.enabled, tick.enabled, tiers.enabled, compress.mode and protocol.offered).
type ProtocolOptions struct {
	Offered             []string
	TelemetrySampleRate float64
	TelemetryIntervalS  int
	Lifecycle           lifecycle.Settings
	Tick                tick.Settings
	Preview             preview.Settings
	Tiers               tiers.Settings
	Compress            compress.Settings
}

// ProtocolOptionsFrom reads the settings; the lifecycle problems (lifecycle.SettingsFrom) are
// returned for the log, the connection life then stays off.
func ProtocolOptionsFrom(c *config.Config) (ProtocolOptions, []string) {
	life, problems := lifecycle.SettingsFrom(c.Lifecycle)
	return ProtocolOptions{
		Offered:             slices.Clone(c.Protocol.Offered),
		TelemetrySampleRate: c.Protocol.TelemetrySampleRate,
		TelemetryIntervalS:  c.Protocol.TelemetryIntervalS,
		Lifecycle:           life,
		Tick:                tick.SettingsFrom(c.Tick),
		Preview:             preview.SettingsFrom(c.Preview),
		Tiers:               tiers.SettingsFrom(c.Tiers),
		Compress:            compress.SettingsFrom(c.Compress),
	}, problems
}

// StreamsOn: previews are streams (preview-delta offered, or the tiers on), with the tick on.
func (o ProtocolOptions) StreamsOn() bool {
	return o.Tick.Enabled && (slices.Contains(o.Offered, "preview-delta") || o.Tiers.Enabled)
}

// TiersOn: tiers.enabled with the tick on.
func (o ProtocolOptions) TiersOn() bool { return o.Tick.Enabled && o.Tiers.Enabled }

// SharedCompression: compress.mode shared.
func (o ProtocolOptions) SharedCompression() bool { return o.Compress.Mode == compress.Shared }

// Caps is what a socket was granted at its hello, decided by the gateway's dispatcher
// (lifecycle.Offer and GrantFeatures) so that it can answer the capability messages that follow in
// order, and handed to the actor with the hello to build the welcome.
type Caps struct {
	// Granted is welcome.features; nil for a welcome without features (legacy or not negotiated).
	Granted []string
	// Asked: the hello carried a features array (wb_legacy_sockets counts the others).
	Asked                                             bool
	Telemetry, HB, Batch, PreviewDelta, View, Deflate bool
	// Sampled: the telemetry sample drawn for this socket (welcome.telemetry.sampled).
	Sampled bool
}

// CapsOf sets the flags from the granted list.
func CapsOf(granted []string, asked, sampled bool) Caps {
	has := func(f string) bool { return slices.Contains(granted, f) }
	return Caps{
		Granted: granted, Asked: asked, Sampled: sampled,
		Telemetry: has("telemetry"), HB: has("hb"), Batch: has("batch"), PreviewDelta: has("preview-delta"),
		View: has("view"), Deflate: has("deflate"),
	}
}

// TickPeer is the part of a Peer the tick needs; the gateway's connection implements it. Every
// method is non-blocking and safe for concurrent use.
type TickPeer interface {
	Peer
	// SkipsPreviews: congested or dead with the connection life on, else queued over
	// limits.previewMaxBufferedBytes (skipsPreviews of batch.ts).
	SkipsPreviews() bool
	// SetTier publishes the socket's tier (wb_sockets, the stats merge, wb_socket_rtt_seconds).
	SetTier(t tiers.Tier)
	// SendTick queues the messages of one tick for this socket, in order, as one lane item; the
	// writer writes them with one writev where it can. False when the connection is closing.
	SendTick(msgs []TickMessage) bool
}

// TickMessage is one websocket message of a tick; exactly one field is set.
type TickMessage struct {
	// Shared is a text frame compiled once for every socket that shares it.
	Shared *frame.Compiled
	// Unit is a binary frame of shared compression; the writer waits for Unit.Done.
	Unit *compress.Unit
	// Text is a personal text (one v1 message of a level 0 socket).
	Text []byte
	// Page is a page answer whose chunks the writer frames one by one (level 0, or the binary chunks
	// of a deflate socket through Page's compressed form).
	Page *PageAnswer
	// Envelope is a personal batch envelope the writer assembles.
	Envelope *TickEnvelope
}

// TickEnvelope is {"t":"batch","ts":TS,"items":[...]} of a personal message: the parts in order, a
// page answer part expanded into its chunk texts by the writer (so a large page is not encoded on the
// actor).
type TickEnvelope struct {
	TS    int64
	Parts []TickPart
}

// TickPart is one item of a TickEnvelope: a v1 text, or a page answer.
type TickPart struct {
	Text []byte
	Page *PageAnswer
}

// Census counts what /metrics reads at scrape time (boards, elements, residency, the fullest
// mailbox, live preview streams by the author's tier).
func (r *Registry) Census() metrics.MeetingCensus {
	c := metrics.MeetingCensus{PreviewStreams: map[string]int{"editor": 0, "viewer": 0}}
	for _, a := range r.allActors() {
		c.Actors++
		c.MailboxDepthMax = max(c.MailboxDepthMax, len(a.mailbox))
		s := a.census.Load()
		if s == nil {
			continue
		}
		c.Boards++
		c.Elements += s.elements
		c.PagesResident += s.pages
		c.TombstonesResident += s.tombstones
		c.RecentTxBytes += s.recentTxBytes
		a.hub.countStreams(c.PreviewStreams)
	}
	return c
}

// TickMs is the current tick length (welcome.tickMs, layer hints); 0 with the tick off.
func (r *Registry) TickMs() int { return int(r.tickMs.Load()) }

// PreviewKeyframe is a whole in-progress element while previews are streams (any writer; the
// gateway took the preview token and checked maxElementBytes): it opens or restarts the element's
// stream in the meeting's hub when the published view shows the peer subscribed to the page with
// write access. Never blocks on the actor.
func (s *Session) PreviewKeyframe(pageID string, el preview.Element) {
	if !s.CanPreview(pageID) {
		return
	}
	s.a.hub.keyframe(pageID, el, s.ps)
}

// PreviewDelta adds points to the peer's own stream of id (preview-delta writers); the result is
// counted by the gateway as wb_previews_dropped_total{reason} unless it is ok or unknown.
func (s *Session) PreviewDelta(pageID, id string, from int, pts []int64, bytes int) preview.DeltaResult {
	if !s.CanPreview(pageID) {
		return preview.DeltaUnknown
	}
	return s.a.hub.delta(pageID, id, from, pts, bytes, s.ps)
}

// PreviewSet changes whitelisted fields of the peer's own stream of id.
func (s *Session) PreviewSet(pageID, id string, fields []preview.Member) preview.SetResult {
	if !s.CanPreview(pageID) {
		return preview.SetUnknown
	}
	return s.a.hub.set(pageID, id, fields, s.ps)
}

// PreviewEnd ends the peer's own stream of id.
func (s *Session) PreviewEnd(pageID, id string) {
	if !s.CanPreview(pageID) {
		return
	}
	s.a.hub.end(pageID, id, s.ps)
}

// PreviewResync asks a keyframe of stream handle for this peer in the next tick (previewResync; the
// gateway applies resyncMinIntervalMs per page and handle); false when there is no such stream.
func (s *Session) PreviewResync(pageID string, handle int) bool {
	if s.closed.Load() || !s.ViewSubscribed(pageID) {
		return false
	}
	return s.a.hub.resync(pageID, handle, s.ps)
}

// Tier is the socket's tier as the actor last published it (editor or viewer by write access,
// passive while every subscribed page is hidden).
func (s *Session) Tier() tiers.Tier {
	if t, ok := s.tier.Load().(tiers.Tier); ok {
		return t
	}
	return tiers.Viewer
}

// now is the time of the tick (the registry's clock).
func (a *actor) now() time.Time { return a.reg.deps.Clock.Now() }

// stamp is the registry's clock made strictly increasing for this meeting: the order of a commit's
// arrival and of the preview inputs around it (a stream opened after the commit came goes on) does
// not depend on the clock's resolution. It is an offset from stampBase, so it keeps the clock's
// monotonic reading (performance.now() of Node): a step of the wall clock moves no stamp.
func (a *actor) stamp() time.Time {
	now := int64(a.reg.deps.Clock.Now().Sub(a.stampBase))
	for {
		last := a.lastStamp.Load()
		if now <= last {
			now = last + 1
		}
		if a.lastStamp.CompareAndSwap(last, now) {
			return a.stampBase.Add(time.Duration(now))
		}
	}
}
