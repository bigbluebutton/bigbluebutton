package model

// Residency (B2B3-SPEC 2 item 5; the M6 design of the Node server, M6-SPEC 1.1, 1.2 and 6;
// src/model/board.ts fromShell/ensurePage/ensureElements/unloadPage/compactTombstones,
// src/model/residency.ts, src/model/snapshots.ts). The board still does no I/O: the meeting actor
// reads Postgres on a helper goroutine and hands the rows to the board on its own goroutine.
//
// Contract for every Board, paged or not: an Element map, and every value inside it, is never
// changed after the board stored it (every write stores a new map), so Stored values the board hands
// out may be read, never written, from other goroutines (the connection writers send page answers
// from them). The JSON text kept with each version (text.go) relies on it too.

import (
	"container/list"
	"math"
	"math/rand/v2"
	"slices"
	"sort"
	"strings"
	"time"
)

// BoardOptions are the hooks of a board built by NewBoardFromRows or NewBoardFromShell.
type BoardOptions struct {
	// Nonce gives every versionNonce; nil is a random int in [0, 2^31-1), as randomInt of Node.
	Nonce func() int64
	// Clock is the time in ms; nil is the wall clock.
	Clock func() int64
	// PersistedSeq is the highest seq of the meeting committed in Postgres (the actor's copy of
	// store.persistedSeq). Nil means everything in memory is committed (a board built by hand).
	// The board calls it on its own goroutine, during a write, a compaction and PageSinceAt.
	PersistedSeq func() int64
}

// Shell is what a meeting reads first with memory.enabled (store.ts loadShell): last_seq and
// element_id -> page_id of every row, tombstones included, without bodies.
type Shell struct {
	LastSeq   int64
	Directory map[string]string
}

// PageLoad is one page read from Postgres (store.ts loadPage): its live elements and the tombstones
// newer than the horizon, in seq order, and the highest seq of the tombstones it skipped (0: none).
type PageLoad struct {
	Rows              []Stored
	CompactedBelowSeq int64
}

// pageState is what residency and the horizon need of a page (board.ts PageState).
type pageState struct {
	lastUseAt         int64
	busy              int
	maxSeq            int64
	compactedBelowSeq int64
}

// paging is the pages on demand of a board built from a shell (board.ts Paging, without the
// loaders: the actor does the I/O).
type paging struct {
	// directory is element_id -> page_id of every element of the meeting, resident or not.
	directory map[string]string
	// dirPages is page_id -> elements of the directory on it; a page absent has nothing in Postgres.
	dirPages map[string]int
	// resident in the order the pages became resident (the Node Set).
	resident []string
	isRes    map[string]bool
}

// place records that id is on pageID (a new id, or one an element moved; see Board).
func (p *paging) place(id, pageID string) {
	home, ok := p.directory[id]
	if ok && home == pageID {
		return
	}
	if ok {
		if p.dirPages[home]--; p.dirPages[home] <= 0 {
			delete(p.dirPages, home)
		}
	}
	p.directory[id] = pageID
	p.dirPages[pageID]++
}

// shadowEntry is one superseded version, listed by the seq that superseded it.
type shadowEntry struct {
	id    string
	since int64
}

func randomNonce() int64 { return rand.Int64N(1<<31 - 1) }

func wallClock() int64 { return time.Now().UnixMilli() }

func newBoardWith(meetingID string, access *Access, limits Limits, opts BoardOptions) *Board {
	nonce, clk := opts.Nonce, opts.Clock
	if nonce == nil {
		nonce = randomNonce
	}
	if clk == nil {
		clk = wallClock
	}
	b := NewBoard(meetingID, access, limits, nonce, clk)
	b.persistedSeq = opts.PersistedSeq
	return b
}

// NewBoardFromRows is MeetingBoard.fromRows: every page in memory (memory.enabled false). rows are in
// seq order; lastSeq is wb_meeting.last_seq (the board's seq is the larger of it and the rows').
func NewBoardFromRows(meetingID string, access *Access, limits Limits, rows []Stored, lastSeq int64, opts BoardOptions) *Board {
	b := newBoardWith(meetingID, access, limits, opts)
	for _, r := range rows {
		b.put(r)
		b.lastSeq = max(b.lastSeq, r.Seq)
	}
	b.lastSeq = max(b.lastSeq, lastSeq)
	return b
}

