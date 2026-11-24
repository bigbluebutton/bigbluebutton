// Package meetingtest holds the in-memory fakes the meeting and gateway tests share: a Store that
// commits only when the test says so, a Snapshots source, a Publisher that records, and a Peer that
// records what the actor sends it. Every fake is safe for concurrent use.
package meetingtest

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

// Wait is how long the helpers wait for something the code under test does on its own goroutines.
var Wait = 5 * time.Second

// Quiet is how long a check that nothing arrives waits (only where no barrier exists).
var Quiet = 50 * time.Millisecond

// Eventually polls cond until it holds or Wait passes.
func Eventually(t testing.TB, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(Wait)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

// ---------------------------------------------------------------------------------------------
// Store

type meetingData struct {
	rows     map[string]model.Stored
	lastSeq  int64
	horizons map[string]int64
}

// Store is meeting.Store in memory. Writes wait until the test persists them (PersistAll,
// PersistThrough), which then tells the listener, as the flusher does after its COMMIT.
type Store struct {
	mu        sync.Mutex
	changed   chan struct{}
	db        map[string]*meetingData
	pending   []store.PendingWrite
	written   []store.PendingWrite
	persisted map[string]int64
	listener  store.Listener

	overloaded bool
	ended      []string
	forgotten  []string
	calls      map[string]int

	failEnsure, failShell, failMeeting, failPage, failElements, failMarkEnded error

	pageGate    chan struct{}
	shellGate   chan struct{}
	elementGate chan struct{}
	pageLoads   []string
	elementIDs  [][]string
}

var _ meeting.Store = (*Store)(nil)

// NewStore is an empty database.
func NewStore() *Store {
	return &Store{
		changed:   make(chan struct{}),
		db:        map[string]*meetingData{},
		persisted: map[string]int64{},
		calls:     map[string]int{},
	}
}

func (s *Store) data(meetingID string) *meetingData {
	d, ok := s.db[meetingID]
	if !ok {
		d = &meetingData{rows: map[string]model.Stored{}, horizons: map[string]int64{}}
		s.db[meetingID] = d
	}
	return d
}

// notify wakes every waiter; called with mu held.
func (s *Store) notify() {
	close(s.changed)
	s.changed = make(chan struct{})
}

// SetListener is who hears the commits (the registry).
func (s *Store) SetListener(l store.Listener) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.listener = l
}

// Seed puts rows in the database as an earlier run left them; lastSeq is wb_meeting.last_seq.
func (s *Store) Seed(meetingID string, lastSeq int64, rows ...model.Stored) {
	s.mu.Lock()
	defer s.mu.Unlock()
	d := s.data(meetingID)
	for _, r := range rows {
		d.rows[elementID(r.Element)] = r
	}
	if lastSeq > d.lastSeq {
		d.lastSeq = lastSeq
	}
}

// SetHorizon makes LoadPage of the page answer CompactedBelowSeq seq (tombstones at or below it are
// not returned, as Postgres' horizon query skips them).
func (s *Store) SetHorizon(meetingID, pageID string, seq int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.data(meetingID).horizons[pageID] = seq
}

// SetOverloaded is the answer of Overloaded.
func (s *Store) SetOverloaded(v bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.overloaded = v
}

// Failure injection: the next calls of the method fail with err until it is set to nil.
func (s *Store) FailEnsure(err error)    { s.mu.Lock(); s.failEnsure = err; s.mu.Unlock() }
func (s *Store) FailShell(err error)     { s.mu.Lock(); s.failShell = err; s.mu.Unlock() }
func (s *Store) FailMeeting(err error)   { s.mu.Lock(); s.failMeeting = err; s.mu.Unlock() }
func (s *Store) FailPage(err error)      { s.mu.Lock(); s.failPage = err; s.mu.Unlock() }
func (s *Store) FailElements(err error)  { s.mu.Lock(); s.failElements = err; s.mu.Unlock() }
func (s *Store) FailMarkEnded(err error) { s.mu.Lock(); s.failMarkEnded = err; s.mu.Unlock() }

