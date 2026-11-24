// The envelope of src/redis/clients.ts publish() and the ordered publisher: one FIFO queue, so the
// seq order of a meeting's commits holds on Redis; a full queue drops; a failed write is retried a
// bounded number of times, the messages behind it waiting.
package akka_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
)

// TestEnvelopeMatchesNode: the expected strings are what JSON.stringify of clients.ts publish()
// writes for the same name, meeting id, body and Date.now() (Node 20). Only the timestamp is injected.
func TestEnvelopeMatchesNode(t *testing.T) {
	tests := []struct {
		label     string
		name      string
		meetingID string
		body      any
		ts        int64
		want      string
	}{
		{
			"a commit",
			akka.Committed, "m-1",
			akka.CommittedBody{PageID: "p/1", UserID: "u1", Seq: 7, Elements: []json.RawMessage{
				json.RawMessage(`{"id":"a","type":"rectangle","x":1.5,"customData":{"bbb":{"kind":"poll-result"}}}`),
			}},
			1700000000123,
			`{"envelope":{"name":"WhiteboardElementsCommittedEvtMsg","routing":{"sender":"bbb-whiteboard-server"},"timestamp":1700000000123},"core":{"header":{"name":"WhiteboardElementsCommittedEvtMsg","meetingId":"m-1"},"body":{"pageId":"p/1","userId":"u1","seq":7,"elements":[{"id":"a","type":"rectangle","x":1.5,"customData":{"bbb":{"kind":"poll-result"}}}]}}}`,
		},
		{
			"a snapshot request",
			akka.SnapshotReq, "abc123-1700000000000",
			akka.SnapshotReqBody{RequestID: "0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"},
			1,
			`{"envelope":{"name":"WhiteboardAccessSnapshotReqMsg","routing":{"sender":"bbb-whiteboard-server"},"timestamp":1},"core":{"header":{"name":"WhiteboardAccessSnapshotReqMsg","meetingId":"abc123-1700000000000"},"body":{"requestId":"0f1e2d3c-4b5a-6978-8796-a5b4c3d2e1f0"}}}`,
		},
		{
			"no HTML escaping, UTF-8 as is, an empty elements list, the largest safe integer",
			akka.Committed, "m<&>\u00e9",
			akka.CommittedBody{PageID: "p/2", UserID: "<script>&\u00e9\u4e2d\U0001f600", Seq: 9007199254740991, Elements: []json.RawMessage{}},
			0,
			`{"envelope":{"name":"WhiteboardElementsCommittedEvtMsg","routing":{"sender":"bbb-whiteboard-server"},"timestamp":0},"core":{"header":{"name":"WhiteboardElementsCommittedEvtMsg","meetingId":"m<&>` + "\u00e9" + `"},"body":{"pageId":"p/2","userId":"<script>&` + "\u00e9\u4e2d\U0001f600" + `","seq":9007199254740991,"elements":[]}}}`,
		},
		{
			"a map body keeps JSON.stringify's escapes of control characters and quotes",
			akka.SnapshotReq, "m",
			map[string]any{"requestId": "a\"b\\c\n\t\u0001"},
			42,
			`{"envelope":{"name":"WhiteboardAccessSnapshotReqMsg","routing":{"sender":"bbb-whiteboard-server"},"timestamp":42},"core":{"header":{"name":"WhiteboardAccessSnapshotReqMsg","meetingId":"m"},"body":{"requestId":"a\"b\\c\n\t\u0001"}}}`,
		},
	}
	for _, tc := range tests {
		got := akka.Envelope(tc.name, tc.meetingID, tc.body, tc.ts)
		if string(got) != tc.want {
			t.Errorf("%s:\n got %s\nwant %s", tc.label, got, tc.want)
		}
	}
}

func newTestPublisher(t *testing.T, rec *recorder, queueSize int, clk clock.Clock, setup ...func(*akka.RedisPublisher)) (*akka.RedisPublisher, func()) {
	t.Helper()
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", queueSize, clk, discardLog())
	for _, f := range setup {
		f(pub)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- pub.Run(ctx) }()
	stop := func() {
		cancel()
		select {
		case <-done:
		case <-time.After(waitTimeout):
			t.Error("Run did not return after its context was cancelled")
		}
	}
	return pub, stop
}

func commit(meetingID string, seq int64) akka.CommittedBody {
	return akka.CommittedBody{PageID: "p/1", UserID: "u", Seq: seq, Elements: []json.RawMessage{}}
}

