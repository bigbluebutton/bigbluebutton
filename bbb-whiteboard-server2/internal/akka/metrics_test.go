package akka_test

// The B5 families of the bridge: events by name and the pre-filter drops (subscriber), publishes
// by name and outcome and the queue depth (publisher), timeouts and coalesced joins (snapshotter).

import (
	"context"
	"errors"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/metrics"
)

// value is a series of the registry: a counter's value, or a histogram's count.
func value(t *testing.T, name string, labels map[string]string) float64 {
	t.Helper()
	got, err := metrics.Registry.Gather()
	if err != nil {
		t.Fatal(err)
	}
	for _, f := range got {
		if f.GetName() != name {
			continue
		}
	next:
		for _, m := range f.GetMetric() {
			if len(m.GetLabel()) != len(labels) {
				continue
			}
			for _, l := range m.GetLabel() {
				if labels[l.GetName()] != l.GetValue() {
					continue next
				}
			}
			if h := m.GetHistogram(); h != nil {
				return float64(h.GetSampleCount())
			}
			return m.GetCounter().GetValue()
		}
	}
	return 0
}

func TestSubscriberCountsEventsAndFiltered(t *testing.T) {
	sub, _, _, _ := newTestSubscriber(t)
	joined := map[string]string{"name": akka.UserJoined}
	other := map[string]string{"name": "other"}
	j0, o0 := value(t, "wb_akka_events_total", joined), value(t, "wb_akka_filtered_total", other)
	sub.Handle(akkaRaw(akka.UserJoined, "m1", `{"userId":"u1"}`))
	sub.Handle(akkaRaw("GetUsersMeetingRespMsg", "m1", `{"users":[]}`))
	sub.Handle(akkaRaw("UserJoinedVoiceConfToClientEvtMsg", "m1", `{}`))
	if d := value(t, "wb_akka_events_total", joined) - j0; d != 1 {
		t.Errorf("wb_akka_events_total{name=%s} grew by %v, want 1", akka.UserJoined, d)
	}
	if d := value(t, "wb_akka_filtered_total", other) - o0; d != 2 {
		t.Errorf("wb_akka_filtered_total{name=other} grew by %v, want 2", d)
	}
}

func TestPublisherCountsOutcomesAndQueueDepth(t *testing.T) {
	fail := errors.New("redis down")
	calls := 0
	p := akka.NewPublisher(func(ctx context.Context, channel string, payload []byte) error {
		calls++
		if calls == 2 {
			return fail
		}
		return nil
	}, "wbtest-metrics", 2, clock.NewFake(time.Unix(1700000000, 0)), discardLog())
	// The retries wait on the clock, which this test does not advance: off here, covered by
	// TestPublisherRetriesAFailedWrite.
	p.SetRetry(0, 0, 0)
	ok := map[string]string{"name": akka.Committed, "outcome": "ok"}
	failed := map[string]string{"name": akka.Committed, "outcome": "error"}
	dropped := map[string]string{"name": akka.Committed, "outcome": "dropped"}
	ok0, failed0, dropped0 := value(t, "wb_redis_publish_total", ok), value(t, "wb_redis_publish_total", failed), value(t, "wb_redis_publish_total", dropped)
	seconds0 := value(t, "wb_redis_publish_seconds", map[string]string{"name": akka.Committed})

	p.Publish(akka.Committed, "m1", map[string]int{"seq": 1})
	p.Publish(akka.Committed, "m1", map[string]int{"seq": 2})
	p.Publish(akka.Committed, "m1", map[string]int{"seq": 3}) // the queue holds 2
	if d := p.QueueDepth(); d != 2 {
		t.Errorf("QueueDepth %d, want 2", d)
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- p.Run(ctx) }()
	dctx, dcancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer dcancel()
	if !p.Drain(dctx) {
		t.Fatal("the queue did not drain")
	}
	cancel()
	<-done
	if d := p.QueueDepth(); d != 0 {
		t.Errorf("QueueDepth after the drain %d, want 0", d)
	}
	for _, c := range []struct {
		labels map[string]string
		before float64
		want   float64
	}{{ok, ok0, 1}, {failed, failed0, 1}, {dropped, dropped0, 1}} {
		if d := value(t, "wb_redis_publish_total", c.labels) - c.before; d != c.want {
			t.Errorf("wb_redis_publish_total%v grew by %v, want %v", c.labels, d, c.want)
		}
	}
	if d := value(t, "wb_redis_publish_seconds", map[string]string{"name": akka.Committed}) - seconds0; d != 2 {
		t.Errorf("wb_redis_publish_seconds{name=%s} grew by %v, want 2 (the written ones)", akka.Committed, d)
	}
}

func TestSnapshotterCountsCoalescedAndTimeouts(t *testing.T) {
	clk := clock.NewFake(time.Unix(1700000000, 0))
	pub := &fakePublisher{}
	ids := 0
	snaps := akka.NewSnapshotter(pub, time.Second, clk, func() string {
		ids++
		return "req-" + string(rune('0'+ids))
	})
	c0, t0 := value(t, "wb_akka_snapshot_coalesced_total", nil), value(t, "wb_akka_snapshot_timeouts_total", nil)
	errs := make(chan error, 3)
	for i := 0; i < 3; i++ {
		go func() {
			_, err := snaps.Request(context.Background(), "m1", false)
			errs <- err
		}()
	}
	waitFor(t, "the three requests to wait", func() bool {
		return value(t, "wb_akka_snapshot_coalesced_total", nil)-c0 == 2 && clk.Waiters() >= 1
	})
	clk.Advance(time.Second)
	for i := 0; i < 3; i++ {
		if err := <-errs; !errors.Is(err, akka.ErrSnapshotTimeout) {
			t.Errorf("request %d: %v, want ErrSnapshotTimeout", i, err)
		}
	}
	if d := value(t, "wb_akka_snapshot_timeouts_total", nil) - t0; d != 1 {
		t.Errorf("wb_akka_snapshot_timeouts_total grew by %v, want 1 (one request, three waiters)", d)
	}
}
