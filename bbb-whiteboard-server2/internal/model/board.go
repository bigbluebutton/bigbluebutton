package model

import (
	"sort"
	"unsafe"

	"bbb-whiteboard-server2/internal/fracdex"
)

// recentTxPerClient is how many acks the board keeps per client to de-duplicate re-sent commits.
const recentTxPerClient = 200

// Limits are the limits the board applies (the rest of the server's limits act before it).
type Limits struct {
	MaxElementsPerPage int
	MaxElementBytes    int
}

// ChangeResult is the answer to one change of a commit; Element is nil when absent. It carries the
// kept text of the version in Element (read it with JSON).
type ChangeResult struct {
	ID      string
	Status  string
	Reason  string
	Element Element

	text   []byte
	textOf unsafe.Pointer
	textLS bool
}

// CommitAck is what the committing client is answered.
type CommitAck struct {
	TxID    string
	Results []ChangeResult
	Seq     int64
}

// CommitOutcome is the result of a commit: the ack, the elements written (accepted, merged and index
// repairs, in sequence order) and whether it was a re-send of a commit already applied. The board
// keeps the ack to answer re-sends, and the ack and Written share their slices and element maps with
// what the board holds: callers must treat all of it as read-only.
type CommitOutcome struct {
	Ack       CommitAck
	Written   []Stored
	Duplicate bool
}

// pageStats is what the board keeps per page so a commit does not walk the page: the live elements,
// how many elements use each valid index, and how many indices are invalid or shared. The page
// needs an index repair exactly when invalid or duplicates is above zero.
type pageStats struct {
	live       int
	counts     map[string]int
	invalid    int
	duplicates int
}

// pageList is the ids of one page in the order they were first written there (the Node Set).
type pageList struct {
	ids []string
	at  map[string]int
}

func (p *pageList) add(id string) {
	if _, ok := p.at[id]; ok {
		return
	}
	p.at[id] = len(p.ids)
	p.ids = append(p.ids, id)
}

func (p *pageList) remove(id string) {
	i, ok := p.at[id]
	if !ok {
		return
	}
	delete(p.at, id)
	copy(p.ids[i:], p.ids[i+1:])
	p.ids = p.ids[:len(p.ids)-1]
	for j := i; j < len(p.ids); j++ {
		p.at[p.ids[j]] = j
	}
}

// txWindow is the last acks of one client, oldest first.
type txWindow struct {
	acks  map[string]CommitAck
	order []string
}

// Board is all the whiteboard pages of one meeting (board.ts MeetingBoard, every page in memory).
// Every accepted write gets the next sequence number of the meeting. Not safe for concurrent use.
//
// One difference from the Node board, on purpose (B0B1-SPEC 2.3): an element written on another page
// (a poll re-published elsewhere) leaves its old page's list, as its row does in Postgres.
type Board struct {
	meetingID string
	access    *Access
	limits    Limits
	nonce     func() int64
	clock     func() int64

	lastSeq  int64
	elements map[string]*Stored
	pages    map[string]*pageList
	recentTx map[string]*txWindow
	stats    map[string]*pageStats

	// Residency (residency.go). pageKeys is the key order of pages (the Node Map).
	pageKeys     []string
	pageState    map[string]*pageState
	persistedSeq func() int64
	paging       *paging
	strays       map[string]Stored
	shadows      map[string][]Stored
	shadowOrder  []shadowEntry
	shadowHead   int
}

// NewBoard is an empty board. nonce gives the versionNonce of every write, clock the time in ms.
func NewBoard(meetingID string, access *Access, limits Limits, nonce func() int64, clock func() int64) *Board {
	return &Board{
		meetingID: meetingID,
		access:    access,
		limits:    limits,
		nonce:     nonce,
		clock:     clock,
		elements:  map[string]*Stored{},
		pages:     map[string]*pageList{},
		recentTx:  map[string]*txWindow{},
		stats:     map[string]*pageStats{},
		pageState: map[string]*pageState{},
		strays:    map[string]Stored{},
		shadows:   map[string][]Stored{},
	}
}

// MeetingID is the meeting the board belongs to.
func (b *Board) MeetingID() string { return b.meetingID }

// Access is the access rules the board checks.
func (b *Board) Access() *Access { return b.access }

// LastSeq is the meeting's last sequence number.
func (b *Board) LastSeq() int64 { return b.lastSeq }

// Element is the stored element with that id, if any.
func (b *Board) Element(id string) (Stored, bool) {
	s, ok := b.elements[id]
	if !ok {
		return Stored{}, false
	}
	return *s, true
}