func TestPublisherFIFOAndChannel(t *testing.T) {
	rec := &recorder{}
	pub, stop := newTestPublisher(t, rec, 1000, clock.NewFake(time.Unix(1700000000, 0)))
	defer stop()
	if !pub.Healthy() {
		t.Error("Healthy() false before the first write")
	}
	const n = 200
	for seq := int64(1); seq <= n; seq++ {
		pub.Publish(akka.Committed, "m1", commit("m1", seq))
	}
	waitFor(t, "200 payloads", func() bool { return rec.count() >= n })
	payloads := rec.all()
	if len(payloads) != n {
		t.Fatalf("%d payloads written, want %d", len(payloads), n)
	}
	for i, raw := range payloads {
		meeting, seq := committedSeq(t, raw)
		if meeting != "m1" || seq != int64(i+1) {
			t.Fatalf("payload %d is %s seq %d, want m1 seq %d", i, meeting, seq, i+1)
		}
		e := decodeEnvelope(t, raw)
		if e.Envelope.Name != akka.Committed || e.Core.Header.Name != akka.Committed || e.Envelope.Routing.Sender != akka.Sender {
			t.Fatalf("payload %d envelope %+v", i, e)
		}
	}
	for i, ch := range rec.channelsSeen() {
		if ch != "wbtest-unit-pub" {
			t.Fatalf("payload %d went to channel %q", i, ch)
		}
	}
	if pub.Dropped() != 0 {
		t.Errorf("Dropped() = %d, want 0", pub.Dropped())
	}
	if !pub.Healthy() {
		t.Error("Healthy() false after successful writes")
	}
}

// TestPublisherOrderPerMeetingUnderConcurrency: several actors publish at once; each meeting's
// commits leave in its seq order (the interleaving between meetings is free).
func TestPublisherOrderPerMeetingUnderConcurrency(t *testing.T) {
	rec := &recorder{}
	const meetings, perMeeting = 8, 250
	pub, stop := newTestPublisher(t, rec, meetings*perMeeting, clock.Real{})
	defer stop()

	var wg sync.WaitGroup
	start := make(chan struct{})
	for m := 0; m < meetings; m++ {
		wg.Add(1)
		go func(meetingID string) {
			defer wg.Done()
			<-start
			for seq := int64(1); seq <= perMeeting; seq++ {
				pub.Publish(akka.Committed, meetingID, commit(meetingID, seq))
			}
		}(fmt.Sprintf("m%d", m))
	}
	close(start)
	wg.Wait()
	waitFor(t, "every payload", func() bool { return rec.count() >= meetings*perMeeting })
	if pub.Dropped() != 0 {
		t.Fatalf("Dropped() = %d with a queue of %d for %d messages", pub.Dropped(), meetings*perMeeting, meetings*perMeeting)
	}
	next := map[string]int64{}
	for i, raw := range rec.all() {
		meeting, seq := committedSeq(t, raw)
		if want := next[meeting] + 1; seq != want {
			t.Fatalf("payload %d: %s seq %d after seq %d, want %d", i, meeting, seq, next[meeting], want)
		}
		next[meeting]++
	}
	if len(next) != meetings {
		t.Fatalf("%d meetings seen, want %d", len(next), meetings)
	}
}

// TestPublisherTimestampIsTheClockAtPublish: envelope.timestamp is Date.now() of the Publish call,
// not of the write.
func TestPublisherTimestampIsTheClockAtPublish(t *testing.T) {
	rec := &recorder{}
	start := time.Date(2026, 10, 26, 12, 0, 0, 123_000_000, time.UTC)
	clk := clock.NewFake(start)
	pub, stop := newTestPublisher(t, rec, 10, clk)
	defer stop()

	pub.Publish(akka.SnapshotReq, "m1", akka.SnapshotReqBody{RequestID: "r1"})
	clk.Advance(1500 * time.Millisecond)
	pub.Publish(akka.SnapshotReq, "m1", akka.SnapshotReqBody{RequestID: "r2"})
	waitFor(t, "two payloads", func() bool { return rec.count() >= 2 })
	payloads := rec.all()
	for i, want := range []int64{start.UnixMilli(), start.UnixMilli() + 1500} {
		if got := decodeEnvelope(t, payloads[i]).Envelope.Timestamp; got != want {
			t.Errorf("payload %d timestamp %d, want %d", i, got, want)
		}
	}
	want := akka.Envelope(akka.SnapshotReq, "m1", akka.SnapshotReqBody{RequestID: "r1"}, start.UnixMilli())
	if string(payloads[0]) != string(want) {
		t.Errorf("payload 0\n got %s\nwant %s", payloads[0], want)
	}
}

