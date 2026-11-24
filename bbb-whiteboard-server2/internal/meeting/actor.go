package meeting

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"slices"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/store"
	"bbb-whiteboard-server2/internal/telemetry"
	"bbb-whiteboard-server2/internal/tick"
	"bbb-whiteboard-server2/internal/tiers"
)

func discard() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

var errActorStopped = errors.New("meeting: actor stopped")

// The mailbox messages.
type (
	postMsg struct {
		ps *peerState
		in Inbound
	}
	attachMsg struct {
		id    Identity
		peer  Peer
		reply chan *Session
	}
	routeMsg     struct{ m akka.Message }
	loadPageDone struct {
		pageID string
		load   model.PageLoad
		err    error
	}
	loadRowsDone struct {
		job  *loadJob
		rows []model.Stored
		err  error
	}
	refreshDone struct {
		snap akka.Snapshot
		err  error
	}
	sweepMsg struct {
		nowMs, horizonMs int64
		compact          bool
		reply            chan []model.PageUse
	}
	unloadMsg struct {
		pages []model.Unload
		reply chan struct{}
	}
	closeAllMsg struct {
		code   int
		reason string
	}
)

// peerState is one attached socket as its actor keeps it.
type peerState struct {
	peer       Peer
	id         Identity
	sess       *Session
	clientID   string
	subs       []string
	subscribed map[string]bool
	lastPerms  *model.Permissions
	// queue holds this session's messages while one of them waits for a load (inputQueue).
	queue   []Inbound
	waiting bool
	left    bool
	// superseded: the actor closed it for a newer hello of its clientId (it may not have left yet).
	superseded bool

	// The output protocol: what the hello was granted, the pages the client hides (view), the
	// tier of its last layer frame, and the state of the tick.
	caps      Caps
	reconnect bool
	hidden    map[string]bool
	lastLayer tiers.Tier
	layerSet  bool
	ts        *sockState
}

func (ps *peerState) subscribe(pageID string) {
	if !ps.subscribed[pageID] {
		ps.subscribed[pageID] = true
		ps.subs = append(ps.subs, pageID)
	}
}

func (ps *peerState) unsubscribe(pageID string) {
	if !ps.subscribed[pageID] {
		return
	}
	delete(ps.subscribed, pageID)
	if i := slices.Index(ps.subs, pageID); i >= 0 {
		ps.subs = slices.Delete(ps.subs, i, i+1)
	}
	delete(ps.hidden, pageID)
}

// loadJob is a message (or a poll) waiting for its page and the rows its changes name.
type loadJob struct {
	pageID string
	// ids are the element ids of the changes (Missing is asked again once the page is in memory).
	changes []model.Change
	// then runs on the actor once everything is in memory; err is the load failure.
	then func(err error)
	// recalling: rows were asked for and the page is marked busy meanwhile.
	recalling bool
}

// releaseEntry is a write (or an ack) waiting for its COMMIT, in seq order.
type releaseEntry struct {
	seq     int64
	pageID  string
	written []model.Stored
	// origin is the socket the commit came from (nil for a poll result); frames are its ack and the
	// elements an index repair changed beside its own.
	origin *peerState
	frames [][]byte
	// lateAck: a duplicate's ack, sent after the batch's elements (batcher.addAck).
	lateAck bool
	// publish: the commit is reported to akka-apps on release.
	publish     bool
	publishUser string
	// stamp is the commit's place among the previews (Inbound.stamp); 0 for a poll result.
	stamp uint64
	// extra are the elements an index repair changed besides the ones the commit named.
	extra []model.Stored
	// receivedAt is when the commit came (wb_commit_ack_seconds; a stream opened after it stays).
	receivedAt time.Time
	// queuedAt is the wall time its rows were queued for Postgres (persist_wait); zero for an ack
	// that wrote nothing.
	queuedAt time.Time
}

type actor struct {
	reg    *Registry
	id     string
	access *model.Access
	board  *model.Board
	log    *slog.Logger

	mailbox    chan any
	persistSig chan struct{}
	failSig    chan struct{}
	sideSig    chan struct{}
	stopped    chan struct{}
	stopOnce   sync.Once

	storageFailed atomic.Bool
	lastSeq       atomic.Int64

	// side is what bypasses the mailbox, in arrival order: sessions that left and page answers done.
	sideMu sync.Mutex
	side   []sideEvent

	// backlog holds the akka events Route could not put in the full mailbox, in order; forwarding is
	// set while forwardAkka moves them (routeAkka).
	backlogMu  sync.Mutex
	backlog    []akka.Message
	forwarding bool

	peers     []*peerState
	sentSeq   int64
	releases  []releaseEntry
	pageLoads map[string][]*loadJob
	ending    bool
	snapshots *model.SnapshotCache
	texts     map[string]*sharedTexts
	relay     *relay

	// The tick (tick.enabled): its signal from the registry, the pending state, the preview hub.
	tickSig chan struct{}
	tk      *tickState
	hub     *hub
	census  atomic.Pointer[censusSnap]
	// lastStamp is the last stamp (ns after stampBase) of the preview inputs and the commits.
	lastStamp atomic.Int64
	stampBase time.Time
	// clientIDs are the clientIds this meeting saw (wb_reconnects_total).
	clientIDs map[string]bool
	// censusAt is when census was last taken.
	censusAt time.Time
	// lastTickNo is the registry's tick number of this actor's last tick (dueTickNo).
	lastTickNo uint64
}

// censusSnap is what /metrics reads of one meeting, taken on the actor.
type censusSnap struct {
	elements, pages, tombstones int
	recentTxBytes               int64
}

// sharedTexts are the chunk texts of the newest shared full answer of a page.
type sharedTexts struct {
	key   string
	texts *chunkTexts
}

func newActor(r *Registry, id string, access *model.Access) *actor {
	a := &actor{
		reg: r, id: id, access: access, log: r.deps.Log.With("meetingId", id),
		mailbox:    make(chan any, r.opts.MailboxSize),
		persistSig: make(chan struct{}, 1), failSig: make(chan struct{}, 1),
		sideSig:   make(chan struct{}, 1),
		stopped:   make(chan struct{}),
		pageLoads: map[string][]*loadJob{},
		snapshots: model.NewSnapshotCache(r.opts.SnapshotEntries),
		texts:     map[string]*sharedTexts{},
		tickSig:   make(chan struct{}, 1),
	}
	a.stampBase = r.deps.Clock.Now()
	a.relay = newRelay(a)
	pr := r.opts.Protocol
	a.hub = newHub(preview.Options{
		MaxBytesPerStreamPerSecond: pr.Preview.MaxBytesPerStreamPerSecond,
		Timeout:                    time.Duration(pr.Preview.TimeoutMs) * time.Millisecond,
		MaxStreamBytes:             r.opts.Limits.MaxElementBytes,
	}, a.stamp)
	if pr.Tick.Enabled {
		a.tk = newTickState()
	}
	return a
}