// GatePages makes every LoadPage wait until the returned release is called.
func (s *Store) GatePages() (release func()) {
	return s.gate(&s.pageGate)
}

// GateShell makes LoadShell and LoadMeeting wait until release.
func (s *Store) GateShell() (release func()) {
	return s.gate(&s.shellGate)
}

// GateElements makes LoadElements wait until release.
func (s *Store) GateElements() (release func()) {
	return s.gate(&s.elementGate)
}

func (s *Store) gate(slot *chan struct{}) func() {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch := make(chan struct{})
	*slot = ch
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			if *slot == ch {
				*slot = nil
			}
			s.mu.Unlock()
			close(ch)
		})
	}
}

func (s *Store) wait(ctx context.Context, slot *chan struct{}) error {
	s.mu.Lock()
	ch := *slot
	s.mu.Unlock()
	if ch == nil {
		return nil
	}
	select {
	case <-ch:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Store) count(name string) {
	s.calls[name]++
	s.notify()
}

// Calls is how many times a method ran (EnsureMeeting, LoadMeeting, LoadShell, LoadPage,
// LoadElements, MarkEnded, Write, SetPersisted, Forget).
func (s *Store) Calls(name string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls[name]
}

// PageLoads lists the pages LoadPage was asked for, in order ("meeting/page").
func (s *Store) PageLoads() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.pageLoads...)
}

// ElementLoads lists the ids of each LoadElements call.
func (s *Store) ElementLoads() [][]string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([][]string(nil), s.elementIDs...)
}

// EnsureMeeting implements meeting.Store.
func (s *Store) EnsureMeeting(ctx context.Context, meetingID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("EnsureMeeting")
	if s.failEnsure != nil {
		return s.failEnsure
	}
	s.data(meetingID)
	return nil
}

func sortedRows(d *meetingData, keep func(model.Stored) bool) []model.Stored {
	var out []model.Stored
	for _, r := range d.rows {
		if keep(r) {
			out = append(out, r)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Seq < out[j].Seq })
	return out
}

// LoadMeeting implements meeting.Store.
func (s *Store) LoadMeeting(ctx context.Context, meetingID string) ([]model.Stored, int64, error) {
	if err := s.wait(ctx, &s.shellGate); err != nil {
		return nil, 0, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("LoadMeeting")
	if s.failMeeting != nil {
		return nil, 0, s.failMeeting
	}
	d := s.data(meetingID)
	return sortedRows(d, func(model.Stored) bool { return true }), d.lastSeq, nil
}

// LoadShell implements meeting.Store.
func (s *Store) LoadShell(ctx context.Context, meetingID string) (model.Shell, error) {
	if err := s.wait(ctx, &s.shellGate); err != nil {
		return model.Shell{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("LoadShell")
	if s.failShell != nil {
		return model.Shell{}, s.failShell
	}
	d := s.data(meetingID)
	dir := make(map[string]string, len(d.rows))
	for id, r := range d.rows {
		dir[id] = r.PageID
	}
	return model.Shell{LastSeq: d.lastSeq, Directory: dir}, nil
}

// LoadPage implements meeting.Store.
func (s *Store) LoadPage(ctx context.Context, meetingID, pageID string, horizon time.Duration) (model.PageLoad, error) {
	if err := s.wait(ctx, &s.pageGate); err != nil {
		return model.PageLoad{}, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("LoadPage")
	s.pageLoads = append(s.pageLoads, meetingID+"/"+pageID)
	if s.failPage != nil {
		return model.PageLoad{}, s.failPage
	}
	d := s.data(meetingID)
	cut := d.horizons[pageID]
	rows := sortedRows(d, func(r model.Stored) bool {
		return r.PageID == pageID && (r.Element["isDeleted"] != true || r.Seq > cut)
	})
	return model.PageLoad{Rows: rows, CompactedBelowSeq: cut}, nil
}

// LoadElements implements meeting.Store.
func (s *Store) LoadElements(ctx context.Context, meetingID string, ids []string) ([]model.Stored, error) {
	if err := s.wait(ctx, &s.elementGate); err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("LoadElements")
	s.elementIDs = append(s.elementIDs, append([]string(nil), ids...))
	if s.failElements != nil {
		return nil, s.failElements
	}
	d := s.data(meetingID)
	var out []model.Stored
	for _, id := range ids {
		if r, ok := d.rows[id]; ok {
			out = append(out, r)
		}
	}
	return out, nil
}

// MarkEnded implements meeting.Store.
func (s *Store) MarkEnded(ctx context.Context, meetingID string) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("MarkEnded")
	if s.failMarkEnded != nil {
		return s.failMarkEnded
	}
	s.ended = append(s.ended, meetingID)
	return nil
}

// Ended lists the meetings MarkEnded marked.
func (s *Store) Ended() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.ended...)
}

// Write implements meeting.Store: queued until the test persists it.
func (s *Store) Write(w store.PendingWrite) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("Write")
	if len(w.Rows) == 0 {
		return nil
	}
	cp := store.PendingWrite{MeetingID: w.MeetingID, Seq: w.Seq, Rows: append([]store.Row(nil), w.Rows...)}
	s.pending = append(s.pending, cp)
	s.written = append(s.written, cp)
	return nil
}

