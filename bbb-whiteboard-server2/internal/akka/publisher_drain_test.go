// Shutdown drain and health recovery of the publisher.
package akka_test

import (
	"context"
	"errors"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
)

// TestPublisherDrainWritesEverythingQueued: at shutdown the commits the store drain released are
// still in the queue; Drain returns only once Run wrote them all, so stopping Run after it loses none.
func TestPublisherDrainWritesEverythingQueued(t *testing.T) {
	const n = 300
	rec := &recorder{}
	slow := func(ctx context.Context, channel string, payload []byte) error {
		time.Sleep(50 * time.Microsecond) // a Redis round trip, so the queue is still full at Drain
		return rec.publish(ctx, channel, payload)
	}
	pub := akka.NewPublisher(slow, "wbtest-unit-pub", n, clock.Real{}, discardLog())
	for seq := int64(1); seq <= n; seq++ {
		pub.Publish(akka.Committed, "m1", commit("m1", seq))
	}
	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() { runDone <- pub.Run(ctx) }()

	dctx, dcancel := context.WithTimeout(context.Background(), waitTimeout)
	defer dcancel()
	if !pub.Drain(dctx) {
		t.Fatalf("Drain returned false with %d of %d written", rec.count(), n)
	}
	cancel()
	<-runDone
	if got := rec.count(); got != n {
		t.Fatalf("%d payloads written before Run stopped, want %d", got, n)
	}
	for i, raw := range rec.all() {
		if _, seq := committedSeq(t, raw); seq != int64(i+1) {
			t.Fatalf("payload %d has seq %d, want %d", i, seq, i+1)
		}
	}
}

// TestPublisherDrainBounds: nothing queued returns at once; failed and dropped payloads do not keep
// Drain waiting; without Run the context bounds it.
func TestPublisherDrainBounds(t *testing.T) {
	rec := &recorder{fail: func(int, []byte) error { return errors.New("redis: connection refused") }}
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", 1, clock.Real{}, discardLog())
	pub.SetRetry(0, 0, 0) // one attempt per message: a given-up write ends its pending
	if !pub.Drain(context.Background()) {
		t.Fatal("Drain of an empty publisher returned false")
	}
	pub.Publish(akka.Committed, "m1", commit("m1", 1))
	pub.Publish(akka.Committed, "m1", commit("m1", 2)) // dropped: the queue holds one
	ctx, cancel := context.WithTimeout(context.Background(), settleTime)
	defer cancel()
	if pub.Drain(ctx) {
		t.Fatal("Drain returned true with a payload queued and Run not running")
	}

	rctx, rcancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() { runDone <- pub.Run(rctx) }()
	defer func() { rcancel(); <-runDone }()
	dctx, dcancel := context.WithTimeout(context.Background(), waitTimeout)
	defer dcancel()
	if !pub.Drain(dctx) {
		t.Fatal("Drain waited past a failed write")
	}
	if rec.count() != 1 || pub.Dropped() != 1 {
		t.Errorf("%d written, %d dropped, want 1 and 1", rec.count(), pub.Dropped())
	}
}

// TestPublisherHealthyAgainWithoutPublish: after a failed write Healthy is false; once Redis answers
// a ping again it is true, without waiting for the next commit (an idle server must not report
// Redis down for good after a short outage).
func TestPublisherHealthyAgainWithoutPublish(t *testing.T) {
	const every = 2 * time.Second
	clk := clock.NewFake(time.Unix(1700000000, 0))
	var down atomic.Bool
	down.Store(true)
	var pings atomic.Int32
	rec := &recorder{fail: func(int, []byte) error { return errors.New("redis: connection refused") }}
	pub := akka.NewPublisher(rec.publish, "wbtest-unit-pub", 10, clk, discardLog())
	// One attempt: the retries would wait on the fake clock, which this test advances for the pings.
	pub.SetRetry(0, 0, 0)
	pub.SetPing(func(context.Context) error {
		pings.Add(1)
		if down.Load() {
			return errors.New("redis: connection refused")
		}
		return nil
	}, every)
	ctx, cancel := context.WithCancel(context.Background())
	runDone := make(chan error, 1)
	go func() { runDone <- pub.Run(ctx) }()
	defer func() { cancel(); <-runDone }()

	waitFor(t, "Run's ping ticker", func() bool { return clk.Waiters() >= 1 })
	clk.Advance(every)
	time.Sleep(settleTime)
	if pings.Load() != 0 {
		t.Errorf("pinged %d times while healthy, want 0", pings.Load())
	}

	pub.Publish(akka.Committed, "m1", commit("m1", 1))
	waitFor(t, "Healthy() false after the failed write", func() bool { return !pub.Healthy() })
	clk.Advance(every)
	waitFor(t, "a ping while unhealthy", func() bool { return pings.Load() >= 1 })
	time.Sleep(settleTime)
	if pub.Healthy() {
		t.Fatal("Healthy() true while the ping fails")
	}
	down.Store(false)
	clk.Advance(every)
	waitFor(t, "Healthy() true after a ping answered", pub.Healthy)
	if rec.count() != 1 {
		t.Errorf("%d writes, want 1 (the ping is not a publish)", rec.count())
	}
}
