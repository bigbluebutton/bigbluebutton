package main

// The single process (cluster.edges 0): everything of B5 in one process.

import (
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"

	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/loopback"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/store"
	"bbb-whiteboard-server2/internal/telemetry"
)

const (
	// publishQueue is how many akka-apps messages wait for Redis before new ones are dropped.
	publishQueue = 65536
	// persistWait bounds the loopback's wait for a loaded meeting's writes.
	persistWait = 5 * time.Second
	// The shutdown budget of each step (index.ts shutdown: 3 s for the sockets, 20 s for the drain,
	// under systemd's 90 s default). The unit stops with TimeoutStopSec=20 (B4B5-SPEC 2 item 4), so
	// the drain gets 15 s: the whole shutdown ends before SIGKILL.
	socketsDrain = 3 * time.Second
	storeDrain   = 15 * time.Second
	publishGrace = 500 * time.Millisecond
)

// newUUID is a random (version 4) UUID, the requestId of a snapshot request (randomUUID of Node).
func newUUID() string {
	var b [16]byte
	_, _ = rand.Read(b[:])
	b[6] = b[6]&0x0f | 0x40
	b[8] = b[8]&0x3f | 0x80
	return fmt.Sprintf("%x-%x-%x-%x-%x", b[0:4], b[4:6], b[6:8], b[8:10], b[10:16])
}

// health is what /health reads.
type health struct {
	pg   *store.PG
	fl   *store.Flusher
	pub  *akka.RedisPublisher
	sub  *akka.Subscriber
	reg  *meeting.Registry
	gw   *gateway.Server
	ping time.Duration
}

func (h health) StorageHealthy() bool { return h.fl.Healthy() }
func (h health) Ping(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, h.ping)
	defer cancel()
	return h.pg.Ping(ctx)
}
func (h health) RedisHealthy() bool { return h.pub.Healthy() && h.sub.Healthy() }
func (h health) Meetings() int      { return h.reg.Meetings() }
func (h health) Connections() int   { return h.reg.Peers() }

