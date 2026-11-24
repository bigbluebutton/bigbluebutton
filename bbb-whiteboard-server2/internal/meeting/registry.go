package meeting

import (
	"context"
	"errors"
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
	"bbb-whiteboard-server2/internal/tick"
)

// Registry is Meetings of src/meetings.ts: the actors of this process by meeting id. It implements
// akka.Router (Route), store.Listener (Persisted, StorageFailed) and the loopback's wait. Safe for
// concurrent use.
type Registry struct {
	opts Options
	deps Deps

	// base is the context of every actor and helper goroutine; Run's end cancels it.
	base   context.Context
	cancel context.CancelFunc

	mu         sync.Mutex
	actors     map[string]*actor
	loading    map[string]*loadCall
	ended      map[string]struct{}
	endedOrder []string
	running    sync.WaitGroup
	closing    bool

	peers atomic.Int64

	sweepMu       sync.Mutex
	lastCompactAt int64

	// The tick (tick.enabled): the loop, the current length, the tick number, and the cache of
	// compressed page chunks shared by every meeting (compress.cacheEntries).
	loop       *tickLoop
	tickMs     atomic.Int64
	tickNo     atomic.Uint64
	frameCache *compress.FrameCache
}

var (
	_ akka.Router    = (*Registry)(nil)
	_ store.Listener = (*Registry)(nil)
)

// loadCall is one getOrLoad in progress, shared by the joins that wait for it.
type loadCall struct {
	done  chan struct{}
	actor *actor
	err   error
	// ended: the meeting ended (akka) while it loaded; the load fails with meetingEnded.
	ended bool
}

// NewRegistry has no meetings.
func NewRegistry(opts Options, deps Deps) *Registry {
	if deps.Clock == nil {
		deps.Clock = clock.Real{}
	}
	if deps.Log == nil {
		deps.Log = discard()
	}
	if opts.MailboxSize <= 0 {
		opts.MailboxSize = 4096
	}
	if opts.AkkaBacklog <= 0 {
		opts.AkkaBacklog = opts.MailboxSize
	}
	if opts.EndedMemory <= 0 {
		opts.EndedMemory = 10000
	}
	if opts.LoadTimeout <= 0 {
		opts.LoadTimeout = store.FlushTimeout
	}
	if opts.PageChunkSize <= 0 {
		opts.PageChunkSize = 500
	}
	ctx, cancel := context.WithCancel(context.Background())
	r := &Registry{
		opts: opts, deps: deps, base: ctx, cancel: cancel,
		actors: map[string]*actor{}, loading: map[string]*loadCall{}, ended: map[string]struct{}{},
		frameCache: compress.NewFrameCache(opts.Protocol.Compress.CacheEntries),
	}
	if opts.Protocol.Tick.Enabled {
		r.loop = &tickLoop{clock: tick.NewClock(opts.Protocol.Tick, deps.Clock.Now())}
		r.tickMs.Store(int64(r.loop.clock.TickMs()))
	}
	return r
}

// Run runs the residency sweep (memory.enabled: every min(30 s, max(1 s, pageIdle/4))) until ctx is
// done, then stops every actor.
func (r *Registry) Run(ctx context.Context) error {
	defer func() {
		// No actor starts once closing is set (WaitGroup.Add must not race with Wait).
		r.mu.Lock()
		r.closing = true
		r.mu.Unlock()
		r.cancel()
		r.running.Wait()
	}()
	if r.loop != nil {
		done := make(chan struct{})
		go func() {
			defer close(done)
			r.runTicks(ctx)
		}()
		defer func() { <-done }()
	}
	if !r.opts.MemoryEnabled {
		<-ctx.Done()
		return ctx.Err()
	}
	idle := r.opts.PageIdle
	period := min(30*time.Second, max(time.Second, idle/4))
	t := r.deps.Clock.NewTicker(period)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case now := <-t.C():
			r.Sweep(ctx, now)
		}
	}
}

func (r *Registry) actor(meetingID string) *actor {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.actors[meetingID]
}

func (r *Registry) allActors() []*actor {
	r.mu.Lock()
	defer r.mu.Unlock()
	out := make([]*actor, 0, len(r.actors))
	for _, a := range r.actors {
		out = append(out, a)
	}
	return out
}

var errMeetingEnded = func() *LoadError {
	return &LoadError{Code: CodeMeetingEnded, Message: "meeting ended", CloseCode: CloseMeetingEnded}
}

