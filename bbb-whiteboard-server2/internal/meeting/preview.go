package meeting

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/telemetry"
)

// previewQueue is how many previews wait for the relay; past it they are dropped (a preview is
// replaced by the next one anyway).
const previewQueue = 1024

type previewIn struct {
	origin *peerState
	by     string
	pageID string
	id     string
	json   []byte
	// stamp orders the preview against the commits of the meeting (relay.stamps); 0 until offered.
	stamp uint64
}

// viewPeer is one peer as the preview path sees it: what the actor last published.
type viewPeer struct {
	ps       *peerState
	peer     Peer
	userID   string
	subs     map[string]bool
	canWrite bool
}

// previewView is the immutable view of the meeting the actor publishes for the preview path: the
// peers in attach order, their subscriptions and write access, and a copy of the access rules.
type previewView struct {
	peers  []*viewPeer
	byPeer map[*peerState]*viewPeer
	access *model.Access
}

// publishView is called by the actor after every change of peers, subscriptions or access.
func (a *actor) publishView() {
	v := &previewView{byPeer: make(map[*peerState]*viewPeer, len(a.peers)), access: a.access.Clone()}
	for _, ps := range a.peers {
		subs := make(map[string]bool, len(ps.subs))
		for _, p := range ps.subs {
			subs[p] = true
		}
		vp := &viewPeer{ps: ps, peer: ps.peer, userID: ps.id.UserID, subs: subs, canWrite: a.access.CanWrite(ps.id.UserID)}
		v.peers = append(v.peers, vp)
		v.byPeer[ps] = vp
	}
	a.relay.view.Store(v)
}

type pendingItem struct {
	json   []byte
	by     string
	origin *peerState
	stamp  uint64
}

// pendingPage is a page's previews waiting for their interval: the latest state per element, in the
// order the elements first came (a JavaScript Map).
type pendingPage struct {
	order []string
	items map[string]pendingItem
	due   time.Time
}

// previewKey is an element as one author previews it.
type previewKey struct{ by, id string }

// releasedMark lets released[key] go once the relay took every preview that was in its channel
// when the commit was released (taken reached until).
type releasedMark struct {
	until uint64
	key   previewKey
	stamp uint64
}

// relay is the meeting's preview relay goroutine (Batcher.addPreview and flushPreviews).
//
// Previews and commits reach a socket on two paths (the relay and the actor's release), so a
// preview taken before a commit of the same element by the same author could be written after the
// commit's elements frame and stand for the element on the other clients (spec-protocolo-saida I7:
// the commit replaces the preview; Node writes both from one thread). mu orders them: the actor
// drops the replaced previews and sends the released elements under it (dropReplaced), the relay
// checks, enqueues and sends previews under it. stamps orders arrival: a preview gets its stamp when
// offered, a commit when posted (Session.Post), from one counter; a preview still in the channel
// when its commit is released is refused when taken, by released.
type relay struct {
	in     chan previewIn
	view   atomic.Pointer[previewView]
	stamps atomic.Uint64
	clk    clock.Clock
	every  time.Duration
	// maxBytes is limits.maxElementBytes, the bound of an unbatched preview frame.
	maxBytes int
	// meetingID is for the preview_relay stage's context.
	meetingID string

	mu    sync.Mutex
	order []string
	pages map[string]*pendingPage
	// sent and taken count the previews put into and taken from the channel.
	sent, taken uint64
	// released is the stamp of the last released commit of an element by an author, kept while a
	// preview offered before it may still be in the channel.
	released map[previewKey]uint64
	marks    []releasedMark
}

func newRelay(a *actor) *relay {
	return &relay{
		in: make(chan previewIn, previewQueue), clk: a.reg.deps.Clock, every: a.reg.opts.PreviewBatch,
		maxBytes: a.reg.opts.Limits.MaxElementBytes, meetingID: a.id, pages: map[string]*pendingPage{},
		released: map[previewKey]uint64{},
	}
}

