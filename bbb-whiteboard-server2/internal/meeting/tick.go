package meeting

// The tick of one meeting (M2 to M5; the per meeting half of src/tick/ticker.ts, INTERFACES.md
// sections 3.2, 4 and 5). With tick.enabled the group commit only releases what it stored into the
// pending state of its page, acks and page answers into the personal state of their socket, and the
// previews wait in the hub. On every tick signal of the registry the actor takes all of it, plans
// what each socket gets (at most a shared and a personal message, in the order I1), builds every
// shared text once (compiled once, compressed once for the deflate sockets) and queues one tick item
// per socket. Everything runs on the actor except the deflate of large units.

import (
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/telemetry"
	"bbb-whiteboard-server2/internal/tick"
	"bbb-whiteboard-server2/internal/tiers"
)

// tItem is one v1 text of a tick, with what the guard and the metrics need (Item of ticker.ts).
type tItem struct {
	kind   tick.Kind
	pageID string
	seq    int64
	text   []byte
	// page is the answer of a page item (the writer encodes its chunks).
	page *PageAnswer
	// at is when its content was released (delivery is measured from it).
	at time.Time
	// minSeq is the lowest seq of an elements frame (the guard checks it).
	minSeq int64
	hasMin bool
	// list are the elements of an elements frame, to rebuild it without what an answer carried.
	list []model.Stored
	// cap: a legacy author's frame announces at most this (below its first ack).
	cap    int64
	hasCap bool
	// announces: an ack of a commit that wrote elements.
	announces  bool
	receivedAt time.Time
	full       bool
	complete   bool
	id         uint64
	// kinds counts the items of a previews frame of the delta form, by preview.Kind.
	kinds    [4]int
	hasKinds bool
	// streams and tier: the live streams a previews frame carries and the tier it was drained for.
	streams []int
	tier    tiers.Tier
	// restricted: built for one visibility class narrower than the page's (wb_prepared_frames_total).
	restricted bool
	// compiled is the text framed once (a shared v1 text of level 0 sockets).
	compiled *frame.Compiled
}

// OrderKey implements tick.Ordered.
func (i *tItem) OrderKey() (tick.Kind, string, int64) { return i.kind, i.pageID, i.seq }

type releasedWrite struct {
	written []model.Stored
	// author of a commit (repaired elements of others are its too); "" for a poll result.
	author string
	origin *peerState
	ack    *tItem
	extra  []model.Stored
}

type tickPendingPage struct {
	released  []releasedWrite
	firstAt   time.Time
	previews  []latestPreview
	streams   bool
	streamsAt time.Time
}

type layerPending struct {
	tier tiers.Tier
	text []byte
}

type pendingPersonal struct {
	items   []*tItem
	control [][]byte
	layer   *layerPending
}

// kfMark is a keyframe need of a delta reader for a page: every stream (nil handles) or these.
type kfMark struct {
	reason  preview.KeyframeReason
	handles map[int]bool
	// order is handles in the order they were asked (the insertion order of Node's Set).
	order []int
}

// sockState is the per socket state of the tick (SocketState of ticker.ts), owned by the actor.
type sockState struct {
	guard     *tick.Guard
	answering map[string]int
	held      map[string][]*tItem
	covered   map[string]int64
	keyframes map[string]*kfMark
	kfOrder   []string
	tiers     map[string]tiers.Tier
	ackFloor  map[string]int64
	layer     tiers.Tier
	hasLayer  bool
	// ended are the pages whose answer was written since the last tick, in order.
	ended []string
}

func newSockState() *sockState {
	return &sockState{
		guard:     tick.NewGuard(func(kind string) { metrics.OrderViolations.WithLabelValues(kind).Inc() }),
		answering: map[string]int{}, held: map[string][]*tItem{}, covered: map[string]int64{},
		keyframes: map[string]*kfMark{}, tiers: map[string]tiers.Tier{}, ackFloor: map[string]int64{},
	}
}

func (s *sockState) mark(pageID string, reason preview.KeyframeReason, handle int, all bool) {
	m := s.keyframes[pageID]
	if m == nil {
		m = &kfMark{reason: reason}
		if !all {
			m.handles = map[int]bool{}
		}
		s.keyframes[pageID] = m
		s.kfOrder = append(s.kfOrder, pageID)
	} else if all {
		m.handles, m.order = nil, nil
	}
	if !all && m.handles != nil && !m.handles[handle] {
		m.handles[handle] = true
		m.order = append(m.order, handle)
	}
}

func (s *sockState) unmark(pageID string) {
	if _, ok := s.keyframes[pageID]; !ok {
		return
	}
	delete(s.keyframes, pageID)
	if i := slices.Index(s.kfOrder, pageID); i >= 0 {
		s.kfOrder = slices.Delete(s.kfOrder, i, i+1)
	}
}

// tickState is the pending state of the meeting between two ticks.
type tickState struct {
	pending       map[string]*tickPendingPage
	pageOrder     []string
	personal      map[*peerState]*pendingPersonal
	personalOrder []*peerState
	nextID        uint64
}

func newTickState() *tickState {
	return &tickState{pending: map[string]*tickPendingPage{}, personal: map[*peerState]*pendingPersonal{}}
}

func (t *tickState) page(pageID string) *tickPendingPage {
	p := t.pending[pageID]
	if p == nil {
		p = &tickPendingPage{}
		t.pending[pageID] = p
		t.pageOrder = append(t.pageOrder, pageID)
	}
	return p
}

func (t *tickState) personalOf(ps *peerState) *pendingPersonal {
	p := t.personal[ps]
	if p == nil {
		p = &pendingPersonal{}
		t.personal[ps] = p
		t.personalOrder = append(t.personalOrder, ps)
	}
	return p
}

func (t *tickState) id() uint64 {
	t.nextID++
	return t.nextID
}

func (t *tickState) empty() bool { return len(t.pending) == 0 && len(t.personal) == 0 }