// takeCensus records what /metrics reads of this meeting (at most every 500 ms, on the actor).
func (a *actor) takeCensus(force bool) {
	now := time.Now()
	if !force && now.Sub(a.censusAt) < 500*time.Millisecond {
		return
	}
	a.censusAt = now
	if a.board == nil {
		return
	}
	s := &censusSnap{tombstones: a.board.Tombstones()}
	for _, pageID := range a.board.ResidentPages() {
		s.elements += a.board.Usage(pageID).Elements
	}
	if a.board.Paged() {
		s.pages = len(a.board.ResidentPages())
	}
	a.census.Store(s)
}

// loaded runs on the loading goroutine before the actor starts.
func (a *actor) loaded() {
	a.sentSeq = a.board.LastSeq()
	a.lastSeq.Store(a.board.LastSeq())
	a.publishView()
}

// sideEvent is a session that left or a page answer that ended: never blocks, never lost. A page
// answer of the tick also names its socket (what waits behind it is released in the next tick).
type sideEvent struct {
	leave    *peerState
	answered string
	by       *peerState
}

func (a *actor) sideEvent(ev sideEvent) {
	a.sideMu.Lock()
	a.side = append(a.side, ev)
	a.sideMu.Unlock()
	a.signal(a.sideSig)
}

func (a *actor) signal(ch chan struct{}) {
	select {
	case ch <- struct{}{}:
	default:
	}
}

// send puts a message in the mailbox, waiting for room; false when the actor stopped or ctx ended.
func (a *actor) send(ctx context.Context, m any) bool {
	select {
	case <-a.stopped:
		return false
	default:
	}
	select {
	case a.mailbox <- m:
		return true
	case <-a.stopped:
		return false
	case <-ctx.Done():
		return false
	}
}

// routeAkka puts an akka event in the mailbox without waiting: straight in when there is room and no
// earlier event waits in the backlog, else at the end of the backlog (at most max events), which
// forwardAkka moves to the mailbox in order. False when the backlog is full (the event is dropped).
// Akka events keep their order among themselves and with the mailbox.
func (a *actor) routeAkka(m akka.Message, max int) bool {
	a.backlogMu.Lock()
	defer a.backlogMu.Unlock()
	if !a.forwarding {
		select {
		case a.mailbox <- routeMsg{m}:
			return true
		default:
		}
		a.forwarding = true
		a.backlog = append(a.backlog, m)
		go a.forwardAkka()
		return true
	}
	if len(a.backlog) >= max {
		return false
	}
	a.backlog = append(a.backlog, m)
	return true
}

// forwardAkka moves the backlog to the mailbox, waiting for room, until it is empty; then Route
// sends straight to the mailbox again. Ends with the actor.
func (a *actor) forwardAkka() {
	for {
		a.backlogMu.Lock()
		if len(a.backlog) == 0 {
			a.forwarding = false
			a.backlog = nil
			a.backlogMu.Unlock()
			return
		}
		m := a.backlog[0]
		a.backlog[0] = akka.Message{}
		a.backlog = a.backlog[1:]
		a.backlogMu.Unlock()
		select {
		case a.mailbox <- routeMsg{m}:
		case <-a.stopped:
			a.dropBacklog()
			return
		case <-a.reg.base.Done():
			a.dropBacklog()
			return
		}
	}
}

// dropBacklog empties the backlog of a stopped actor; its later events go to the unread mailbox or
// a new, empty backlog.
func (a *actor) dropBacklog() {
	a.backlogMu.Lock()
	a.backlog = nil
	a.forwarding = false
	a.backlogMu.Unlock()
}

// helper runs f on its own goroutine; its answer goes back through the mailbox.
func (a *actor) helper(f func(ctx context.Context) any) {
	ctx := a.reg.base
	go func() {
		m := f(ctx)
		if m != nil {
			a.send(ctx, m)
		}
	}()
}

// read is helper for a store read, bounded by LoadTimeout.
func (a *actor) read(f func(ctx context.Context) any) {
	timeout := a.reg.opts.LoadTimeout
	a.helper(func(ctx context.Context) any {
		ctx, cancel := context.WithTimeout(ctx, timeout)
		defer cancel()
		return f(ctx)
	})
}

func (a *actor) stop() {
	a.stopOnce.Do(func() {
		close(a.stopped)
	})
}

func (a *actor) run() {
	if a.tk == nil {
		go a.relay.run(a.reg.base, a.stopped)
	}
	defer a.stop()
	defer func() {
		// Shutdown: the sessions still attached are closed for Post.
		for _, ps := range a.peers {
			ps.sess.closed.Store(true)
		}
	}()
	for {
		select {
		case <-a.reg.base.Done():
			return
		case m := <-a.mailbox:
			a.handle(m)
			a.takeCensus(false)
		case <-a.persistSig:
			a.release()
		case <-a.failSig:
			if a.storageFailed.Swap(false) {
				frame := EncodeError(CodeStorageFailed, "changes are kept and retried")
				for _, ps := range a.peers {
					ps.peer.Send(Outbound{Frame: frame})
				}
			}
		case <-a.sideSig:
			a.handleSide()
		case <-a.tickSig:
			if a.tk != nil {
				a.beforeTick()
				now := a.reg.tickNo.Load()
				a.onTick(dueTickNo(a.lastTickNo, now, a.reg.opts.Protocol.Tiers.ViewerPreviewEvery))
				a.lastTickNo = now
				a.takeCensus(false)
			}
		}
		if a.ending && a.finishEnd() {
			return
		}
	}
}

// handleSide handles the sessions that left and the page answers that ended.
func (a *actor) handleSide() {
	a.sideMu.Lock()
	side := a.side
	a.side = nil
	a.sideMu.Unlock()
	for _, ev := range side {
		if ev.leave != nil {
			a.detach(ev.leave)
		} else {
			a.board.AnswerEnded(ev.answered)
			if ev.by != nil && a.tk != nil {
				a.answerWritten(ev.by, ev.answered)
			}
		}
	}
}

// beforeTick handles what arrived before the tick fired (the mailbox as it is now, a release, the
// side events): a tick carries everything that came before it, whatever order select picks.
func (a *actor) beforeTick() {
	for n := len(a.mailbox); n > 0 && !a.ending; n-- {
		a.handle(<-a.mailbox)
	}
	select {
	case <-a.persistSig:
		a.release()
	default:
	}
	select {
	case <-a.sideSig:
		a.handleSide()
	default:
	}
}