// offer stamps the preview (unless it was stamped when posted) and hands it to the relay goroutine.
func (r *relay) offer(p previewIn) {
	r.mu.Lock()
	defer r.mu.Unlock()
	if p.stamp == 0 {
		p.stamp = r.stamps.Add(1)
	}
	select {
	case r.in <- p:
		r.sent++
	default:
	}
}

// stamp is a commit's place among the previews.
func (r *relay) stamp() uint64 { return r.stamps.Add(1) }

// dropReplaced runs send (the release of batch) under mu after it dropped the pending previews the
// batch's commits replace: no socket gets an author's preview of an element after the elements
// frame of that author's later commit of it.
func (r *relay) dropReplaced(batch []releaseEntry, send func()) {
	r.mu.Lock()
	defer r.mu.Unlock()
	inFlight := r.sent > r.taken
	for _, e := range batch {
		if e.origin == nil || e.stamp == 0 || e.lateAck {
			continue
		}
		by := e.origin.id.UserID
		page := r.pages[e.pageID]
		for _, s := range e.written {
			id, _ := s.Element["id"].(string)
			if page != nil {
				if it, ok := page.items[id]; ok && it.by == by && it.stamp < e.stamp {
					delete(page.items, id)
					for i, o := range page.order {
						if o == id {
							page.order = append(page.order[:i], page.order[i+1:]...)
							break
						}
					}
				}
			}
			key := previewKey{by, id}
			if inFlight && r.released[key] < e.stamp {
				r.released[key] = e.stamp
				r.marks = append(r.marks, releasedMark{until: r.sent, key: key, stamp: e.stamp})
			}
		}
	}
	send()
}

// take counts one preview out of the channel and says whether a released commit replaced it.
func (r *relay) take(p previewIn) bool {
	r.taken++
	n := 0
	for n < len(r.marks) && r.marks[n].until <= r.taken {
		m := r.marks[n]
		if r.released[m.key] == m.stamp {
			delete(r.released, m.key)
		}
		n++
	}
	if n > 0 {
		r.marks = append(r.marks[:0], r.marks[n:]...)
	}
	return r.released[previewKey{p.by, p.id}] < p.stamp
}

func (r *relay) run(ctx context.Context, stopped <-chan struct{}) {
	var timer clock.Timer
	var timerC <-chan time.Time
	// arm runs under mu.
	arm := func() {
		if timer != nil {
			timer.Stop()
			timer, timerC = nil, nil
		}
		if len(r.order) == 0 {
			return
		}
		first := r.pages[r.order[0]].due
		for _, pageID := range r.order[1:] {
			if d := r.pages[pageID].due; d.Before(first) {
				first = d
			}
		}
		timer = r.clk.NewTimer(max(0, first.Sub(r.clk.Now())))
		timerC = timer.C()
	}
	defer func() {
		if timer != nil {
			timer.Stop()
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return
		case <-stopped:
			return
		case p := <-r.in:
			r.mu.Lock()
			if !r.take(p) {
				r.mu.Unlock()
				continue
			}
			if r.every <= 0 {
				r.relayOne(p)
				r.mu.Unlock()
				continue
			}
			page := r.pages[p.pageID]
			fresh := page == nil
			if fresh {
				page = &pendingPage{items: map[string]pendingItem{}, due: r.clk.Now().Add(r.every)}
				r.pages[p.pageID] = page
				r.order = append(r.order, p.pageID)
			}
			if _, ok := page.items[p.id]; !ok {
				page.order = append(page.order, p.id)
			}
			page.items[p.id] = pendingItem{json: p.json, by: p.by, origin: p.origin, stamp: p.stamp}
			if fresh {
				arm()
			}
			r.mu.Unlock()
		case <-timerC:
			r.mu.Lock()
			timer, timerC = nil, nil
			now := r.clk.Now()
			var keep []string
			for _, pageID := range r.order {
				page := r.pages[pageID]
				if page.due.After(now) {
					keep = append(keep, pageID)
					continue
				}
				delete(r.pages, pageID)
				items := make([]pendingItem, len(page.order))
				for i, id := range page.order {
					items[i] = page.items[id]
				}
				r.flush(pageID, items)
			}
			r.order = keep
			arm()
			r.mu.Unlock()
		}
	}
}