// Overloaded implements meeting.Store.
func (s *Store) Overloaded() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.overloaded
}

// SetPersisted implements meeting.Store.
func (s *Store) SetPersisted(meetingID string, seq int64) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("SetPersisted")
	s.persisted[meetingID] = seq
}

// PersistedSeq implements meeting.Store.
func (s *Store) PersistedSeq(meetingID string) (int64, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	seq, ok := s.persisted[meetingID]
	return seq, ok
}

// WhenPersisted implements meeting.Store.
func (s *Store) WhenPersisted(ctx context.Context, meetingID string, seq int64) error {
	for {
		s.mu.Lock()
		got, ok := s.persisted[meetingID]
		ch := s.changed
		s.mu.Unlock()
		if (ok && got >= seq) || (!ok && seq <= 0) {
			return nil
		}
		select {
		case <-ch:
		case <-ctx.Done():
			return ctx.Err()
		}
		s.mu.Lock()
		_, still := s.persisted[meetingID]
		forgotten := ok && !still
		s.mu.Unlock()
		if forgotten {
			return nil
		}
	}
}

// Forget implements meeting.Store.
func (s *Store) Forget(meetingID string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.count("Forget")
	delete(s.persisted, meetingID)
	s.forgotten = append(s.forgotten, meetingID)
}

// Forgotten lists the meetings Forget dropped.
func (s *Store) Forgotten() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]string(nil), s.forgotten...)
}

// Writes lists every write received, persisted or not, in order.
func (s *Store) Writes() []store.PendingWrite {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]store.PendingWrite(nil), s.written...)
}

// Pending lists the writes not persisted yet.
func (s *Store) Pending() []store.PendingWrite {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]store.PendingWrite(nil), s.pending...)
}

// WaitWrites waits until n writes were received in total.
func (s *Store) WaitWrites(t testing.TB, n int) []store.PendingWrite {
	t.Helper()
	Eventually(t, fmt.Sprintf("%d store writes", n), func() bool { return len(s.Writes()) >= n })
	return s.Writes()
}

// PersistAll commits every pending write and tells the listener.
func (s *Store) PersistAll() {
	s.persist(func(store.PendingWrite) bool { return true })
}

// PersistThrough commits the pending writes of the meeting with a seq at or below seq.
func (s *Store) PersistThrough(meetingID string, seq int64) {
	s.persist(func(w store.PendingWrite) bool { return w.MeetingID == meetingID && w.Seq <= seq })
}