func (a *actor) handle(m any) {
	switch m := m.(type) {
	case postMsg:
		a.onPost(m.ps, m.in)
	case attachMsg:
		m.reply <- a.onAttach(m.id, m.peer)
	case routeMsg:
		a.onAkka(m.m)
	case loadPageDone:
		a.onPageLoaded(m)
	case loadRowsDone:
		a.onRowsLoaded(m)
	case refreshDone:
		if m.err != nil {
			a.log.Warn("could not refresh the access snapshot", "error", m.err.Error())
			return
		}
		ApplySnapshot(a.access, m.snap)
		a.refreshPermissions()
	case sweepMsg:
		m.reply <- a.onSweep(m)
	case unloadMsg:
		a.onUnload(m.pages)
		m.reply <- struct{}{}
	case closeAllMsg:
		for _, ps := range a.peers {
			ps.peer.Close(m.code, m.reason)
		}
	}
}

// ---------------------------------------------------------------------------------------------
// Sessions

// Session is one attached peer's handle on its meeting's actor. Post and CanPreview are called by
// the connection's reader goroutine; Leave by whoever sees the socket close.
type Session struct {
	a      *actor
	ps     *peerState
	closed atomic.Bool
	left   atomic.Bool
	// tier is the socket's tier as the actor last published it (tiers.Tier).
	tier atomic.Value
}

// Post hands a message to the actor, waiting for room in the mailbox (TCP backpressure on this
// socket while the actor is behind); ErrClosed after Leave or the meeting's end, or ctx.Err().
// Messages of one session are handled in Post order; while a page of this session loads, its later
// messages wait behind it (connection.ts inputQueue).
//
// What the actor answers (the v1 rules of connection.ts for a client without features):
//   - hello: the clientId is recorded; {"t":"welcome","userId","seq","permissions"} with seq
//     min(lastSeq, persistedSeq) and the user's permissions (the last sent permissions).
//   - subscribe: the page loaded if needed (a load failure: error storage-unavailable and close
//     4006), the subscription added, then one PageAnswer per model.SubscribeAnswer at the
//     announced seq min(lastSeq, persisted), from model.Board.PageSinceAt (a full answer: the live
//     elements, shared through the snapshot cache for the class that sees everything).
//   - commit: TooManyChanges first (ack at sentSeq, every change rejected too-many-changes), then
//     RateLimited (rejected rate-limited), then Store.Overloaded (error storage-unavailable, close
//     4006, no ack), then the page and the missing rows loaded, the merge, Store.Write. The ack and
//     the elements are released only after Persisted reaches their seq (see release order).
//   - clearPage: as commit with board.ClearPage; a rate-limited one is an ack with results [].
func (s *Session) Post(ctx context.Context, in Inbound) error {
	if s.closed.Load() {
		return ErrClosed
	}
	if err := ctx.Err(); err != nil {
		return err
	}
	select {
	case <-s.a.stopped:
		return ErrClosed
	default:
	}
	in.stamp = s.a.relay.stamp()
	in.received = s.a.stamp()
	if telemetry.Default.Enabled() {
		in.posted = time.Now()
	}
	select {
	case s.a.mailbox <- postMsg{ps: s.ps, in: in}:
		return nil
	case <-s.a.stopped:
		return ErrClosed
	case <-ctx.Done():
		return ctx.Err()
	}
}

// CanPreview says a preview of the page may be relayed: subscribed to it and allowed to write, read
// from the view the actor last published (onPreview's first two checks). Never blocks.
func (s *Session) CanPreview(pageID string) bool {
	if s.closed.Load() {
		return false
	}
	v := s.a.relay.view.Load()
	if v == nil {
		return false
	}
	p, ok := v.byPeer[s.ps]
	return ok && p.canWrite && p.subs[pageID]
}

// ViewSubscribed says the view the actor last published shows this peer subscribed to the page: a
// false CanPreview is then the user's write access, not a subscribe still in the mailbox.
func (s *Session) ViewSubscribed(pageID string) bool {
	v := s.a.relay.view.Load()
	if v == nil {
		return false
	}
	p, ok := v.byPeer[s.ps]
	return ok && p.subs[pageID]
}

// Preview offers one in-progress element (its id and JSON text, already within maxElementBytes) to
// the meeting's preview relay, which keeps the latest state per element and sends each page's
// pending previews at most every PreviewBatch ({"t":"previews","pageId","previews":[{"by","element"}]},
// one frame per subscribed peer, without the peer's own previews and filtered by visibility; a peer
// that skips previews gets none). Never blocks: dropped when the relay is behind. Previews do not
// enter the actor's mailbox, except one behind a subscribe (Inbound.Preview).
func (s *Session) Preview(pageID, elementID string, element []byte) {
	if s.closed.Load() {
		return
	}
	if s.a.tk != nil {
		// The tick on, the streams off: the latest state goes in the next tick (M2).
		if s.CanPreview(pageID) {
			s.a.hub.addLatest(pageID, elementID, element, s.ps)
		}
		return
	}
	s.a.relay.offer(previewIn{origin: s.ps, by: s.ps.id.UserID, pageID: pageID, id: elementID, json: element})
}

// Leave detaches the peer (detach: its pages are touched). Never blocks, never lost, idempotent.
func (s *Session) Leave() {
	s.closed.Store(true)
	if s.left.Swap(true) {
		return
	}
	s.a.sideEvent(sideEvent{leave: s.ps})
}

// attach is the actor half of Join: posted, then waited for.
func (a *actor) attach(ctx context.Context, id Identity, peer Peer) (*Session, error) {
	reply := make(chan *Session, 1)
	if !a.send(ctx, attachMsg{id: id, peer: peer, reply: reply}) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		return nil, errActorStopped
	}
	select {
	case s := <-reply:
		if s == nil {
			return nil, errActorStopped
		}
		return s, nil
	case <-a.stopped:
		return nil, errActorStopped
	case <-ctx.Done():
		// Attached meanwhile or later: undone, the join gave up.
		go func() {
			select {
			case s := <-reply:
				if s != nil {
					s.Leave()
				}
			case <-a.stopped:
			}
		}()
		return nil, ctx.Err()
	}
}

func (a *actor) onAttach(id Identity, peer Peer) *Session {
	if a.ending {
		return nil
	}
	a.access.EnsureUser(id.UserID, id.IsModerator, id.IsPresenter)
	ps := &peerState{peer: peer, id: id, subscribed: map[string]bool{}, hidden: map[string]bool{}}
	ps.sess = &Session{a: a, ps: ps}
	ps.sess.tier.Store(a.tierOf(ps))
	a.peers = append(a.peers, ps)
	a.reg.peers.Add(1)
	a.publishView()
	return ps.sess
}