func runSingle(cfg *config.Config, log *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	clk := clock.Real{}
	// The output protocol (B4): a typo in the lifecycle override must not refuse every socket; the
	// connection life then stays off (server.ts).
	if _, problems := meeting.ProtocolOptionsFrom(cfg); len(problems) > 0 {
		log.Error("invalid lifecycle settings, the connection life stays off", "problems", problems)
	}

	pg, err := store.Open(ctx, cfg.PostgresURL(), cfg.Postgres.PoolSize)
	if err != nil {
		return fmt.Errorf("postgres: %w", err)
	}
	defer pg.Close()
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}
	tracker := store.NewTracker()
	flusher := store.NewFlusher(pg, tracker, store.FlusherConfigFrom(cfg), clk)
	st := store.Store{PG: pg, Flusher: flusher, Tracker: tracker}

	ropts := &redis.Options{Addr: cfg.RedisAddr()}
	if cfg.Redis.Password != nil {
		ropts.Password = *cfg.Redis.Password
	}
	rdb := redis.NewClient(ropts)
	defer rdb.Close()
	pub := akka.NewPublisher(func(ctx context.Context, channel string, payload []byte) error {
		return rdb.Publish(ctx, channel, payload).Err()
	}, cfg.Redis.Channels.Publish, publishQueue, clk, log.With("component", "publisher"))
	snapshotTimeout := time.Duration(cfg.Server.SnapshotTimeoutMs) * time.Millisecond
	snaps := akka.NewSnapshotter(pub, snapshotTimeout, clk, newUUID)

	reg := meeting.NewRegistry(meeting.OptionsFrom(cfg), meeting.Deps{
		Store: st, Snapshots: snaps, Publisher: pub, Clock: clk, Log: log.With("component", "meetings"),
	})
	flusher.SetListener(reg)
	sub := akka.NewSubscriber(rdb, cfg.Redis.Channels.Subscribe, snaps, reg, log.With("component", "subscriber"))
	gw := gateway.NewServer(gateway.OptionsFrom(cfg), reg, clk, log.With("component", "connection"))
	lb := loopback.NewHandler(loopback.Options{PersistWait: persistWait}, pg, reg,
		health{pg: pg, fl: flusher, pub: pub, sub: sub, reg: reg, gw: gw, ping: 2 * time.Second}, log.With("component", "http"))
	obs := observability(cfg, log, os.Stdout, metrics.Sources{
		Sockets: gw.Census, Meetings: reg.Census, Store: st.Census, AkkaPublishQueueDepth: pub.QueueDepth,
	}, func() telemetry.Gauges {
		m := reg.Census()
		return telemetry.Gauges{
			Connections: gw.Connections(), Boards: m.Boards, Elements: m.Elements, WriteQueueRows: flusher.QueuedRows(),
			SocketBufferedMaxKb: bufferedKb(gw.MaxQueued()), Sockets: gw.States(),
		}
	})
	srv := &http.Server{Handler: gw.Handler(obs.Wrap(lb)), ReadHeaderTimeout: 10 * time.Second}

	ln, err := net.Listen("tcp", cfg.ListenAddr())
	if err != nil {
		return err
	}

	// Each part stops with its own context, in the shutdown order below.
	var wg sync.WaitGroup
	start := func(name string, f func(context.Context) error) context.CancelFunc {
		c, cancel := context.WithCancel(context.Background())
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := f(c); err != nil && !errors.Is(err, context.Canceled) {
				log.Error("stopped", "part", name, "error", err.Error())
			}
		}()
		return cancel
	}
	stopFlusher := start("flusher", flusher.Run)
	stopPublisher := start("publisher", pub.Run)
	stopSubscriber := start("subscriber", sub.Run)
	stopMeetings := start("meetings", reg.Run)
	stopHeartbeat := start("heartbeat", gw.Run)
	stopTelemetry := start("telemetry", obs.Run)
	stopPurge := start("purge", func(c context.Context) error {
		return purge(c, pg, cfg, log)
	})
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	log.Info("listening", "addr", ln.Addr().String())

	select {
	case <-ctx.Done():
	case err := <-served:
		log.Error("http server stopped", "error", err.Error())
	}
	stop()

	log.Info("draining before exit", "connections", gw.Connections(), "writeQueueRows", flusher.QueuedRows())
	closeSockets(srv, gw, socketsDrain)
	stopSubscriber()
	stopHeartbeat()
	stopPurge()
	stopTelemetry()
	dctx, cancel := context.WithTimeout(context.Background(), storeDrain)
	flushed := flusher.Drain(dctx)
	cancel()
	// The actors release (and publish) what the drain committed before they stop.
	time.Sleep(publishGrace)
	stopMeetings()
	stopPublisher()
	stopFlusher()
	wg.Wait()
	log.Info("drained", "flushed", flushed, "writeQueueRows", flusher.QueuedRows())
	return nil
}

// bufferedKb is Math.round(bytes / 1024) of index.ts (socketBufferedMaxKb).
func bufferedKb(bytes int64) int64 { return (bytes + 512) / 1024 }

// closeSockets is server.close() then drainSockets of index.ts: the listener stops and the open
// requests may finish while every socket is closed with 1012, both within budget. They run side by
// side: a loopback request waiting for a write must not eat the sockets' time, or they would be cut
// without their close frame.
func closeSockets(srv *http.Server, gw *gateway.Server, budget time.Duration) {
	ctx, cancel := context.WithTimeout(context.Background(), budget)
	defer cancel()
	served := make(chan struct{})
	go func() {
		defer close(served)
		_ = srv.Shutdown(ctx)
	}()
	_ = gw.Shutdown(ctx, meeting.CloseRestart, "restart")
	<-served
}

// purge deletes the ended meetings past persistence.purgeAfterMinutes (index.ts setInterval).
func purge(ctx context.Context, pg *store.PG, cfg *config.Config, log *slog.Logger) error {
	every := time.Duration(cfg.Persistence.PurgeIntervalSeconds) * time.Second
	after := time.Duration(cfg.Persistence.PurgeAfterMinutes) * time.Minute
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
			n, err := pg.PurgeEnded(ctx, after)
			if err != nil {
				log.Error("purge failed", "error", err.Error())
			} else if n > 0 {
				log.Info("purged ended meetings", "count", n)
			}
		}
	}
}