func shuttingDown() *LoadError {
	return &LoadError{Code: CodeUnavailable, Message: "shutting down", CloseCode: CloseUnavailable}
}

// Join is getOrLoad and attach (connection.ts attach): it loads the meeting on its first socket
// (snapshot request with Snapshots.Request(fresh false) bounded by SnapshotTimeout, engine check,
// Store.EnsureMeeting, then LoadShell with memory.enabled or LoadMeeting without, SetPersisted at
// the board's lastSeq), concurrent joins of a meeting sharing one load; then the user is ensured in
// the access mirror from the identity (EnsureUser) and the peer attached. Called on the
// connection's goroutine; blocks until the meeting is loaded or the load failed (*LoadError), or
// ctx ends. A meeting that ended in this process is CodeMeetingEnded.
func (r *Registry) Join(ctx context.Context, id Identity, peer Peer) (*Session, error) {
	for {
		a, err := r.getOrLoad(ctx, id.MeetingID)
		if err != nil {
			return nil, err
		}
		sess, err := a.attach(ctx, id, peer)
		if errors.Is(err, errActorStopped) {
			// The meeting ended (or was dropped) between its load and this attach: ask again.
			continue
		}
		return sess, err
	}
}

// getOrLoad is getOrLoad of meetings.ts: the meeting's actor, loaded on the first call (concurrent
// calls share one load). Blocks until the load ends or ctx ends; *LoadError when the load failed, the
// meeting ended in this process, or the registry is shutting down.
func (r *Registry) getOrLoad(ctx context.Context, meetingID string) (*actor, error) {
	r.mu.Lock()
	if r.closing {
		// Run returned: its stopped actors stay in the map, so attach would fail again and again.
		r.mu.Unlock()
		return nil, shuttingDown()
	}
	if _, ended := r.ended[meetingID]; ended {
		r.mu.Unlock()
		return nil, errMeetingEnded()
	}
	if a := r.actors[meetingID]; a != nil {
		r.mu.Unlock()
		return a, nil
	}
	call := r.loading[meetingID]
	if call == nil {
		call = &loadCall{done: make(chan struct{})}
		r.loading[meetingID] = call
		go r.load(meetingID, call)
	}
	r.mu.Unlock()
	select {
	case <-call.done:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	if call.err != nil {
		return nil, call.err
	}
	return call.actor, nil
}

// load is getOrLoad's load, on its own goroutine.
func (r *Registry) load(meetingID string, call *loadCall) {
	a, err := r.loadMeeting(meetingID)
	r.mu.Lock()
	delete(r.loading, meetingID)
	ended := call.ended
	if ended {
		err = errMeetingEnded()
	}
	if err == nil && r.closing {
		err = shuttingDown()
	}
	if err == nil {
		r.actors[meetingID] = a
		r.running.Add(1)
		go func() {
			defer r.running.Done()
			a.run()
		}()
	}
	call.actor, call.err = a, err
	r.mu.Unlock()
	close(call.done)
	if ended {
		// end() of meetings.ts for a board nothing was written to yet.
		r.deps.Store.Forget(meetingID)
		if err := r.deps.Store.MarkEnded(r.base, meetingID); err != nil {
			r.deps.Log.Error("could not mark meeting ended", "meetingId", meetingID, "error", err.Error())
		}
		r.deps.Log.Info("meeting ended", "meetingId", meetingID)
	}
}

func unavailable(err error) *LoadError {
	return &LoadError{Code: CodeUnavailable, Message: err.Error(), CloseCode: CloseUnavailable}
}

func (r *Registry) loadMeeting(meetingID string) (*actor, error) {
	ctx := r.base
	sctx, cancel := context.WithTimeout(ctx, r.snapshotTimeout())
	snap, err := r.deps.Snapshots.Request(sctx, meetingID, false)
	cancel()
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			err = akka.ErrSnapshotTimeout
		}
		r.deps.Log.Warn("no access snapshot", "meetingId", meetingID, "error", err.Error())
		if errors.Is(err, akka.ErrSnapshotTimeout) {
			return nil, &LoadError{Code: CodeUnavailable, Message: "no access snapshot from akka-apps", CloseCode: CloseUnavailable}
		}
		return nil, unavailable(err)
	}
	if snap.WhiteboardEngine != "excalidraw" {
		return nil, &LoadError{Code: CodeWrongEngine, Message: "meeting runs the " + snap.WhiteboardEngine + " whiteboard", CloseCode: CloseWrongEngine}
	}
	access := model.NewAccess()
	ApplySnapshot(access, snap)
	st := r.deps.Store
	ctx, cancel = context.WithTimeout(ctx, r.opts.LoadTimeout)
	defer cancel()
	if err := st.EnsureMeeting(ctx, meetingID); err != nil {
		return nil, unavailable(err)
	}
	a := newActor(r, meetingID, access)
	opts := model.BoardOptions{
		Nonce: r.deps.Nonce,
		Clock: func() int64 { return clock.Millis(r.deps.Clock) },
		PersistedSeq: func() int64 {
			// Node's store answers Infinity for a meeting it does not track.
			if seq, ok := st.PersistedSeq(meetingID); ok {
				return seq
			}
			return math.MaxInt64
		},
	}
	if r.opts.MemoryEnabled {
		shell, err := st.LoadShell(ctx, meetingID)
		if err != nil {
			return nil, unavailable(err)
		}
		a.board = model.NewBoardFromShell(meetingID, access, r.opts.Limits, shell, opts)
		r.deps.Log.Info("board shell loaded", "meetingId", meetingID, "elements", len(shell.Directory), "lastSeq", a.board.LastSeq(), "users", len(snap.Users))
	} else {
		rows, lastSeq, err := st.LoadMeeting(ctx, meetingID)
		if err != nil {
			return nil, unavailable(err)
		}
		a.board = model.NewBoardFromRows(meetingID, access, r.opts.Limits, rows, lastSeq, opts)
		r.deps.Log.Info("board loaded", "meetingId", meetingID, "elements", len(rows), "lastSeq", a.board.LastSeq(), "users", len(snap.Users))
	}
	st.SetPersisted(meetingID, a.board.LastSeq())
	if a.board.LastSeq() == 0 {
		metrics.BoardLoads.WithLabelValues("new").Inc()
	} else {
		metrics.BoardLoads.WithLabelValues("resume").Inc()
	}
	a.loaded()
	return a, nil
}

