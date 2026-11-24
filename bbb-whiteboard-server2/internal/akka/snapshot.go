package akka

import (
	"context"
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/metrics"
)

// Snapshotter asks akka-apps for a meeting's access snapshot (requestSnapshot), one request in
// flight per meeting. Safe for concurrent use.
//
// Coalescing: a Request while one is in flight for the meeting waits for that one and gets its
// answer (500 joins, one request). A Request with fresh true (a refresh after an event, which must
// see akka's state after that event) does not reuse a request sent before it: it waits for the next
// one, sent when the in-flight one ends; every fresh request arriving meanwhile shares that next one.
// Each request times out after timeout (ErrSnapshotTimeout for every waiter of it).
type Snapshotter struct {
	pub     Publisher
	timeout time.Duration
	clk     clock.Clock
	newID   func() string

	mu       sync.Mutex
	meetings map[string]*meetingRequests // meetings with a request in flight
	byID     map[string]*request         // the requests in flight, by request id
}

// meetingRequests is the request in flight for one meeting and the follow-up the fresh waiters
// attached to, sent when the in-flight one ends.
type meetingRequests struct {
	inflight *request
	next     *request
}

// request is one WhiteboardAccessSnapshotReqMsg and its waiters. done closes once, with the
// result set, when the answer arrives or the timer fires.
type request struct {
	id        string
	meetingID string
	done      chan struct{}
	snap      Snapshot
	err       error
	timer     clock.Timer
}

// NewSnapshotter publishes WhiteboardAccessSnapshotReqMsg{requestId} through pub; newID gives the
// request ids (a random UUID in production).
func NewSnapshotter(pub Publisher, timeout time.Duration, clk clock.Clock, newID func() string) *Snapshotter {
	return &Snapshotter{
		pub: pub, timeout: timeout, clk: clk, newID: newID,
		meetings: map[string]*meetingRequests{},
		byID:     map[string]*request{},
	}
}

// Request returns the meeting's snapshot, ErrSnapshotTimeout, or ctx.Err().
func (s *Snapshotter) Request(ctx context.Context, meetingID string, fresh bool) (Snapshot, error) {
	s.mu.Lock()
	st := s.meetings[meetingID]
	if st == nil {
		st = &meetingRequests{}
		s.meetings[meetingID] = st
	}
	var r *request
	switch {
	case st.inflight == nil:
		r = s.send(st, &request{meetingID: meetingID, done: make(chan struct{})})
	case !fresh:
		r = st.inflight
		metrics.AkkaSnapshotCoalesced.Inc()
	default:
		if st.next == nil {
			st.next = &request{meetingID: meetingID, done: make(chan struct{})}
		} else {
			metrics.AkkaSnapshotCoalesced.Inc()
		}
		r = st.next
	}
	s.mu.Unlock()

	select {
	case <-r.done:
		return r.snap, r.err
	case <-ctx.Done():
		return Snapshot{}, ctx.Err()
	}
}

// send gives r its id and timer, makes it the meeting's request in flight and publishes it. The lock
// is held; Publish never blocks.
func (s *Snapshotter) send(st *meetingRequests, r *request) *request {
	r.id = s.newID()
	r.timer = s.clk.NewTimer(s.timeout)
	s.byID[r.id] = r
	st.inflight = r
	go s.expire(r)
	s.pub.Publish(SnapshotReq, r.meetingID, SnapshotReqBody{RequestID: r.id})
	return r
}

// expire fails r when its timer fires first; it leaves when r is answered.
func (s *Snapshotter) expire(r *request) {
	select {
	case <-r.timer.C():
		s.mu.Lock()
		if s.byID[r.id] == r {
			metrics.AkkaSnapshotTimeouts.Inc()
			s.finish(r, Snapshot{}, ErrSnapshotTimeout)
		}
		s.mu.Unlock()
	case <-r.done:
	}
}

// finish ends an in-flight request (the lock is held): the waiters get the result, the timer is
// cleared (clearTimeout), and the meeting's follow-up, if any, is sent.
func (s *Snapshotter) finish(r *request, snap Snapshot, err error) {
	delete(s.byID, r.id)
	r.timer.Stop()
	r.snap, r.err = snap, err
	close(r.done)
	st := s.meetings[r.meetingID]
	if st == nil || st.inflight != r {
		return
	}
	if st.next != nil {
		next := st.next
		st.next = nil
		s.send(st, next)
		return
	}
	delete(s.meetings, r.meetingID)
}

// Resolve hands a snapshot response to the waiters of its request id; false when no request has that
// id (late, or another server's). The subscriber calls it for every SnapshotResp, loaded meeting or not.
func (s *Snapshotter) Resolve(m Message) bool {
	// String(msg.body.requestId), as handleAkka looks it up.
	id := str(m.Body, "requestId")
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.byID[id]
	if !ok {
		return false
	}
	s.finish(r, decodeSnapshot(m.Body), nil)
	return true
}