// NewBoardFromShell is MeetingBoard.fromShell: pages on demand. No page is resident at first. The
// board keeps its own copy of the directory.
func NewBoardFromShell(meetingID string, access *Access, limits Limits, shell Shell, opts BoardOptions) *Board {
	b := newBoardWith(meetingID, access, limits, opts)
	p := &paging{
		directory: make(map[string]string, len(shell.Directory)),
		dirPages:  map[string]int{},
		isRes:     map[string]bool{},
	}
	for id, page := range shell.Directory {
		p.directory[id] = page
		p.dirPages[page]++
	}
	b.paging = p
	b.lastSeq = shell.LastSeq
	return b
}

// persisted is the highest committed seq; no bound without the option.
func (b *Board) persisted() int64 {
	if b.persistedSeq == nil {
		return math.MaxInt64
	}
	return b.persistedSeq()
}

// state is the page's state, created on first use.
func (b *Board) state(pageID string) *pageState {
	s, ok := b.pageState[pageID]
	if !ok {
		s = &pageState{lastUseAt: b.clock()}
		b.pageState[pageID] = s
	}
	return s
}

// pruneShadows drops the shadows whose superseding version is committed.
func (b *Board) pruneShadows(persisted int64) {
	for b.shadowHead < len(b.shadowOrder) && b.shadowOrder[b.shadowHead].since <= persisted {
		id := b.shadowOrder[b.shadowHead].id
		b.shadowHead++
		list, ok := b.shadows[id]
		if !ok {
			continue
		}
		if len(list) <= 1 {
			delete(b.shadows, id)
		} else {
			b.shadows[id] = list[1:]
		}
	}
	if b.shadowHead > 1024 {
		b.shadowOrder = slices.Clone(b.shadowOrder[b.shadowHead:])
		b.shadowHead = 0
	}
}

// Paged says pages come and go (built by NewBoardFromShell).
func (b *Board) Paged() bool { return b.paging != nil }

// IsResident says the page's elements are in memory; always true for a board that is not paged.
func (b *Board) IsResident(pageID string) bool {
	return b.paging == nil || b.paging.isRes[pageID]
}

// NeedsLoad says the page must be read from Postgres before a subscribe, commit, clearPage or poll
// on it: paged, not resident, and the directory has rows on it. A page that is not resident and has
// no rows is made resident by AdoptPage(pageID, PageLoad{}) without a query (M6-SPEC 6).
func (b *Board) NeedsLoad(pageID string) bool {
	if b.paging == nil || b.paging.isRes[pageID] {
		return false
	}
	return b.paging.dirPages[pageID] > 0
}

// AdoptPage makes the page resident with the rows read for it (ensurePage's then). A page already
// resident is left as it is (a second load that lost the race). The page's horizon becomes the
// larger of its current one and load.CompactedBelowSeq; its last use is now. A row whose id memory
// holds is skipped, as in AdoptRows: the board is the meeting's only writer, so the body in memory
// is never older than the row, and a commit that reached the page before its load (the actor loads
// first, so only a bug) must not be reverted by it.
func (b *Board) AdoptPage(pageID string, load PageLoad) {
	p := b.paging
	if p == nil || p.isRes[pageID] {
		return
	}
	for _, r := range load.Rows {
		if _, held := b.elements[elementID(r.Element)]; held {
			continue
		}
		r.PageID = pageID
		b.put(r)
	}
	p.isRes[pageID] = true
	p.resident = append(p.resident, pageID)
	state := b.state(pageID)
	state.compactedBelowSeq = max(state.compactedBelowSeq, load.CompactedBelowSeq)
	state.lastUseAt = b.clock()
}

// Missing is board.missing of the ids of a commit's changes: the string ids the directory knows
// whose bodies memory does not hold (a tombstone past the horizon, an element of a page not in
// memory), in change order, without repeats. Empty for a board that is not paged.
func (b *Board) Missing(changes []Change) []string {
	if b.paging == nil {
		return nil
	}
	var out []string
	var seen map[string]bool
	for _, c := range changes {
		id, ok := c.Raw["id"].(string)
		if !ok {
			continue
		}
		if _, known := b.paging.directory[id]; !known {
			continue
		}
		if _, held := b.elements[id]; held || seen[id] {
			continue
		}
		if seen == nil {
			seen = map[string]bool{}
		}
		seen[id] = true
		out = append(out, id)
	}
	return out
}

