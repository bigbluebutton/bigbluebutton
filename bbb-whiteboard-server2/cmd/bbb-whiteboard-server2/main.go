// Command bbb-whiteboard-server2 is the Go whiteboard server, installed by the debian package
// bbb-whiteboard-server as /usr/share/bbb-whiteboard-server/bbb-whiteboard-server: the v1 protocol and
// its capabilities on 127.0.0.1:8788 behind nginx's /whiteboard/ws, Postgres through the group
// commit, akka-apps over Redis, and the loopback routes for export and recording.
//
// Settings: config.FromEnv (the embedded default.yml, then $BBB_WB2_CONFIG_OVERRIDE or
// /etc/bigbluebutton/bbb-whiteboard-server.yml, then $BBB_WB2_PORT).
//
// With cluster.edges 0 (the default) it is one process (single.go). With cluster.edges N > 0 the
// process systemd starts is the primary (primary.go), which starts cluster.processors processors
// (processor.go) and N edges (edge.go): this same binary with BBB_WB2_ROLE set (B6-SPEC.md).
//
// SIGINT or SIGTERM stops it gracefully: no new connection, every socket closed with 1012 restart, no
// more akka events, the write queue drained to Postgres, then everything else stops.
package main

import (
	"fmt"
	"log/slog"
	"os"
	"strconv"
	"strings"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/config"
)

func main() {
	if err := run(); err != nil {
		slog.Error("startup failed", "error", err.Error())
		os.Exit(1)
	}
}

func logger(level string) *slog.Logger {
	var l slog.Level
	switch strings.ToLower(level) {
	case "debug":
		l = slog.LevelDebug
	case "warn":
		l = slog.LevelWarn
	case "error":
		l = slog.LevelError
	default:
		l = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stdout, &slog.HandlerOptions{Level: l}))
}

// run reads the settings and runs the role of this process.
func run() error {
	cfg, err := config.FromEnv()
	if err != nil {
		return err
	}
	log := logger(cfg.Log.Level)
	slog.SetDefault(log)
	settings, problems := cluster.SettingsFrom(cfg)
	role := cluster.Role(os.Getenv(cluster.EnvRole))
	if role == "" {
		if len(problems) > 0 {
			log.Error("invalid cluster settings, their defaults are used", "problems", problems)
		}
		if !settings.Enabled() {
			return runSingle(cfg, log)
		}
		return runPrimary(cfg, settings, workerLog(log, cluster.RolePrimary, 0))
	}
	index, err := strconv.Atoi(os.Getenv(cluster.EnvIndex))
	if err != nil || index < 0 {
		return fmt.Errorf("a cluster child needs %s, got %q", cluster.EnvIndex, os.Getenv(cluster.EnvIndex))
	}
	if dir := os.Getenv(cluster.EnvSocketDir); dir != "" {
		settings.SocketDir = dir
	}
	switch role {
	case cluster.RoleEdge:
		return runEdge(cfg, settings, index, workerLog(log, role, index))
	case cluster.RoleProcessor:
		return runProcessor(cfg, settings, index, workerLog(log, role, index))
	}
	return fmt.Errorf("%s must be edge or processor, got %q", cluster.EnvRole, role)
}

// workerLog is the logger of a process of a cluster: every line carries its worker (main, e0, p1),
// slog's default included.
func workerLog(log *slog.Logger, role cluster.Role, index int) *slog.Logger {
	l := log.With("worker", cluster.WorkerName(role, index))
	slog.SetDefault(l)
	return l
}
