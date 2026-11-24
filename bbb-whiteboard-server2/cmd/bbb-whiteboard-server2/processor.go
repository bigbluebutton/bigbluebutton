package main

// A processor of a cluster (B6-SPEC section 1 item 2): everything of the single process except the
// listener, the akka subscription, the migrations and the purge. Its sockets are the edges' sockets,
// adopted by the gateway as remote.Conns over the channel each edge opens to <socketDir>/p<j>.sock.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"os"
	"os/signal"
	"sort"
	"sync"
	"syscall"
	"time"

	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/remote"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/store"
	"bbb-whiteboard-server2/internal/telemetry"
)

// akkaQueue is how many akka messages from the primary wait for the meetings before new ones are
// dropped (the subscriber's buffer of the single process).
const akkaQueue = 1024

// channelFlush bounds the wait, before exit, for what the channels still have to write (the close
// frames of the drain).
const channelFlush = 500 * time.Millisecond

// helloWait bounds the wait for the Hello of a new channel.
const helloWait = 5 * time.Second

// edgeSet is the channels of the edges connected to this processor.
type edgeSet struct {
	mu    sync.Mutex
	edges map[*remote.Edge]struct{}
}

func (s *edgeSet) add(e *remote.Edge) {
	s.mu.Lock()
	s.edges[e] = struct{}{}
	s.mu.Unlock()
}

func (s *edgeSet) remove(e *remote.Edge) {
	s.mu.Lock()
	delete(s.edges, e)
	s.mu.Unlock()
}

func (s *edgeSet) all() []*remote.Edge {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*remote.Edge, 0, len(s.edges))
	for e := range s.edges {
		out = append(out, e)
	}
	return out
}

// indexes is the edge index of every channel past its hello, sorted.
func (s *edgeSet) indexes() []int {
	out := []int{}
	for _, e := range s.all() {
		if i := e.EdgeIndex(); i >= 0 {
			out = append(out, i)
		}
	}
	sort.Ints(out)
	return out
}

func (s *edgeSet) queued() int64 {
	var n int64
	for _, e := range s.all() {
		n += e.QueuedBytes()
	}
	return n
}