func (a *actor) detach(ps *peerState) {
	if ps.left {
		return
	}
	ps.left = true
	ps.queue = nil
	if a.tk != nil {
		a.tk.forget(ps)
	}
	for i, p := range a.peers {
		if p == ps {
			a.peers = append(a.peers[:i:i], a.peers[i+1:]...)
			a.reg.peers.Add(-1)
			break
		}
	}
	// Its pages lost a subscriber now: their idle time starts here.
	if a.board.Paged() {
		for _, pageID := range ps.subs {
			a.board.Touch(pageID)
		}
	}
	a.publishView()
}

// ---------------------------------------------------------------------------------------------
// Client messages

func (a *actor) onPost(ps *peerState, in Inbound) {
	if !in.posted.IsZero() {
		telemetry.Default.Stage("actor_queue_wait", "", time.Since(in.posted), telemetry.StageContext{MeetingID: a.id, PageID: in.Msg.PageID})
	}
	if ps.left {
		return
	}
	if ps.waiting {
		ps.queue = append(ps.queue, in)
		return
	}
	a.process(ps, in)
}

// resume runs the messages that waited behind a load, until one waits again.
func (a *actor) resume(ps *peerState) {
	ps.waiting = false
	for !ps.waiting && len(ps.queue) > 0 && !ps.left {
		in := ps.queue[0]
		ps.queue = ps.queue[1:]
		a.process(ps, in)
	}
}

func (a *actor) persisted() int64 {
	if seq, ok := a.reg.deps.Store.PersistedSeq(a.id); ok {
		return seq
	}
	return a.board.LastSeq()
}

// announced is min(lastSeq, persistedSeq): never a seq Postgres does not have.
func (a *actor) announced() int64 { return min(a.board.LastSeq(), a.persisted()) }

func (a *actor) process(ps *peerState, in Inbound) {
	if in.Reply != nil {
		ps.peer.Send(Outbound{Frame: in.Reply})
		if in.CloseCode != 0 {
			ps.peer.Close(in.CloseCode, in.CloseReason)
		}
		return
	}
	m := in.Msg
	switch m.T {
	case "preview":
		if in.Preview != nil && ps.subscribed[m.PageID] && a.access.CanWrite(ps.id.UserID) {
			id, _ := m.Element["id"].(string)
			switch {
			case a.tk == nil:
				a.relay.offer(previewIn{origin: ps, by: ps.id.UserID, pageID: m.PageID, id: id, json: in.Preview, stamp: in.stamp})
			case a.reg.opts.Protocol.StreamsOn():
				if el, ok := preview.ParseElement(in.Preview); ok {
					a.hub.keyframe(m.PageID, el, ps)
				}
			default:
				a.hub.addLatest(m.PageID, id, in.Preview, ps)
			}
		}
	case "hello":
		a.hello(ps, m, in.Caps)
	case "subscribe":
		a.withPage(ps, m.PageID, nil, func() { a.subscribe(ps, m) })
	case "view":
		// view (M4): a subscribed page shown or hidden; rect is accepted and ignored.
		if !ps.subscribed[m.PageID] {
			return
		}
		if m.Visible {
			delete(ps.hidden, m.PageID)
		} else {
			ps.hidden[m.PageID] = true
		}
		a.tierChanged(ps)
	case "unsubscribe":
		a.unsubscribe(ps, m.PageID)
	case "commit":
		if m.TooManyChanges {
			a.refuse(ps, m.PageID, EncodeRefusal(m.TxID, m.Changes, "too-many-changes", a.sentSeq))
			return
		}
		if in.RateLimited {
			metrics.Commits.WithLabelValues("rate-limited").Inc()
			countChanges("rejected", "rate-limited", len(m.Changes))
			a.refuse(ps, m.PageID, EncodeRefusal(m.TxID, m.Changes, "rate-limited", a.sentSeq))
			return
		}
		if a.overloaded(ps) {
			return
		}
		a.withPage(ps, m.PageID, m.Changes, func() {
			started := time.Now()
			out := a.board.Commit(ps.id.UserID, ps.clientID, m.TxID, m.PageID, m.Changes)
			took := time.Since(started)
			metrics.MergeSeconds.Observe(took.Seconds())
			telemetry.Default.Stage("merge", "", took, telemetry.StageContext{MeetingID: a.id, PageID: m.PageID, Changes: len(m.Changes)})
			a.deliver(ps, m.PageID, out, in.stamp, in.received)
		})
	case "clearPage":
		if in.RateLimited {
			a.refuse(ps, m.PageID, EncodeRefusal(m.TxID, nil, "rate-limited", a.sentSeq))
			return
		}
		if a.overloaded(ps) {
			return
		}
		a.withPage(ps, m.PageID, nil, func() {
			out := a.board.ClearPage(ps.id.UserID, ps.clientID, m.TxID, m.PageID)
			a.deliver(ps, m.PageID, out, in.stamp, in.received)
		})
	}
}

// overloaded is storageOverloaded of connection.ts.
func (a *actor) overloaded(ps *peerState) bool {
	if !a.reg.deps.Store.Overloaded() {
		return false
	}
	ps.peer.Send(Outbound{Frame: EncodeError(CodeStorageFailed, "changes are kept by the client and sent again later")})
	ps.peer.Close(CloseUnavailable, "storage unavailable")
	return true
}

// withPage runs f once the page and the rows the changes name are in memory; meanwhile the session's
// later messages wait behind it. A load failure is error storage-unavailable and close 4006.
func (a *actor) withPage(ps *peerState, pageID string, changes []model.Change, f func()) {
	if !a.needsLoad(pageID, changes) {
		a.ensureResident(pageID)
		f()
		return
	}
	ps.waiting = true
	a.startLoad(&loadJob{pageID: pageID, changes: changes, then: func(err error) {
		if ps.left {
			return
		}
		if err != nil {
			a.log.Error("page load failed", "pageId", pageID, "error", err.Error())
			ps.queue = nil
			ps.peer.Send(Outbound{Frame: EncodeError(CodeStorageFailed, "the page could not be loaded; changes are kept by the client and sent again later")})
			ps.peer.Close(CloseUnavailable, "storage unavailable")
			return
		}
		f()
		a.resume(ps)
	}})
}

func (a *actor) needsLoad(pageID string, changes []model.Change) bool {
	if !a.board.Paged() {
		return false
	}
	if a.board.NeedsLoad(pageID) {
		return true
	}
	return len(changes) > 0 && len(a.board.Missing(changes)) > 0
}

