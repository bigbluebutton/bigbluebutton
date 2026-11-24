//go:build integration

// C7 at the store level (B2B3-SPEC 2 item 3 and 4): the Go store talks to Postgres through a TCP
// proxy this test runs; the proxy refuses connections for 10 s and cuts the ones it carries. The
// shared Postgres is never stopped. Afterwards every seq reported Persisted is in Postgres, nothing was
// reported before its COMMIT, the queue drains, StorageFailed fired once for the meeting, and
// Overloaded refuses above maxQueuedRows while the outage lasts.
package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/store"
)

// tcpProxy forwards 127.0.0.1:<port> to target; while refusing it closes new connections at once and
// cuts the ones in flight.
type tcpProxy struct {
	listener net.Listener
	target   string
	refusing atomic.Bool
	mu       sync.Mutex
	conns    map[net.Conn]struct{}
	accepted atomic.Int64
	refused  atomic.Int64
	wg       sync.WaitGroup
}

func newTCPProxy(t testing.TB, target string) *tcpProxy {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	p := &tcpProxy{listener: l, target: target, conns: map[net.Conn]struct{}{}}
	p.wg.Add(1)
	go p.serve()
	t.Cleanup(p.Close)
	return p
}

func (p *tcpProxy) addr() string { return p.listener.Addr().String() }

func (p *tcpProxy) serve() {
	defer p.wg.Done()
	for {
		c, err := p.listener.Accept()
		if err != nil {
			return
		}
		if p.refusing.Load() {
			p.refused.Add(1)
			c.Close()
			continue
		}
		up, err := net.DialTimeout("tcp", p.target, 5*time.Second)
		if err != nil {
			c.Close()
			continue
		}
		p.accepted.Add(1)
		p.track(c, up)
		p.wg.Add(2)
		go p.pipe(c, up)
		go p.pipe(up, c)
	}
}

func (p *tcpProxy) track(conns ...net.Conn) {
	p.mu.Lock()
	defer p.mu.Unlock()
	for _, c := range conns {
		p.conns[c] = struct{}{}
	}
}

func (p *tcpProxy) pipe(dst, src net.Conn) {
	defer p.wg.Done()
	_, _ = io.Copy(dst, src)
	dst.Close()
	src.Close()
	p.mu.Lock()
	delete(p.conns, dst)
	delete(p.conns, src)
	p.mu.Unlock()
}

// outage starts refusing and cuts every connection in flight.
func (p *tcpProxy) outage() {
	p.refusing.Store(true)
	p.mu.Lock()
	for c := range p.conns {
		c.Close()
	}
	p.mu.Unlock()
}

func (p *tcpProxy) recover() { p.refusing.Store(false) }

func (p *tcpProxy) Close() {
	p.listener.Close()
	p.outage()
	p.wg.Wait()
}

// proxiedURL is the store's URL with the host and port of the proxy.
func proxiedURL(t testing.TB, raw, proxyAddr string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("parse %q: %v", raw, err)
	}
	u.Host = proxyAddr
	return u.String()
}

type timedEvent struct {
	seq int64
	at  time.Time
}

// c7Listener records every Persisted with its time and checks, inside the call, on a direct
// connection that Postgres already holds the seq: the flusher waits for the check, so a Persisted
// reported before its COMMIT would see the old last_seq (nothing is reported before its COMMIT).
type c7Listener struct {
	tracker   *store.Tracker
	meeting   string
	check     func(seq int64) error
	mu        sync.Mutex
	persisted []timedEvent
	failed    [][]string
	checkErrs []string
}

func (l *c7Listener) Persisted(meeting string, seq int64) {
	at := time.Now()
	var err error
	if l.check != nil {
		err = l.check(seq)
	}
	l.mu.Lock()
	defer l.mu.Unlock()
	l.persisted = append(l.persisted, timedEvent{seq: seq, at: at})
	if err != nil {
		l.checkErrs = append(l.checkErrs, err.Error())
	}
}

func (l *c7Listener) checkErrors() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.checkErrs...)
}

// lastSeqCheck fails a Persisted(seq) when wb_meeting.last_seq of the meeting is below seq.
func lastSeqCheck(conn *pgx.Conn, meeting string) func(int64) error {
	return func(seq int64) error {
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		var lastSeq int64
		if err := conn.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", meeting).Scan(&lastSeq); err != nil {
			return fmt.Errorf("seq %d: %w", seq, err)
		}
		if lastSeq < seq {
			return fmt.Errorf("Persisted(%d) reported with last_seq %d in Postgres", seq, lastSeq)
		}
		return nil
	}
}