func runProcessor(cfg *config.Config, set cluster.Settings, index int, log *slog.Logger) error {
	worker := cluster.WorkerName(cluster.RoleProcessor, index)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	clk := clock.Real{}
	if _, problems := meeting.ProtocolOptionsFrom(cfg); len(problems) > 0 {
		log.Error("invalid lifecycle settings, the connection life stays off", "problems", problems)
	}

	// Control first: the primary may ask as soon as it sees ready. The handler reads the parts
	// below once they exist (ready is sent after them).
	var handle func(link *control.Link, m wire.Msg)
	var handleMu sync.Mutex
	link, err := childControl(set.MaxFrameBytes, func(l *control.Link, m wire.Msg) {
		handleMu.Lock()
		h := handle
		handleMu.Unlock()
		if h != nil {
			h(l, m)
		}
	})
	if err != nil {
		return fmt.Errorf("control socket: %w", err)
	}

	pg, err := store.Open(ctx, cfg.PostgresURL(), cfg.Postgres.PoolSize)
	if err != nil {
		return fmt.Errorf("postgres: %w", err)
	}
	defer pg.Close()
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
	snaps := akka.NewSnapshotter(pub, time.Duration(cfg.Server.SnapshotTimeoutMs)*time.Millisecond, clk, newUUID)
	reg := meeting.NewRegistry(meeting.OptionsFrom(cfg), meeting.Deps{
		Store: st, Snapshots: snaps, Publisher: pub, Clock: clk, Log: log.With("component", "meetings"),
	})
	flusher.SetListener(reg)
	// The primary subscribes; this subscriber only handles what it forwards (its Redis client is
	// never used to subscribe).
	sub := akka.NewSubscriber(rdb, cfg.Redis.Channels.Subscribe, snaps, reg, log.With("component", "subscriber"))
	gopts := gateway.OptionsFrom(cfg)
	gopts.Protocol.Lifecycle.OutputBudgetBytes /= int64(max(1, set.Processors))
	gw := gateway.NewServer(gopts, reg, clk, log.With("component", "connection"))
	obs := observability(cfg, log, os.Stdout, metrics.Sources{
		Sockets: gw.Census, Meetings: reg.Census, Store: st.Census, AkkaPublishQueueDepth: pub.QueueDepth,
	}, func() telemetry.Gauges {
		m := reg.Census()
		return telemetry.Gauges{
			Connections: gw.Connections(), Boards: m.Boards, Elements: m.Elements, WriteQueueRows: flusher.QueuedRows(),
			SocketBufferedMaxKb: bufferedKb(gw.MaxQueued()), Sockets: gw.States(),
		}
	})
	tagTelemetry(worker)

	// The akka messages the primary forwards wait here, so a meeting's full mailbox (Route waits up
	// to 2 s) never holds the control socket's reader.
	akkaIn := make(chan []byte, akkaQueue)
	var akkaDropped int64
	edges := &edgeSet{edges: map[*remote.Edge]struct{}{}}
	shutdown := make(chan struct{})
	var shutdownOnce sync.Once
	handleMu.Lock()
	handle = func(l *control.Link, m wire.Msg) {
		switch m.Type {
		case control.Akka:
			select {
			case akkaIn <- m.Body:
			default:
				akkaDropped++
				if akkaDropped == 1 || akkaDropped%1000 == 0 {
					log.Warn("akka events dropped, the meetings do not keep up", "dropped", akkaDropped)
				}
			}
		case control.MetricsReq:
			replyMetrics(l, m)
		case control.HealthReq:
			replyHealth(l, m, func() []byte {
				b, _ := json.Marshal(control.HealthReport{
					Meetings: reg.Meetings(), Connections: reg.Peers(), Channels: edges.indexes(),
					Storage: flusher.Healthy(), Redis: pub.Healthy(),
				})
				return b
			})
		case control.PersistedReq:
			id, rest, err := control.SplitID(m.Body)
			if err != nil {
				return
			}
			meetingID := string(rest)
			go func() {
				wctx, cancel := context.WithTimeout(context.Background(), set.ControlTimeout)
				defer cancel()
				ok := byte(0)
				if reg.WhenPersisted(wctx, meetingID) == nil {
					ok = 1
				}
				l.Reply(control.Persisted, id, []byte{ok})
			}()
		case control.Shutdown:
			shutdownOnce.Do(func() { close(shutdown) })
		}
	}
	handleMu.Unlock()

	path := cluster.SocketPath(set.SocketDir, index)
	// A stale socket file of a previous life would make the listen fail.
	_ = os.Remove(path)
	ln, err := net.Listen("unix", path)
	if err != nil {
		return fmt.Errorf("listen %s: %w", path, err)
	}
	defer os.Remove(path)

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
	stopMeetings := start("meetings", reg.Run)
	stopHeartbeat := start("heartbeat", gw.Run)
	stopTelemetry := start("telemetry", obs.Run)
	stopAkka := start("akka", func(c context.Context) error {
		for {
			select {
			case <-c.Done():
				return c.Err()
			case raw := <-akkaIn:
				sub.Handle(raw)
			}
		}
	})
	// The channels outlive the drain: the 1012 closes of the sockets cross them.
	channelsCtx, stopChannels := context.WithCancel(context.Background())
	defer stopChannels()
	ropts2 := remote.Options{
		InternMinBytes: set.InternMinBytes, InternIdle: 2 * set.StateInterval, HighWaterBytes: set.IPCHighWaterBytes,
		MaxFrameBytes: set.MaxFrameBytes, From: worker, Log: log.With("component", "channel"),
		// wb_ipc_backlog_ticks counts the meetings' current tick (50 ms with the tick off).
		TickLength: func() time.Duration {
			if ms := reg.TickMs(); ms > 0 {
				return time.Duration(ms) * time.Millisecond
			}
			return 50 * time.Millisecond
		},
	}
	accept := func(c net.Conn) {
		// The labels of the channel's gauges name the edge (to="e1"): its index is in the Hello,
		// peeked so the channel still reads it.
		opts := ropts2
		uc, ok := c.(*net.UnixConn)
		if !ok {
			_ = c.Close()
			return
		}
		edgeIndex, err := control.PeekHello(uc, time.Now().Add(helloWait))
		if err != nil {
			log.Warn("a channel without hello, closed", "error", err.Error())
			_ = c.Close()
			return
		}
		opts.To = cluster.WorkerName(cluster.RoleEdge, edgeIndex)
		opts.Log = opts.Log.With("edge", edgeIndex)
		e := remote.NewEdge(c, opts, func(conn *remote.Conn, id wire.Identity) {
			gw.Adopt(conn, nil, meeting.Identity{
				MeetingID: id.MeetingID, UserID: id.UserID, UserName: id.UserName,
				IsModerator: id.IsModerator, IsPresenter: id.IsPresenter, SessionToken: id.SessionToken,
			})
		})
		edges.add(e)
		go func() {
			err := e.Run(channelsCtx)
			edges.remove(e)
			reason := ""
			if err != nil {
				reason = err.Error()
			}
			log.Info("edge channel closed", "edge", e.EdgeIndex(), "reason", reason)
		}()
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			go accept(c)
		}
	}()
	log.Info("listening", "path", path)
	sendReady(link, log)

	reason := "signal"
	select {
	case <-ctx.Done():
	case <-shutdown:
		reason = "shutdown"
	case <-link.Done():
		reason = "primary gone"
	}
	stop()

	log.Info("draining before exit", "reason", reason, "connections", gw.Connections(), "writeQueueRows", flusher.QueuedRows())
	_ = ln.Close()
	sctx, cancel := context.WithTimeout(context.Background(), socketsDrain)
	_ = gw.Shutdown(sctx, meeting.CloseRestart, "restart")
	cancel()
	stopAkka()
	stopHeartbeat()
	stopTelemetry()
	dctx, cancel := context.WithTimeout(context.Background(), storeDrain)
	flushed := flusher.Drain(dctx)
	cancel()
	time.Sleep(publishGrace)
	stopMeetings()
	stopPublisher()
	stopFlusher()
	wg.Wait()
	// What the channels still hold (the last close frames) leaves before the exit.
	deadline := time.Now().Add(channelFlush)
	for edges.queued() > 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	log.Info("drained", "flushed", flushed, "writeQueueRows", flusher.QueuedRows())
	return nil
}