// ensureResident adopts a page the directory has no rows on (no query).
func (a *actor) ensureResident(pageID string) {
	if a.board.Paged() && !a.board.IsResident(pageID) && !a.board.NeedsLoad(pageID) {
		a.board.AdoptPage(pageID, model.PageLoad{})
	}
}

// startLoad is ensureElements: the page (one query shared by every job of the page), then the rows
// that are still missing.
func (a *actor) startLoad(job *loadJob) {
	if !a.board.NeedsLoad(job.pageID) {
		a.ensureResident(job.pageID)
		a.recall(job)
		return
	}
	waiting, inFlight := a.pageLoads[job.pageID]
	a.pageLoads[job.pageID] = append(waiting, job)
	if inFlight {
		return
	}
	st, id, pageID, horizon := a.reg.deps.Store, a.id, job.pageID, a.reg.opts.TombstoneHorizon
	reason := "subscribe"
	if len(job.changes) > 0 {
		reason = "commit"
	}
	metrics.PageLoads.WithLabelValues(reason).Inc()
	a.read(func(ctx context.Context) any {
		load, err := st.LoadPage(ctx, id, pageID, horizon)
		return loadPageDone{pageID: pageID, load: load, err: err}
	})
}

func (a *actor) onPageLoaded(m loadPageDone) {
	jobs := a.pageLoads[m.pageID]
	delete(a.pageLoads, m.pageID)
	if m.err == nil {
		a.board.AdoptPage(m.pageID, m.load)
	}
	for _, job := range jobs {
		if m.err != nil {
			job.then(m.err)
			continue
		}
		a.recall(job)
	}
}

// recall reads back the rows memory does not hold, then runs the job.
func (a *actor) recall(job *loadJob) {
	var missing []string
	if len(job.changes) > 0 && a.board.Paged() {
		missing = a.board.Missing(job.changes)
	}
	if len(missing) == 0 {
		job.then(nil)
		return
	}
	job.recalling = true
	a.board.AnswerStarted(job.pageID)
	st, id := a.reg.deps.Store, a.id
	a.read(func(ctx context.Context) any {
		rows, err := st.LoadElements(ctx, id, missing)
		return loadRowsDone{job: job, rows: rows, err: err}
	})
}

func (a *actor) onRowsLoaded(m loadRowsDone) {
	job := m.job
	if job.recalling {
		job.recalling = false
		a.board.AnswerEnded(job.pageID)
	}
	if m.err != nil {
		job.then(m.err)
		return
	}
	// The page was busy while its rows were read, so it is still in memory.
	a.board.AdoptRows(m.rows)
	job.then(nil)
}

// subscribe is onSubscribe of connection.ts (the page is in memory).
func (a *actor) subscribe(ps *peerState, m protocol.ClientMessage) {
	ps.subscribe(m.PageID)
	metrics.SubscriptionsPerSocket.Observe(float64(len(ps.subs)))
	a.publishView()
	a.tierChanged(ps)
	if a.tk != nil && ps.caps.PreviewDelta && a.reg.opts.Protocol.StreamsOn() {
		// A delta reader gets a keyframe of every live stream of the page after its page answer.
		st := a.sock(ps)
		st.unmark(m.PageID)
		st.mark(m.PageID, preview.ReasonSubscribe, 0, true)
	}
	since, has := 0.0, m.HasSinceSeq
	if has {
		f, err := strconv.ParseFloat(string(m.SinceSeq), 64)
		if err != nil {
			has = false
		} else {
			since = f
		}
	}
	// An ack written while the page was passive moved the client's seq past elements it never got.
	if floor, ok := a.catchUpFloor(ps, m.PageID); ok && has && float64(floor) < since {
		since = float64(floor)
	}
	if ps.reconnect {
		ps.reconnect = false
		metrics.Reconnects.WithLabelValues(strconv.FormatBool(has)).Inc()
	}
	a.sendPage(ps, m.PageID, since, has, "requested")
}

// sendPage is sendPage of connection.ts: one PageAnswer at the announced seq; with the tick it is a
// personal tick item and what the socket would get of the page waits behind it until it is written.
func (a *actor) sendPage(ps *peerState, pageID string, since float64, hasSince bool, reason string) {
	started := time.Now()
	seq := a.announced()
	answer := model.SubscribeAnswer(since, hasSince, seq, a.board.HorizonOf(pageID))
	mode := "since"
	if answer.Full {
		mode = "full"
	}
	label := reason
	if answer.Reason != model.AnswerRequested {
		label = answer.Reason
	}
	if answer.Reason == model.AnswerHorizon {
		metrics.HorizonFull.Inc()
	}
	metrics.Catchups.WithLabelValues(mode, label).Inc()
	if answer.Full && label != model.AnswerRequested {
		metrics.FullResync.WithLabelValues(label).Inc()
	}
	var elements []model.Stored
	var texts *chunkTexts
	switch {
	case answer.Empty:
	case answer.Full:
		elements, texts = a.snapshot(ps, pageID, seq)
	default:
		elements = a.board.PageSinceAt(pageID, since, ps.id.UserID, seq)
	}
	metrics.CatchupElements.WithLabelValues(mode).Observe(float64(len(elements)))
	size := max(1, a.reg.opts.PageChunkSize)
	pa := &PageAnswer{pageID: pageID, seq: seq, full: answer.Full, size: size, elements: elements, texts: texts}
	a.board.AnswerStarted(pageID)
	if a.tk != nil {
		pr := a.reg.opts.Protocol
		pa.onDone = func() { a.sideEvent(sideEvent{answered: pageID, by: ps}) }
		if pr.SharedCompression() && ps.caps.Deflate {
			pa.compress = &pageCompress{settings: pr.Compress, cache: a.reg.frameCache}
			// A chunk is the same text for every socket that sees the whole page at the same seq and
			// from; below the board's seq the same seq and from give fewer elements after a write
			// moved one above it, so the board's seq is in the key too.
			if !a.access.HidesOthersFor(ps.id.UserID) {
				from := "snapshot"
				if !answer.Full {
					from = strconv.FormatFloat(since, 'f', -1, 64)
				}
				pa.compress.key = a.id + "\x00" + pageID + "\x00" + strconv.FormatInt(seq, 10) + "\x00" +
					strconv.FormatInt(a.board.LastSeq(), 10) + "\x00full\x00" + from + "\x00" + strconv.Itoa(size)
			}
		}
		a.sock(ps).answering[pageID]++
		a.addPersonal(ps, &tItem{kind: tick.KindPage, pageID: pageID, seq: seq, page: pa, at: a.now(), full: answer.Full, complete: true})
	} else {
		pa.onDone = func() { a.sideEvent(sideEvent{answered: pageID}) }
		if !ps.peer.Send(Outbound{Page: pa}) {
			pa.onDone = nil
			pa.Done()
			a.board.AnswerEnded(pageID)
		}
	}
	telemetry.Default.Stage("catchup", mode, time.Since(started), telemetry.StageContext{MeetingID: a.id, PageID: pageID, Seq: seq})
}