func (l *c7Listener) StorageFailed(meetings []string) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.failed = append(l.failed, append([]string(nil), meetings...))
}

func (l *c7Listener) events() []timedEvent {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]timedEvent(nil), l.persisted...)
}

func (l *c7Listener) failures() [][]string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([][]string(nil), l.failed...)
}

// writtenRow is what the test wrote and expects back.
type writtenRow struct {
	id      string
	seq     int64
	version int64
}

func TestIntegrationC7OutageLosesNothingAndAcksNothingUncommitted(t *testing.T) {
	url := pgURL(t)
	freshSchema(t)
	u, err := neturl(url)
	if err != nil {
		t.Fatal(err)
	}
	proxy := newTCPProxy(t, u.Host)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	pg, err := store.Open(ctx, proxiedURL(t, url, proxy.addr()), 3)
	if err != nil {
		t.Fatalf("Open through the proxy: %v", err)
	}
	defer pg.Close()
	meeting := newMeetingID("c7")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatalf("EnsureMeeting: %v", err)
	}
	tr := store.NewTracker()
	tr.SetPersisted(meeting, 0)
	cfg := store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: 500 * time.Millisecond, MaxQueuedRows: 50000}
	f := store.NewFlusher(pg, tr, cfg, clock.Real{})
	// The checker is a direct connection (not through the proxy), used only inside Persisted.
	lis := &c7Listener{tracker: tr, meeting: meeting, check: lastSeqCheck(direct(t), meeting)}
	f.SetListener(lis)
	checker := direct(t)
	runCtx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- f.Run(runCtx) }()
	defer func() {
		stop()
		<-done
	}()

	// The writer: one commit of 5 rows every 10 ms for 14 s; versions climb so the latest row is known.
	var written []writtenRow
	var writtenMu sync.Mutex
	var seq atomic.Int64
	var overloadedSeen atomic.Bool
	writerDone := make(chan struct{})
	writerCtx, stopWriter := context.WithCancel(context.Background())
	go func() {
		defer close(writerDone)
		ticker := time.NewTicker(10 * time.Millisecond)
		defer ticker.Stop()
		n := 0
		for {
			select {
			case <-writerCtx.Done():
				return
			case <-ticker.C:
			}
			if f.Overloaded() {
				overloadedSeen.Store(true)
				continue
			}
			n++
			rows := make([]store.Row, 0, 5)
			var batch []writtenRow
			for i := 0; i < 5; i++ {
				s := seq.Add(1)
				// 200 distinct ids: every element is rewritten many times (the upsert path).
				id := fmt.Sprintf("e%d", (n*5+i)%200)
				version := s
				rows = append(rows, store.RowOf(model.Stored{
					Element: model.Element{
						"id": id, "type": "rectangle", "version": json.Number(fmt.Sprint(version)), "versionNonce": json.Number("1"),
						"isDeleted": false, "index": "a0", "seq": json.Number(fmt.Sprint(s)),
					},
					PageID: "pres-1/1", Seq: s, CreatedBy: "writer", UpdatedBy: "writer",
				}))
				batch = append(batch, writtenRow{id: id, seq: s, version: version})
			}
			if err := f.Write(store.PendingWrite{MeetingID: meeting, Seq: seq.Load(), Rows: rows}); err != nil {
				t.Errorf("Write: %v", err)
				return
			}
			writtenMu.Lock()
			written = append(written, batch...)
			writtenMu.Unlock()
		}
	}()

	time.Sleep(1500 * time.Millisecond)
	if len(lis.events()) == 0 {
		t.Fatalf("nothing persisted in 1.5 s before the outage: the store is not writing")
	}
	outageStart := time.Now()
	proxy.outage()
	const outage = 10 * time.Second
	var unhealthySeen, queuedSeen bool
	for time.Since(outageStart) < outage {
		time.Sleep(100 * time.Millisecond)
		if !f.Healthy() {
			unhealthySeen = true
		}
		if f.QueuedRows() > 0 {
			queuedSeen = true
		}
	}
	queuedAtEnd := f.QueuedRows()
	proxy.recover()
	outageEnd := time.Now()
	time.Sleep(2 * time.Second)
	stopWriter()
	<-writerDone

	drainCtx, dcancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer dcancel()
	if !f.Drain(drainCtx) {
		t.Fatalf("Drain did not empty the queue in 20 s: %d rows left", f.QueuedRows())
	}
	drained := time.Now()
	// Drain returns after the last flush's Persisted: the last write is reported by now.
	if ev := lis.events(); len(ev) == 0 || ev[len(ev)-1].seq != seq.Load() {
		t.Errorf("right after Drain the last Persisted is not the last write %d: %v", seq.Load(), ev[max(len(ev)-1, 0):])
	}

	// The outage happened.
	if !unhealthySeen {
		t.Errorf("Healthy never went false during the outage")
	}
	if !queuedSeen || queuedAtEnd == 0 {
		t.Errorf("rows did not queue up during the outage (at its end: %d)", queuedAtEnd)
	}
	if proxy.refused.Load() == 0 {
		t.Errorf("the proxy refused no connection: the store never tried to reconnect")
	}
	if overloadedSeen.Load() {
		t.Errorf("Overloaded went true with %d rows allowed", cfg.MaxQueuedRows)
	}
	// Nothing was reported Persisted while the proxy refused (after a short grace for a flush in flight).
	events := lis.events()
	for _, e := range events {
		if e.at.After(outageStart.Add(500*time.Millisecond)) && e.at.Before(outageEnd) {
			t.Errorf("Persisted(%d) at %v, during the outage (%v to %v)", e.seq, e.at.Sub(outageStart), 0*time.Second, outage)
			break
		}
	}
	// Persisted seqs climb, and the last one is the last write.
	var last int64
	for _, e := range events {
		if e.seq <= last {
			t.Errorf("Persisted %d after %d", e.seq, last)
		}
		last = e.seq
	}
	if last != seq.Load() {
		t.Errorf("last Persisted %d, last written %d", last, seq.Load())
	}
	if err := tr.WhenPersisted(ctx, meeting, seq.Load()); err != nil {
		t.Errorf("WhenPersisted(last): %v", err)
	}
	// Nothing acked before its COMMIT.
	for _, e := range lis.checkErrors() {
		t.Error(e)
	}
	// Every acked element is in Postgres afterwards, at its latest version.
	latest := map[string]writtenRow{}
	writtenMu.Lock()
	for _, w := range written {
		if w.seq <= last {
			latest[w.id] = w
		}
	}
	total := len(written)
	writtenMu.Unlock()
	rows, err := checker.Query(ctx, "SELECT element_id, seq, version FROM wb_element WHERE meeting_id = $1", meeting)
	if err != nil {
		t.Fatal(err)
	}
	inDB := map[string]writtenRow{}
	for rows.Next() {
		var r writtenRow
		if err := rows.Scan(&r.id, &r.seq, &r.version); err != nil {
			t.Fatal(err)
		}
		inDB[r.id] = r
	}
	rows.Close()
	for id, w := range latest {
		got, ok := inDB[id]
		if !ok {
			t.Errorf("%s (acked at seq %d) is not in Postgres", id, w.seq)
			continue
		}
		if got.seq != w.seq || got.version != w.version {
			t.Errorf("%s in Postgres at seq %d version %d, acked seq %d version %d", id, got.seq, got.version, w.seq, w.version)
		}
	}
	var lastSeq int64
	if err := checker.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", meeting).Scan(&lastSeq); err != nil {
		t.Fatal(err)
	}
	if lastSeq != seq.Load() {
		t.Errorf("last_seq %d, want %d", lastSeq, seq.Load())
	}
	// The queue drained and the store is healthy.
	if f.QueuedRows() != 0 || !f.Healthy() {
		t.Errorf("after Drain: %d rows queued, healthy %v", f.QueuedRows(), f.Healthy())
	}
	// storage-unavailable was sent once: one StorageFailed, naming the meeting.
	failures := lis.failures()
	if len(failures) != 1 {
		t.Errorf("StorageFailed called %d times over one outage, want 1: %v", len(failures), failures)
	} else if len(failures[0]) != 1 || failures[0][0] != meeting {
		t.Errorf("StorageFailed %v, want [%s]", failures[0], meeting)
	}
	t.Logf("wrote %d rows (%d seqs) with a %v outage; queued at its end %d; drained %v after recovery; proxy accepted %d, refused %d",
		total, seq.Load(), outage, queuedAtEnd, drained.Sub(outageEnd), proxy.accepted.Load(), proxy.refused.Load())
}