func (s *Store) persist(take func(store.PendingWrite) bool) {
	s.mu.Lock()
	var keep []store.PendingWrite
	highest := map[string]int64{}
	var order []string
	for _, w := range s.pending {
		if !take(w) {
			keep = append(keep, w)
			continue
		}
		d := s.data(w.MeetingID)
		for _, r := range w.Rows {
			d.rows[r.ElementID] = storedOf(r)
		}
		if w.Seq > d.lastSeq {
			d.lastSeq = w.Seq
		}
		if _, seen := highest[w.MeetingID]; !seen {
			order = append(order, w.MeetingID)
		}
		if w.Seq > highest[w.MeetingID] {
			highest[w.MeetingID] = w.Seq
		}
	}
	s.pending = keep
	for _, id := range order {
		if highest[id] > s.persisted[id] {
			s.persisted[id] = highest[id]
		}
	}
	l := s.listener
	s.notify()
	s.mu.Unlock()
	if l != nil {
		for _, id := range order {
			l.Persisted(id, highest[id])
		}
	}
}

// FailFlush tells the listener a flush holding the meetings failed (the writes stay pending).
func (s *Store) FailFlush(meetingIDs ...string) {
	s.mu.Lock()
	l := s.listener
	s.mu.Unlock()
	if l != nil {
		l.StorageFailed(meetingIDs)
	}
}

// Row is the committed row of an element, if any.
func (s *Store) Row(meetingID, elementID string) (model.Stored, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.data(meetingID).rows[elementID]
	return r, ok
}

func storedOf(r store.Row) model.Stored {
	dec := json.NewDecoder(bytes.NewReader(r.JSON))
	dec.UseNumber()
	var el map[string]any
	if err := dec.Decode(&el); err != nil {
		panic(fmt.Sprintf("meetingtest: row %s has invalid JSON: %v", r.ElementID, err))
	}
	return model.Stored{Element: el, PageID: r.PageID, Seq: r.Seq, CreatedBy: r.CreatedBy, UpdatedBy: r.UpdatedBy}
}

func elementID(el model.Element) string {
	id, _ := el["id"].(string)
	return id
}

// ---------------------------------------------------------------------------------------------
// Snapshots

// SnapshotCall is one Request.
type SnapshotCall struct {
	MeetingID string
	Fresh     bool
}

// Snapshots is meeting.Snapshots: a snapshot per meeting (or the default), an injectable error and
// an optional gate.
type Snapshots struct {
	mu         sync.Mutex
	def        akka.Snapshot
	byMeeting  map[string]akka.Snapshot
	freshSnaps map[string]akka.Snapshot
	err        error
	gate       chan struct{}
	calls      []SnapshotCall
}

var _ meeting.Snapshots = (*Snapshots)(nil)

// NewSnapshots answers def for every meeting.
func NewSnapshots(def akka.Snapshot) *Snapshots {
	return &Snapshots{def: def, byMeeting: map[string]akka.Snapshot{}, freshSnaps: map[string]akka.Snapshot{}}
}

// Set is the snapshot of one meeting.
func (s *Snapshots) Set(meetingID string, snap akka.Snapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.byMeeting[meetingID] = snap
}

// SetFresh is what a fresh request (the refresh after UserJoined) of the meeting answers.
func (s *Snapshots) SetFresh(meetingID string, snap akka.Snapshot) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.freshSnaps[meetingID] = snap
}

// Fail makes every request fail with err (nil: answer again).
func (s *Snapshots) Fail(err error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.err = err
}

// Gate makes requests wait until release.
func (s *Snapshots) Gate() (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ch := make(chan struct{})
	s.gate = ch
	var once sync.Once
	return func() {
		once.Do(func() {
			s.mu.Lock()
			if s.gate == ch {
				s.gate = nil
			}
			s.mu.Unlock()
			close(ch)
		})
	}
}

// Calls lists the requests, in order.
func (s *Snapshots) Calls() []SnapshotCall {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]SnapshotCall(nil), s.calls...)
}