// snapshot is the element list of a full answer at seq: the live elements the user may see; the
// list of the class that sees everything is built once per (page, seq) and shared, with its texts.
func (a *actor) snapshot(ps *peerState, pageID string, seq int64) ([]model.Stored, *chunkTexts) {
	build := func() []model.Stored {
		all := a.board.PageSinceAt(pageID, 0, ps.id.UserID, seq)
		out := make([]model.Stored, 0, len(all))
		for _, s := range all {
			if s.Element["isDeleted"] != true {
				out = append(out, s)
			}
		}
		return out
	}
	if !a.reg.opts.MemoryEnabled {
		return build(), nil
	}
	if a.access.HidesOthersFor(ps.id.UserID) {
		metrics.RecordSnapshot("built", a.now())
		return build(), nil
	}
	prefix := a.id + "\x00" + pageID + "\x00"
	key := prefix + strconv.FormatInt(seq, 10) + "\x00all"
	elements, ok := a.snapshots.Get(key)
	if ok {
		metrics.RecordSnapshot("shared", a.now())
	} else {
		elements = build()
		// Only the newest seq of a page is asked again (the announced seq never goes back).
		a.snapshots.DropPrefix(prefix)
		a.snapshots.Set(key, elements)
		metrics.RecordSnapshot("built", a.now())
	}
	shared := a.texts[pageID]
	if shared == nil || shared.key != key {
		shared = &sharedTexts{key: key, texts: &chunkTexts{frames: map[int][]byte{}}}
		a.texts[pageID] = shared
	}
	return elements, shared.texts
}

// ---------------------------------------------------------------------------------------------
// Delivery (deliver, enqueue and the Batcher of src/batch.ts)

func (a *actor) deliver(ps *peerState, pageID string, out model.CommitOutcome, stamp uint64, received time.Time) {
	a.lastSeq.Store(a.board.LastSeq())
	ack := EncodeAck(out.Ack)
	if out.Duplicate {
		metrics.Commits.WithLabelValues("duplicate").Inc()
		metrics.Dedup.WithLabelValues("hit").Inc()
		metrics.TxDedup.WithLabelValues("memory").Inc()
	} else {
		metrics.Commits.WithLabelValues("applied").Inc()
		for _, r := range out.Ack.Results {
			if r.Status == "rejected" {
				countChanges("rejected", r.Reason, 1)
			} else {
				countChanges(r.Status, "", 1)
			}
			switch r.Reason {
			case "exists":
				metrics.Dedup.WithLabelValues("exists").Inc()
			case "stale-base":
				metrics.Dedup.WithLabelValues("stale_base").Inc()
			}
		}
		if len(out.Written) > 0 {
			telemetry.Default.CommitApplied(a.id)
		}
	}
	if out.Duplicate || len(out.Written) == 0 {
		// Answered from memory, or nothing written: the ack must not overtake elements not yet sent.
		if out.Ack.Seq <= a.sentSeq {
			if a.tk != nil {
				a.addAck(ps, pageID, ack, out.Ack.Seq)
			} else {
				ps.peer.Send(Outbound{Frame: ack})
			}
			return
		}
		a.releases = append(a.releases, releaseEntry{seq: out.Ack.Seq, pageID: pageID, origin: ps, frames: [][]byte{ack}, lateAck: out.Duplicate, receivedAt: received})
		return
	}
	frames := [][]byte{ack}
	named := make(map[string]bool, len(out.Ack.Results))
	for _, r := range out.Ack.Results {
		named[r.ID] = true
	}
	var extra []model.Stored
	for _, s := range out.Written {
		if id, _ := s.Element["id"].(string); !named[id] {
			extra = append(extra, s)
		}
	}
	if len(extra) > 0 && a.tk == nil {
		frames = append(frames, elementsFrameAt(pageID, out.Ack.Seq, ps.id.UserID, extra))
	}
	queuedAt := time.Now()
	a.write(out.Ack.Seq, out.Written)
	a.releases = append(a.releases, releaseEntry{
		seq: out.Ack.Seq, pageID: pageID, written: out.Written, origin: ps, frames: frames,
		publish: true, publishUser: ps.id.UserID, stamp: stamp, extra: extra, receivedAt: received,
		queuedAt: queuedAt,
	})
}

func (a *actor) write(seq int64, written []model.Stored) {
	rows := make([]store.Row, len(written))
	for i, s := range written {
		rows[i] = store.RowOf(s)
	}
	if err := a.reg.deps.Store.Write(store.PendingWrite{MeetingID: a.id, Seq: seq, Rows: rows}); err != nil {
		a.log.Error("could not queue a write", "seq", seq, "error", err.Error())
	}
}

// release sends everything the store committed, as one batch (Batcher.flush).
func (a *actor) release() {
	persisted := a.persisted()
	n := 0
	for n < len(a.releases) && a.releases[n].seq <= persisted {
		n++
	}
	if n == 0 {
		return
	}
	batch := a.releases[:n:n]
	a.releases = append([]releaseEntry(nil), a.releases[n:]...)
	if telemetry.Default.Enabled() {
		now := time.Now()
		for _, e := range batch {
			if !e.queuedAt.IsZero() {
				telemetry.Default.Stage("persist_wait", "", now.Sub(e.queuedAt), telemetry.StageContext{MeetingID: a.id, PageID: e.pageID, Seq: e.seq, Changes: len(e.written)})
			}
		}
	}
	if a.tk != nil {
		for _, e := range batch {
			a.releaseTick(e)
		}
	} else {
		a.relay.dropReplaced(batch, func() {
			if a.reg.opts.BatchElements {
				a.sendBatch(batch)
			} else {
				for i := range batch {
					a.sendBatch(batch[i : i+1])
				}
			}
		})
	}
	if a.reg.opts.PublishCommits {
		for _, e := range batch {
			if !e.publish || len(e.written) == 0 {
				continue
			}
			started := time.Now()
			elements := make([][]byte, len(e.written))
			lineSeps := make([]bool, len(e.written))
			for i, s := range e.written {
				elements[i], lineSeps[i] = s.JSONText()
			}
			a.reg.deps.Publisher.Publish(akka.Committed, a.id, akka.CommittedBody{PageID: e.pageID, UserID: e.publishUser, Seq: e.seq, Elements: rawList(elements), LineSeparators: lineSeps})
			telemetry.Default.Stage("publish", "", time.Since(started), telemetry.StageContext{MeetingID: a.id, PageID: e.pageID, Seq: e.seq, Changes: len(e.written)})
		}
	}
}

