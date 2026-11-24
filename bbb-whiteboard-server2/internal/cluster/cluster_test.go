package cluster

import (
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
)

// The values of the Node function processorOf (A5, src/cluster/route.ts) for the same ids, computed by
// running it: a meeting lives in the same processor whichever server routes it.
func TestProcessorOfIsTheNodeFunction(t *testing.T) {
	ms := []int{1, 2, 3, 4, 7}
	cases := []struct {
		id   string
		want []int
	}{
		{"", []int{0, 1, 1, 1, 2}},
		{"a", []int{0, 0, 1, 0, 5}},
		{"meeting-1", []int{0, 0, 0, 0, 0}},
		{"183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1700000000000", []int{0, 1, 1, 3, 3}},
		{"d02560dd9d7db4467627745bd6701e809ffca6e3-1761573026453", []int{0, 1, 0, 1, 6}},
		{"Zoë-réunion", []int{0, 0, 0, 2, 3}},
		{"会议-42", []int{0, 0, 1, 0, 6}},
		{"🙂", []int{0, 1, 0, 3, 3}},
		{strings.Repeat("x", 1000), []int{0, 1, 2, 1, 6}},
	}
	for _, c := range cases {
		for i, m := range ms {
			if got := ProcessorOf(c.id, m); got != c.want[i] {
				t.Errorf("ProcessorOf(%.20q, %d) = %d, want %d", c.id, m, got, c.want[i])
			}
		}
	}
}

func TestProcessorOfStableAndSpread(t *testing.T) {
	for _, m := range []int{-1, 0} {
		if got := ProcessorOf("anything", m); got != 0 {
			t.Errorf("ProcessorOf(_, %d) = %d, want 0 (treated as 1)", m, got)
		}
	}
	for _, m := range []int{2, 3, 4, 8} {
		counts := make([]int, m)
		const n = 4000
		for i := 0; i < n; i++ {
			id := fmt.Sprintf("%040x-%d", i*2654435761, 1700000000000+i)
			p := ProcessorOf(id, m)
			if p < 0 || p >= m {
				t.Fatalf("ProcessorOf = %d out of [0,%d)", p, m)
			}
			if again := ProcessorOf(id, m); again != p {
				t.Fatalf("not stable: %d then %d", p, again)
			}
			counts[p]++
		}
		for j, c := range counts {
			if c < n/m*7/10 || c > n/m*13/10 {
				t.Errorf("M=%d: processor %d got %d of %d meetings", m, j, c, n)
			}
		}
	}
}

func TestWorkerNameAndPaths(t *testing.T) {
	cases := []struct {
		role  Role
		index int
		want  string
	}{{RolePrimary, 0, "main"}, {RoleEdge, 0, "e0"}, {RoleEdge, 3, "e3"}, {RoleProcessor, 1, "p1"}, {RoleProcessor, 12, "p12"}}
	for _, c := range cases {
		if got := WorkerName(c.role, c.index); got != c.want {
			t.Errorf("WorkerName(%s, %d) = %q, want %q", c.role, c.index, got, c.want)
		}
	}
	if got := SocketPath("/run/wb", 1); got != "/run/wb/p1.sock" {
		t.Errorf("SocketPath = %q", got)
	}
	if got := PrimarySocketPath("/run/wb"); got != "/run/wb/primary.sock" {
		t.Errorf("PrimarySocketPath = %q", got)
	}
}

func TestRestartDelay(t *testing.T) {
	base, max := time.Second, 30*time.Second
	cases := []struct {
		failures int
		want     time.Duration
	}{
		{-1, 0}, {0, 0}, {1, time.Second}, {2, 2 * time.Second}, {3, 4 * time.Second}, {5, 16 * time.Second},
		{6, 30 * time.Second}, {7, 30 * time.Second}, {64, 30 * time.Second}, {math.MaxInt, 30 * time.Second},
	}
	for _, c := range cases {
		if got := RestartDelay(c.failures, base, max); got != c.want {
			t.Errorf("RestartDelay(%d) = %v, want %v", c.failures, got, c.want)
		}
	}
	if got := RestartDelay(3, 100*time.Millisecond, time.Hour); got != 400*time.Millisecond {
		t.Errorf("RestartDelay(3, 100ms, 1h) = %v", got)
	}
}

func parse(t *testing.T, override string) *config.Config {
	t.Helper()
	var o []byte
	if override != "" {
		o = []byte(override)
	}
	c, err := config.Parse(config.DefaultYAML, o)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	return c
}