// Request implements meeting.Snapshots.
func (s *Snapshots) Request(ctx context.Context, meetingID string, fresh bool) (akka.Snapshot, error) {
	s.mu.Lock()
	s.calls = append(s.calls, SnapshotCall{MeetingID: meetingID, Fresh: fresh})
	gate := s.gate
	s.mu.Unlock()
	if gate != nil {
		select {
		case <-gate:
		case <-ctx.Done():
			return akka.Snapshot{}, ctx.Err()
		}
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.err != nil {
		return akka.Snapshot{}, s.err
	}
	if fresh {
		if snap, ok := s.freshSnaps[meetingID]; ok {
			return snap, nil
		}
	}
	if snap, ok := s.byMeeting[meetingID]; ok {
		return snap, nil
	}
	return s.def, nil
}

// ---------------------------------------------------------------------------------------------
// Publisher

// Published is one Publish call; Body is the body as the envelope writes it (no HTML escaping).
type Published struct {
	Name      string
	MeetingID string
	Body      []byte
	// Value is the body as the meeting handed it over (fields encoding/json leaves out included).
	Value any
}

// Publisher is akka.Publisher recording every message in order.
type Publisher struct {
	mu   sync.Mutex
	msgs []Published
}

var _ akka.Publisher = (*Publisher)(nil)

// NewPublisher records nothing yet.
func NewPublisher() *Publisher { return &Publisher{} }

// Publish implements akka.Publisher.
func (p *Publisher) Publish(name, meetingID string, body any) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(body); err != nil {
		panic(fmt.Sprintf("meetingtest: body of %s does not marshal: %v", name, err))
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.msgs = append(p.msgs, Published{Name: name, MeetingID: meetingID, Body: bytes.TrimRight(buf.Bytes(), "\n"), Value: body})
}

// Messages lists what was published, in order.
func (p *Publisher) Messages() []Published {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]Published(nil), p.msgs...)
}

// Named lists the messages with that name.
func (p *Publisher) Named(name string) []Published {
	var out []Published
	for _, m := range p.Messages() {
		if m.Name == name {
			out = append(out, m)
		}
	}
	return out
}

// WaitNamed waits until n messages of that name were published.
func (p *Publisher) WaitNamed(t testing.TB, name string, n int) []Published {
	t.Helper()
	Eventually(t, fmt.Sprintf("%d %s published", n, name), func() bool { return len(p.Named(name)) >= n })
	return p.Named(name)
}

// ---------------------------------------------------------------------------------------------
// Peer

// Peer is meeting.Peer recording the frames it gets. A page answer is written at once (its frames
// recorded, then Done), unless HoldPages is set.
type Peer struct {
	id string

	sendMu sync.Mutex // one Send at a time, as the lane is ordered

	mu       sync.Mutex
	changed  chan struct{}
	frames   [][]byte
	cursor   int
	previews [][]byte
	pcursor  int
	closed   bool
	code     int
	reason   string
	closes   int
	queued   int64
	skip     bool
	hold     bool
	held     []*meeting.PageAnswer
	pages    int
}

var _ meeting.Peer = (*Peer)(nil)

// NewPeer is the socket of userID.
func NewPeer(userID string) *Peer {
	return &Peer{id: userID, changed: make(chan struct{})}
}

func (p *Peer) notify() {
	close(p.changed)
	p.changed = make(chan struct{})
}

// UserID implements meeting.Peer.
func (p *Peer) UserID() string { return p.id }

// Send implements meeting.Peer.
func (p *Peer) Send(item meeting.Outbound) bool {
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	p.mu.Lock()
	if p.closed {
		p.mu.Unlock()
		return false
	}
	if item.Page != nil {
		p.pages++
		if p.hold {
			p.held = append(p.held, item.Page)
			p.mu.Unlock()
			return true
		}
		p.mu.Unlock()
		p.write(item.Page)
		return true
	}
	p.frames = append(p.frames, append([]byte(nil), item.Frame...))
	p.notify()
	p.mu.Unlock()
	return true
}

func (p *Peer) write(answer *meeting.PageAnswer) {
	for f := range answer.Frames() {
		p.mu.Lock()
		p.frames = append(p.frames, append([]byte(nil), f...))
		p.notify()
		p.mu.Unlock()
	}
	answer.Done()
}

// HoldPages keeps the page answers unwritten (their pages stay busy) until ReleasePages.
func (p *Peer) HoldPages(v bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.hold = v
}

// ReleasePages writes the held answers in order and calls their Done.
func (p *Peer) ReleasePages() {
	p.sendMu.Lock()
	defer p.sendMu.Unlock()
	p.mu.Lock()
	held := p.held
	p.held = nil
	p.hold = false
	p.mu.Unlock()
	for _, a := range held {
		p.write(a)
	}
}

