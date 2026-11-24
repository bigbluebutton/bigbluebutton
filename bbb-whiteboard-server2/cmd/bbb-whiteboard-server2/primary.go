package main

// The primary of a cluster (B6-SPEC sections 1, 4 and 5): the process systemd starts. It applies the
// migrations, starts and respawns the children, is the only subscriber of the akka channel, serves
// the HTTP the edges relay on <socketDir>/primary.sock, runs the purge and, in listenMode cluster,
// accepts the TCP connections and hands them to the edges.

import (
	"context"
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

	dto "github.com/prometheus/client_model/go"
	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/primary"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/loopback"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/store"
	"bbb-whiteboard-server2/internal/telemetry"
)

// childrenStop bounds the wait for the children at shutdown, inside the unit's TimeoutStopSec=20.
const childrenStop = 19 * time.Second

// noHealth is the loopback handler's Health in the primary: /health is answered before it.
type noHealth struct{}

func (noHealth) StorageHealthy() bool      { return false }
func (noHealth) Ping(context.Context) bool { return false }
func (noHealth) RedisHealthy() bool        { return false }
func (noHealth) Meetings() int             { return 0 }
func (noHealth) Connections() int          { return 0 }

func runPrimary(cfg *config.Config, set cluster.Settings, log *slog.Logger) error {
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	clk := clock.Real{}

	pg, err := store.Open(ctx, cfg.PostgresURL(), cfg.Postgres.PoolSize)
	if err != nil {
		return fmt.Errorf("postgres: %w", err)
	}
	defer pg.Close()
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		return fmt.Errorf("migrations: %w", err)
	}

	dir := set.SocketDir
	if dir == "" {
		if dir, err = os.MkdirTemp("", "bbb-whiteboard-server2-"); err != nil {
			return fmt.Errorf("socket folder: %w", err)
		}
		defer os.RemoveAll(dir)
	} else if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("socket folder: %w", err)
	}
	exe, err := os.Executable()
	if err != nil {
		return err
	}

	// In listenMode cluster the port is bound before any child starts: a port in use fails the
	// start at once. Connections wait in the backlog until the edges are up.
	var tcp net.Listener
	if set.ListenMode == cluster.ListenCluster {
		if tcp, err = net.Listen("tcp", cfg.ListenAddr()); err != nil {
			return err
		}
		defer tcp.Close()
	}

	sup := primary.NewSupervisor(set, primary.ExecStarter(primary.ExecOptions{
		Path: exe, SocketDir: dir, PassConns: set.ListenMode == cluster.ListenCluster, MaxFrameBytes: set.MaxFrameBytes,
	}), clk, log.With("component", "supervisor"))

	ropts := &redis.Options{Addr: cfg.RedisAddr()}
	if cfg.Redis.Password != nil {
		ropts.Password = *cfg.Redis.Password
	}
	rdb := redis.NewClient(ropts)
	defer rdb.Close()
	router := primary.NewRouter(set.Processors, func(j int, raw []byte) bool {
		c := sup.Up(cluster.RoleProcessor, j)
		return c != nil && c.Send(control.Akka, raw)
	}, clk, log.With("component", "akka"))
	subscription := primary.NewSubscription(rdb, cfg.Redis.Channels.Subscribe, router.Handle, log.With("component", "subscriber"))

	obs := observability(cfg, log, os.Stdout, metrics.Sources{}, func() telemetry.Gauges { return telemetry.Gauges{} })
	tagTelemetry(cluster.WorkerName(cluster.RolePrimary, 0))
	waiter := primary.PersistWaiter{Up: sup.Up, Processors: set.Processors, Timeout: set.ControlTimeout}
	lb := loopback.NewHandler(loopback.Options{PersistWait: set.ControlTimeout + time.Second}, pg, waiter, noHealth{}, log.With("component", "http"))
	handler := primary.NewHandler(primary.HTTPDeps{
		Statuses: sup.Statuses,
		Metrics:  primary.NewMetrics(set.MetricsTimeout, clk, log.With("component", "metrics")),
		Own: func() []*dto.MetricFamily {
			fams, err := metrics.Registry.Gather()
			if err != nil {
				log.Warn("gathering the primary's metrics", "error", err.Error())
			}
			return fams
		},
		Ping: func(ctx context.Context) bool {
			ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
			defer cancel()
			return pg.Ping(ctx)
		},
		Subscribed:     subscription.Healthy,
		ControlTimeout: set.ControlTimeout,
		Loopback:       lb,
		Log:            log.With("component", "http"),
	})
	sockPath := cluster.PrimarySocketPath(dir)
	_ = os.Remove(sockPath)
	unixLn, err := net.Listen("unix", sockPath)
	if err != nil {
		return fmt.Errorf("listen %s: %w", sockPath, err)
	}
	httpSrv := &http.Server{Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	go func() { _ = httpSrv.Serve(unixLn) }()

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
	stopTelemetry := start("telemetry", obs.Run)

	log.Info("starting", "edges", set.Edges, "processors", set.Processors, "socketDir", dir, "listenMode", set.ListenMode)
	started := make(chan struct{})
	go func() {
		sup.Start()
		close(started)
	}()
	var stopSubscriber, stopPurge context.CancelFunc = func() {}, func() {}
	select {
	case <-ctx.Done():
	case <-started:
		stopSubscriber = start("subscriber", subscription.Run)
		stopPurge = start("purge", func(c context.Context) error { return purge(c, pg, cfg, log) })
		if tcp != nil {
			bal := primary.NewBalancer(sup.UpEdges, log.With("component", "balancer"))
			go func() {
				if err := bal.Serve(tcp); err != nil {
					log.Error("listener stopped", "error", err.Error())
				}
			}()
			log.Info("listening", "addr", tcp.Addr().String())
		}
		var up []string
		for _, s := range sup.Statuses() {
			state := "down"
			if s.Up {
				state = fmt.Sprint(s.Pid)
			}
			up = append(up, s.Worker+":"+state)
		}
		log.Info("cluster up", "workers", up)
		<-ctx.Done()
	}
	stop()

	// B6-SPEC section 5: no more respawns, no new connections, shutdown to every child and the wait.
	log.Info("stopping the children")
	sup.Halt()
	if tcp != nil {
		_ = tcp.Close()
	}
	if killed := sup.Stop(childrenStop); len(killed) > 0 {
		log.Error("children killed after the stop budget", "killed", killed)
	}
	<-started
	stopSubscriber()
	stopPurge()
	stopTelemetry()
	sctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	_ = httpSrv.Shutdown(sctx)
	cancel()
	wg.Wait()
	_ = os.Remove(sockPath)
	log.Info("children stopped")
	return nil
}