// AdoptRows takes the rows read back for Missing (ensureElements' recall): a row of a resident page
// goes back on it; a row of another page is kept for the next Commit only, so its wrong-page result
// carries the stored element. A row whose id memory holds meanwhile is skipped. Replaces the rows
// kept by an earlier AdoptRows.
func (b *Board) AdoptRows(rows []Stored) {
	clear(b.strays)
	for _, r := range rows {
		id := elementID(r.Element)
		if _, held := b.elements[id]; held {
			continue
		}
		if b.paging != nil && b.paging.isRes[r.PageID] {
			b.put(r)
		} else {
			b.strays[id] = r
		}
	}
}

// ResidentPages lists the resident pages in the order they became resident (every page with
// elements, in first write order, for a board that is not paged).
func (b *Board) ResidentPages() []string {
	if b.paging != nil {
		return slices.Clone(b.paging.resident)
	}
	return slices.Clone(b.pageKeys)
}

// UnloadPage removes a resident page from memory and returns how many elements left; the directory
// and the seq stay. The caller checked eligibility (PagesToUnload). 0 for a page not resident or a
// board that is not paged.
func (b *Board) UnloadPage(pageID string) int {
	p := b.paging
	if p == nil || !p.isRes[pageID] {
		return 0
	}
	n := 0
	if page, ok := b.pages[pageID]; ok {
		n = len(page.ids)
		for _, id := range page.ids {
			delete(b.elements, id)
			delete(b.shadows, id)
		}
	}
	delete(b.pages, pageID)
	if i := slices.Index(b.pageKeys, pageID); i >= 0 {
		b.pageKeys = slices.Delete(b.pageKeys, i, i+1)
	}
	delete(b.stats, pageID)
	delete(b.pageState, pageID)
	delete(p.isRes, pageID)
	if i := slices.Index(p.resident, pageID); i >= 0 {
		p.resident = slices.Delete(p.resident, i, i+1)
	}
	return n
}

// Touch says the page was used now (a subscriber left or unsubscribed): its idle time restarts.
func (b *Board) Touch(pageID string) {
	_, hasPage := b.pages[pageID]
	if s, ok := b.pageState[pageID]; ok {
		s.lastUseAt = b.clock()
	} else if hasPage {
		b.state(pageID).lastUseAt = b.clock()
	}
}

// AnswerStarted and AnswerEnded bracket a page answer in progress (and a recall of rows): a busy
// page never leaves memory. Both count as a use.
func (b *Board) AnswerStarted(pageID string) {
	s := b.state(pageID)
	s.busy++
	s.lastUseAt = b.clock()
}

// AnswerEnded ends what AnswerStarted began.
func (b *Board) AnswerEnded(pageID string) {
	s, ok := b.pageState[pageID]
	if !ok {
		return
	}
	s.busy = max(0, s.busy-1)
	s.lastUseAt = b.clock()
}

// HorizonOf is the page's compactedBelowSeq: a sinceSeq below it answers full (0 when nothing left).
func (b *Board) HorizonOf(pageID string) int64 {
	if s, ok := b.pageState[pageID]; ok {
		return s.compactedBelowSeq
	}
	return 0
}

// PageUsage is what residency needs of a resident page (board.pageUse).
type PageUsage struct {
	Elements  int
	LastUseAt int64
	Busy      bool
	MaxSeq    int64
}

// Usage is the page's PageUsage (zero for a page the board does not know).
func (b *Board) Usage(pageID string) PageUsage {
	var u PageUsage
	if page, ok := b.pages[pageID]; ok {
		u.Elements = len(page.ids)
	}
	if s, ok := b.pageState[pageID]; ok {
		u.LastUseAt, u.Busy, u.MaxSeq = s.lastUseAt, s.busy > 0, s.maxSeq
	}
	return u
}

// Tombstones is the number of tombstones in memory over every page.
func (b *Board) Tombstones() int {
	n := 0
	for pageID, page := range b.pages {
		n += len(page.ids)
		if stats, ok := b.stats[pageID]; ok {
			n -= stats.live
		}
	}
	return n
}

// CompactTombstones is compactPage of every page in memory; returns how many tombstones left.
func (b *Board) CompactTombstones(now, horizonMs int64, maxTombstones int) int {
	dropped := 0
	for _, pageID := range slices.Clone(b.pageKeys) {
		dropped += b.CompactPage(pageID, now, horizonMs, maxTombstones)
	}
	return dropped
}