func elementsFrameAt(pageID string, seq int64, by string, list []model.Stored) []byte {
	return encodeElements(pageID, seq, by, list)
}

// encodeElements is elementsFrame('elements', {pageId, seq, by}, list).
func encodeElements(pageID string, seq int64, by string, list []model.Stored) []byte {
	return frame.EncodeElements("elements", map[string]any{"pageId": pageID, "seq": seq, "by": by}, list)
}

func rawList(list [][]byte) []json.RawMessage {
	out := make([]json.RawMessage, len(list))
	for i, b := range list {
		out[i] = b
	}
	return out
}

// sendBatch is Batcher.flush for one meeting: per page, the readers' shared frame, the authors'
// interleaved frames, then the late acks; sentSeq rises to the highest seq sent.
func (a *actor) sendBatch(batch []releaseEntry) {
	var pages []string
	byPage := map[string][]releaseEntry{}
	for _, e := range batch {
		if _, ok := byPage[e.pageID]; !ok {
			pages = append(pages, e.pageID)
		}
		byPage[e.pageID] = append(byPage[e.pageID], e)
	}
	highest := a.sentSeq
	for _, pageID := range pages {
		highest = max(highest, a.sendPageBatch(pageID, byPage[pageID]))
	}
	a.sentSeq = max(a.sentSeq, highest)
}

func (a *actor) sendElements(ps *peerState, frame []byte) bool {
	if ps.peer.QueuedBytes() > a.reg.opts.MaxBufferedBytes {
		a.log.Warn("closing a socket that does not read", "userId", ps.id.UserID, "buffered", ps.peer.QueuedBytes())
		ps.peer.Close(CloseSlowConsumer, "slow consumer")
		return false
	}
	return ps.peer.Send(Outbound{Frame: frame})
}

func (a *actor) sendPageBatch(pageID string, entries []releaseEntry) int64 {
	started := time.Now()
	var all []model.Stored
	var commits []releaseEntry
	authors := map[*peerState]bool{}
	late := map[*peerState][][]byte{}
	var targets []*peerState
	seen := map[*peerState]bool{}
	add := func(ps *peerState) {
		if ps != nil && !seen[ps] {
			seen[ps] = true
			targets = append(targets, ps)
		}
	}
	for _, e := range entries {
		if e.lateAck {
			continue
		}
		commits = append(commits, e)
		all = append(all, e.written...)
		if e.origin != nil {
			authors[e.origin] = true
			add(e.origin)
		}
	}
	for _, e := range entries {
		if e.lateAck {
			late[e.origin] = append(late[e.origin], e.frames...)
			add(e.origin)
		}
	}
	for _, ps := range a.peers {
		if ps.subscribed[pageID] {
			add(ps)
		}
	}
	var shared []byte
	// recipients are the sockets that got elements of the batch (wb_broadcast_recipients).
	recipients := 0
	for _, ps := range targets {
		if ps.left {
			continue
		}
		subscribed := ps.subscribed[pageID]
		hides := a.access.HidesOthersFor(ps.id.UserID)
		_, hasLate := late[ps]
		if subscribed && !hides && !authors[ps] && !hasLate {
			if len(all) == 0 {
				continue
			}
			if shared == nil {
				shared = batchFrame(pageID, all)
			}
			if a.sendElements(ps, shared) {
				recipients++
			}
			continue
		}
		// An author gets the others' elements and its own acks interleaved in seq order.
		var pending []model.Stored
		open := true
		sentAny := false
		flush := func() {
			if open && subscribed && len(pending) > 0 {
				open = a.sendElements(ps, batchFrame(pageID, pending))
				sentAny = sentAny || open
			}
			pending = nil
		}
		for _, e := range commits {
			if e.origin == ps {
				flush()
				if open {
					for _, f := range e.frames {
						ps.peer.Send(Outbound{Frame: f})
					}
				}
				continue
			}
			if !subscribed {
				continue
			}
			for _, s := range e.written {
				if !hides || a.access.IsVisibleTo(s.CreatedBy, ps.id.UserID) {
					pending = append(pending, s)
				}
			}
		}
		flush()
		if open {
			for _, f := range late[ps] {
				ps.peer.Send(Outbound{Frame: f})
			}
		}
		if sentAny {
			recipients++
		}
	}
	if len(all) > 0 {
		if a.reg.opts.BatchElements {
			writes := 0
			for _, e := range commits {
				if len(e.written) > 0 {
					writes++
				}
			}
			metrics.BatchCommits.Observe(float64(writes))
		}
		metrics.Recipients.WithLabelValues("elements").Observe(float64(recipients))
	}
	telemetry.Default.Stage("broadcast", "", time.Since(started), telemetry.StageContext{MeetingID: a.id, PageID: pageID, Changes: len(all), Recipients: recipients})
	var highest int64
	for _, s := range all {
		highest = max(highest, s.Seq)
	}
	return highest
}

func batchFrame(pageID string, list []model.Stored) []byte {
	last := list[len(list)-1]
	return encodeElements(pageID, last.Seq, last.UpdatedBy, list)
}

// ---------------------------------------------------------------------------------------------
// Access and akka events

// refreshPermissions pushes permissions to every peer whose permissions changed; a changed
// visibility rule re-sends its pages in full.
func (a *actor) refreshPermissions() {
	for _, ps := range a.peers {
		next := a.access.PermissionsFor(ps.id.UserID)
		prev := ps.lastPerms
		if prev != nil && *prev == next {
			continue
		}
		ps.lastPerms = &next
		// With the tick it is part of the personal message (one shared and one personal per tick).
		if a.tk != nil {
			a.addControl(ps, EncodePermissions(next))
		} else {
			ps.peer.Send(Outbound{Frame: EncodePermissions(next)})
		}
		a.tierChanged(ps)
		if prev != nil && prev.HideOthers != next.HideOthers {
			for _, pageID := range ps.subs {
				a.ensureResident(pageID)
				a.sendPage(ps, pageID, 0, false, "visibility")
			}
		}
	}
	a.publishView()
}