func (r *Registry) snapshotTimeout() time.Duration {
	if r.opts.SnapshotTimeout > 0 {
		return r.opts.SnapshotTimeout
	}
	return 5 * time.Second
}

// markEnded remembers an ended meeting (bounded) so later joins are refused.
func (r *Registry) markEnded(meetingID string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.markEndedLocked(meetingID)
}

func (r *Registry) markEndedLocked(meetingID string) {
	if _, ok := r.ended[meetingID]; ok {
		return
	}
	r.ended[meetingID] = struct{}{}
	r.endedOrder = append(r.endedOrder, meetingID)
	if len(r.endedOrder) > r.opts.EndedMemory {
		delete(r.ended, r.endedOrder[0])
		r.endedOrder = r.endedOrder[1:]
	}
}

// drop removes a stopped actor.
func (r *Registry) drop(a *actor) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.actors[a.id] == a {
		delete(r.actors, a.id)
	}
}

// Route implements akka.Router and never blocks: the message goes to its meeting's mailbox, or, while
// that mailbox is full, to the meeting's own backlog (Options.AkkaBacklog events, in order, moved to
// the mailbox as it drains); past the backlog it is dropped (wb_busy_rejections_total, a warning).
// Route runs on the subscriber's one goroutine, so a busy meeting never delays the events of the
// others.
//
// A meeting not loaded here ignores the event, but for a poll result: as drawPollResult of
// meetings.ts, the meeting is loaded (getOrLoad) and the poll drawn, on a goroutine of its own (the
// load waits for the access snapshot, which this goroutine delivers). In a cluster the primary
// sends a meeting's events only to the processor that owns it, so the load happens there. A meeting
// this process is loading is its own: its end is recorded and fails the load.
func (r *Registry) Route(m akka.Message) {
	r.mu.Lock()
	a := r.actors[m.MeetingID]
	if a == nil {
		if call := r.loading[m.MeetingID]; call != nil && (m.Name == akka.MeetingEnding || m.Name == akka.MeetingDestroyed) {
			call.ended = true
			r.markEndedLocked(m.MeetingID)
		}
		r.mu.Unlock()
		if m.Name == akka.PollResult {
			go r.loadAndRoute(m)
		}
		return
	}
	r.mu.Unlock()
	r.deliver(a, m)
}

// deliver hands an akka event to a's mailbox or backlog; dropped and counted past the backlog.
func (r *Registry) deliver(a *actor, m akka.Message) {
	if !a.routeAkka(m, r.opts.AkkaBacklog) {
		metrics.BusyRejections.Inc()
		r.deps.Log.Warn("akka event dropped: the meeting's mailbox and backlog are full", "meetingId", m.MeetingID, "name", m.Name)
	}
}

