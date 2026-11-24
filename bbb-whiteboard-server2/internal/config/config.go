// Package config is the settings of the Go whiteboard server: default.yml embedded in the binary,
// overridden by /etc/bigbluebutton/bbb-whiteboard-server.yml. The keys are the Node server's
// (bbb-whiteboard-server/config/default.yml, camelCase, the same sections) so an override written
// for one reads the same in the other; a key neither knows is refused, so a typo does not pass
// silently.
package config

import (
	_ "embed"
	"errors"
)

// DefaultYAML is the embedded default.yml. It differs from the Node file only in values:
// persistence.flushIntervalMs 20, persistence.flushMaxRows 500, memory.enabled true, and the output
// protocol on (lifecycle, tick and tiers enabled, compress.mode shared, every capability offered).
//
//go:embed default.yml
var DefaultYAML []byte

// DefaultOverridePath is where the package's override lives (the Node server's path: the package
// bbb-whiteboard-server ships the Go server).
const DefaultOverridePath = "/etc/bigbluebutton/bbb-whiteboard-server.yml"

// Environment variables read by FromEnv, for a second instance beside the installed one (tests).
const (
	EnvOverridePath = "BBB_WB2_CONFIG_OVERRIDE"
	EnvPort         = "BBB_WB2_PORT"
)

// ErrUnknownKey wraps the refusal of a key the settings do not have (the error names the key and
// the file, as yaml.v3 KnownFields reports it).
var ErrUnknownKey = errors.New("config: unknown key")

// Config is the whole settings tree. Field names are the YAML keys.
type Config struct {
	Server      Server      `yaml:"server"`
	Limits      Limits      `yaml:"limits"`
	Persistence Persistence `yaml:"persistence"`
	Events      Events      `yaml:"events"`
	Log         Log         `yaml:"log"`
	Broadcast   Broadcast   `yaml:"broadcast"`
	Telemetry   Telemetry   `yaml:"telemetry"`
	Protocol    Protocol    `yaml:"protocol"`
	Lifecycle   Lifecycle   `yaml:"lifecycle"`
	Tick        Tick        `yaml:"tick"`
	Preview     Preview     `yaml:"preview"`
	Tiers       Tiers       `yaml:"tiers"`
	Compress    Compress    `yaml:"compress"`
	Memory      Memory      `yaml:"memory"`
	Redis       Redis       `yaml:"redis"`
	Postgres    Postgres    `yaml:"postgres"`
	Cluster     Cluster     `yaml:"cluster"`
}

// Server is the listener and the per-socket rules.
type Server struct {
	Host                          string `yaml:"host"`
	Port                          int    `yaml:"port"`
	MaxMessageBytes               int    `yaml:"maxMessageBytes"`
	MaxConnectionsPerSessionToken int    `yaml:"maxConnectionsPerSessionToken"`
	HeartbeatIntervalMs           int    `yaml:"heartbeatIntervalMs"`
	SnapshotTimeoutMs             int    `yaml:"snapshotTimeoutMs"`
	CompressMinBytes              int    `yaml:"compressMinBytes"`
	CompressNoContextTakeover     bool   `yaml:"compressNoContextTakeover"`
	// ListenMode with cluster.edges > 0: cluster (the primary hands the connections to the edges) or
	// reusePort (each edge listens itself).
	ListenMode string `yaml:"listenMode"`
}

// Limits are the board's and the connection's limits.
type Limits struct {
	MaxElementsPerPage      int `yaml:"maxElementsPerPage"`
	MaxElementBytes         int `yaml:"maxElementBytes"`
	MaxChangesPerCommit     int `yaml:"maxChangesPerCommit"`
	MaxCommitsPerSecond     int `yaml:"maxCommitsPerSecond"`
	PageChunkSize           int `yaml:"pageChunkSize"`
	PreviewMaxBufferedBytes int `yaml:"previewMaxBufferedBytes"`
	MaxPreviewsPerSecond    int `yaml:"maxPreviewsPerSecond"`
	MaxBufferedBytes        int `yaml:"maxBufferedBytes"`
}

// Persistence is the group commit and the purge.
type Persistence struct {
	FlushIntervalMs      int `yaml:"flushIntervalMs"`
	FlushMaxRows         int `yaml:"flushMaxRows"`
	RetryDelayMs         int `yaml:"retryDelayMs"`
	MaxQueuedRows        int `yaml:"maxQueuedRows"`
	PurgeAfterMinutes    int `yaml:"purgeAfterMinutes"`
	PurgeIntervalSeconds int `yaml:"purgeIntervalSeconds"`
}

// Events is what is reported to akka-apps.
type Events struct {
	PublishCommits bool `yaml:"publishCommits"`
}

// Log is the log level (debug, info, warn, error).
type Log struct {
	Level string `yaml:"level"`
}

// Broadcast is the v1 fan-out of src/batch.ts.
type Broadcast struct {
	BatchElements  bool `yaml:"batchElements"`
	PreviewBatchMs int  `yaml:"previewBatchMs"`
}

// Telemetry is parsed for compatibility (the Go metrics are a later milestone).
type Telemetry struct {
	StageTimings           bool `yaml:"stageTimings"`
	SummaryIntervalSeconds int  `yaml:"summaryIntervalSeconds"`
	SlowStageMs            int  `yaml:"slowStageMs"`
}