func (a *actor) onAkka(m akka.Message) {
	if a.ending {
		return
	}
	switch ev := akka.Decode(m).(type) {
	case akka.PresenterEvent:
		a.access.SetPresenter(ev.PresenterID)
	case akka.WriteAccessEvent:
		v := ev.WriteAccess
		a.access.Update(ev.UserID, model.UserAccessChange{WriteAccess: &v})
	case akka.RoleEvent:
		v := ev.Role
		a.access.Update(ev.UserID, model.UserAccessChange{Role: &v})
	case akka.LockedEvent:
		v := ev.Locked
		a.access.Update(ev.UserID, model.UserAccessChange{Locked: &v})
	case akka.LockSettingsEvent:
		a.access.HideViewersAnnotation = ev.HideViewersAnnotation
	case akka.JoinedEvent:
		role, presenter, locked := ev.Role, ev.Presenter, ev.Locked
		a.access.Update(ev.UserID, model.UserAccessChange{Role: &role, Presenter: &presenter, Locked: &locked})
		// With the multi-user whiteboard on, akka gives a joining user write access without a separate
		// event: ask for akka's state again (a request sent after this event).
		snaps, id, timeout := a.reg.deps.Snapshots, a.id, a.reg.snapshotTimeout()
		a.helper(func(ctx context.Context) any {
			sctx, cancel := context.WithTimeout(ctx, timeout)
			defer cancel()
			snap, err := snaps.Request(sctx, id, true)
			return refreshDone{snap: snap, err: err}
		})
	case akka.LeftEvent:
		for _, ps := range append([]*peerState(nil), a.peers...) {
			if ps.id.UserID == ev.UserID {
				ps.peer.Close(CloseUserLeft, "user left")
			}
		}
		return
	case akka.EndedEvent:
		a.end()
		return
	case akka.PollEvent:
		a.drawPoll(ev)
		return
	default:
		return
	}
	a.refreshPermissions()
}

// drawPoll is drawPollResult of meetings.ts for a loaded meeting.
func (a *actor) drawPoll(ev akka.PollEvent) {
	if !ev.Valid {
		a.log.Warn("poll result ignored", "pageId", ev.PageID)
		return
	}
	drafts := model.PollResultElements(ev.Result)
	changes := make([]model.Change, len(drafts))
	for i, d := range drafts {
		changes[i] = model.Change{Raw: map[string]any{"id": d["id"]}}
	}
	draw := func() {
		written := a.board.CommitPoll(ev.RequesterID, ev.PageID, ev.Result)
		a.lastSeq.Store(a.board.LastSeq())
		if len(written) == 0 {
			return
		}
		seq := a.board.LastSeq()
		a.write(seq, written)
		a.releases = append(a.releases, releaseEntry{seq: seq, pageID: ev.PageID, written: written, publish: true, publishUser: ev.RequesterID})
		a.log.Info("poll result drawn", "pageId", ev.PageID, "elements", len(written))
	}
	if !a.needsLoad(ev.PageID, changes) {
		a.ensureResident(ev.PageID)
		draw()
		return
	}
	a.startLoad(&loadJob{pageID: ev.PageID, changes: changes, then: func(err error) {
		if err != nil {
			a.log.Error("could not draw poll result", "pageId", ev.PageID, "error", err.Error())
			return
		}
		if a.ending {
			return
		}
		draw()
	}})
}

// end is end() of meetings.ts: every socket closed with 4003; the board is dropped once its writes
// are committed (finishEnd), then the meeting is marked ended in Postgres.
func (a *actor) end() {
	if a.ending {
		return
	}
	a.ending = true
	a.reg.markEnded(a.id)
	for _, ps := range a.peers {
		ps.sess.closed.Store(true)
		ps.peer.Close(CloseMeetingEnded, "meeting ended")
		ps.left = true
		a.reg.peers.Add(-1)
	}
	a.peers = nil
	a.publishView()
}

// finishEnd completes the end once everything up to lastSeq is committed; true when the actor stops.
func (a *actor) finishEnd() bool {
	if a.persisted() < a.board.LastSeq() {
		return false
	}
	a.release()
	a.reg.drop(a)
	a.snapshots.DropPrefix(a.id + "\x00")
	a.reg.deps.Store.Forget(a.id)
	st, id, log := a.reg.deps.Store, a.id, a.log
	go func() {
		if err := st.MarkEnded(a.reg.base, id); err != nil {
			log.Error("could not mark meeting ended", "error", err.Error())
		}
		log.Info("meeting ended")
	}()
	return true
}

// ---------------------------------------------------------------------------------------------
// Residency

func (a *actor) onSweep(m sweepMsg) []model.PageUse {
	if !a.board.Paged() || a.ending {
		return nil
	}
	if m.compact {
		if n := a.board.CompactTombstones(m.nowMs, m.horizonMs, a.maxTombstones()); n > 0 {
			metrics.TombstoneGCRows.WithLabelValues("age").Add(float64(n))
		}
	}
	subscribers := map[string]int{}
	for _, ps := range a.peers {
		for _, pageID := range ps.subs {
			subscribers[pageID]++
		}
	}
	persisted := int64(0)
	if seq, ok := a.reg.deps.Store.PersistedSeq(a.id); ok {
		persisted = seq
	}
	var uses []model.PageUse
	for _, pageID := range a.board.ResidentPages() {
		n := subscribers[pageID]
		if n > 0 {
			a.board.Touch(pageID)
		}
		u := a.board.Usage(pageID)
		uses = append(uses, model.PageUse{
			PageID: a.id + "\x00" + pageID, Elements: u.Elements, Subscribers: n, LastUseAt: u.LastUseAt,
			Unpersisted: u.MaxSeq > persisted, Busy: u.Busy,
		})
	}
	return uses
}

func (a *actor) maxTombstones() int {
	return a.reg.opts.TombstoneHorizonFactor * a.reg.opts.Limits.MaxElementsPerPage
}

// onUnload unloads the pages the sweep chose, each checked again here (a subscriber or a write may
// have come since).
func (a *actor) onUnload(pages []model.Unload) {
	persisted := int64(0)
	if seq, ok := a.reg.deps.Store.PersistedSeq(a.id); ok {
		persisted = seq
	}
	for _, u := range pages {
		if !a.board.IsResident(u.PageID) {
			continue
		}
		used := false
		for _, ps := range a.peers {
			if ps.subscribed[u.PageID] {
				used = true
				break
			}
		}
		use := a.board.Usage(u.PageID)
		if used || use.Busy || use.MaxSeq > persisted || len(a.pageLoads[u.PageID]) > 0 {
			continue
		}
		a.board.UnloadPage(u.PageID)
		metrics.PageUnloads.WithLabelValues(u.Reason).Inc()
		a.snapshots.DropPrefix(a.id + "\x00" + u.PageID + "\x00")
		delete(a.texts, u.PageID)
		a.log.Debug("page unloaded", "pageId", u.PageID, "reason", u.Reason)
	}
}