// CompactPage drops the page's committed tombstones (seq <= PersistedSeq) that HorizonCut selects
// and raises the page's horizon to the highest seq that left.
func (b *Board) CompactPage(pageID string, now, horizonMs int64, maxTombstones int) int {
	page, ok := b.pages[pageID]
	stats, hasStats := b.stats[pageID]
	if !ok || !hasStats || len(page.ids)-stats.live <= 0 {
		return 0
	}
	persisted := b.persisted()
	bySeq := map[int64]*Stored{}
	var tombstones []Tombstone
	for _, id := range page.ids {
		s := b.elements[id]
		deleted, has := s.Element["isDeleted"]
		// Only a committed tombstone may leave: its row is what a commit naming the id reads back.
		if !truthy(deleted, has) || s.Seq > persisted {
			continue
		}
		bySeq[s.Seq] = s
		var updated int64
		if f, ok := number(s.Element["updated"]); ok && !math.IsNaN(f) && !math.IsInf(f, 0) {
			updated = int64(f)
		}
		tombstones = append(tombstones, Tombstone{Seq: s.Seq, Updated: updated})
	}
	drop, compactedBelowSeq := HorizonCut(tombstones, now, horizonMs, maxTombstones)
	if len(drop) == 0 {
		return 0
	}
	for _, seq := range drop {
		s := bySeq[seq]
		id := elementID(s.Element)
		b.count(s, -1)
		delete(b.elements, id)
		delete(b.shadows, id)
		page.remove(id)
	}
	state := b.state(pageID)
	state.compactedBelowSeq = max(state.compactedBelowSeq, compactedBelowSeq)
	return len(drop)
}