// TestPublisherDropsWhenFull: Publish never blocks; with the queue full the new message is dropped
// and counted, the queued ones still leave in order.
func TestPublisherDropsWhenFull(t *testing.T) {
	rec := &recorder{}
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", 2, clock.Real{}, discardLog())
	// Run is not started yet: nothing drains the queue.
	done := make(chan struct{})
	go func() {
		defer close(done)
		for seq := int64(1); seq <= 5; seq++ {
			pub.Publish(akka.Committed, "m1", commit("m1", seq))
		}
	}()
	select {
	case <-done:
	case <-time.After(waitTimeout):
		t.Fatal("Publish blocked on a full queue")
	}
	if got := pub.Dropped(); got != 3 {
		t.Errorf("Dropped() = %d after 5 publishes on a queue of 2, want 3", got)
	}

	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() { runDone <- pub.Run(ctx) }()
	defer func() {
		cancel()
		select {
		case <-runDone:
		case <-time.After(waitTimeout):
			t.Error("Run did not return")
		}
	}()
	waitFor(t, "the two queued payloads", func() bool { return rec.count() >= 2 })
	pub.Publish(akka.Committed, "m1", commit("m1", 6))
	waitFor(t, "the payload after the drain", func() bool { return rec.count() >= 3 })
	time.Sleep(settleTime)
	var seqs []int64
	for _, raw := range rec.all() {
		_, seq := committedSeq(t, raw)
		seqs = append(seqs, seq)
	}
	if len(seqs) != 3 || seqs[0] != 1 || seqs[1] != 2 || seqs[2] != 6 {
		t.Errorf("written seqs %v, want [1 2 6] (the oldest stay, the newest are dropped)", seqs)
	}
	if got := pub.Dropped(); got != 3 {
		t.Errorf("Dropped() = %d after the drain, want still 3", got)
	}
}

// TestPublisherFailedWriteIsDroppedWithoutRetries: with the retries off, a write error is logged and
// the message dropped; Healthy follows the last write.
func TestPublisherFailedWriteIsDroppedWithoutRetries(t *testing.T) {
	rec := &recorder{}
	rec.fail = func(call int, payload []byte) error {
		if _, seq := committedSeq(t, payload); seq == 2 {
			return errors.New("redis: connection refused")
		}
		return nil
	}
	pub, stop := newTestPublisher(t, rec, 10, clock.Real{}, func(p *akka.RedisPublisher) { p.SetRetry(0, 0, 0) })
	defer stop()

	pub.Publish(akka.Committed, "m1", commit("m1", 1))
	waitFor(t, "seq 1 written", func() bool { return rec.count() >= 1 })
	if !pub.Healthy() {
		t.Error("Healthy() false after a successful write")
	}
	pub.Publish(akka.Committed, "m1", commit("m1", 2))
	waitFor(t, "seq 2 attempted", func() bool { return rec.count() >= 2 })
	waitFor(t, "Healthy() false after the failed write", func() bool { return !pub.Healthy() })
	pub.Publish(akka.Committed, "m1", commit("m1", 3))
	waitFor(t, "seq 3 written", func() bool { return rec.count() >= 3 })
	waitFor(t, "Healthy() true after the next successful write", func() bool { return pub.Healthy() })
	time.Sleep(settleTime)
	var seqs []int64
	for _, raw := range rec.all() {
		_, seq := committedSeq(t, raw)
		seqs = append(seqs, seq)
	}
	if len(seqs) != 3 || seqs[0] != 1 || seqs[1] != 2 || seqs[2] != 3 {
		t.Errorf("write attempts %v, want [1 2 3] (no retry of the failed one)", seqs)
	}
	if pub.Dropped() != 0 {
		t.Errorf("Dropped() = %d, want 0 (a failed write is not a full queue)", pub.Dropped())
	}
}

// TestPublisherRetriesAFailedWrite: a write that fails twice is tried again after the backoff and
// lands; the messages behind it wait, so the order on Redis is the Publish order. Each failed attempt
// is counted as wb_redis_publish_total{outcome="retry"}, the message once as ok.
func TestPublisherRetriesAFailedWrite(t *testing.T) {
	rec := &recorder{}
	failures := 0
	rec.fail = func(call int, payload []byte) error {
		if _, seq := committedSeq(t, payload); seq == 2 && failures < 2 {
			failures++
			return errors.New("redis: connection reset")
		}
		return nil
	}
	retry := map[string]string{"name": akka.Committed, "outcome": "retry"}
	ok := map[string]string{"name": akka.Committed, "outcome": "ok"}
	failed := map[string]string{"name": akka.Committed, "outcome": "error"}
	retry0, ok0, failed0 := value(t, "wb_redis_publish_total", retry), value(t, "wb_redis_publish_total", ok), value(t, "wb_redis_publish_total", failed)
	pub, stop := newTestPublisher(t, rec, 10, clock.Real{}, func(p *akka.RedisPublisher) { p.SetRetry(3, 5*time.Millisecond, 20*time.Millisecond) })
	defer stop()
	for seq := int64(1); seq <= 3; seq++ {
		pub.Publish(akka.Committed, "m1", commit("m1", seq))
	}
	waitFor(t, "five attempts", func() bool { return rec.count() >= 5 })
	time.Sleep(settleTime)
	var seqs []int64
	for _, raw := range rec.all() {
		_, seq := committedSeq(t, raw)
		seqs = append(seqs, seq)
	}
	if fmt.Sprint(seqs) != "[1 2 2 2 3]" {
		t.Fatalf("write attempts %v, want [1 2 2 2 3] (seq 2 retried twice, seq 3 after it)", seqs)
	}
	if !pub.Healthy() {
		t.Error("Healthy() false after the retried write landed")
	}
	if d := value(t, "wb_redis_publish_total", retry) - retry0; d != 2 {
		t.Errorf("outcome retry grew by %v, want 2", d)
	}
	if d := value(t, "wb_redis_publish_total", ok) - ok0; d != 3 {
		t.Errorf("outcome ok grew by %v, want 3", d)
	}
	if d := value(t, "wb_redis_publish_total", failed) - failed0; d != 0 {
		t.Errorf("outcome error grew by %v, want 0", d)
	}
}