func elementID(el Element) string {
	id, _ := el["id"].(string)
	return id
}

// put stores a version and returns it as stored: holding its element's text, built now when the
// version came without it (an index repair, a poll result, a row read back that was not encoded).
func (b *Board) put(stored Stored) Stored {
	stored = stored.Encoded()
	id := elementID(stored.Element)
	if old, ok := b.elements[id]; ok {
		b.count(old, -1)
		if old.PageID != stored.PageID {
			if page, ok := b.pages[old.PageID]; ok {
				page.remove(id)
			}
		}
		// Replaced by a version not committed yet: kept for the page answers at the persisted seq.
		persisted := b.persisted()
		b.pruneShadows(persisted)
		if stored.Seq > persisted {
			b.shadows[id] = append(b.shadows[id], *old)
			b.shadowOrder = append(b.shadowOrder, shadowEntry{id: id, since: stored.Seq})
		}
	}
	s := stored
	b.elements[id] = &s
	page, ok := b.pages[stored.PageID]
	if !ok {
		page = &pageList{at: map[string]int{}}
		b.pages[stored.PageID] = page
		b.pageKeys = append(b.pageKeys, stored.PageID)
	}
	page.add(id)
	b.count(&s, 1)
	state := b.state(stored.PageID)
	if stored.Seq > state.maxSeq {
		state.maxSeq = stored.Seq
	}
	if b.paging != nil {
		b.paging.place(id, stored.PageID)
	}
	return s
}

// count adds (by 1) or removes (by -1) an element's share of its page's stats.
func (b *Board) count(stored *Stored, by int) {
	stats, ok := b.stats[stored.PageID]
	if !ok {
		stats = &pageStats{counts: map[string]int{}}
		b.stats[stored.PageID] = stats
	}
	deleted, hasDeleted := stored.Element["isDeleted"]
	if !truthy(deleted, hasDeleted) {
		stats.live += by
	}
	index := stored.Element["index"]
	if !IsValidKey(index) {
		stats.invalid += by
		return
	}
	key := index.(string)
	before := stats.counts[key]
	after := before + by
	if by > 0 && before >= 1 {
		stats.duplicates++
	}
	if by < 0 && before >= 2 {
		stats.duplicates--
	}
	if after <= 0 {
		delete(stats.counts, key)
	} else {
		stats.counts[key] = after
	}
}

// needsRepair says whether the page holds an invalid or shared index.
func (b *Board) needsRepair(pageID string) bool {
	stats, ok := b.stats[pageID]
	return ok && (stats.invalid > 0 || stats.duplicates > 0)
}

// PageElements lists the page's elements (tombstones included) in the order they were first written.
func (b *Board) PageElements(pageID string) []Stored {
	page, ok := b.pages[pageID]
	if !ok {
		return nil
	}
	out := make([]Stored, 0, len(page.ids))
	for _, id := range page.ids {
		out = append(out, *b.elements[id])
	}
	return out
}

// LiveCount is the number of live (not deleted) elements of the page.
func (b *Board) LiveCount(pageID string) int {
	if stats, ok := b.stats[pageID]; ok {
		return stats.live
	}
	return 0
}

