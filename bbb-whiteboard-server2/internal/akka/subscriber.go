package akka

import (
	"context"
	"errors"
	"log/slog"
	"sync/atomic"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/metrics"
)

// The counters of the handled names and of the filtered messages, resolved once.
var (
	akkaEvents = func() map[string]prometheus.Counter {
		m := make(map[string]prometheus.Counter, len(Handled))
		for _, name := range Handled {
			m[name] = metrics.AkkaEvents.WithLabelValues(name)
		}
		return m
	}()
	akkaFiltered = metrics.AkkaFiltered.WithLabelValues("other")
)

// Router receives every parsed message but the snapshot responses. The meeting registry implements
// it: a meeting this process has not loaded is ignored. Called on the subscriber goroutine; it may
// wait for a meeting's mailbox up to a bound (2 s), never longer.
type Router interface {
	Route(m Message)
}

// Subscriber is the one subscription to redis.channels.subscribe.
type Subscriber struct {
	rdb     *redis.Client
	channel string
	snaps   *Snapshotter
	router  Router
	log     *slog.Logger
	healthy atomic.Bool
}

// NewSubscriber routes the messages of channel: snapshot responses to snaps, the others to router.
func NewSubscriber(rdb *redis.Client, channel string, snaps *Snapshotter, router Router, log *slog.Logger) *Subscriber {
	return &Subscriber{rdb: rdb, channel: channel, snaps: snaps, router: router, log: log}
}

// Handle is one raw message of the channel: Parse; a SnapshotResp goes to Snapshotter.Resolve, the
// others to Router.Route; dropped messages are never parsed past PreFilter. Exported so unit tests
// drive the routing without Redis.
func (s *Subscriber) Handle(raw []byte) {
	if _, ok := PreFilter(raw); !ok {
		akkaFiltered.Inc()
		return
	}
	m, invalid, ok := parse(raw)
	if !ok {
		if invalid {
			s.log.Warn("unparsable message")
		}
		return
	}
	if c := akkaEvents[m.Name]; c != nil {
		c.Inc()
	}
	if m.Name == SnapshotResp {
		if !s.snaps.Resolve(m) {
			s.log.Debug("snapshot response without a request", "meetingId", m.MeetingID)
		}
		return
	}
	s.router.Route(m)
}

// subscribeBuffer is the Go channel between go-redis's reader and Run: Route may wait for a mailbox,
// so a burst of events is held here rather than dropped by go-redis after its one minute.
const subscribeBuffer = 1024

// Run subscribes and handles messages until ctx is done, then returns ctx.Err(); go-redis reconnects
// and re-subscribes by itself.
func (s *Subscriber) Run(ctx context.Context) error {
	ps := s.rdb.Subscribe(ctx, s.channel)
	defer ps.Close()
	defer s.healthy.Store(false)
	// With the subscription confirmations in the stream, a re-subscription after a reconnect shows
	// up as a new "subscribe".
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
				up := m.Kind == "subscribe"
				s.healthy.Store(up)
				s.log.Info("subscription "+m.Kind, "channel", m.Channel)
			case *redis.Message:
				s.Handle([]byte(m.Payload))
			}
		}
	}
}

// Healthy says the subscription is established (redisHealthy's subscriber half).
func (s *Subscriber) Healthy() bool { return s.healthy.Load() }
