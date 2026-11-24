// Package cluster is the pure part of the several processes of B6 (B6-SPEC.md): the roles and their
// names, the meeting to processor routing, the respawn delay, the cluster settings and the /metrics
// aggregation over the pages of every process. The processes themselves are in cmd/bbb-whiteboard-server2;
// the channel between an edge and a processor is internal/cluster/remote over internal/cluster/wire.
package cluster

import (
	"fmt"
	"path/filepath"
	"strconv"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/config"
)

// Role is a process of a cluster.
type Role string

const (
	RolePrimary   Role = "primary"
	RoleEdge      Role = "edge"
	RoleProcessor Role = "processor"
)

// The environment of a child: its role and index, and the folder of the unix sockets. A process
// without EnvRole is the primary (or the single process when cluster.edges is 0).
const (
	EnvRole      = "BBB_WB2_ROLE"
	EnvIndex     = "BBB_WB2_INDEX"
	EnvSocketDir = "BBB_WB2_SOCKET_DIR"
)

// Listen modes (server.listenMode).
const (
	ListenCluster   = "cluster"
	ListenReusePort = "reusePort"
)

// ProcessorOf is the processor of a meeting: FNV-1a 32-bit of the UTF-8 id, modulo processors (the
// Node function processorOf, same values for the same ids). processors < 1 is treated as 1.
func ProcessorOf(meetingID string, processors int) int {
	if processors < 1 {
		processors = 1
	}
	hash := uint32(0x811c9dc5)
	for i := 0; i < len(meetingID); i++ {
		hash ^= uint32(meetingID[i])
		hash *= 0x01000193
	}
	return int(hash % uint32(processors))
}

// WorkerName is "main" for the primary, "e<i>" for an edge, "p<j>" for a processor.
func WorkerName(role Role, index int) string {
	switch role {
	case RoleEdge:
		return "e" + strconv.Itoa(index)
	case RoleProcessor:
		return "p" + strconv.Itoa(index)
	default:
		return "main"
	}
}

// RestartDelay is 0 for failures <= 0, else base x 2^(failures-1), at most max.
func RestartDelay(failures int, base, max time.Duration) time.Duration {
	if failures <= 0 || base <= 0 {
		return 0
	}
	d := base
	for i := 1; i < failures; i++ {
		// Stop doubling at max (and long before an overflow).
		if d >= max {
			break
		}
		d *= 2
	}
	if d > max {
		d = max
	}
	return d
}

// SocketPath is the unix socket processor j listens on for the edges: <dir>/p<j>.sock.
func SocketPath(dir string, processor int) string {
	return filepath.Join(dir, "p"+strconv.Itoa(processor)+".sock")
}

// PrimarySocketPath is where the primary serves the HTTP the edges relay: <dir>/primary.sock.
func PrimarySocketPath(dir string) string { return filepath.Join(dir, "primary.sock") }

// Settings are the cluster section and server.listenMode.
type Settings struct {
	Edges, Processors int
	// SocketDir: "" is a fresh folder under the system temp folder (the primary makes it).
	SocketDir         string
	InternMinBytes    int
	IPCHighWaterBytes int
	MaxFrameBytes     int
	StateInterval     time.Duration
	MetricsTimeout    time.Duration
	ControlTimeout    time.Duration
	RestartBase       time.Duration
	RestartMax        time.Duration
	ListenMode        string
}

// Enabled: cluster.edges > 0.
func (s Settings) Enabled() bool { return s.Edges > 0 }

// SettingsFrom reads the settings; problems name what is invalid (edges < 0, processors < 1, an
// unknown listenMode, a non-positive size or time), and the invalid values are replaced by the defaults.
func SettingsFrom(c *config.Config) (Settings, []string) {
	cc := c.Cluster
	var problems []string
	s := DefaultSettings()
	s.SocketDir = cc.SocketDir
	if cc.Edges < 0 {
		problems = append(problems, fmt.Sprintf("cluster.edges %d is negative (0 is the single process)", cc.Edges))
	} else {
		s.Edges = cc.Edges
	}
	positive := func(key string, v int, dst *int) {
		if v < 1 {
			problems = append(problems, fmt.Sprintf("%s %d must be at least 1", key, v))
			return
		}
		*dst = v
	}
	ms := func(key string, v int, dst *time.Duration) {
		if v < 1 {
			problems = append(problems, fmt.Sprintf("%s %d must be at least 1", key, v))
			return
		}
		*dst = time.Duration(v) * time.Millisecond
	}
	positive("cluster.processors", cc.Processors, &s.Processors)
	positive("cluster.internMinBytes", cc.InternMinBytes, &s.InternMinBytes)
	positive("cluster.ipcHighWaterBytes", cc.IPCHighWaterBytes, &s.IPCHighWaterBytes)
	positive("cluster.maxFrameBytes", cc.MaxFrameBytes, &s.MaxFrameBytes)
	ms("cluster.stateIntervalMs", cc.StateIntervalMs, &s.StateInterval)
	ms("cluster.metricsTimeoutMs", cc.MetricsTimeoutMs, &s.MetricsTimeout)
	ms("cluster.controlTimeoutMs", cc.ControlTimeoutMs, &s.ControlTimeout)
	ms("cluster.restart.baseMs", cc.Restart.BaseMs, &s.RestartBase)
	ms("cluster.restart.maxMs", cc.Restart.MaxMs, &s.RestartMax)
	if s.RestartMax < s.RestartBase {
		problems = append(problems, fmt.Sprintf("cluster.restart.maxMs %d is below baseMs %d", cc.Restart.MaxMs, cc.Restart.BaseMs))
		s.RestartMax = s.RestartBase
	}
	switch mode := c.Server.ListenMode; mode {
	case ListenCluster, ListenReusePort:
		s.ListenMode = mode
	default:
		problems = append(problems, fmt.Sprintf("server.listenMode %q is neither %s nor %s", mode, ListenCluster, ListenReusePort))
	}
	return s, problems
}

// DefaultSettings are the values of default.yml, used in place of an invalid one.
func DefaultSettings() Settings {
	return Settings{
		Edges:             0,
		Processors:        2,
		InternMinBytes:    1024,
		IPCHighWaterBytes: 8 << 20,
		MaxFrameBytes:     64 << 20,
		StateInterval:     250 * time.Millisecond,
		MetricsTimeout:    time.Second,
		ControlTimeout:    2 * time.Second,
		RestartBase:       time.Second,
		RestartMax:        30 * time.Second,
		ListenMode:        ListenCluster,
	}
}

// Page is the families of one process, as it answered the primary.
type Page struct {
	Worker   string
	Role     Role
	Families []*dto.MetricFamily
}

// GaugeRule is how the gauges of one family combine over processes.
type GaugeRule int

const (
	GaugeSum GaugeRule = iota
	GaugeMax
	GaugeMin
)