// forget drops what waits for a socket that left; its page answers end unwritten.
func (t *tickState) forget(ps *peerState) {
	p := t.personal[ps]
	if p == nil {
		return
	}
	delete(t.personal, ps)
	if i := slices.Index(t.personalOrder, ps); i >= 0 {
		t.personalOrder = slices.Delete(t.personalOrder, i, i+1)
	}
	for _, it := range p.items {
		if it.page != nil {
			it.page.Done()
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Inputs on the actor

func (a *actor) tickOn() bool { return a.reg.opts.Protocol.Tick.Enabled }

func (a *actor) tiersOn() bool { return a.reg.opts.Protocol.TiersOn() }

func (a *actor) sock(ps *peerState) *sockState {
	if ps.ts == nil {
		ps.ts = newSockState()
	}
	return ps.ts
}

func (a *actor) addPersonal(ps *peerState, it *tItem) {
	a.tk.personalOf(ps).items = append(a.tk.personalOf(ps).items, it)
}

// addControl is a personal frame outside the order of the pages (permissions), first in the next
// personal message.
func (a *actor) addControl(ps *peerState, text []byte) {
	p := a.tk.personalOf(ps)
	p.control = append(p.control, text)
}

// addAck is an ack that covers nothing new (a duplicate answered from memory, a refusal).
func (a *actor) addAck(ps *peerState, pageID string, text []byte, seq int64) {
	a.addPersonal(ps, &tItem{kind: tick.KindAck, pageID: pageID, seq: seq, text: text, at: a.now()})
}

// releaseTick is release() of ticker.ts for one released entry.
func (a *actor) releaseTick(e releaseEntry) {
	now := a.now()
	if e.lateAck || len(e.written) == 0 {
		if e.origin != nil {
			for _, f := range e.frames {
				it := &tItem{kind: tick.KindAck, pageID: e.pageID, seq: e.seq, text: f, at: now}
				if !e.lateAck && !e.receivedAt.IsZero() {
					it.receivedAt = e.receivedAt
				}
				a.addPersonal(e.origin, it)
			}
		}
		return
	}
	var ack *tItem
	if e.origin != nil && len(e.frames) > 0 {
		ack = &tItem{kind: tick.KindAck, pageID: e.pageID, seq: e.seq, text: e.frames[0], at: now, announces: true, receivedAt: e.receivedAt}
	}
	page := a.tk.page(e.pageID)
	if len(page.released) == 0 {
		page.firstAt = now
	}
	author := ""
	if e.origin != nil {
		author = e.origin.id.UserID
	}
	page.released = append(page.released, releasedWrite{written: e.written, author: author, origin: e.origin, ack: ack, extra: e.extra})
	a.reg.noteRelease(now)
	if ack != nil {
		a.addPersonal(e.origin, ack)
	}
	ids := make([]string, 0, len(e.written))
	for _, s := range e.written {
		if id, ok := s.Element["id"].(string); ok {
			ids = append(ids, id)
		}
	}
	a.hub.mu.Lock()
	a.hub.released(e.pageID, ids, author, e.receivedAt)
	a.hub.mu.Unlock()
}

// tierOf is the socket's tier (connection.ts tier): passive while every subscribed page is hidden
// (view granted, tiers on), else editor or viewer by write access.
func (a *actor) tierOf(ps *peerState) tiers.Tier {
	if ps.caps.View && a.tiersOn() && len(ps.subs) > 0 {
		all := true
		for _, p := range ps.subs {
			if !ps.hidden[p] {
				all = false
				break
			}
		}
		if all {
			return tiers.Passive
		}
	}
	if a.access.CanWrite(ps.id.UserID) {
		return tiers.Editor
	}
	return tiers.Viewer
}

// tierFor is the tier of a socket for one page.
func (a *actor) tierFor(ps *peerState, pageID string) tiers.Tier {
	return tiers.Of(a.access.CanWrite(ps.id.UserID), !ps.hidden[pageID])
}

// tierChanged publishes the socket's tier, and queues a layer frame for the next tick when it
// changed for a view socket with the tiers on.
func (a *actor) tierChanged(ps *peerState) {
	t := a.tierOf(ps)
	ps.sess.tier.Store(t)
	if tp, ok := ps.peer.(TickPeer); ok {
		tp.SetTier(t)
	}
	if !ps.caps.View || !a.tiersOn() || a.tk == nil {
		return
	}
	if ps.layerSet && ps.lastLayer == t {
		return
	}
	ps.lastLayer, ps.layerSet = t, true
	hints := tiers.HintsFor(t, a.reg.TickMs(), a.reg.opts.Protocol.Tiers)
	a.tk.personalOf(ps).layer = &layerPending{tier: t, text: tiers.LayerFrame(t, hints, tiers.ReasonOf(t))}
}

// unsubscribedTick is unsubscribed of ticker.ts: what the socket would need for the page goes;
// held acks stay.
func (a *actor) unsubscribedTick(ps *peerState, pageID string) {
	s := ps.ts
	if s == nil {
		return
	}
	s.unmark(pageID)
	delete(s.tiers, pageID)
	delete(s.covered, pageID)
	var acks []*tItem
	for _, it := range s.held[pageID] {
		if it.kind == tick.KindAck {
			acks = append(acks, it)
		}
	}
	if len(acks) > 0 {
		s.held[pageID] = acks
	} else {
		delete(s.held, pageID)
	}
}

// catchUpFloor is the seq a subscribe with sinceSeq must not start above; taken once.
func (a *actor) catchUpFloor(ps *peerState, pageID string) (int64, bool) {
	if ps.ts == nil {
		return 0, false
	}
	f, ok := ps.ts.ackFloor[pageID]
	if ok {
		delete(ps.ts.ackFloor, pageID)
	}
	return f, ok
}

// answerWritten is the side event of a tick page answer written (or dropped): what waited behind
// it is released in the next tick.
func (a *actor) answerWritten(ps *peerState, pageID string) {
	if ps.left || ps.ts == nil {
		return
	}
	s := ps.ts
	if n := s.answering[pageID] - 1; n > 0 {
		s.answering[pageID] = n
		return
	}
	delete(s.answering, pageID)
	s.ended = append(s.ended, pageID)
	a.tk.personalOf(ps)
}

// ---------------------------------------------------------------------------------------------
// One tick

// pageWork is one page of a tick: its content and the texts built from it, at most once per class.
type pageWork struct {
	pageID        string
	released      []releasedWrite
	origins       map[*peerState]bool
	all           []model.Stored
	firstAt       time.Time
	extraByAuthor map[string]map[extraKey]bool
	previews      []latestPreview
	previewOrig   map[*peerState]bool
	previewAt     time.Time

	elementsShared *tItem
	elementsDone   bool
	elementsByUser map[string]*tItem
	previewsShared *tItem
	previewsDone   bool
	previewsByUser map[string]*tItem

	deltaItems  []preview.Item[*peerState]
	legacyItems []preview.LegacyItem[*peerState]
	streamsAt   time.Time
	streamTexts map[string]*tItem
	tiers       map[tiers.Tier]*preview.TierTick[*peerState]
	held        int
	seqItem     *tItem
	seqDone     bool
}

type extraKey struct {
	id  string
	seq int64
}

type tickTarget struct {
	ps       *peerState
	personal []*tItem
	control  [][]byte
}

type tickPlan struct {
	ps       *peerState
	st       *sockState
	shared   []*tItem
	personal []*tItem
	control  [][]byte
}

type sharedText struct {
	text     []byte
	compiled *frame.Compiled
}

// tickWork is the pending state taken at the start of a tick and the texts built from it.
type tickWork struct {
	pages         map[string]*pageWork
	order         []string
	envelopes     map[string]*sharedText
	tierKeyframes map[string]*tItem
	frames        map[tiers.Tier]int
	bytes         map[tiers.Tier]int
	build         time.Duration
	viewerDue     bool
	pageUnits     map[string]*pageUnit
}

// built times a shared text (wb_frame_build_seconds, the build phase).
func (w *tickWork) built(start time.Time) { w.build += time.Since(start) }

// onTick is one tick of the meeting (Ticker.onTimer and run for this meeting).
func (a *actor) onTick(tickNo uint64) {
	started := time.Now()
	h := a.hub
	// Held for the drain and the plan only: runTick unlocks it before the texts are built,
	// compressed and queued, so a reader's preview never waits for the emission (spec B 3.4).
	h.mu.Lock()
	p := a.reg.opts.Protocol
	now := a.now()
	tiersOn := a.tiersOn()
	viewerDue := tiersOn && tiers.PreviewsDue(tiers.Viewer, tickNo, p.Tiers.ViewerPreviewEvery)
	for _, pageID := range h.pageOrder {
		pp := h.pages[pageID]
		if pp.Size() > 0 && len(pp.Sweep(now)) > 0 {
			h.touch(pageID, now)
		}
	}
	if viewerDue {
		// A due tick of the viewer tier: what changed since its last drain goes out now.
		for _, pageID := range h.pageOrder {
			if h.pages[pageID].DirtyFor(tiers.Viewer) {
				h.touch(pageID, now)
			}
		}
	}
	for _, pageID := range h.touchedOrder {
		pg := a.tk.page(pageID)
		if !pg.streams {
			pg.streams, pg.streamsAt = true, h.touched[pageID]
		}
	}
	h.touched, h.touchedOrder = map[string]time.Time{}, nil
	for _, pageID := range h.latestOrder {
		lp := h.latest[pageID]
		if len(lp.order) == 0 {
			continue
		}
		pg := a.tk.page(pageID)
		for _, id := range lp.order {
			pg.previews = append(pg.previews, lp.items[id])
		}
	}
	h.latest, h.latestOrder = map[string]*latestPage{}, nil
	for _, r := range h.resyncs {
		if r.ps.left || !r.ps.subscribed[r.pageID] {
			continue
		}
		a.sock(r.ps).mark(r.pageID, preview.ReasonResync, r.handle, false)
		a.tk.personalOf(r.ps)
	}
	h.resyncs = nil
	if a.tk.empty() {
		h.mu.Unlock()
		return
	}
	frames := a.runTick(tickNo, viewerDue)
	a.reg.reportTick(started, time.Now(), frames)
}

// runTick takes the pending state and queues it; returns the messages queued. Called with the hub's
// mutex held: it is released once every socket is planned (the plan reads the streams).
func (a *actor) runTick(tickNo uint64, viewerDue bool) int {
	buildStart := time.Now()
	h := a.hub
	p := a.reg.opts.Protocol
	tiersOn := a.tiersOn()
	pending, order := a.tk.pending, a.tk.pageOrder
	personal, porder := a.tk.personal, a.tk.personalOrder
	a.tk.pending, a.tk.pageOrder = map[string]*tickPendingPage{}, nil
	a.tk.personal, a.tk.personalOrder = map[*peerState]*pendingPersonal{}, nil

	w := &tickWork{
		pages: map[string]*pageWork{}, envelopes: map[string]*sharedText{}, tierKeyframes: map[string]*tItem{},
		frames: map[tiers.Tier]int{}, bytes: map[tiers.Tier]int{}, viewerDue: viewerDue,
	}
	highest := a.sentSeq
	for _, pageID := range order {
		pg := pending[pageID]
		pw := &pageWork{
			pageID: pageID, released: pg.released, origins: map[*peerState]bool{}, firstAt: pg.firstAt,
			previews: pg.previews, previewOrig: map[*peerState]bool{}, streamsAt: pg.streamsAt,
		}
		for _, r := range pg.released {
			pw.all = append(pw.all, r.written...)
			if r.origin != nil {
				pw.origins[r.origin] = true
			}
			if r.author != "" && len(r.extra) > 0 {
				if pw.extraByAuthor == nil {
					pw.extraByAuthor = map[string]map[extraKey]bool{}
				}
				set := pw.extraByAuthor[r.author]
				if set == nil {
					set = map[extraKey]bool{}
					pw.extraByAuthor[r.author] = set
				}
				for _, s := range r.extra {
					set[keyOf(s)] = true
				}
			}
		}
		for i, pv := range pg.previews {
			pw.previewOrig[pv.origin] = true
			if i == 0 || pv.at.Before(pw.previewAt) {
				pw.previewAt = pv.at
			}
		}
		var pp *preview.PagePreviews[*peerState]
		if pg.streams {
			pp = h.pages[pageID]
		}
		if tiersOn && pp != nil {
			pw.tiers = map[tiers.Tier]*preview.TierTick[*peerState]{}
			if pp.DirtyFor(tiers.Editor) {
				tt := pp.TierTick(tiers.Editor, p.Tiers.KEditor)
				pw.tiers[tiers.Editor] = &tt
			}
			if viewerDue {
				if pp.DirtyFor(tiers.Viewer) {
					tt := pp.TierTick(tiers.Viewer, p.Tiers.KViewer)
					pw.tiers[tiers.Viewer] = &tt
				}
			} else if e := pw.tiers[tiers.Editor]; e != nil {
				seen := map[int]bool{}
				for _, it := range e.Delta {
					seen[it.S] = true
				}
				pw.held = len(seen)
			}
		} else if pp != nil {
			d := pp.Tick()
			pw.deltaItems, pw.legacyItems = d.Delta, d.Legacy
		}
		if len(pw.all) > 0 {
			highest = max(highest, pw.all[len(pw.all)-1].Seq)
		}
		w.pages[pageID] = pw
		w.order = append(w.order, pageID)
	}
	// The guard of M6-SPEC section 1.1 item 2: elements are released only after their flush.
	if highest > a.sentSeq && highest > a.persisted() {
		metrics.UnpersistedAnnounce.Inc()
	}
	a.sentSeq = highest

	var targets []*tickTarget
	byPeer := map[*peerState]*tickTarget{}
	for _, ps := range a.peers {
		for _, pageID := range w.order {
			if ps.subscribed[pageID] {
				t := &tickTarget{ps: ps}
				targets = append(targets, t)
				byPeer[ps] = t
				break
			}
		}
	}
	for _, ps := range porder {
		pp := personal[ps]
		if ps.left {
			for _, it := range pp.items {
				if it.page != nil {
					it.page.Done()
				}
			}
			continue
		}
		control := pp.control
		if pp.layer != nil {
			st := a.sock(ps)
			if !st.hasLayer || st.layer != pp.layer.tier {
				st.layer, st.hasLayer = pp.layer.tier, true
				control = append(control, pp.layer.text)
			}
		}
		t := byPeer[ps]
		if t == nil {
			t = &tickTarget{ps: ps}
			targets = append(targets, t)
			byPeer[ps] = t
		}
		t.personal, t.control = pp.items, control
	}

	var plans []*tickPlan
	for _, t := range targets {
		if pl := a.plan(w, t); pl != nil {
			plans = append(plans, pl)
		}
	}
	h.mu.Unlock()
	buildTook := time.Since(buildStart)
	dispatchStart := time.Now()
	ts := a.now().UnixMilli()
	var cplan *compress.Plan
	if p.SharedCompression() {
		cplan = compress.NewPlan()
	}
	// Every socket's messages first (the units of the tick are known then), the compression of
	// the units (large ones on their own goroutines: the writers wait for them), then the queueing.
	built := make([]tickMessages, len(plans))
	for i, pl := range plans {
		built[i] = a.buildTick(w, pl, ts, cplan)
	}
	if cplan != nil && cplan.Len() > 0 {
		cplan.Run(p.Compress, a.reg.frameCache, unitDone)
	}
	frames := 0
	for i, pl := range plans {
		frames += a.queueTick(w, pl, built[i])
	}
	end := a.now()
	for _, pageID := range w.order {
		if pw := w.pages[pageID]; len(pw.all) > 0 {
			metrics.FanoutSeconds.WithLabelValues("elements").Observe(max(0, end.Sub(pw.firstAt).Seconds()))
		}
	}
	for _, t := range tiers.All {
		if t == tiers.Passive && !tiersOn {
			continue
		}
		metrics.TickFrames.WithLabelValues(string(t)).Observe(float64(w.frames[t]))
		metrics.TickBytes.WithLabelValues(string(t)).Observe(float64(w.bytes[t]))
	}
	if w.build > 0 {
		metrics.FrameBuildSeconds.WithLabelValues("tick").Observe(w.build.Seconds())
		telemetry.Default.Stage("frame_build", "", w.build, telemetry.StageContext{MeetingID: a.id})
	}
	metrics.ActorTickSeconds.WithLabelValues("build").Observe(buildTook.Seconds())
	metrics.ActorTickSeconds.WithLabelValues("dispatch").Observe(time.Since(dispatchStart).Seconds())
	return frames
}

func keyOf(s model.Stored) extraKey {
	id, _ := s.Element["id"].(string)
	return extraKey{id: id, seq: s.Seq}
}

// unitDone counts one compressed unit (wb_compress_*, wb_shared_frame_receivers).
func unitDone(u *compress.Unit) {
	kind := string(u.Kind())
	r := u.Result()
	if r == compress.Compressed || r == compress.SkippedWorse {
		metrics.CompressSeconds.WithLabelValues(kind).Observe(u.Took().Seconds())
		if n := len(u.Text()); n > 0 {
			metrics.FrameCompressRatio.WithLabelValues(kind).Observe(float64(len(u.Frame())-1) / float64(n))
		}
	}
	if r != "" {
		if r == compress.CacheHit {
			metrics.CompressFrames.WithLabelValues(kind, string(r)).Add(float64(u.Receivers()))
		} else {
			metrics.CompressFrames.WithLabelValues(kind, string(r)).Inc()
		}
	}
	if r != compress.SkippedSmall {
		metrics.SharedFrameReceivers.WithLabelValues(kind).Observe(float64(u.Receivers()))
	}
}

// plan is what one socket gets in this tick (Ticker.plan); nil for nothing.
func (a *actor) plan(w *tickWork, t *tickTarget) *tickPlan {
	ps := t.ps
	st := a.sock(ps)
	tiersOn := a.tiersOn()
	var shared, personal []*tItem
	completed := map[string]bool{}
	var completedOrder []string
	answered := map[string]int64{}
	for _, it := range t.personal {
		if it.kind != tick.KindPage {
			continue
		}
		personal = append(personal, it)
		answered[it.pageID] = max(answered[it.pageID], it.seq)
		// The answer was read from memory when it started: it may hold newer versions of elements
		// released before or during it, which must not follow it.
		st.covered[it.pageID] = max(st.covered[it.pageID], it.seq)
	}
	// Pages whose answer was written since the last tick with something waiting behind it: the held
	// items, and this tick's content of the page, go in the personal message (ordered by seq). With
	// nothing held the page's content goes as usual: the answer is already ahead in the lane.
	for _, pageID := range st.ended {
		if !completed[pageID] && len(st.held[pageID]) > 0 {
			completed[pageID] = true
			completedOrder = append(completedOrder, pageID)
		}
	}
	st.ended = nil
	for _, pageID := range w.order {
		page := w.pages[pageID]
		if !ps.subscribed[pageID] {
			continue
		}
		var tier tiers.Tier
		if tiersOn {
			tier = a.tierFor(ps, pageID)
			before, had := st.tiers[pageID]
			st.tiers[pageID] = tier
			if had && before != tier && tier != tiers.Passive && ps.caps.PreviewDelta {
				// Another tier's cursor: its deltas start from counts this reader does not have.
				st.mark(pageID, preview.ReasonSkipped, 0, true)
			}
			if tier == tiers.Passive {
				if seq := a.seqItem(w, page); seq != nil {
					shared = append(shared, seq)
				}
				continue
			}
		}
		var elements *tItem
		if len(page.all) > 0 {
			if !ps.caps.Batch && page.origins[ps] {
				elements = a.authorElements(w, page, ps)
			} else {
				elements = a.elementsFor(w, page, ps)
			}
		}
		if st.answering[pageID] > 0 {
			// Behind the answer in progress; previews are not worth the wait.
			if elements != nil {
				st.held[pageID] = append(st.held[pageID], elements)
			}
			if len(page.previews) > 0 {
				metrics.PreviewsDropped.WithLabelValues("page-pending").Add(float64(len(page.previews)))
			}
			missed := 0
			if d := page.tiers[tier]; tier != "" && d != nil {
				if ps.caps.PreviewDelta {
					missed = len(d.Delta)
				} else {
					missed = len(d.Legacy)
				}
			} else if tier == "" {
				if ps.caps.PreviewDelta {
					missed = len(page.deltaItems)
				} else {
					missed = len(page.legacyItems)
				}
			}
			if missed > 0 {
				metrics.PreviewsDropped.WithLabelValues("page-pending").Add(float64(missed))
				if ps.caps.PreviewDelta {
					st.mark(pageID, preview.ReasonSkipped, 0, true)
				}
			}
			continue
		}
		if elements != nil {
			elements = a.uncovered(w, st, elements)
		}
		var previews *tItem
		switch {
		case len(page.previews) > 0:
			previews = a.previewsFor(w, page, ps)
		case tier != "":
			previews = a.tierPreviewsFor(w, page, ps, st, tier)
		case len(page.deltaItems) > 0 || len(page.legacyItems) > 0:
			previews = a.streamPreviewsFor(w, page, ps, st, nil, "")
		}
		into := &shared
		if completed[pageID] {
			into = &personal
		}
		if elements != nil {
			*into = append(*into, elements)
		}
		if previews != nil {
			*into = append(*into, previews)
		}
	}
	for _, pageID := range completedOrder {
		if st.answering[pageID] > 0 {
			continue
		}
		held := st.held[pageID]
		delete(st.held, pageID)
		for _, it := range held {
			kept := it
			if it.kind == tick.KindElements {
				kept = a.uncovered(w, st, it)
			}
			if kept == nil {
				continue
			}
			if kept.kind == tick.KindAck {
				a.passiveAck(ps, st, kept.pageID, answered)
			}
			personal = append(personal, kept)
		}
	}
	for _, it := range t.personal {
		if it.kind != tick.KindAck {
			continue
		}
		if st.answering[it.pageID] > 0 {
			st.held[it.pageID] = append(st.held[it.pageID], it)
			continue
		}
		a.passiveAck(ps, st, it.pageID, answered)
		personal = append(personal, it)
	}
	if len(st.keyframes) > 0 {
		personal = a.personalKeyframes(w, ps, st, personal)
	}
	if len(shared) == 0 && len(personal) == 0 && len(t.control) == 0 {
		return nil
	}
	if ps.peer.QueuedBytes() > a.reg.opts.MaxBufferedBytes {
		a.closeSlow(ps)
		for _, it := range personal {
			if it.page != nil {
				it.page.Done()
			}
		}
		return nil
	}
	if len(completedOrder) > 0 {
		personal = a.mergeElements(w, ps, st, personal)
	}
	if len(personal) > 1 {
		personal = tick.OrderItems(personal)
	}
	return &tickPlan{ps: ps, st: st, shared: shared, personal: personal, control: t.control}
}

// mergeElements leaves one elements frame per page in a personal message. What waited behind a page
// answer comes from several ticks; as separate frames, the later one would start above an ack of an
// earlier tick that I1 puts after every elements frame (the guard counts it). One frame from the
// lowest seq keeps the acks at or above its start; a legacy socket's frame announces below its first
// ack of the page, as authorElements does within one tick. Duplicates stay in seq order: the client
// keeps the newest copy.
func (a *actor) mergeElements(w *tickWork, ps *peerState, st *sockState, personal []*tItem) []*tItem {
	var pages map[string][]int
	for i, it := range personal {
		if it.kind == tick.KindElements && it.list != nil {
			if pages == nil {
				pages = map[string][]int{}
			}
			pages[it.pageID] = append(pages[it.pageID], i)
		}
	}
	if len(pages) == 0 {
		return personal
	}
	drop := map[int]bool{}
	for pageID, idx := range pages {
		covered, hasCovered := st.covered[pageID]
		firstAck, hasAck := int64(0), false
		if !ps.caps.Batch {
			for _, it := range personal {
				if it.kind == tick.KindAck && it.pageID == pageID && it.announces && (!hasCovered || it.seq > covered) {
					if !hasAck || it.seq < firstAck {
						firstAck, hasAck = it.seq, true
					}
				}
			}
		}
		top := int64(math.MinInt64)
		for _, i := range idx {
			top = max(top, personal[i].seq)
		}
		if len(idx) < 2 && !(hasAck && top >= firstAck) {
			continue
		}
		start := time.Now()
		var list []model.Stored
		at := personal[idx[0]].at
		capSeq, hasCap := int64(math.MaxInt64), false
		for _, i := range idx {
			it := personal[i]
			list = append(list, it.list...)
			if it.at.Before(at) {
				at = it.at
			}
			if it.hasCap {
				capSeq, hasCap = min(capSeq, it.cap), true
			}
		}
		slices.SortStableFunc(list, func(x, y model.Stored) int {
			switch {
			case x.Seq < y.Seq:
				return -1
			case x.Seq > y.Seq:
				return 1
			}
			return 0
		})
		if hasAck {
			capSeq, hasCap = min(capSeq, firstAck-1), true
		}
		var merged *tItem
		if hasCap {
			announced := min(list[len(list)-1].Seq, capSeq)
			if hasCovered {
				announced = max(announced, covered)
			}
			merged = a.elementsItem(pageID, at, list, &announced, &capSeq)
		} else {
			merged = a.elementsItem(pageID, at, list, nil, nil)
		}
		merged.restricted = true
		w.built(start)
		personal[idx[0]] = merged
		for _, i := range idx[1:] {
			drop[i] = true
		}
	}
	if len(drop) == 0 {
		return personal
	}
	out := personal[:0:0]
	for i, it := range personal {
		if !drop[i] {
			out = append(out, it)
		}
	}
	return out
}

// closeSlow closes a socket that stopped reading (meetings.closeSlow).
func (a *actor) closeSlow(ps *peerState) {
	metrics.SlowConsumers.Inc()
	a.log.Warn("closing a socket that does not read", "userId", ps.id.UserID, "buffered", ps.peer.QueuedBytes())
	ps.peer.Close(CloseSlowConsumer, "slow consumer")
}

// passiveAck: an ack about to reach a socket whose page is passive records the socket's seq once.
func (a *actor) passiveAck(ps *peerState, st *sockState, pageID string, answered map[string]int64) {
	if !a.tiersOn() || !ps.hidden[pageID] {
		return
	}
	if _, ok := st.ackFloor[pageID]; ok {
		return
	}
	high, _ := st.guard.High(pageID)
	st.ackFloor[pageID] = max(high, answered[pageID])
}

// elementsItem is an elements frame; announced replaces its seq (a legacy author's, below cap).
func (a *actor) elementsItem(pageID string, at time.Time, list []model.Stored, announced, capSeq *int64) *tItem {
	last := list[len(list)-1]
	it := &tItem{kind: tick.KindElements, pageID: pageID, seq: last.Seq, minSeq: list[0].Seq, hasMin: true, list: list, at: at, id: a.tk.id()}
	if announced != nil {
		it.seq, it.minSeq = *announced, *announced
	}
	if capSeq != nil {
		it.cap, it.hasCap = *capSeq, true
	}
	it.text = encodeElements(pageID, it.seq, last.UpdatedBy, list)
	return it
}

// authorElements is the elements frame of a legacy author: the others' elements it may see and the
// elements an index repair changed besides its own, announcing below its first ack.
func (a *actor) authorElements(w *tickWork, page *pageWork, ps *peerState) *tItem {
	start := time.Now()
	defer w.built(start)
	hides := a.access.HidesOthersFor(ps.id.UserID)
	var list []model.Stored
	firstAck := int64(math.MaxInt64)
	for _, r := range page.released {
		if r.origin == ps {
			list = append(list, r.extra...)
			if r.ack != nil {
				firstAck = min(firstAck, r.ack.seq)
			}
			continue
		}
		for _, e := range r.written {
			if !hides || a.access.IsVisibleTo(e.CreatedBy, ps.id.UserID) {
				list = append(list, e)
			}
		}
	}
	if len(list) == 0 {
		return nil
	}
	capSeq := firstAck
	if firstAck != math.MaxInt64 {
		capSeq = firstAck - 1
	}
	announced := min(list[len(list)-1].Seq, capSeq)
	it := a.elementsItem(page.pageID, page.firstAt, list, &announced, &capSeq)
	it.restricted = true
	return it
}

// uncovered is an elements frame without what the last page answer to this socket carried.
func (a *actor) uncovered(w *tickWork, st *sockState, it *tItem) *tItem {
	covered, ok := st.covered[it.pageID]
	low := it.seq
	if it.hasMin {
		low = it.minSeq
	}
	if !ok || low > covered || it.list == nil {
		return it
	}
	var rest []model.Stored
	for _, s := range it.list {
		if s.Seq > covered {
			rest = append(rest, s)
		}
	}
	if len(rest) == 0 {
		return nil
	}
	start := time.Now()
	defer w.built(start)
	if !it.hasCap {
		out := a.elementsItem(it.pageID, it.at, rest, nil, nil)
		out.restricted = true
		return out
	}
	last := rest[len(rest)-1].Seq
	announced := max(covered, min(last, it.cap))
	capSeq := it.cap
	out := a.elementsItem(it.pageID, it.at, rest, &announced, &capSeq)
	out.restricted = true
	return out
}

// elementsFor is the elements frame of the page for the socket's visibility class, once per class.
func (a *actor) elementsFor(w *tickWork, page *pageWork, ps *peerState) *tItem {
	user := ps.id.UserID
	if !a.access.HidesOthersFor(user) {
		if !page.elementsDone {
			start := time.Now()
			page.elementsShared = a.elementsItem(page.pageID, page.firstAt, page.all, nil, nil)
			page.elementsDone = true
			w.built(start)
		}
		return page.elementsShared
	}
	if page.elementsByUser == nil {
		page.elementsByUser = map[string]*tItem{}
	}
	if it, ok := page.elementsByUser[user]; ok {
		return it
	}
	start := time.Now()
	extra := page.extraByAuthor[user]
	var visible []model.Stored
	for _, s := range page.all {
		if a.access.IsVisibleTo(s.CreatedBy, user) || extra[keyOf(s)] {
			visible = append(visible, s)
		}
	}
	var it *tItem
	if len(visible) > 0 {
		it = a.elementsItem(page.pageID, page.firstAt, visible, nil, nil)
		it.restricted = true
	}
	page.elementsByUser[user] = it
	w.built(start)
	return it
}

func (a *actor) skips(ps *peerState) bool {
	if tp, ok := ps.peer.(TickPeer); ok {
		return tp.SkipsPreviews()
	}
	return false
}

// previewsFor is the M2 previews of the page for the socket (streams off): what it may see, none
// when it skips previews; a legacy author never gets its own, a batch socket the shared text.
func (a *actor) previewsFor(w *tickWork, page *pageWork, ps *peerState) *tItem {
	user := ps.id.UserID
	hides := a.access.HidesOthersFor(user)
	origin := !ps.caps.Batch && page.previewOrig[ps]
	var it *tItem
	count := len(page.previews)
	if !hides && !origin {
		if !page.previewsDone {
			start := time.Now()
			page.previewsShared = a.previewsItem(page, page.previews, false)
			page.previewsDone = true
			w.built(start)
		}
		it = page.previewsShared
	} else {
		var list []latestPreview
		for _, pv := range page.previews {
			if (ps.caps.Batch || pv.origin != ps) && a.access.IsVisibleTo(pv.by, user) {
				list = append(list, pv)
			}
		}
		count = len(list)
		build := func() *tItem {
			if len(list) == 0 {
				return nil
			}
			start := time.Now()
			defer w.built(start)
			return a.previewsItem(page, list, true)
		}
		if !origin {
			if page.previewsByUser == nil {
				page.previewsByUser = map[string]*tItem{}
			}
			cached, ok := page.previewsByUser[user]
			if !ok {
				cached = build()
				page.previewsByUser[user] = cached
			}
			it = cached
		} else {
			it = build()
		}
	}
	if it == nil {
		return nil
	}
	if a.skips(ps) {
		metrics.PreviewsDropped.WithLabelValues("slow-recipient").Add(float64(count))
		return nil
	}
	return it
}

func (a *actor) previewsItem(page *pageWork, list []latestPreview, restricted bool) *tItem {
	n := 48
	for _, pv := range list {
		n += len(pv.json) + len(pv.by) + 24
	}
	b := append(make([]byte, 0, n), `{"t":"previews","pageId":`...)
	b = model.AppendJSON(b, page.pageID)
	b = append(b, `,"previews":[`...)
	for i, pv := range list {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, `{"by":`...)
		b = model.AppendJSON(b, pv.by)
		b = append(b, `,"element":`...)
		b = append(b, pv.json...)
		b = append(b, '}')
	}
	b = append(b, ']', '}')
	return &tItem{kind: tick.KindPreviews, pageID: page.pageID, text: b, at: page.previewAt, id: a.tk.id(), restricted: restricted}
}

// streamPreviewsFor is the stream items of the page for the socket (M3): the delta form for a
// preview-delta reader, the v1 form for the others, each text built once per form and class.
func (a *actor) streamPreviewsFor(w *tickWork, page *pageWork, ps *peerState, st *sockState, drained *preview.TierTick[*peerState], tier tiers.Tier) *tItem {
	delta := ps.caps.PreviewDelta
	dItems, lItems := page.deltaItems, page.legacyItems
	if drained != nil {
		dItems, lItems = drained.Delta, drained.Legacy
	}
	n := len(lItems)
	if delta {
		n = len(dItems)
	}
	if n == 0 {
		return nil
	}
	form := "legacy"
	if delta {
		form = "delta"
	}
	if tier != "" {
		form += "@" + string(tier)
	}
	user := ps.id.UserID
	hides := a.access.HidesOthersFor(user)
	own := false
	if !delta && !ps.caps.Batch {
		for _, it := range lItems {
			if it.Tag == ps {
				own = true
				break
			}
		}
	}
	make := func(d []preview.Item[*peerState], l []preview.LegacyItem[*peerState], restricted bool) *tItem {
		if (delta && len(d) == 0) || (!delta && len(l) == 0) {
			return nil
		}
		start := time.Now()
		defer w.built(start)
		it := a.streamItem(page, d, l, delta, true, tier)
		it.restricted = restricted
		return it
	}
	if page.streamTexts == nil {
		page.streamTexts = map[string]*tItem{}
	}
	var it *tItem
	count := n
	if !hides && !own {
		cached, ok := page.streamTexts[form]
		if !ok {
			cached = make(dItems, lItems, false)
			page.streamTexts[form] = cached
		}
		it = cached
	} else {
		var vd []preview.Item[*peerState]
		var vl []preview.LegacyItem[*peerState]
		if delta {
			for _, x := range dItems {
				if a.access.IsVisibleTo(x.By, user) {
					vd = append(vd, x)
				}
			}
			count = len(vd)
		} else {
			for _, x := range lItems {
				if (ps.caps.Batch || x.Tag != ps) && a.access.IsVisibleTo(x.By, user) {
					vl = append(vl, x)
				}
			}
			count = len(vl)
		}
		if own {
			it = make(vd, vl, true)
		} else {
			key := form + ":" + user
			cached, ok := page.streamTexts[key]
			if !ok {
				cached = make(vd, vl, true)
				page.streamTexts[key] = cached
			}
			it = cached
		}
	}
	if it == nil {
		return nil
	}
	if a.skips(ps) {
		metrics.PreviewsDropped.WithLabelValues("slow-recipient").Add(float64(count))
		if delta {
			// The mark is replaced, not widened: {reason: 'skipped', handles: null} (ticker.ts).
			st.mark(page.pageID, preview.ReasonSkipped, 0, true)
			st.keyframes[page.pageID].reason = preview.ReasonSkipped
		}
		return nil
	}
	if delta {
		if mark := st.keyframes[page.pageID]; mark != nil {
			// Keyframes of these streams follow in this socket's personal message: their shared
			// deltas would only make it drop the stroke.
			live := map[int]bool{}
			if pp := a.hub.pages[page.pageID]; pp != nil {
				for _, s := range pp.Handles() {
					live[s] = true
				}
			}
			var visible, rest []preview.Item[*peerState]
			for _, x := range dItems {
				if !a.access.IsVisibleTo(x.By, user) {
					continue
				}
				visible = append(visible, x)
				if !(live[x.S] && (mark.handles == nil || mark.handles[x.S])) {
					rest = append(rest, x)
				}
			}
			if len(rest) < len(visible) {
				if len(rest) == 0 {
					return nil
				}
				start := time.Now()
				out := a.streamItem(page, rest, nil, true, false, tier)
				out.restricted = true
				w.built(start)
				return out
			}
		}
	}
	return it
}

// tierPreviewsFor is the stream items of the socket's tier for the page (M4).
func (a *actor) tierPreviewsFor(w *tickWork, page *pageWork, ps *peerState, st *sockState, tier tiers.Tier) *tItem {
	drained := page.tiers[tier]
	if drained == nil {
		if tier == tiers.Viewer && page.held > 0 {
			metrics.PreviewsDropped.WithLabelValues("tier-cadence").Add(float64(page.held))
		}
		return nil
	}
	if drained.Capped > 0 {
		metrics.PreviewsDropped.WithLabelValues("stream-cap").Add(float64(drained.Capped))
	}
	return a.streamPreviewsFor(w, page, ps, st, drained, tier)
}

// seqItem is the seq item of a page for its passive sockets; nil without a release.
func (a *actor) seqItem(w *tickWork, page *pageWork) *tItem {
	if page.seqDone {
		return page.seqItem
	}
	page.seqDone = true
	if len(page.all) == 0 {
		return nil
	}
	seq := page.all[len(page.all)-1].Seq
	page.seqItem = &tItem{kind: tick.KindSeq, pageID: page.pageID, seq: seq, text: tiers.SeqFrame(page.pageID, seq), at: page.firstAt, id: a.tk.id()}
	return page.seqItem
}

func (a *actor) streamItem(page *pageWork, d []preview.Item[*peerState], l []preview.LegacyItem[*peerState], delta, countKeyframes bool, tier tiers.Tier) *tItem {
	it := &tItem{kind: tick.KindPreviews, pageID: page.pageID, at: page.streamsAt, id: a.tk.id(), tier: tier}
	var texts [][]byte
	live := map[int]bool{}
	var streams []int
	addLive := func(s int) {
		if !live[s] {
			live[s] = true
			streams = append(streams, s)
		}
	}
	if delta {
		it.hasKinds = true
		for _, x := range d {
			texts = append(texts, x.Text)
			it.kinds[x.Kind]++
			if countKeyframes && x.Kind == preview.KindKeyframe && x.Reason != "" {
				metrics.PreviewKeyframes.WithLabelValues(string(x.Reason)).Inc()
			}
			if x.Kind != preview.KindEnd {
				addLive(x.S)
			}
		}
	} else {
		for _, x := range l {
			texts = append(texts, x.Text)
			addLive(x.S)
		}
	}
	if tier != "" {
		it.streams = streams
	}
	it.text = preview.ItemsFrame(page.pageID, texts)
	return it
}

// personalKeyframes are the keyframes a delta reader needs, in its personal message.
func (a *actor) personalKeyframes(w *tickWork, ps *peerState, st *sockState, personal []*tItem) []*tItem {
	user := ps.id.UserID
	for _, pageID := range slices.Clone(st.kfOrder) {
		mark := st.keyframes[pageID]
		pp := a.hub.pages[pageID]
		if !ps.subscribed[pageID] || pp == nil || pp.Size() == 0 {
			st.unmark(pageID)
			continue
		}
		var tier tiers.Tier
		if a.tiersOn() {
			tier = a.tierFor(ps, pageID)
		}
		if tier == tiers.Passive {
			st.unmark(pageID)
			continue
		}
		if st.answering[pageID] > 0 || a.skips(ps) {
			continue
		}
		st.unmark(pageID)
		hides := a.access.HidesOthersFor(user)
		if tier != "" && !hides && mark.handles == nil {
			// Every stream of the tier's K, nothing hidden: the same text for every socket of the tier.
			key := pageID + "\x00" + string(tier)
			built, ok := w.tierKeyframes[key]
			if !ok {
				all := pp.TierKeyframeItems(tier, nil)
				if len(all) > 0 {
					start := time.Now()
					texts := make([][]byte, len(all))
					streams := make([]int, len(all))
					for i, x := range all {
						texts[i], streams[i] = x.Text, x.S
					}
					built = &tItem{kind: tick.KindPreviews, pageID: pageID, text: preview.ItemsFrame(pageID, texts), streams: streams, tier: tier, hasKinds: true}
					built.kinds[preview.KindKeyframe] = len(all)
					w.built(start)
				}
				w.tierKeyframes[key] = built
			}
			if built == nil {
				continue
			}
			metrics.PreviewKeyframes.WithLabelValues(string(mark.reason)).Add(float64(built.kinds[preview.KindKeyframe]))
			cp := *built
			cp.at = a.now()
			cp.id = a.tk.id()
			personal = append(personal, &cp)
			continue
		}
		var only []int
		if mark.handles != nil {
			only = append(make([]int, 0, len(mark.order)), mark.order...)
		}
		var items []preview.Item[*peerState]
		if tier != "" {
			items = pp.TierKeyframeItems(tier, only)
		} else {
			items = pp.KeyframeItems(only, true)
		}
		var texts [][]byte
		var streams []int
		for _, x := range items {
			if hides && !a.access.IsVisibleTo(x.By, user) {
				continue
			}
			texts = append(texts, x.Text)
			streams = append(streams, x.S)
		}
		if len(texts) == 0 {
			continue
		}
		metrics.PreviewKeyframes.WithLabelValues(string(mark.reason)).Add(float64(len(texts)))
		it := &tItem{kind: tick.KindPreviews, pageID: pageID, text: preview.ItemsFrame(pageID, texts), at: a.now(), id: a.tk.id(), hasKinds: true, tier: tier, restricted: true}
		it.kinds[preview.KindKeyframe] = len(texts)
		if tier != "" {
			it.streams = streams
		}
		personal = append(personal, it)
	}
	return personal
}

// sharedEnvelope is the shared message of a batch socket: one envelope per set of shared texts,
// compiled once (wb_prepared_frames_total).
func (a *actor) sharedEnvelope(w *tickWork, items []*tItem, ts int64) (string, *sharedText) {
	ids := make([]string, len(items))
	class := "full"
	for i, it := range items {
		ids[i] = strconv.FormatUint(it.id, 10)
		if it.restricted {
			class = "restricted"
		}
	}
	key := strings.Join(ids, ",")
	if s, ok := w.envelopes[key]; ok {
		metrics.PreparedFrames.WithLabelValues(class, "hit").Inc()
		return key, s
	}
	start := time.Now()
	texts := make([][]byte, len(items))
	for i, it := range items {
		texts[i] = it.text
	}
	text := frame.BatchEnvelope(texts, ts)
	s := &sharedText{text: text}
	w.envelopes[key] = s
	w.built(start)
	metrics.PreparedFrames.WithLabelValues(class, "miss").Inc()
	return key, s
}

// compiledOf is a shared v1 text of a level 0 socket, compiled once.
func compiledOf(it *tItem) *frame.Compiled {
	if it.compiled == nil {
		it.compiled = frame.CompileText(it.text)
		class := "full"
		if it.restricted {
			class = "restricted"
		}
		metrics.PreparedFrames.WithLabelValues(class, "miss").Inc()
	} else {
		class := "full"
		if it.restricted {
			class = "restricted"
		}
		metrics.PreparedFrames.WithLabelValues(class, "hit").Inc()
	}
	return it.compiled
}

// tickMessages are the messages of one socket in one tick and the bytes of their texts.
type tickMessages struct {
	msgs  []TickMessage
	bytes int
}

// buildTick is the socket's messages of this tick, in the order of INTERFACES.md section 5.
func (a *actor) buildTick(w *tickWork, pl *tickPlan, ts int64, cplan *compress.Plan) tickMessages {
	ps := pl.ps
	persisted := a.persisted()
	for _, it := range pl.personal {
		if it.kind == tick.KindPage && it.complete && it.seq > persisted {
			metrics.UnpersistedAnnounce.Inc()
		}
	}
	_, isTick := ps.peer.(TickPeer)
	deflate := cplan != nil && ps.caps.Deflate && isTick
	var msgs []TickMessage
	bytes := 0
	textOf := func(it *tItem) int {
		if it.page != nil {
			return int(it.page.EstimatedBytes())
		}
		return len(it.text)
	}
	envelope := func(control [][]byte, items []*tItem) *TickEnvelope {
		env := &TickEnvelope{TS: ts}
		for _, c := range control {
			env.Parts = append(env.Parts, TickPart{Text: c})
			bytes += len(c)
		}
		for _, it := range items {
			if it.page != nil {
				env.Parts = append(env.Parts, TickPart{Page: it.page})
			} else {
				env.Parts = append(env.Parts, TickPart{Text: it.text})
			}
			bytes += textOf(it)
		}
		return env
	}
	switch {
	case deflate && ps.caps.Batch:
		if len(pl.shared) > 0 {
			key, s := a.sharedEnvelope(w, pl.shared, ts)
			u := cplan.Unit("e:"+key, compress.KindShared, s.text, "")
			msgs = append(msgs, TickMessage{Unit: u})
			bytes += len(s.text)
		}
		var pages, rest []*tItem
		for _, it := range pl.personal {
			if it.kind == tick.KindPage {
				pages = append(pages, it)
			} else {
				rest = append(rest, it)
			}
		}
		head := pl.control
		if len(pages) > 0 && len(pl.control) > 0 {
			msgs = append(msgs, TickMessage{Envelope: envelope(pl.control, nil)})
			head = nil
		}
		for _, it := range pages {
			w.pageUnitOf(it.page)
			msgs = append(msgs, TickMessage{Page: it.page})
			bytes += textOf(it)
		}
		if len(rest) > 0 || len(head) > 0 {
			msgs = append(msgs, TickMessage{Envelope: envelope(head, rest)})
		}
	case deflate:
		for _, it := range pl.shared {
			u := cplan.Unit("s:"+strconv.FormatUint(it.id, 10), compress.KindShared, it.text, "")
			msgs = append(msgs, TickMessage{Unit: u})
			bytes += len(it.text)
		}
		for _, c := range pl.control {
			msgs = append(msgs, TickMessage{Text: c})
			bytes += len(c)
		}
		for _, it := range pl.personal {
			if it.page != nil {
				w.pageUnitOf(it.page)
				msgs = append(msgs, TickMessage{Page: it.page})
			} else {
				msgs = append(msgs, TickMessage{Text: it.text})
			}
			bytes += textOf(it)
		}
	case ps.caps.Batch:
		if len(pl.shared) > 0 {
			_, s := a.sharedEnvelope(w, pl.shared, ts)
			if s.compiled == nil {
				s.compiled = frame.CompileText(s.text)
			}
			msgs = append(msgs, TickMessage{Shared: s.compiled})
			bytes += len(s.text)
		}
		if len(pl.personal) > 0 || len(pl.control) > 0 {
			msgs = append(msgs, TickMessage{Envelope: envelope(pl.control, pl.personal)})
		}
	default:
		for _, it := range pl.shared {
			msgs = append(msgs, TickMessage{Shared: compiledOf(it)})
			bytes += len(it.text)
		}
		for _, c := range pl.control {
			msgs = append(msgs, TickMessage{Text: c})
			bytes += len(c)
		}
		for _, it := range pl.personal {
			if it.page != nil {
				msgs = append(msgs, TickMessage{Page: it.page})
			} else {
				msgs = append(msgs, TickMessage{Text: it.text})
			}
			bytes += textOf(it)
		}
	}
	return tickMessages{msgs: msgs, bytes: bytes}
}

// queueTick queues the socket's messages of this tick and accounts for them; returns the messages.
func (a *actor) queueTick(w *tickWork, pl *tickPlan, tm tickMessages) int {
	ps := pl.ps
	tier := ps.sess.Tier()
	msgs, bytes := tm.msgs, tm.bytes
	sent := false
	if tp, ok := ps.peer.(TickPeer); ok {
		sent = tp.SendTick(msgs)
	} else {
		sent = a.sendTickFallback(ps, msgs)
	}
	if !sent {
		for _, it := range pl.personal {
			if it.page != nil {
				it.page.Done()
			}
		}
		return 0
	}
	w.frames[tier] += len(msgs)
	w.bytes[tier] += bytes
	metrics.WritesPerTick.Observe(float64(len(msgs)))
	now := a.now()
	for _, it := range pl.shared {
		a.account(pl.st, it, tier, now)
	}
	for _, it := range pl.personal {
		a.account(pl.st, it, tier, now)
	}
	if a.tiersOn() {
		observeStreams(pl.shared, pl.personal)
	}
	return len(msgs)
}

// sendTickFallback writes a tick item to a peer that is not a TickPeer, as plain lane items.
func (a *actor) sendTickFallback(ps *peerState, msgs []TickMessage) bool {
	for _, m := range msgs {
		ok := true
		switch {
		case m.Shared != nil:
			ws := m.Shared.Wire()
			ok = ps.peer.Send(Outbound{Frame: ws[len(ws)-m.Shared.PayloadLen():]})
		case m.Text != nil:
			ok = ps.peer.Send(Outbound{Frame: m.Text})
		case m.Page != nil:
			ok = ps.peer.Send(Outbound{Page: m.Page})
		case m.Envelope != nil:
			var items [][]byte
			for _, p := range m.Envelope.Parts {
				if p.Page != nil {
					for f := range p.Page.Frames() {
						items = append(items, f)
					}
					p.Page.Done()
				} else {
					items = append(items, p.Text)
				}
			}
			ok = ps.peer.Send(Outbound{Frame: frame.BatchEnvelope(items, m.Envelope.TS)})
		}
		if !ok {
			return false
		}
	}
	return true
}

func observeStreams(shared, personal []*tItem) {
	var tier tiers.Tier
	seen := map[int]bool{}
	any := false
	for _, list := range [][]*tItem{shared, personal} {
		for _, it := range list {
			if it.kind != tick.KindPreviews || it.streams == nil {
				continue
			}
			if tier == "" {
				tier = it.tier
			}
			any = true
			for _, s := range it.streams {
				seen[s] = true
			}
		}
	}
	if any && tier != "" {
		metrics.PreviewStreamsPerReceiver.WithLabelValues(string(tier)).Observe(float64(len(seen)))
	}
}

var previewKinds = []string{"keyframe", "delta", "set", "end"}

// account is the guard, the parts and the delivery of one queued item (accounting at queue time:
// the lane order is the write order).
func (a *actor) account(st *sockState, it *tItem, tier tiers.Tier, now time.Time) {
	switch it.kind {
	case tick.KindPage:
		if it.full {
			st.guard.Reset(it.pageID)
		}
		if it.complete {
			st.guard.Announce(it.pageID, it.seq, "page")
		}
	case tick.KindElements:
		low := it.seq
		if it.hasMin {
			low = it.minSeq
		}
		st.guard.AnnounceTop(it.pageID, low, it.seq, "elements")
		metrics.BroadcastFrames.Inc()
		metrics.BroadcastBytes.Add(float64(len(it.text)))
	case tick.KindAck:
		covered, ok := st.covered[it.pageID]
		if it.announces && (!ok || it.seq > covered) {
			st.guard.Announce(it.pageID, it.seq, "ack")
		}
		if it.announces || !it.receivedAt.IsZero() {
			metrics.AckTickWaitSeconds.Observe(max(0, now.Sub(it.at).Seconds()))
		}
		if !it.receivedAt.IsZero() {
			metrics.CommitSeconds.Observe(max(0, now.Sub(it.receivedAt).Seconds()))
		}
	case tick.KindPreviews:
		if it.hasKinds {
			for k, n := range it.kinds {
				if n > 0 {
					metrics.PreviewItemsOut.WithLabelValues(previewKinds[k], "json").Add(float64(n))
				}
			}
		}
	}
	part := tier
	if it.kind == tick.KindSeq {
		part = tiers.Passive
	}
	metrics.FrameParts.WithLabelValues(it.kind.String(), string(part)).Inc()
	metrics.DeliverySeconds.WithLabelValues(it.kind.String(), string(part)).Observe(max(0, now.Sub(it.at).Seconds()))
}
