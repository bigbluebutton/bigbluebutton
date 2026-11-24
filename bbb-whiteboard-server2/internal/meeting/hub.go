package meeting

import (
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/preview"
	"bbb-whiteboard-server2/internal/tiers"
)

// hub is the preview hub of one meeting while the tick is on (spec B 3.4): the readers of the
// gateway write into it under its mutex, the actor drains it in its tick. Previews never enter the
// mailbox. With the streams on (preview-delta offered or the tiers on) each page is a
// preview.PagePreviews; otherwise the latest state of every in-progress element of a page is kept
// until the next tick (the previews of M2).
type hub struct {
	mu   sync.Mutex
	opts preview.Options
	now  func() time.Time

	pages     map[string]*preview.PagePreviews[*peerState]
	pageOrder []string

	// touched: the pages whose streams changed since the last tick, with the first change.
	touched      map[string]time.Time
	touchedOrder []string

	latest      map[string]*latestPage
	latestOrder []string

	// resyncs are the previewResync asks since the last tick, per peer and page.
	resyncs []resyncAsk
	// wake is called when something is pending for the next tick.
	wake func()
}

type resyncAsk struct {
	ps     *peerState
	pageID string
	handle int
}

// latestPage is a page's in-progress elements of M2: the latest state per element, in the order the
// elements first came (a JavaScript Map).
type latestPage struct {
	order []string
	items map[string]latestPreview
}

type latestPreview struct {
	json   []byte
	by     string
	origin *peerState
	// at is when the first state of the element came (what waited longest), seen the newest one.
	at, seen time.Time
}

func newHub(opts preview.Options, now func() time.Time) *hub {
	return &hub{
		opts: opts, now: now,
		pages: map[string]*preview.PagePreviews[*peerState]{}, touched: map[string]time.Time{},
		latest: map[string]*latestPage{},
	}
}

// page is the page's streams, made on first use. Under mu.
func (h *hub) page(pageID string) *preview.PagePreviews[*peerState] {
	p := h.pages[pageID]
	if p == nil {
		p = preview.NewPagePreviews[*peerState](h.opts)
		h.pages[pageID] = p
		h.pageOrder = append(h.pageOrder, pageID)
	}
	return p
}

// touch marks the page's streams changed. Under mu.
func (h *hub) touch(pageID string, now time.Time) {
	if _, ok := h.touched[pageID]; ok {
		return
	}
	h.touched[pageID] = now
	h.touchedOrder = append(h.touchedOrder, pageID)
}

func (h *hub) keyframe(pageID string, el preview.Element, ps *peerState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	h.page(pageID).Keyframe(el, ps.id.UserID, now, ps)
	h.touch(pageID, now)
}

func (h *hub) delta(pageID, id string, from int, pts []int64, bytes int, ps *peerState) preview.DeltaResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pages[pageID]
	if p == nil {
		return preview.DeltaUnknown
	}
	if s, ok := p.Get(id); !ok || s.By != ps.id.UserID {
		return preview.DeltaUnknown
	}
	now := h.now()
	r := p.Delta(id, from, pts, bytes, now)
	if r == preview.DeltaOK || r == preview.DeltaBytesRate || r == preview.DeltaTooLarge {
		h.touch(pageID, now)
	}
	return r
}

func (h *hub) set(pageID, id string, fields []preview.Member, ps *peerState) preview.SetResult {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pages[pageID]
	if p == nil {
		return preview.SetUnknown
	}
	if s, ok := p.Get(id); !ok || s.By != ps.id.UserID {
		return preview.SetUnknown
	}
	now := h.now()
	r := p.Set(id, fields, now)
	if r == preview.SetOK {
		h.touch(pageID, now)
	}
	return r
}

func (h *hub) end(pageID, id string, ps *peerState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	p := h.pages[pageID]
	if p == nil {
		return
	}
	if s, ok := p.Get(id); !ok || s.By != ps.id.UserID {
		return
	}
	now := h.now()
	if _, ended := p.End(id, now, false, time.Time{}); ended {
		h.touch(pageID, now)
	}
}

// resync records a previewResync of a live stream for the next tick; false for no such stream.
func (h *hub) resync(pageID string, handle int, ps *peerState) bool {
	h.mu.Lock()
	p := h.pages[pageID]
	if p == nil || len(p.KeyframeItems([]int{handle}, false)) == 0 {
		h.mu.Unlock()
		return false
	}
	h.resyncs = append(h.resyncs, resyncAsk{ps: ps, pageID: pageID, handle: handle})
	wake := h.wake
	h.mu.Unlock()
	if wake != nil {
		wake()
	}
	return true
}

// addLatest is addPreview of ticker.ts (streams off): the element's latest state for the next tick.
func (h *hub) addLatest(pageID, id string, json []byte, ps *peerState) {
	h.mu.Lock()
	defer h.mu.Unlock()
	now := h.now()
	page := h.latest[pageID]
	if page == nil {
		page = &latestPage{items: map[string]latestPreview{}}
		h.latest[pageID] = page
		h.latestOrder = append(h.latestOrder, pageID)
	}
	known, ok := page.items[id]
	at := now
	if ok {
		at = known.at
	} else {
		page.order = append(page.order, id)
	}
	page.items[id] = latestPreview{json: json, by: ps.id.UserID, origin: ps, at: at, seen: now}
}

// released is a commit of these elements by author, received at receivedAt, released by the group
// commit: its streams end (not one opened or restarted after the commit came), and a pending M2
// preview of the same author that came before the commit goes (the commit replaces it, I7).
// Under mu.
func (h *hub) released(pageID string, ids []string, author string, receivedAt time.Time) {
	now := h.now()
	if p := h.pages[pageID]; p != nil && p.Size() > 0 {
		ended := false
		for _, id := range ids {
			if _, ok := p.End(id, now, true, receivedAt); ok {
				ended = true
			}
		}
		if ended {
			h.touch(pageID, now)
		}
	}
	if page := h.latest[pageID]; page != nil && author != "" {
		for _, id := range ids {
			if it, ok := page.items[id]; ok && it.by == author && !it.seen.After(receivedAt) {
				delete(page.items, id)
				for i, o := range page.order {
					if o == id {
						page.order = append(page.order[:i:i], page.order[i+1:]...)
						break
					}
				}
			}
		}
	}
}

// pending says the hub has something for the next tick. Under mu.
func (h *hub) pending() bool {
	return len(h.touched) > 0 || len(h.latest) > 0 || len(h.resyncs) > 0 || h.live()
}

// live says some page has a live stream (the tick sweeps them). Under mu.
func (h *hub) live() bool {
	for _, p := range h.pages {
		if p.Size() > 0 {
			return true
		}
	}
	return false
}

// countStreams adds the live streams by the author's tier (wb_preview_streams_active).
func (h *hub) countStreams(into map[string]int) {
	h.mu.Lock()
	defer h.mu.Unlock()
	for _, p := range h.pages {
		p.CountBy(func(ps *peerState) string {
			if ps != nil && ps.sess != nil && ps.sess.Tier() == tiers.Editor {
				return "editor"
			}
			return "viewer"
		}, into)
	}
}

// drop forgets a page's streams (the page left memory, nothing subscribes to it).
func (h *hub) dropPage(pageID string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	if p := h.pages[pageID]; p != nil && p.Size() == 0 {
		delete(h.pages, pageID)
		for i, o := range h.pageOrder {
			if o == pageID {
				h.pageOrder = append(h.pageOrder[:i:i], h.pageOrder[i+1:]...)
				break
			}
		}
	}
}