// PageAnswers is how many page answers were sent.
func (p *Peer) PageAnswers() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.pages
}

// SendPreview implements meeting.Peer.
func (p *Peer) SendPreview(frame []byte) bool {
	p.mu.Lock()
	defer p.mu.Unlock()
	if p.closed || p.skip {
		return false
	}
	p.previews = append(p.previews, append([]byte(nil), frame...))
	p.notify()
	return true
}

// SkipPreviews makes SendPreview refuse (a congested socket).
func (p *Peer) SkipPreviews(v bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.skip = v
}

// QueuedBytes implements meeting.Peer.
func (p *Peer) QueuedBytes() int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.queued
}

// SetQueuedBytes is what QueuedBytes answers.
func (p *Peer) SetQueuedBytes(n int64) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.queued = n
}

// Close implements meeting.Peer.
func (p *Peer) Close(code int, reason string) {
	p.mu.Lock()
	defer p.mu.Unlock()
	p.closes++
	if p.closed {
		return
	}
	p.closed, p.code, p.reason = true, code, reason
	p.notify()
}

// Closed is the close code and reason, if closed.
func (p *Peer) Closed() (code int, reason string, closed bool) {
	p.mu.Lock()
	defer p.mu.Unlock()
	return p.code, p.reason, p.closed
}

// WaitClosed waits for the close and returns its code and reason.
func (p *Peer) WaitClosed(t testing.TB) (int, string) {
	t.Helper()
	Eventually(t, "peer "+p.id+" closed", func() bool { _, _, c := p.Closed(); return c })
	code, reason, _ := p.Closed()
	return code, reason
}

// Next waits for the next unread frame of the reliable lane.
func (p *Peer) Next(t testing.TB) []byte {
	t.Helper()
	f, ok := p.TryNext(Wait)
	if !ok {
		t.Fatalf("peer %s: no frame within %v (frames so far: %s)", p.id, Wait, p.dump())
	}
	return f
}

// TryNext is Next without failing: false when nothing came within wait.
func (p *Peer) TryNext(wait time.Duration) ([]byte, bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		p.mu.Lock()
		if p.cursor < len(p.frames) {
			f := p.frames[p.cursor]
			p.cursor++
			p.mu.Unlock()
			return f, true
		}
		ch := p.changed
		p.mu.Unlock()
		select {
		case <-ch:
		case <-timer.C:
			return nil, false
		}
	}
}

// Unread returns the frames not read yet, without waiting, and marks them read.
func (p *Peer) Unread() [][]byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := append([][]byte(nil), p.frames[p.cursor:]...)
	p.cursor = len(p.frames)
	return out
}

// AllFrames is every reliable frame received.
func (p *Peer) AllFrames() [][]byte {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([][]byte(nil), p.frames...)
}

// NextPreview waits for the next unread previews frame.
func (p *Peer) NextPreview(t testing.TB) []byte {
	t.Helper()
	f, ok := p.TryNextPreview(Wait)
	if !ok {
		t.Fatalf("peer %s: no previews frame within %v", p.id, Wait)
	}
	return f
}

// TryNextPreview is NextPreview without failing.
func (p *Peer) TryNextPreview(wait time.Duration) ([]byte, bool) {
	timer := time.NewTimer(wait)
	defer timer.Stop()
	for {
		p.mu.Lock()
		if p.pcursor < len(p.previews) {
			f := p.previews[p.pcursor]
			p.pcursor++
			p.mu.Unlock()
			return f, true
		}
		ch := p.changed
		p.mu.Unlock()
		select {
		case <-ch:
		case <-timer.C:
			return nil, false
		}
	}
}

func (p *Peer) dump() string {
	p.mu.Lock()
	defer p.mu.Unlock()
	var b bytes.Buffer
	for i, f := range p.frames {
		if i > 0 {
			b.WriteString(" | ")
		}
		b.Write(f)
	}
	return b.String()
}

// ErrInjected is the error the tests inject.
var ErrInjected = errors.New("meetingtest: injected failure")
