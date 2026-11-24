// Package telemetry is where the server spends its time (src/telemetry.ts; B4B5-SPEC section 2 item
// 2): per stage timings of each message, the counters of messages in and frames out, heartbeat and
// close outcomes, and a summary every telemetry.summaryIntervalSeconds in the journal with the Node
// fields that apply, cpuUtil in place of elu and schedLatencyMs in place of loopDelayMs (both from
// the runtime: process CPU over GOMAXPROCS, and /sched/latencies:seconds of runtime/metrics).
//
// The summary is one line in the Node logger's format, not a slog record, because the load harness
// reads it from the journal (ladder/readout.py splits the line at " summary "):
//
//	2026-10-26T13:25:00.000Z INFO [telemetry] summary {"windowS":10,"cpuUtil":0.2,...}
//
// The gateway and the meeting actors call the hooks (Stage, MessageIn, FrameOut, Heartbeat,
// SocketClosed, CommitApplied) on the Default instance; main starts Run. Safe for concurrent use.
package telemetry

import (
	"io"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/config"
)

// Stages are the stage label values of wb_stage_seconds: the Node stages, then the Go ones.
var Stages = []string{
	"parse", "validate", "page_scan", "merge", "repair", "persist_wait", "ack_send", "broadcast", "publish",
	"preview_relay", "catchup", "actor_queue_wait", "frame_build", "writer_queue_wait", "socket_write",
}

// Settings are the telemetry section.
type Settings struct {
	// StageTimings off: Stage records nothing (Enabled false lets callers skip the clock reads).
	StageTimings    bool
	SummaryInterval time.Duration
	// SlowStage: a stage at least this long logs a WARN "slow stage" (at most one per stage per 5 s).
	SlowStage time.Duration
}

// SettingsFrom reads config.Telemetry.
func SettingsFrom(c config.Telemetry) Settings {
	return Settings{
		StageTimings:    c.StageTimings,
		SummaryInterval: time.Duration(c.SummaryIntervalSeconds) * time.Second,
		SlowStage:       time.Duration(c.SlowStageMs) * time.Millisecond,
	}
}

// StageContext is what a slow stage WARN says about the message (never a user id or content).
type StageContext struct {
	MeetingID  string
	PageID     string
	Seq        int64
	Changes    int
	Recipients int
}

// Gauges are the numbers of the summary that come from the owners, read when it is written.
type Gauges struct {
	Connections    int `json:"connections"`
	Boards         int `json:"boards"`
	Elements       int `json:"elements"`
	WriteQueueRows int `json:"writeQueueRows"`
	// SocketBufferedMaxKb is the largest queue of one open socket (the Node name kept).
	SocketBufferedMaxKb int64 `json:"socketBufferedMaxKb"`
	// Sockets by state: ok, congested, dead.
	Sockets map[string]int `json:"sockets"`
}

// Latency is a distribution summary in ms.
type Latency struct {
	P50 float64 `json:"p50"`
	P99 float64 `json:"p99"`
	Max float64 `json:"max"`
}

// StageSummary is one stage of the window.
type StageSummary struct {
	N     int     `json:"n"`
	P50ms float64 `json:"p50ms"`
	P95ms float64 `json:"p95ms"`
	Maxms float64 `json:"maxms"`
	Busy  float64 `json:"busy"`
}

// MeetingCommits is one entry of topMeetings.
type MeetingCommits struct {
	MeetingID string `json:"meetingId"`
	Commits   int    `json:"commits"`
}

// Summary is the summary of one window, the fields in the order of the Node line (elu and
// loopDelayMs renamed; libuvBusy has no Go counterpart). Numbers are rounded to 3 decimals.
type Summary struct {
	WindowS        float64 `json:"windowS"`
	CPUUtil        float64 `json:"cpuUtil"`
	SchedLatencyMs Latency `json:"schedLatencyMs"`
	MessagesPerS   float64 `json:"messagesPerS"`
	FramesOutPerS  float64 `json:"framesOutPerS"`
	KbOutPerS      float64 `json:"kbOutPerS"`
	KbInPerS       float64 `json:"kbInPerS"`
	Gauges
	Heartbeat        map[string]int          `json:"heartbeat"`
	Closes           map[string]int          `json:"closes"`
	TopMeetings      []MeetingCommits        `json:"topMeetings"`
	Stages           map[string]StageSummary `json:"stages"`
	StagesBusy       float64                 `json:"stagesBusy"`
	UnattributedBusy float64                 `json:"unattributedBusy"`
}

// Telemetry is one window of stage samples and counters, and the summary loop. The hooks and the
// summary are in telemetry.go, the runtime readings in runtime.go.
type Telemetry struct {
	settings Settings
	now      func() time.Time
	out      io.Writer

	mu     sync.Mutex
	window *window
	// windowStart and runtimeAt are the start of the current window and the runtime reading then.
	windowStart time.Time
	runtimeAt   RuntimeSample
	// Slow stage throttling per stage (lastSlowLog and suppressed of telemetry.ts).
	lastSlowLog map[string]time.Time
	suppressed  map[string]int

	// The frames and bytes of this instance since it started (the window is the difference from
	// the counts at its start, as Node reads the totals of its counters).
	framesOut, bytesOut, bytesIn atomic.Int64
	countsAtWindow               [3]int64

	// tag is the logger tag of the summary line: "telemetry", or "p0/telemetry" in a cluster.
	tag atomic.Value
}

// Default is the instance the hooks below use; main replaces it before anything runs. Until then it
// records with stage timings on and the slowStageMs of default.yml (100), and writes nowhere.
var Default = New(Settings{StageTimings: true, SlowStage: 100 * time.Millisecond}, time.Now, io.Discard)