// TestPublisherGivesUpAfterTheRetries: a write that keeps failing is tried 1 + retries times, with
// waits that double up to the cap, then given up (outcome error); the next message goes on.
func TestPublisherGivesUpAfterTheRetries(t *testing.T) {
	rec := &recorder{}
	var mu sync.Mutex
	var at []time.Time
	rec.fail = func(call int, payload []byte) error {
		if _, seq := committedSeq(t, payload); seq == 1 {
			mu.Lock()
			at = append(at, time.Now())
			mu.Unlock()
			return errors.New("redis: connection refused")
		}
		return nil
	}
	failed := map[string]string{"name": akka.Committed, "outcome": "error"}
	retry := map[string]string{"name": akka.Committed, "outcome": "retry"}
	failed0, retry0 := value(t, "wb_redis_publish_total", failed), value(t, "wb_redis_publish_total", retry)
	const base, maxWait = 20 * time.Millisecond, 40 * time.Millisecond
	pub, stop := newTestPublisher(t, rec, 10, clock.Real{}, func(p *akka.RedisPublisher) { p.SetRetry(3, base, maxWait) })
	defer stop()
	pub.Publish(akka.Committed, "m1", commit("m1", 1))
	pub.Publish(akka.Committed, "m1", commit("m1", 2))
	waitFor(t, "four attempts of seq 1 and seq 2", func() bool { return rec.count() >= 5 })
	time.Sleep(settleTime)
	var seqs []int64
	for _, raw := range rec.all() {
		_, seq := committedSeq(t, raw)
		seqs = append(seqs, seq)
	}
	if fmt.Sprint(seqs) != "[1 1 1 1 2]" {
		t.Fatalf("write attempts %v, want [1 1 1 1 2] (1 + 3 retries, then the next message)", seqs)
	}
	mu.Lock()
	defer mu.Unlock()
	// The waits are base, 2 x base and the cap: never below them.
	for i, want := range []time.Duration{base, 2 * base, maxWait} {
		if got := at[i+1].Sub(at[i]); got < want {
			t.Errorf("wait %d was %v, want at least %v", i+1, got, want)
		}
	}
	if d := value(t, "wb_redis_publish_total", failed) - failed0; d != 1 {
		t.Errorf("outcome error grew by %v, want 1 (the message given up)", d)
	}
	if d := value(t, "wb_redis_publish_total", retry) - retry0; d != 3 {
		t.Errorf("outcome retry grew by %v, want 3", d)
	}
}

// TestPublisherRetryStopsWithContext: Run does not wait out the backoff once its context ends.
func TestPublisherRetryStopsWithContext(t *testing.T) {
	rec := &recorder{}
	rec.fail = func(int, []byte) error { return errors.New("redis: down") }
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", 10, clock.Real{}, discardLog())
	pub.SetRetry(5, time.Hour, time.Hour)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- pub.Run(ctx) }()
	pub.Publish(akka.Committed, "m1", commit("m1", 1))
	waitFor(t, "the first attempt", func() bool { return rec.count() >= 1 })
	cancel()
	select {
	case <-done:
	case <-time.After(waitTimeout):
		t.Fatal("Run waited out the backoff after cancel")
	}
}

func TestPublisherRunStopsWithContext(t *testing.T) {
	rec := &recorder{}
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", 10, clock.Real{}, discardLog())
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- pub.Run(ctx) }()
	cancel()
	select {
	case <-done:
	case <-time.After(waitTimeout):
		t.Fatal("Run did not return after cancel")
	}
}