// flush is flushPreviews: one frame per subscribed socket, without the socket's own previews and
// filtered by visibility. Runs under mu.
func (r *relay) flush(pageID string, items []pendingItem) {
	v := r.view.Load()
	if v == nil || len(items) == 0 {
		return
	}
	started := time.Now()
	recipients := 0
	origins := map[*peerState]bool{}
	for _, it := range items {
		origins[it.origin] = true
	}
	var shared []byte
	for _, p := range v.peers {
		if !p.subs[pageID] {
			continue
		}
		hides := v.access.HidesOthersFor(p.userID)
		list := items
		if hides || origins[p.ps] {
			list = nil
			for _, it := range items {
				if it.origin != p.ps && v.access.IsVisibleTo(it.by, p.userID) {
					list = append(list, it)
				}
			}
		}
		if len(list) == 0 {
			continue
		}
		var f []byte
		if len(list) == len(items) && !hides && !origins[p.ps] {
			if shared == nil {
				shared = previewsFrame(pageID, items)
			}
			f = shared
		} else {
			f = previewsFrame(pageID, list)
		}
		if p.peer.SendPreview(f) {
			recipients++
		}
	}
	metrics.PreviewBatch.Observe(float64(len(items)))
	metrics.Recipients.WithLabelValues("preview").Observe(float64(recipients))
	telemetry.Default.Stage("preview_relay", "", time.Since(started), telemetry.StageContext{MeetingID: r.meetingID, PageID: pageID, Changes: len(items), Recipients: recipients})
}

// relayOne is onPreview of connection.ts without batching: one {"t":"preview"} frame, dropped when
// over maxElementBytes, to every other subscribed peer that may see the author's elements. Runs
// under mu.
func (r *relay) relayOne(p previewIn) {
	v := r.view.Load()
	if v == nil {
		return
	}
	b := append(make([]byte, 0, len(p.json)+len(p.pageID)+len(p.by)+48), `{"t":"preview","pageId":`...)
	b = model.AppendJSON(b, p.pageID)
	b = append(b, `,"element":`...)
	b = append(b, p.json...)
	b = append(b, `,"by":`...)
	b = model.AppendJSON(b, p.by)
	b = append(b, '}')
	if r.maxBytes > 0 && len(b) > r.maxBytes {
		return
	}
	started := time.Now()
	recipients := 0
	for _, vp := range v.peers {
		if vp.ps == p.origin || !vp.subs[p.pageID] || !v.access.IsVisibleTo(p.by, vp.userID) {
			continue
		}
		if vp.peer.SendPreview(b) {
			recipients++
		}
	}
	telemetry.Default.Stage("preview_relay", "", time.Since(started), telemetry.StageContext{MeetingID: r.meetingID, PageID: p.pageID, Recipients: recipients})
	metrics.Recipients.WithLabelValues("preview").Observe(float64(recipients))
}

// previewsFrame is previewsFrame of src/frames.ts.
func previewsFrame(pageID string, items []pendingItem) []byte {
	n := 48
	for _, it := range items {
		n += len(it.json) + len(it.by) + 24
	}
	b := append(make([]byte, 0, n), `{"t":"previews","pageId":`...)
	b = model.AppendJSON(b, pageID)
	b = append(b, `,"previews":[`...)
	for i, it := range items {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, `{"by":`...)
		b = model.AppendJSON(b, it.by)
		b = append(b, `,"element":`...)
		b = append(b, it.json...)
		b = append(b, '}')
	}
	return append(b, ']', '}')
}
