package main

// An edge of a cluster (B6-SPEC section 1 item 3): the sockets and only the transport. The upgrades
// are the gateway's Upgrade and Admit; the socket then goes, as raw bytes, over the channel to the
// processor of its meeting; any other request is relayed to the primary.

import (
	"context"
	"encoding/binary"
	"fmt"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"syscall"
	"time"

	"golang.org/x/sys/unix"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/edge"
	"bbb-whiteboard-server2/internal/cluster/remote"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

const (
	// edgeDrain bounds the wait for the processors to close this edge's sockets (B6-SPEC section 5).
	edgeDrain = 18 * time.Second
	// channelsWait bounds the wait for the first channels before ready.
	channelsWait = 2 * time.Second
)

func runEdge(cfg *config.Config, set cluster.Settings, index int, log *slog.Logger) error {
	worker := cluster.WorkerName(cluster.RoleEdge, index)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGINT, syscall.SIGTERM)
	defer stop()
	protocol, problems := meeting.ProtocolOptionsFrom(cfg)
	if len(problems) > 0 {
		log.Error("invalid lifecycle settings, the connection life stays off", "problems", problems)
	}

	gopts := gateway.OptionsFrom(cfg)
	// The admission rate is shared by the edges: admissionPerSecond / N each, at least 1.
	gopts.Protocol.Lifecycle.AdmissionPerSecond = max(1, gopts.Protocol.Lifecycle.AdmissionPerSecond/max(1, set.Edges))
	gw := gateway.NewServer(gopts, nil, clock.Real{}, log.With("component", "connection"))

	pumps := edge.NewPumps(set.SocketDir, index, set.Processors, func(j int) remote.Options {
		return remote.Options{
			InternMinBytes: set.InternMinBytes, InternIdle: 2 * set.StateInterval, HighWaterBytes: set.IPCHighWaterBytes,
			MaxFrameBytes: set.MaxFrameBytes, From: worker, To: cluster.WorkerName(cluster.RoleProcessor, j),
			Lifecycle: protocol.Lifecycle.Enabled, DrainWindowMs: protocol.Lifecycle.DrainWindowMs,
			Log: log.With("component", "channel", "processor", j),
		}
	}, log.With("component", "channels"))
	obs := observability(cfg, log, os.Stdout, metrics.Sources{}, func() telemetry.Gauges {
		return telemetry.Gauges{Connections: pumps.Sockets()}
	})
	tagTelemetry(worker)
	relay := edge.NewRelay(cluster.PrimarySocketPath(set.SocketDir), log.With("component", "relay"))
	srv := &http.Server{
		Handler:           edge.NewHandler(gw, set.Processors, pumps.Opener, relay, log.With("component", "http")),
		ReadHeaderTimeout: 10 * time.Second,
	}

	shutdown := make(chan struct{})
	link, err := childControl(set.MaxFrameBytes, func(l *control.Link, m wire.Msg) {
		switch m.Type {
		case control.ProcessorUp:
			if len(m.Body) >= 2 {
				pumps.Connect(int(binary.BigEndian.Uint16(m.Body)))
			}
		case control.MetricsReq:
			replyMetrics(l, m)
		case control.HealthReq:
			replyHealth(l, m, pumps.HealthJSON)
		case control.Shutdown:
			select {
			case <-shutdown:
			default:
				close(shutdown)
			}
		}
	})
	if err != nil {
		return fmt.Errorf("control socket: %w", err)
	}

	ln, err := edgeListener(cfg, set)
	if err != nil {
		return err
	}

	pctx, stopPumps := context.WithCancel(context.Background())
	defer stopPumps()
	go func() { _ = pumps.Run(pctx) }()
	tctx, stopTelemetry := context.WithCancel(context.Background())
	defer stopTelemetry()
	go func() { _ = obs.Run(tctx) }()
	// The first channels, briefly: a socket that comes before its channel is refused with 4006.
	deadline := time.Now().Add(channelsWait)
	for len(pumps.Channels()) < set.Processors && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	served := make(chan error, 1)
	go func() { served <- srv.Serve(ln) }()
	log.Info("listening", "addr", cfg.ListenAddr(), "mode", set.ListenMode, "channels", pumps.Channels())
	sendReady(link, log)

	reason := "signal"
	select {
	case <-ctx.Done():
	case <-shutdown:
		reason = "shutdown"
	case <-link.Done():
		// The primary is gone: systemd restarts the whole unit.
		log.Warn("the primary is gone, exiting")
		_ = srv.Close()
		pumps.Close()
		return nil
	case err := <-served:
		log.Error("http server stopped", "error", err.Error())
	}
	stop()
	log.Info("draining before exit", "reason", reason, "sockets", pumps.Sockets())
	// Stop accepting; the relayed requests in flight may finish meanwhile.
	sctx, cancel := context.WithTimeout(context.Background(), time.Second)
	_ = srv.Shutdown(sctx)
	cancel()
	pumps.Stop()
	left := pumps.WaitSockets(edgeDrain)
	pumps.Close()
	log.Info("drained", "sockets", left)
	return nil
}

// edgeListener is the edge's listener: the connections the primary passes over fd 4 (listenMode
// cluster), or its own TCP listener with SO_REUSEPORT beside the other edges (reusePort).
func edgeListener(cfg *config.Config, set cluster.Settings) (net.Listener, error) {
	if set.ListenMode == cluster.ListenReusePort {
		lc := net.ListenConfig{Control: func(_, _ string, c syscall.RawConn) error {
			var serr error
			if err := c.Control(func(fd uintptr) {
				serr = unix.SetsockoptInt(int(fd), unix.SOL_SOCKET, unix.SO_REUSEPORT, 1)
			}); err != nil {
				return err
			}
			return serr
		}}
		ln, err := lc.Listen(context.Background(), "tcp", cfg.ListenAddr())
		if err != nil {
			return nil, fmt.Errorf("listen %s with SO_REUSEPORT: %w", cfg.ListenAddr(), err)
		}
		return ln, nil
	}
	c, err := control.Inherited(control.ConnsFD)
	if err != nil {
		return nil, fmt.Errorf("the passed connections socket (fd 4): %w", err)
	}
	uc, ok := c.(*net.UnixConn)
	if !ok {
		_ = c.Close()
		return nil, fmt.Errorf("fd 4 is not a unix socket")
	}
	addr, _ := net.ResolveTCPAddr("tcp", cfg.ListenAddr())
	return control.NewConnListener(uc, addr), nil
}