func TestSettingsFromDefaults(t *testing.T) {
	s, problems := SettingsFrom(parse(t, ""))
	if len(problems) != 0 {
		t.Fatalf("problems of the defaults: %v", problems)
	}
	if s != DefaultSettings() {
		t.Errorf("defaults:\n got %+v\nwant %+v", s, DefaultSettings())
	}
	if s.Enabled() {
		t.Errorf("edges 0 is enabled")
	}
	want := Settings{
		Processors: 2, InternMinBytes: 1024, IPCHighWaterBytes: 8388608, MaxFrameBytes: 67108864,
		StateInterval: 250 * time.Millisecond, MetricsTimeout: time.Second, ControlTimeout: 2 * time.Second,
		RestartBase: time.Second, RestartMax: 30 * time.Second, ListenMode: ListenCluster,
	}
	if s != want {
		t.Errorf("defaults:\n got %+v\nwant %+v", s, want)
	}
}

func TestSettingsFromOverride(t *testing.T) {
	s, problems := SettingsFrom(parse(t, `
server:
  listenMode: reusePort
cluster:
  edges: 4
  processors: 3
  socketDir: /run/wb2
  internMinBytes: 2048
  ipcHighWaterBytes: 1000
  maxFrameBytes: 5000
  stateIntervalMs: 100
  metricsTimeoutMs: 300
  controlTimeoutMs: 400
  restart:
    baseMs: 50
    maxMs: 500
`))
	if len(problems) != 0 {
		t.Fatalf("problems: %v", problems)
	}
	want := Settings{
		Edges: 4, Processors: 3, SocketDir: "/run/wb2", InternMinBytes: 2048, IPCHighWaterBytes: 1000, MaxFrameBytes: 5000,
		StateInterval: 100 * time.Millisecond, MetricsTimeout: 300 * time.Millisecond, ControlTimeout: 400 * time.Millisecond,
		RestartBase: 50 * time.Millisecond, RestartMax: 500 * time.Millisecond, ListenMode: ListenReusePort,
	}
	if s != want {
		t.Errorf("got %+v\nwant %+v", s, want)
	}
	if !s.Enabled() {
		t.Errorf("edges 4 not enabled")
	}
}

func TestSettingsFromProblems(t *testing.T) {
	cases := []struct {
		name, override, key string
		check               func(Settings) bool
	}{
		{"negative edges", "cluster:\n  edges: -1\n", "cluster.edges", func(s Settings) bool { return s.Edges == 0 }},
		{"no processor", "cluster:\n  processors: 0\n", "cluster.processors", func(s Settings) bool { return s.Processors == 2 }},
		{"unknown listen mode", "server:\n  listenMode: fork\n", "server.listenMode", func(s Settings) bool { return s.ListenMode == ListenCluster }},
		{"empty listen mode", "server:\n  listenMode: ''\n", "server.listenMode", func(s Settings) bool { return s.ListenMode == ListenCluster }},
		{"intern 0", "cluster:\n  internMinBytes: 0\n", "cluster.internMinBytes", func(s Settings) bool { return s.InternMinBytes == 1024 }},
		{"high water negative", "cluster:\n  ipcHighWaterBytes: -5\n", "cluster.ipcHighWaterBytes", func(s Settings) bool { return s.IPCHighWaterBytes == 8<<20 }},
		{"max frame 0", "cluster:\n  maxFrameBytes: 0\n", "cluster.maxFrameBytes", func(s Settings) bool { return s.MaxFrameBytes == 64<<20 }},
		{"state 0", "cluster:\n  stateIntervalMs: 0\n", "cluster.stateIntervalMs", func(s Settings) bool { return s.StateInterval == 250*time.Millisecond }},
		{"metrics 0", "cluster:\n  metricsTimeoutMs: 0\n", "cluster.metricsTimeoutMs", func(s Settings) bool { return s.MetricsTimeout == time.Second }},
		{"control 0", "cluster:\n  controlTimeoutMs: 0\n", "cluster.controlTimeoutMs", func(s Settings) bool { return s.ControlTimeout == 2*time.Second }},
		{"base 0", "cluster:\n  restart:\n    baseMs: 0\n", "cluster.restart.baseMs", func(s Settings) bool { return s.RestartBase == time.Second }},
		{"max below base", "cluster:\n  restart:\n    baseMs: 5000\n    maxMs: 1000\n", "cluster.restart.maxMs", func(s Settings) bool { return s.RestartMax == 5*time.Second }},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			s, problems := SettingsFrom(parse(t, c.override))
			if len(problems) != 1 || !strings.Contains(problems[0], c.key) {
				t.Fatalf("problems %q, want one naming %s", problems, c.key)
			}
			if !c.check(s) {
				t.Errorf("the invalid value was not replaced by the default: %+v", s)
			}
		})
	}
}