// Protocol is the capability offer (B4); in B3 every welcome is the v1 one.
type Protocol struct {
	Offered             []string `yaml:"offered"`
	TelemetrySampleRate float64  `yaml:"telemetrySampleRate"`
	TelemetryIntervalS  int      `yaml:"telemetryIntervalS"`
}

// Reconnect is lifecycle.reconnect.
type Reconnect struct {
	BaseMs int `yaml:"baseMs"`
	MaxMs  int `yaml:"maxMs"`
}

// Lifecycle is the connection life of the output protocol (B4); parsed only.
type Lifecycle struct {
	Enabled               bool      `yaml:"enabled"`
	IdleTimeoutMs         int       `yaml:"idleTimeoutMs"`
	CongestedBytes        int       `yaml:"congestedBytes"`
	RecoveredBytes        int       `yaml:"recoveredBytes"`
	DeadBytes             int       `yaml:"deadBytes"`
	CongestedDeadMs       int       `yaml:"congestedDeadMs"`
	OutputBudgetBytes     int       `yaml:"outputBudgetBytes"`
	AdmissionPerSecond    int       `yaml:"admissionPerSecond"`
	AdmissionRetryAfterMs int       `yaml:"admissionRetryAfterMs"`
	DrainWindowMs         int       `yaml:"drainWindowMs"`
	Reconnect             Reconnect `yaml:"reconnect"`
}

// Tick is the fan-out clock (B4); parsed only.
type Tick struct {
	Enabled        bool    `yaml:"enabled"`
	MinMs          int     `yaml:"minMs"`
	MaxMs          int     `yaml:"maxMs"`
	TargetLoad     float64 `yaml:"targetLoad"`
	InitialFrameUs int     `yaml:"initialFrameUs"`
	SliceSockets   int     `yaml:"sliceSockets"`
}

// Preview is the preview-delta streams (B4); parsed only.
type Preview struct {
	MaxBytesPerStreamPerSecond int `yaml:"maxBytesPerStreamPerSecond"`
	TimeoutMs                  int `yaml:"timeoutMs"`
	ResyncMinIntervalMs        int `yaml:"resyncMinIntervalMs"`
}

// Tiers is the receiver tiers (B4); parsed only.
type Tiers struct {
	Enabled            bool `yaml:"enabled"`
	KEditor            int  `yaml:"kEditor"`
	KViewer            int  `yaml:"kViewer"`
	ViewerPreviewEvery int  `yaml:"viewerPreviewEvery"`
	WriterCapacity     int  `yaml:"writerCapacity"`
}

// Compress is the shared compression (B4); parsed only.
type Compress struct {
	Mode           string `yaml:"mode"`
	MinBytes       int    `yaml:"minBytes"`
	Level          int    `yaml:"level"`
	OffThreadBytes int    `yaml:"offThreadBytes"`
	CacheEntries   int    `yaml:"cacheEntries"`
}

// Memory is page residency (M6 design, B2 item 5).
type Memory struct {
	Enabled                 bool    `yaml:"enabled"`
	PageIdleMinutes         float64 `yaml:"pageIdleMinutes"`
	MaxResidentElements     int     `yaml:"maxResidentElements"`
	TombstoneHorizonMinutes float64 `yaml:"tombstoneHorizonMinutes"`
	TombstoneHorizonFactor  int     `yaml:"tombstoneHorizonFactor"`
	SnapshotEntries         int     `yaml:"snapshotEntries"`
}

// RedisChannels are the akka-apps channels.
type RedisChannels struct {
	Publish   string `yaml:"publish"`
	Subscribe string `yaml:"subscribe"`
}

// Redis is the akka-apps bus. Password nil is no password (null in YAML).
type Redis struct {
	Host     string        `yaml:"host"`
	Port     int           `yaml:"port"`
	Password *string       `yaml:"password"`
	Channels RedisChannels `yaml:"channels"`
}

// Postgres is the bbb_whiteboard database.
type Postgres struct {
	Host     string `yaml:"host"`
	Port     int    `yaml:"port"`
	Database string `yaml:"database"`
	User     string `yaml:"user"`
	Password string `yaml:"password"`
	PoolSize int    `yaml:"poolSize"`
}

// Cluster is the several processes of B6 (B6-SPEC.md): edges 0 keeps the single process.
type Cluster struct {
	Edges             int            `yaml:"edges"`
	Processors        int            `yaml:"processors"`
	SocketDir         string         `yaml:"socketDir"`
	InternMinBytes    int            `yaml:"internMinBytes"`
	IPCHighWaterBytes int            `yaml:"ipcHighWaterBytes"`
	MaxFrameBytes     int            `yaml:"maxFrameBytes"`
	StateIntervalMs   int            `yaml:"stateIntervalMs"`
	MetricsTimeoutMs  int            `yaml:"metricsTimeoutMs"`
	ControlTimeoutMs  int            `yaml:"controlTimeoutMs"`
	Restart           ClusterRestart `yaml:"restart"`
}

// ClusterRestart is the respawn delay of a child: baseMs x 2^(failures - 1), at most maxMs.
type ClusterRestart struct {
	BaseMs int `yaml:"baseMs"`
	MaxMs  int `yaml:"maxMs"`
}