// PageSinceAt is pageSince(pageId, sinceSeq, userId, upTo): the elements of a page with a seq above
// sinceSeq that userID may see, as the page was at upTo (the version an uncommitted write superseded
// when the write's seq is above upTo, or nothing when the element had no committed version), in seq
// order. sinceSeq is the client's number as JavaScript compares it (it may be a fraction).
func (b *Board) PageSinceAt(pageID string, sinceSeq float64, userID string, upTo int64) []Stored {
	page, ok := b.pages[pageID]
	if !ok {
		return nil
	}
	var out []Stored
	for _, id := range page.ids {
		s := b.elements[id]
		if s.Seq > upTo {
			list := b.shadows[id]
			at := len(list) - 1
			for at >= 0 && list[at].Seq > upTo {
				at--
			}
			if at < 0 {
				continue
			}
			s = &list[at]
		}
		if float64(s.Seq) > sinceSeq && b.access.IsVisibleTo(s.CreatedBy, userID) {
			out = append(out, *s)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// PageUse is one resident page for PagesToUnload (residency.ts PageUse); PageID is the caller's key.
type PageUse struct {
	PageID      string
	Elements    int
	Subscribers int
	LastUseAt   int64
	Unpersisted bool
	Busy        bool
}

// Unload reasons.
const (
	UnloadIdle = "idle"
	UnloadLRU  = "lru"
)

// Unload is one page PagesToUnload chose and why.
type Unload struct {
	PageID string
	Reason string
}

// PagesToUnload is pagesToUnload: idle pages (no subscriber, not busy, nothing unpersisted,
// lastUseAt + idleMs <= now) in input order, then, while the total of elements stays above
// maxResidentElements, the other eligible pages oldest lastUseAt first (stable for equal times).
func PagesToUnload(pages []PageUse, now, idleMs int64, maxResidentElements int) []Unload {
	var out []Unload
	total := 0
	var candidates []PageUse
	for _, p := range pages {
		total += p.Elements
		if p.Subscribers > 0 || p.Busy || p.Unpersisted {
			continue
		}
		if p.LastUseAt+idleMs <= now {
			out = append(out, Unload{PageID: p.PageID, Reason: UnloadIdle})
			total -= p.Elements
		} else {
			candidates = append(candidates, p)
		}
	}
	if total <= maxResidentElements {
		return out
	}
	sort.SliceStable(candidates, func(i, j int) bool { return candidates[i].LastUseAt < candidates[j].LastUseAt })
	for _, p := range candidates {
		if total <= maxResidentElements {
			break
		}
		out = append(out, Unload{PageID: p.PageID, Reason: UnloadLRU})
		total -= p.Elements
	}
	return out
}

// Tombstone is one tombstone for HorizonCut: its seq and its element's updated (ms).
type Tombstone struct {
	Seq     int64
	Updated int64
}

// HorizonCut is horizonCut: the seqs that leave memory (updated + horizonMs <= now, in input order,
// then the lowest seqs past maxTombstones) and the new horizon (the highest seq that left, 0: none).
func HorizonCut(tombstones []Tombstone, now, horizonMs int64, maxTombstones int) (drop []int64, compactedBelowSeq int64) {
	dropped := map[int64]bool{}
	for _, t := range tombstones {
		if t.Updated+horizonMs <= now && !dropped[t.Seq] {
			dropped[t.Seq] = true
			drop = append(drop, t.Seq)
		}
	}
	kept := len(tombstones) - len(drop)
	if kept > maxTombstones {
		extra := kept - max(0, maxTombstones)
		var rest []Tombstone
		for _, t := range tombstones {
			if !dropped[t.Seq] {
				rest = append(rest, t)
			}
		}
		sort.SliceStable(rest, func(i, j int) bool { return rest[i].Seq < rest[j].Seq })
		for _, t := range rest {
			if extra <= 0 {
				break
			}
			if dropped[t.Seq] {
				continue
			}
			dropped[t.Seq] = true
			drop = append(drop, t.Seq)
			extra--
		}
	}
	for _, seq := range drop {
		compactedBelowSeq = max(compactedBelowSeq, seq)
	}
	return drop, compactedBelowSeq
}

// Reasons of a subscribe answer.
const (
	AnswerRequested = "requested"
	AnswerAhead     = "ahead"
	AnswerHorizon   = "horizon"
)

// Answer is the kind of page answer to a subscribe.
type Answer struct {
	Full   bool
	Empty  bool
	Reason string
}

// SubscribeAnswer is subscribeAnswer (M6-SPEC 1.1 item 1): hasSince false is no sinceSeq; seq is the
// announced (committed) seq; horizon the page's HorizonOf.
func SubscribeAnswer(sinceSeq float64, hasSince bool, seq, horizon int64) Answer {
	switch {
	case !hasSince:
		return Answer{Full: true, Reason: AnswerRequested}
	case sinceSeq > float64(seq):
		return Answer{Full: true, Reason: AnswerAhead}
	case sinceSeq == float64(seq):
		return Answer{Empty: true, Reason: AnswerRequested}
	case sinceSeq < float64(horizon):
		return Answer{Full: true, Reason: AnswerHorizon}
	}
	return Answer{Reason: AnswerRequested}
}

// SnapshotCache is snapshots.ts SnapshotCache: the element lists of full answers, LRU by use. Owned by
// one goroutine (the meeting actor); the lists it holds are read-only.
type SnapshotCache struct {
	max     int
	order   *list.List // front: least recently used
	entries map[string]*list.Element
}

type snapshotEntry struct {
	key      string
	elements []Stored
}

// NewSnapshotCache keeps at most maxEntries lists (0 or less keeps none).
func NewSnapshotCache(maxEntries int) *SnapshotCache {
	return &SnapshotCache{max: maxEntries, order: list.New(), entries: map[string]*list.Element{}}
}

// Get is the list under key, now the most recently used.
func (c *SnapshotCache) Get(key string) ([]Stored, bool) {
	e, ok := c.entries[key]
	if !ok {
		return nil, false
	}
	c.order.MoveToBack(e)
	return e.Value.(*snapshotEntry).elements, true
}

// Set stores the list under key as the most recently used and drops the least recently used above
// the bound.
func (c *SnapshotCache) Set(key string, elements []Stored) {
	if c.max <= 0 {
		return
	}
	if e, ok := c.entries[key]; ok {
		e.Value.(*snapshotEntry).elements = elements
		c.order.MoveToBack(e)
	} else {
		c.entries[key] = c.order.PushBack(&snapshotEntry{key: key, elements: elements})
	}
	for len(c.entries) > c.max {
		front := c.order.Front()
		c.order.Remove(front)
		delete(c.entries, front.Value.(*snapshotEntry).key)
	}
}

// DropPrefix drops every entry whose key starts with prefix.
func (c *SnapshotCache) DropPrefix(prefix string) {
	for key, e := range c.entries {
		if strings.HasPrefix(key, prefix) {
			c.order.Remove(e)
			delete(c.entries, key)
		}
	}
}

// Len is the number of entries.
func (c *SnapshotCache) Len() int { return len(c.entries) }

// Clone is a deep copy of the access (the immutable view the meeting actor publishes for the preview
// path, which runs on another goroutine).
func (a *Access) Clone() *Access {
	c := &Access{
		users:                      make(map[string]*UserAccess, len(a.users)),
		HideViewersAnnotation:      a.HideViewersAnnotation,
		MultiUserWhiteboardEnabled: a.MultiUserWhiteboardEnabled,
	}
	for id, u := range a.users {
		copied := *u
		c.users[id] = &copied
	}
	return c
}