// PageSince lists the elements of a page written after sinceSeq (tombstones included) that userID
// may see, in sequence order.
func (b *Board) PageSince(pageID string, sinceSeq int64, userID string) []Stored {
	page, ok := b.pages[pageID]
	if !ok {
		return nil
	}
	var out []Stored
	for _, id := range page.ids {
		s := b.elements[id]
		if s.Seq > sinceSeq && b.access.IsVisibleTo(s.CreatedBy, userID) {
			out = append(out, *s)
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// Commit applies the changes of one commit in order, then repairs the page's indices when needed.
// A (clientID, txID) already applied answers its remembered ack and writes nothing.
func (b *Board) Commit(userID, clientID, txID, pageID string, changes []Change) CommitOutcome {
	if w, ok := b.recentTx[clientID]; ok {
		if known, ok := w.acks[txID]; ok {
			return CommitOutcome{Ack: known, Duplicate: true}
		}
	}

	results := make([]ChangeResult, 0, len(changes))
	var written []Stored
	liveCount := b.LiveCount(pageID)
	now := b.clock()
	canWrite := b.access.CanWrite(userID)
	canEdit := func(s *Stored) bool { return b.access.CanEdit(userID, s) }

	for _, change := range changes {
		var stored *Stored
		id, isString := change.Raw["id"].(string)
		if isString {
			stored = b.elements[id]
		}
		// An element memory does not hold: the directory knows its page (M6-SPEC 1.2 item 3).
		if stored == nil && isString && b.paging != nil {
			if home, ok := b.paging.directory[id]; ok {
				if home != pageID {
					r := ChangeResult{ID: id, Status: StatusRejected, Reason: ReasonWrongPage}
					if stray, ok := b.strays[id]; ok {
						r.carry(stray)
					}
					results = append(results, r)
					continue
				}
				// On this page but not read back: never a new element of this user, the id is taken.
				results = append(results, ChangeResult{ID: id, Status: StatusRejected, Reason: ReasonExists})
				continue
			}
		}
		outcome := MergeChange(stored, change, MergeContext{
			UserID:             userID,
			PageID:             pageID,
			CanWrite:           canWrite,
			CanEdit:            canEdit,
			PageElementCount:   liveCount,
			MaxElementsPerPage: b.limits.MaxElementsPerPage,
			MaxElementBytes:    b.limits.MaxElementBytes,
			Now:                now,
			Nonce:              b.nonce,
		})
		if outcome.Status == StatusRejected {
			rawID, present := change.Raw["id"]
			r := ChangeResult{ID: jsString(rawID, present), Status: StatusRejected, Reason: outcome.Reason, Element: outcome.Element}
			if stored != nil {
				// The stored copy, with its kept text (JSON checks it is the same map).
				r.text, r.textOf, r.textLS = stored.text, stored.textOf, stored.textLS
			}
			results = append(results, r)
			continue
		}
		wasLive := false
		if stored != nil {
			deleted, has := stored.Element["isDeleted"]
			wasLive = !truthy(deleted, has)
		}
		isLive := outcome.Element["isDeleted"] != true
		if isLive {
			liveCount++
		}
		if wasLive {
			liveCount--
		}
		createdBy := userID
		if stored != nil {
			createdBy = stored.CreatedBy
		}
		b.lastSeq++
		next := Stored{Element: outcome.Element, PageID: pageID, Seq: b.lastSeq, CreatedBy: createdBy, UpdatedBy: userID}
		next.keep(outcome.Element, outcome.text, outcome.textLS)
		next = b.put(next)
		written = append(written, next)
		r := ChangeResult{ID: id, Status: outcome.Status}
		r.carry(next)
		results = append(results, r)
	}

	// A page whose indices are all valid and distinct is already in order: nothing to repair.
	if len(written) > 0 && b.needsRepair(pageID) {
		for _, repaired := range b.repairPage(pageID, now) {
			rid := elementID(repaired.Element)
			// An element written by this commit and then re-indexed is sent once, in its last state.
			for i := range written {
				if elementID(written[i].Element) == rid {
					written = append(written[:i], written[i+1:]...)
					break
				}
			}
			written = append(written, repaired)
			for i := range results {
				if results[i].ID == rid {
					results[i].carry(repaired)
					break
				}
			}
		}
	}

	if len(written) > 0 {
		// A write is a use of the page (M6-SPEC 1.2 item 2): its idle time starts again.
		b.state(pageID).lastUseAt = now
	}
	clear(b.strays)
	ack := CommitAck{TxID: txID, Results: results, Seq: b.lastSeq}
	b.remember(clientID, txID, ack)
	return CommitOutcome{Ack: ack, Written: written}
}

func (b *Board) repairPage(pageID string, now int64) []Stored {
	page := b.PageElements(pageID)
	items := make([]IndexedItem, len(page))
	for i, s := range page {
		items[i] = IndexedItem{ID: elementID(s.Element), Index: s.Element["index"]}
	}
	var out []Stored
	for _, r := range RepairIndices(items) {
		stored := b.elements[r[0]]
		element := copyObject(stored.Element)
		version, has := stored.Element["version"]
		element["index"] = r[1]
		element["version"] = num(toNumber(version, has) + 1)
		element["versionNonce"] = num(float64(b.nonce()))
		element["updated"] = num(float64(now))
		b.lastSeq++
		next := *stored
		next.Element = element
		next.Seq = b.lastSeq
		// The copy still holds the text of the map it replaced; put sees the new map and writes it.
		next = b.put(next)
		out = append(out, next)
	}
	return out
}

func (b *Board) remember(clientID, txID string, ack CommitAck) {
	w, ok := b.recentTx[clientID]
	if !ok {
		w = &txWindow{acks: map[string]CommitAck{}}
		b.recentTx[clientID] = w
	}
	w.acks[txID] = ack
	w.order = append(w.order, txID)
	if len(w.order) > recentTxPerClient {
		delete(w.acks, w.order[0])
		w.order = w.order[1:]
	}
}

// ClearPage tombstones every live element of the page the user may edit, in page order, as one
// commit (DESIGN.md 6.2 clearPage).
func (b *Board) ClearPage(userID, clientID, txID, pageID string) CommitOutcome {
	var changes []Change
	for _, s := range b.PageElements(pageID) {
		deleted, has := s.Element["isDeleted"]
		if truthy(deleted, has) || !b.access.CanEdit(userID, &s) {
			continue
		}
		version, hasVersion := s.Element["version"]
		raw := map[string]any{"id": s.Element["id"], "patch": map[string]any{"isDeleted": true}}
		if hasVersion {
			raw["baseVersion"] = version
		}
		changes = append(changes, Change{Raw: raw})
	}
	return b.Commit(userID, clientID, txID, pageID, changes)
}

// CommitPoll draws a published poll result on a page, on top of what is there, as written by userID
// (the presenter who published it). It is the server's own write: no permission check, no page cap,
// no size check. Publishing the same poll again replaces its elements and tombstones the parts the
// new result no longer has.
func (b *Board) CommitPoll(userID, pageID string, r PollResult) []Stored {
	drafts := PollResultElements(r)
	keep := make(map[string]bool, len(drafts))
	for _, d := range drafts {
		keep[elementID(d)] = true
	}
	top, hasTop := "", false
	for _, s := range b.PageElements(pageID) {
		if keep[elementID(s.Element)] {
			continue
		}
		// The largest index in UTF-16 order, as Array.prototype.sort puts it last.
		if index, ok := s.Element["index"].(string); ok && (!hasTop || compareJS(index, top) > 0) {
			top, hasTop = index, true
		}
	}
	indices, err := fracdex.NKeysBetween(top, "", hasTop, false, len(drafts))
	if err != nil {
		indices, _ = fracdex.NKeysBetween("", "", false, false, len(drafts))
	}
	now := b.clock()
	var written []Stored
	write := func(element Element, existing *Stored) {
		createdBy := userID
		if existing != nil {
			createdBy = existing.CreatedBy
		}
		b.lastSeq++
		stored := b.put(Stored{Element: element, PageID: pageID, Seq: b.lastSeq, CreatedBy: createdBy, UpdatedBy: userID})
		written = append(written, stored)
	}
	for i, d := range drafts {
		id := elementID(d)
		role, _ := d["pollRole"].(string)
		existing := b.elements[id]
		createdBy := userID
		previousVersion := 0.0
		if existing != nil {
			createdBy = existing.CreatedBy
			v, has := existing.Element["version"]
			previousVersion = toNumber(v, has)
		}
		bbb := map[string]any{"createdBy": createdBy, "pageId": pageID, "kind": PollKind, "pollId": r.PollID, "role": role}
		if role == "card" {
			bbb["text"] = r.QuestionText
		}
		element := copyObject(d)
		delete(element, "pollRole")
		element["index"] = indices[i]
		element["version"] = num(previousVersion + 1)
		element["versionNonce"] = num(float64(b.nonce()))
		element["updated"] = num(float64(now))
		element["isDeleted"] = false
		element["customData"] = map[string]any{"bbb": bbb}
		write(element, existing)
	}
	// Parts of an earlier publication of the same poll that this one no longer has (fewer answers).
	var stale []Stored
	for _, s := range b.PageElements(pageID) {
		deleted, has := s.Element["isDeleted"]
		if pollID, ok := pollIDOf(s.Element); ok && pollID == r.PollID && !keep[elementID(s.Element)] && !truthy(deleted, has) {
			stale = append(stale, s)
		}
	}
	for _, s := range stale {
		element := copyObject(s.Element)
		v, has := s.Element["version"]
		element["isDeleted"] = true
		element["version"] = num(toNumber(v, has) + 1)
		element["versionNonce"] = num(float64(b.nonce()))
		element["updated"] = num(float64(now))
		existing := s
		write(element, &existing)
	}
	if len(written) > 0 {
		b.state(pageID).lastUseAt = now
	}
	return written
}

// pollIDOf is customData.bbb.pollId when it is a string.
func pollIDOf(el Element) (string, bool) {
	cd, ok := el["customData"].(map[string]any)
	if !ok {
		return "", false
	}
	bbb, ok := cd["bbb"].(map[string]any)
	if !ok {
		return "", false
	}
	id, ok := bbb["pollId"].(string)
	return id, ok
}