// loadAndRoute loads the meeting of m and delivers m to it (a poll result of a meeting without a
// socket here yet). A load that fails (no snapshot, Postgres, an ended meeting) is logged.
func (r *Registry) loadAndRoute(m akka.Message) {
	a, err := r.getOrLoad(r.base, m.MeetingID)
	if err != nil {
		r.deps.Log.Warn("could not draw poll result: the meeting did not load", "meetingId", m.MeetingID, "error", err.Error())
		return
	}
	r.deliver(a, m)
}

// Persisted implements store.Listener: wakes the meeting's actor (coalesced; never blocks).
func (r *Registry) Persisted(meetingID string, seq int64) {
	if a := r.actor(meetingID); a != nil {
		a.signal(a.persistSig)
	}
}

// StorageFailed implements store.Listener: each meeting's sockets get
// {"t":"error","code":"storage-unavailable","message":"changes are kept and retried"} (index.ts).
func (r *Registry) StorageFailed(meetingIDs []string) {
	for _, id := range meetingIDs {
		if a := r.actor(id); a != nil {
			a.storageFailed.Store(true)
			a.signal(a.failSig)
		}
	}
}

// WhenPersisted is the loopback's wait (spec B 6 item 8): for a meeting loaded here, returns when
// everything up to its lastSeq at the call is committed; at once for a meeting not loaded here.
func (r *Registry) WhenPersisted(ctx context.Context, meetingID string) error {
	a := r.actor(meetingID)
	if a == nil {
		return nil
	}
	return r.deps.Store.WhenPersisted(ctx, meetingID, a.lastSeq.Load())
}

// Sweep is one residency pass at now (Meetings.sweep): the tombstone horizon on every paged board at
// most every min(60 s, max(1 s, horizon/4)), then model.PagesToUnload over the resident pages of
// every meeting (subscribers counted per page, unpersisted = maxSeq > persisted) and the unloads,
// each re-checked by its actor. Run calls it; tests call it with a chosen time. Waits for the actors.
func (r *Registry) Sweep(ctx context.Context, now time.Time) {
	if !r.opts.MemoryEnabled {
		return
	}
	r.sweepMu.Lock()
	defer r.sweepMu.Unlock()
	nowMs := now.UnixMilli()
	horizonMs := r.opts.TombstoneHorizon.Milliseconds()
	compact := float64(nowMs-r.lastCompactAt) >= math.Min(60000, math.Max(1000, float64(horizonMs)/4))
	if compact {
		r.lastCompactAt = nowMs
	}
	actors := r.allActors()
	var uses []model.PageUse
	owners := map[string]*actor{}
	for _, a := range actors {
		reply := make(chan []model.PageUse, 1)
		if !a.send(ctx, sweepMsg{nowMs: nowMs, compact: compact, horizonMs: horizonMs, reply: reply}) {
			continue
		}
		select {
		case list := <-reply:
			for _, u := range list {
				owners[u.PageID] = a
				uses = append(uses, u)
			}
		case <-a.stopped:
		case <-ctx.Done():
			return
		}
	}
	unloads := model.PagesToUnload(uses, nowMs, r.opts.PageIdle.Milliseconds(), r.opts.MaxResidentElements)
	byActor := map[*actor][]model.Unload{}
	var order []*actor
	for _, u := range unloads {
		a := owners[u.PageID]
		if _, ok := byActor[a]; !ok {
			order = append(order, a)
		}
		byActor[a] = append(byActor[a], model.Unload{PageID: strings.TrimPrefix(u.PageID, a.id+"\x00"), Reason: u.Reason})
	}
	for _, a := range order {
		reply := make(chan struct{}, 1)
		if !a.send(ctx, unloadMsg{pages: byActor[a], reply: reply}) {
			continue
		}
		select {
		case <-reply:
		case <-a.stopped:
		case <-ctx.Done():
			return
		}
	}
}

// Meetings is the number of loaded meetings (boardCount).
func (r *Registry) Meetings() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.actors)
}

// Peers is the number of attached peers (peerCount).
func (r *Registry) Peers() int { return int(r.peers.Load()) }

// CloseAll closes every peer of every meeting with code and reason (shutdown, 1012).
func (r *Registry) CloseAll(code int, reason string) {
	for _, a := range r.allActors() {
		a.send(r.base, closeAllMsg{code: code, reason: reason})
	}
}
