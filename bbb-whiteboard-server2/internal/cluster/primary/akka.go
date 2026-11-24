package primary

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"sync"
	"sync/atomic"
	"time"

	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/metrics"
)

// dropLogEvery bounds the warning about akka messages dropped while their processor is down.
const dropLogEvery = 5 * time.Second

var akkaFiltered = metrics.AkkaFiltered.WithLabelValues("other")

// Router sends each akka message that passes the name pre-filter, unchanged, to the processor of its
// meeting (B6-SPEC section 1 item 1). The processor parses it again and counts it
// (wb_akka_events_total); the filtered ones are counted here, as the single process's subscriber
// counts them.
type Router struct {
	processors int
	// send hands the raw message to processor j; false when it is down.
	send func(j int, raw []byte) bool
	clk  clock.Clock
	log  *slog.Logger

	mu       sync.Mutex
	dropped  int64
	loggedAt time.Time
}

// NewRouter routes over `processors` processors through send.
func NewRouter(processors int, send func(j int, raw []byte) bool, clk clock.Clock, log *slog.Logger) *Router {
	if clk == nil {
		clk = clock.Real{}
	}
	if log == nil {
		log = slog.Default()
	}
	return &Router{processors: processors, send: send, clk: clk, log: log}
}

// Handle is one raw message of the akka channel.
func (r *Router) Handle(raw []byte) {
	if _, ok := akka.PreFilter(raw); !ok {
		akkaFiltered.Inc()
		return
	}
	m, ok := akka.Parse(raw)
	if !ok {
		// The subscriber logs only what JSON.parse would have thrown on.
		if !json.Valid(raw) {
			r.log.Warn("unparsable message")
		}
		return
	}
	j := cluster.ProcessorOf(m.MeetingID, r.processors)
	if r.send(j, raw) {
		return
	}
	r.mu.Lock()
	r.dropped++
	now := r.clk.Now()
	log := r.loggedAt.IsZero() || now.Sub(r.loggedAt) >= dropLogEvery
	if log {
		r.loggedAt = now
	}
	dropped := r.dropped
	r.mu.Unlock()
	if log {
		r.log.Warn("akka events dropped, their processor is down", "child", cluster.WorkerName(cluster.RoleProcessor, j), "dropped", dropped, "meetingId", m.MeetingID)
	}
}

// Dropped is the messages dropped so far.
func (r *Router) Dropped() int64 {
	r.mu.Lock()
	defer r.mu.Unlock()
	return r.dropped
}

// subscribeBuffer is the Go channel between go-redis's reader and Subscribe (the subscriber's).
const subscribeBuffer = 1024

// Subscription is the primary's one subscription to redis.channels.subscribe.
type Subscription struct {
	rdb     *redis.Client
	channel string
	handle  func(raw []byte)
	log     *slog.Logger
	healthy atomic.Bool
}

// NewSubscription hands every message of channel to handle.
func NewSubscription(rdb *redis.Client, channel string, handle func(raw []byte), log *slog.Logger) *Subscription {
	return &Subscription{rdb: rdb, channel: channel, handle: handle, log: log}
}

// Run subscribes until ctx is done, as akka.Subscriber.Run does (go-redis reconnects by itself).
func (s *Subscription) Run(ctx context.Context) error {
	ps := s.rdb.Subscribe(ctx, s.channel)
	defer ps.Close()
	defer s.healthy.Store(false)
	ch := ps.ChannelWithSubscriptions(redis.WithChannelSize(subscribeBuffer))
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case msg, ok := <-ch:
			if !ok {
				return errors.New("akka: the subscription closed")
			}
			switch m := msg.(type) {
			case *redis.Subscription:
				s.healthy.Store(m.Kind == "subscribe")
				s.log.Info("subscription "+m.Kind, "channel", m.Channel)
			case *redis.Message:
				s.handle([]byte(m.Payload))
			}
		}
	}
}

// Healthy says the subscription is established.
func (s *Subscription) Healthy() bool { return s.healthy.Load() }