// TestIntegrationC7OverloadedDuringTheOutage: with a small maxQueuedRows the store says Overloaded while
// the outage lasts (the actor refuses the commit with storage-unavailable), and not after the recovery.
func TestIntegrationC7OverloadedDuringTheOutage(t *testing.T) {
	url := pgURL(t)
	freshSchema(t)
	u, err := neturl(url)
	if err != nil {
		t.Fatal(err)
	}
	proxy := newTCPProxy(t, u.Host)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	pg, err := store.Open(ctx, proxiedURL(t, url, proxy.addr()), 2)
	if err != nil {
		t.Fatalf("Open through the proxy: %v", err)
	}
	defer pg.Close()
	meeting := newMeetingID("c7o")
	if err := pg.EnsureMeeting(ctx, meeting); err != nil {
		t.Fatal(err)
	}
	tr := store.NewTracker()
	tr.SetPersisted(meeting, 0)
	cfg := store.FlusherConfig{FlushInterval: 20 * time.Millisecond, FlushMaxRows: 500, RetryDelay: 300 * time.Millisecond, MaxQueuedRows: 50}
	f := store.NewFlusher(pg, tr, cfg, clock.Real{})
	lis := &c7Listener{tracker: tr, meeting: meeting, check: lastSeqCheck(direct(t), meeting)}
	f.SetListener(lis)
	runCtx, stop := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- f.Run(runCtx) }()
	defer func() {
		stop()
		<-done
	}()
	var seq int64
	write := func(n int) {
		rows := make([]store.Row, 0, n)
		for i := 0; i < n; i++ {
			seq++
			rows = append(rows, store.RowOf(model.Stored{
				Element: model.Element{"id": fmt.Sprintf("o%d", seq), "version": json.Number("1"), "versionNonce": json.Number("1"), "isDeleted": false, "index": "a0"},
				PageID:  "pres-1/1", Seq: seq, CreatedBy: "writer", UpdatedBy: "writer",
			}))
		}
		if err := f.Write(store.PendingWrite{MeetingID: meeting, Seq: seq, Rows: rows}); err != nil {
			t.Fatalf("Write: %v", err)
		}
	}
	write(10)
	if err := tr.WhenPersisted(ctx, meeting, seq); err != nil {
		t.Fatal(err)
	}
	proxy.outage()
	// The next flush fails; from then on the rows pile up.
	write(10)
	deadline := time.Now().Add(5 * time.Second)
	for f.Healthy() && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if f.Healthy() {
		t.Fatalf("the store stayed healthy with the proxy cut")
	}
	// 10 rows of the failed flush and 50 more: 60, above the limit of 50.
	for i := 0; i < 5; i++ {
		write(10)
	}
	if !f.Overloaded() {
		t.Errorf("not Overloaded with %d rows queued and a limit of %d", f.QueuedRows(), cfg.MaxQueuedRows)
	}
	if n := f.QueuedRows(); n != 60 {
		t.Errorf("QueuedRows %d, want 60 (the failed flush's rows stay at the head)", n)
	}
	if len(lis.failures()) != 1 {
		t.Errorf("StorageFailed %v, want once", lis.failures())
	}
	time.Sleep(2 * time.Second)
	if len(lis.failures()) != 1 {
		t.Errorf("StorageFailed repeated on retries: %v", lis.failures())
	}
	if len(lis.events()) != 1 {
		t.Errorf("Persisted during the outage: %v", lis.events())
	}
	proxy.recover()
	if err := tr.WhenPersisted(ctx, meeting, seq); err != nil {
		t.Fatalf("WhenPersisted after the recovery: %v", err)
	}
	if f.Overloaded() || f.QueuedRows() != 0 || !f.Healthy() {
		t.Errorf("after the recovery: overloaded %v queued %d healthy %v", f.Overloaded(), f.QueuedRows(), f.Healthy())
	}
	var count int
	if err := direct(t).QueryRow(ctx, "SELECT count(*) FROM wb_element WHERE meeting_id = $1", meeting).Scan(&count); err != nil || int64(count) != seq {
		t.Errorf("%d rows in Postgres (%v), want %d", count, err, seq)
	}
	// A new outage tells the meeting again.
	proxy.outage()
	write(5)
	deadline = time.Now().Add(5 * time.Second)
	for len(lis.failures()) < 2 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if len(lis.failures()) != 2 {
		t.Errorf("a second outage: StorageFailed %v, want twice", lis.failures())
	}
	proxy.recover()
	if err := tr.WhenPersisted(ctx, meeting, seq); err != nil {
		t.Fatalf("WhenPersisted after the second recovery: %v", err)
	}
	for _, e := range lis.checkErrors() {
		t.Error(e)
	}
	if strings.Contains(fmt.Sprint(lis.failures()), "[]") {
		t.Errorf("an empty StorageFailed: %v", lis.failures())
	}
}

func neturl(raw string) (*url.URL, error) { return url.Parse(raw) }
