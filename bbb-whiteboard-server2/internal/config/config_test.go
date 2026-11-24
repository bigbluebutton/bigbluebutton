// The settings of the Go server: default.yml embedded, merged with an override the way the Node
// server merges its own (src/config/index.ts deepMerge: mappings merge, anything else replaces), and
// the refusals (unknown keys, wrong types, values the server cannot run with). The embedded file is
// the Node file except the values in differFromNode, so an override written for one reads the same in
// the other.
package config_test

import (
	"errors"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"sync"
	"testing"

	"gopkg.in/yaml.v3"

	"bbb-whiteboard-server2/internal/config"
)

// nodeDefaultPath is the Node server's default.yml, the file the embedded one is derived from.
const nodeDefaultPath = "../../../bbb-whiteboard-server/config/default.yml"

func mustParse(t testing.TB, override string) *config.Config {
	t.Helper()
	var o []byte
	if override != "" {
		o = []byte(override)
	}
	c, err := config.Parse(config.DefaultYAML, o)
	if err != nil {
		t.Fatalf("Parse(defaults, %q): %v", override, err)
	}
	return c
}

// differFromNode are the keys whose embedded value is not the Node file's: the group commit and the
// residency of the Go server, and the output protocol switched on as every capacity measurement ran
// it (B4B5-RESULTS.md, B6-RESULTS.md, spec 05 section 6 item 2).
var differFromNode = map[string]bool{
	"persistence.flushIntervalMs": true, "persistence.flushMaxRows": true, "memory.enabled": true,
	"lifecycle.enabled": true, "tick.enabled": true, "tiers.enabled": true, "compress.mode": true,
	"protocol.offered": true,
}

func TestDefaultsAreTheNodeValuesButTheMeasuredOnes(t *testing.T) {
	c := mustParse(t, "")
	// The listener of the Node server: the package bbb-whiteboard-server ships the Go server.
	if c.Server.Port != 8788 {
		t.Errorf("server.port %d, want 8788", c.Server.Port)
	}
	// The values that differ from the Node file.
	if !c.Lifecycle.Enabled || !c.Tick.Enabled || !c.Tiers.Enabled || c.Compress.Mode != "shared" {
		t.Errorf("lifecycle %v tick %v tiers %v compress.mode %q, want true true true shared (the measured configuration)",
			c.Lifecycle.Enabled, c.Tick.Enabled, c.Tiers.Enabled, c.Compress.Mode)
	}
	if want := []string{"telemetry", "hb", "batch", "preview-delta", "view", "deflate"}; !reflect.DeepEqual(c.Protocol.Offered, want) {
		t.Errorf("protocol.offered %v, want %v", c.Protocol.Offered, want)
	}
	if c.Cluster.Edges != 0 {
		t.Errorf("cluster.edges %d, want 0 (one process)", c.Cluster.Edges)
	}
	if c.Persistence.FlushIntervalMs != 20 {
		t.Errorf("persistence.flushIntervalMs %d, want 20", c.Persistence.FlushIntervalMs)
	}
	if c.Persistence.FlushMaxRows != 500 {
		t.Errorf("persistence.flushMaxRows %d, want 500", c.Persistence.FlushMaxRows)
	}
	if !c.Memory.Enabled {
		t.Errorf("memory.enabled false, want true")
	}
	// A sample of the values shared with the Node file, one per section.
	cases := []struct {
		name string
		got  any
		want any
	}{
		{"server.host", c.Server.Host, "127.0.0.1"},
		{"server.maxMessageBytes", c.Server.MaxMessageBytes, 8388608},
		{"server.maxConnectionsPerSessionToken", c.Server.MaxConnectionsPerSessionToken, 3},
		{"server.heartbeatIntervalMs", c.Server.HeartbeatIntervalMs, 15000},
		{"server.snapshotTimeoutMs", c.Server.SnapshotTimeoutMs, 5000},
		{"server.compressMinBytes", c.Server.CompressMinBytes, 16384},
		{"server.compressNoContextTakeover", c.Server.CompressNoContextTakeover, false},
		{"limits.maxElementsPerPage", c.Limits.MaxElementsPerPage, 300},
		{"limits.maxElementBytes", c.Limits.MaxElementBytes, 262144},
		{"limits.maxChangesPerCommit", c.Limits.MaxChangesPerCommit, 500},
		{"limits.maxCommitsPerSecond", c.Limits.MaxCommitsPerSecond, 20},
		{"limits.pageChunkSize", c.Limits.PageChunkSize, 500},
		{"limits.previewMaxBufferedBytes", c.Limits.PreviewMaxBufferedBytes, 1048576},
		{"limits.maxPreviewsPerSecond", c.Limits.MaxPreviewsPerSecond, 30},
		{"limits.maxBufferedBytes", c.Limits.MaxBufferedBytes, 33554432},
		{"persistence.retryDelayMs", c.Persistence.RetryDelayMs, 1000},
		{"persistence.maxQueuedRows", c.Persistence.MaxQueuedRows, 50000},
		{"persistence.purgeAfterMinutes", c.Persistence.PurgeAfterMinutes, 60},
		{"persistence.purgeIntervalSeconds", c.Persistence.PurgeIntervalSeconds, 60},
		{"events.publishCommits", c.Events.PublishCommits, true},
		{"log.level", c.Log.Level, "info"},
		{"broadcast.batchElements", c.Broadcast.BatchElements, true},
		{"broadcast.previewBatchMs", c.Broadcast.PreviewBatchMs, 50},
		{"telemetry.stageTimings", c.Telemetry.StageTimings, true},
		{"telemetry.summaryIntervalSeconds", c.Telemetry.SummaryIntervalSeconds, 10},
		{"telemetry.slowStageMs", c.Telemetry.SlowStageMs, 100},
		{"protocol.telemetrySampleRate", c.Protocol.TelemetrySampleRate, 0.1},
		{"protocol.telemetryIntervalS", c.Protocol.TelemetryIntervalS, 30},
		{"lifecycle.idleTimeoutMs", c.Lifecycle.IdleTimeoutMs, 60000},
		{"lifecycle.outputBudgetBytes", c.Lifecycle.OutputBudgetBytes, 536870912},
		{"lifecycle.reconnect.baseMs", c.Lifecycle.Reconnect.BaseMs, 1000},
		{"lifecycle.reconnect.maxMs", c.Lifecycle.Reconnect.MaxMs, 30000},
		{"tick.targetLoad", c.Tick.TargetLoad, 0.5},
		{"tick.sliceSockets", c.Tick.SliceSockets, 100},
		{"preview.maxBytesPerStreamPerSecond", c.Preview.MaxBytesPerStreamPerSecond, 4096},
		{"tiers.kEditor", c.Tiers.KEditor, 16},
		{"tiers.writerCapacity", c.Tiers.WriterCapacity, 25},
		{"compress.cacheEntries", c.Compress.CacheEntries, 64},
		{"memory.pageIdleMinutes", c.Memory.PageIdleMinutes, 10.0},
		{"memory.maxResidentElements", c.Memory.MaxResidentElements, 30000},
		{"memory.tombstoneHorizonMinutes", c.Memory.TombstoneHorizonMinutes, 30.0},
		{"memory.tombstoneHorizonFactor", c.Memory.TombstoneHorizonFactor, 2},
		{"memory.snapshotEntries", c.Memory.SnapshotEntries, 256},
		{"redis.host", c.Redis.Host, "127.0.0.1"},
		{"redis.port", c.Redis.Port, 6379},
		{"redis.channels.publish", c.Redis.Channels.Publish, "to-akka-apps-redis-channel"},
		{"redis.channels.subscribe", c.Redis.Channels.Subscribe, "from-akka-apps-redis-channel"},
		{"postgres.host", c.Postgres.Host, "127.0.0.1"},
		{"postgres.port", c.Postgres.Port, 5432},
		{"postgres.database", c.Postgres.Database, "bbb_whiteboard"},
		{"postgres.user", c.Postgres.User, "bbb_whiteboard"},
		{"postgres.password", c.Postgres.Password, "bbb_whiteboard"},
		{"postgres.poolSize", c.Postgres.PoolSize, 5},
	}
	for _, tc := range cases {
		if !reflect.DeepEqual(tc.got, tc.want) {
			t.Errorf("%s = %v (%T), want %v (%T)", tc.name, tc.got, tc.got, tc.want, tc.want)
		}
	}
	if c.Redis.Password != nil {
		t.Errorf("redis.password: null in the file gives a nil pointer, got %q", *c.Redis.Password)
	}
}

// flatten turns a decoded YAML tree into dotted keys with scalar (or list) leaves.
func flatten(prefix string, v any, out map[string]any) {
	m, ok := v.(map[string]any)
	if !ok {
		out[prefix] = v
		return
	}
	for k, child := range m {
		key := k
		if prefix != "" {
			key = prefix + "." + k
		}
		flatten(key, child, out)
	}
}

// gainedWithA5 is a key of the embedded file that the Node file of this branch does not have yet: the
// cluster section and server.listenMode land in the Node file with A5, a separate branch, with the
// same values (B6-SPEC section 1). Once the Node file has a key, the loop over its keys compares the
// values as for any other key.
func gainedWithA5(key string) bool {
	return key == "server.listenMode" || strings.HasPrefix(key, "cluster.")
}

// TestDefaultYAMLEqualsTheNodeFileButTheMeasuredValues reads both files as generic YAML: the same keys,
// the same values, but those of differFromNode.
func TestDefaultYAMLEqualsTheNodeFileButTheMeasuredValues(t *testing.T) {
	nodeText, err := os.ReadFile(nodeDefaultPath)
	if err != nil {
		t.Skipf("the Node default.yml is not beside this module: %v", err)
	}
	var node, local any
	if err := yaml.Unmarshal(nodeText, &node); err != nil {
		t.Fatalf("Node default.yml: %v", err)
	}
	if err := yaml.Unmarshal(config.DefaultYAML, &local); err != nil {
		t.Fatalf("embedded default.yml: %v", err)
	}
	nodeFlat, localFlat := map[string]any{}, map[string]any{}
	flatten("", node, nodeFlat)
	flatten("", local, localFlat)
	differ := differFromNode
	for key, want := range nodeFlat {
		got, ok := localFlat[key]
		if !ok {
			t.Errorf("key %s of the Node file is missing from the embedded one", key)
			continue
		}
		if differ[key] {
			if reflect.DeepEqual(got, want) {
				t.Errorf("key %s is one of those that must differ, but both files say %v", key, got)
			}
			continue
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("key %s: embedded %v (%T), Node %v (%T)", key, got, got, want, want)
		}
	}
	for key := range localFlat {
		if _, ok := nodeFlat[key]; !ok && !gainedWithA5(key) {
			t.Errorf("key %s of the embedded file is not in the Node file", key)
		}
	}
	if got := localFlat["server.port"]; got != 8788 {
		t.Errorf("server.port in the file %v, want 8788", got)
	}
}

func TestEmptyOverrideIsTheDefaults(t *testing.T) {
	want := mustParse(t, "")
	for name, override := range map[string][]byte{
		"nil":          nil,
		"empty":        {},
		"only comment": []byte("# nothing here\n"),
		"only newline": []byte("\n"),
	} {
		got, err := config.Parse(config.DefaultYAML, override)
		if err != nil {
			t.Errorf("%s override: %v", name, err)
			continue
		}
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s override changed the defaults", name)
		}
	}
}

func TestMergeMappingsKeyByKey(t *testing.T) {
	c := mustParse(t, "server:\n  port: 9000\nredis:\n  channels:\n    publish: test-out\nmemory:\n  enabled: false\n")
	if c.Server.Port != 9000 {
		t.Errorf("server.port %d, want 9000 (overridden)", c.Server.Port)
	}
	if c.Server.Host != "127.0.0.1" || c.Server.MaxMessageBytes != 8388608 {
		t.Errorf("the rest of server kept the defaults: host %q maxMessageBytes %d", c.Server.Host, c.Server.MaxMessageBytes)
	}
	if c.Redis.Channels.Publish != "test-out" {
		t.Errorf("redis.channels.publish %q, want test-out", c.Redis.Channels.Publish)
	}
	if c.Redis.Channels.Subscribe != "from-akka-apps-redis-channel" {
		t.Errorf("redis.channels.subscribe %q changed by a sibling override", c.Redis.Channels.Subscribe)
	}
	if c.Redis.Host != "127.0.0.1" || c.Redis.Port != 6379 {
		t.Errorf("redis host/port changed by a nested override: %s:%d", c.Redis.Host, c.Redis.Port)
	}
	if c.Memory.Enabled {
		t.Errorf("memory.enabled stayed true")
	}
	if c.Memory.MaxResidentElements != 30000 {
		t.Errorf("memory.maxResidentElements %d changed by a sibling override", c.Memory.MaxResidentElements)
	}
	// Untouched sections are the defaults.
	if c.Persistence.FlushIntervalMs != 20 || c.Postgres.Database != "bbb_whiteboard" {
		t.Errorf("untouched sections changed")
	}
}

func TestListReplacesWholeAndScalarsReplace(t *testing.T) {
	// A list is replaced, not appended (offered: [] in the defaults, then [batch, telemetry]).
	c := mustParse(t, "protocol:\n  offered: [batch, telemetry]\n")
	if !reflect.DeepEqual(c.Protocol.Offered, []string{"batch", "telemetry"}) {
		t.Errorf("protocol.offered %v, want [batch telemetry]", c.Protocol.Offered)
	}
	// The same from a list that already has entries in the defaults: replaced, not merged by index.
	defaults := []byte("protocol:\n  offered: [a, b, c]\n")
	one := []byte("protocol:\n  offered: [z]\n")
	c2, err := config.Parse(mergeInto(t, defaults), one)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if !reflect.DeepEqual(c2.Protocol.Offered, []string{"z"}) {
		t.Errorf("a list override replaces the whole list: got %v, want [z]", c2.Protocol.Offered)
	}
	// An empty list replaces too.
	c3, err := config.Parse(mergeInto(t, defaults), []byte("protocol:\n  offered: []\n"))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if len(c3.Protocol.Offered) != 0 {
		t.Errorf("an empty list override gives an empty list, got %v", c3.Protocol.Offered)
	}
	// A float where the default is a float, a string where it is a string.
	c4 := mustParse(t, "memory:\n  pageIdleMinutes: 0.5\nlog:\n  level: debug\n")
	if c4.Memory.PageIdleMinutes != 0.5 {
		t.Errorf("memory.pageIdleMinutes %v, want 0.5 (fractions allowed)", c4.Memory.PageIdleMinutes)
	}
	if c4.Log.Level != "debug" {
		t.Errorf("log.level %q, want debug", c4.Log.Level)
	}
}

// mergeInto is the embedded defaults with a document applied, serialized back so it can be the
// defaults of another Parse (the override rules are the same at both levels).
func mergeInto(t testing.TB, doc []byte) []byte {
	t.Helper()
	c, err := config.Parse(config.DefaultYAML, doc)
	if err != nil {
		t.Fatalf("Parse(defaults, %q): %v", doc, err)
	}
	out, err := yaml.Marshal(c)
	if err != nil {
		t.Fatalf("Marshal: %v", err)
	}
	return out
}

func TestRedisPasswordNullAndString(t *testing.T) {
	c := mustParse(t, "redis:\n  password: secret\n")
	if c.Redis.Password == nil || *c.Redis.Password != "secret" {
		t.Fatalf("redis.password = %v, want \"secret\"", c.Redis.Password)
	}
	// null replaces a string in the defaults (a scalar or null replaces).
	withPassword := mergeInto(t, []byte("redis:\n  password: secret\n"))
	c2, err := config.Parse(withPassword, []byte("redis:\n  password: null\n"))
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if c2.Redis.Password != nil {
		t.Errorf("redis.password: null did not clear the string %q", *c2.Redis.Password)
	}
	// An empty override leaves the string.
	c3, err := config.Parse(withPassword, nil)
	if err != nil {
		t.Fatalf("Parse: %v", err)
	}
	if c3.Redis.Password == nil || *c3.Redis.Password != "secret" {
		t.Errorf("a missing key keeps the defaults' password")
	}
	// An empty string is a password, not null.
	c4 := mustParse(t, "redis:\n  password: \"\"\n")
	if c4.Redis.Password == nil || *c4.Redis.Password != "" {
		t.Errorf("redis.password: \"\" gives an empty string, got %v", c4.Redis.Password)
	}
}

func TestUnknownKeysAreRefused(t *testing.T) {
	cases := map[string]string{
		"top level":        "whiteboard:\n  enabled: true\n",
		"inside a section": "server:\n  prot: 1\n",
		"nested":           "redis:\n  channels:\n    publsh: x\n",
		"wrong case":       "server:\n  Port: 1\n",
		"typo beside good": "persistence:\n  flushIntervalMs: 20\n  flushMaxRow: 500\n",
	}
	for name, override := range cases {
		_, err := config.Parse(config.DefaultYAML, []byte(override))
		if err == nil {
			t.Errorf("%s: an unknown key passed: %q", name, override)
			continue
		}
		if !errors.Is(err, config.ErrUnknownKey) {
			t.Errorf("%s: error %v does not wrap ErrUnknownKey", name, err)
		}
	}
	// The error names the key.
	_, err := config.Parse(config.DefaultYAML, []byte("server:\n  prot: 1\n"))
	if err == nil || !strings.Contains(err.Error(), "prot") {
		t.Errorf("the error does not name the key: %v", err)
	}
	// In the defaults too (a broken embedded file never starts the server).
	bad := strings.Replace(string(config.DefaultYAML), "poolSize: 5", "poolSize: 5\n  extra: 1", 1)
	if bad == string(config.DefaultYAML) {
		t.Fatalf("test setup: could not add a key to the defaults")
	}
	_, err = config.Parse([]byte(bad), nil)
	if !errors.Is(err, config.ErrUnknownKey) {
		t.Errorf("an unknown key in the defaults: %v, want ErrUnknownKey", err)
	}
}

func TestWrongTypesAreRefused(t *testing.T) {
	cases := map[string]string{
		"string for a number": "server:\n  port: eight\n",
		"string for an int":   "limits:\n  maxElementsPerPage: many\n",
		"list for a scalar":   "log:\n  level: [a, b]\n",
		"mapping for scalar":  "server:\n  port:\n    value: 1\n",
		"scalar for section":  "server: 1\n",
		"string for bool":     "memory:\n  enabled: maybe\n",
		"list for mapping":    "redis:\n  channels: [a]\n",
		"not yaml":            "server: [\n",
	}
	for name, override := range cases {
		if _, err := config.Parse(config.DefaultYAML, []byte(override)); err == nil {
			t.Errorf("%s: passed: %q", name, override)
		}
	}
}

func TestValidateRefusesWhatTheServerCannotRunWith(t *testing.T) {
	bad := map[string]string{
		"port 0":                   "server:\n  port: 0\n",
		"port above 65535":         "server:\n  port: 65536\n",
		"port negative":            "server:\n  port: -1\n",
		"flushIntervalMs 0":        "persistence:\n  flushIntervalMs: 0\n",
		"flushIntervalMs negative": "persistence:\n  flushIntervalMs: -5\n",
		"flushMaxRows 0":           "persistence:\n  flushMaxRows: 0\n",
		"retryDelayMs 0":           "persistence:\n  retryDelayMs: 0\n",
		"maxQueuedRows 0":          "persistence:\n  maxQueuedRows: 0\n",
		"pageChunkSize 0":          "limits:\n  pageChunkSize: 0\n",
		"maxCommitsPerSecond 0":    "limits:\n  maxCommitsPerSecond: 0\n",
		"maxElementsPerPage 0":     "limits:\n  maxElementsPerPage: 0\n",
		"maxElementBytes 0":        "limits:\n  maxElementBytes: 0\n",
		"maxChangesPerCommit 0":    "limits:\n  maxChangesPerCommit: 0\n",
		"maxMessageBytes 0":        "server:\n  maxMessageBytes: 0\n",
		"heartbeatIntervalMs 0":    "server:\n  heartbeatIntervalMs: 0\n",
		"snapshotTimeoutMs 0":      "server:\n  snapshotTimeoutMs: 0\n",
		"poolSize 0":               "postgres:\n  poolSize: 0\n",
	}
	for name, override := range bad {
		if _, err := config.Parse(config.DefaultYAML, []byte(override)); err == nil {
			t.Errorf("%s: Parse accepted %q", name, override)
		}
	}
	good := map[string]string{
		"port 1":             "server:\n  port: 1\n",
		"port 65535":         "server:\n  port: 65535\n",
		"flushMaxRows 1":     "persistence:\n  flushMaxRows: 1\n",
		"previewBatchMs 0":   "broadcast:\n  previewBatchMs: 0\n",
		"snapshotEntries 0":  "memory:\n  snapshotEntries: 0\n",
		"offered empty":      "protocol:\n  offered: []\n",
		"summaryInterval 0":  "telemetry:\n  summaryIntervalSeconds: 0\n",
		"purgeAfterMinutes0": "persistence:\n  purgeAfterMinutes: 0\n",
	}
	for name, override := range good {
		if _, err := config.Parse(config.DefaultYAML, []byte(override)); err != nil {
			t.Errorf("%s: Parse refused %q: %v", name, override, err)
		}
	}
	// Validate on its own, on a config changed after Parse.
	c := mustParse(t, "")
	if err := c.Validate(); err != nil {
		t.Errorf("Validate of the defaults: %v", err)
	}
	c.Persistence.FlushMaxRows = 0
	if err := c.Validate(); err == nil {
		t.Errorf("Validate accepted flushMaxRows 0")
	}
}

func TestLoadFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "override.yml")
	if err := os.WriteFile(path, []byte("server:\n  port: 9100\nlog:\n  level: debug\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := config.Load(path)
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if c.Server.Port != 9100 || c.Log.Level != "debug" {
		t.Errorf("the file was not applied: port %d level %s", c.Server.Port, c.Log.Level)
	}
	if c.Persistence.FlushMaxRows != 500 {
		t.Errorf("the embedded defaults were not the base: flushMaxRows %d", c.Persistence.FlushMaxRows)
	}
	// A missing file is no override.
	c2, err := config.Load(filepath.Join(dir, "missing.yml"))
	if err != nil {
		t.Fatalf("Load of a missing file: %v", err)
	}
	if !reflect.DeepEqual(c2, mustParse(t, "")) {
		t.Errorf("a missing file is not the defaults")
	}
	// Any other read error is returned (a directory).
	if _, err := config.Load(dir); err == nil {
		t.Errorf("Load of a directory passed")
	}
	// An unknown key in the file is refused and the error names the file or the key.
	badPath := filepath.Join(dir, "bad.yml")
	if err := os.WriteFile(badPath, []byte("server:\n  prot: 1\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	_, err = config.Load(badPath)
	if !errors.Is(err, config.ErrUnknownKey) {
		t.Errorf("Load of a file with an unknown key: %v, want ErrUnknownKey", err)
	}
}

func TestFromEnv(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "second.yml")
	if err := os.WriteFile(path, []byte("server:\n  port: 9200\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	t.Setenv(config.EnvOverridePath, path)
	t.Setenv(config.EnvPort, "")
	c, err := config.FromEnv()
	if err != nil {
		t.Fatalf("FromEnv: %v", err)
	}
	if c.Server.Port != 9200 {
		t.Errorf("port %d, want 9200 from the file", c.Server.Port)
	}
	t.Setenv(config.EnvPort, "9300")
	c, err = config.FromEnv()
	if err != nil {
		t.Fatalf("FromEnv with a port: %v", err)
	}
	if c.Server.Port != 9300 {
		t.Errorf("port %d, want 9300 from the environment over the file", c.Server.Port)
	}
	for _, bad := range []string{"abc", "0", "70000", "-1", "8789x"} {
		t.Setenv(config.EnvPort, bad)
		if _, err := config.FromEnv(); err == nil {
			t.Errorf("%s=%q passed", config.EnvPort, bad)
		}
	}
	// A path to no file: the defaults, no error.
	t.Setenv(config.EnvPort, "")
	t.Setenv(config.EnvOverridePath, filepath.Join(dir, "absent.yml"))
	c, err = config.FromEnv()
	if err != nil {
		t.Fatalf("FromEnv with an absent file: %v", err)
	}
	if c.Server.Port != 8788 {
		t.Errorf("port %d, want the default 8788", c.Server.Port)
	}
	if config.DefaultOverridePath != "/etc/bigbluebutton/bbb-whiteboard-server.yml" {
		t.Errorf("DefaultOverridePath %q", config.DefaultOverridePath)
	}
}

func TestAddresses(t *testing.T) {
	c := mustParse(t, "")
	if got := c.ListenAddr(); got != "127.0.0.1:8788" {
		t.Errorf("ListenAddr %q, want 127.0.0.1:8788", got)
	}
	if got := c.RedisAddr(); got != "127.0.0.1:6379" {
		t.Errorf("RedisAddr %q, want 127.0.0.1:6379", got)
	}
	if got := c.PostgresURL(); got != "postgres://bbb_whiteboard:bbb_whiteboard@127.0.0.1:5432/bbb_whiteboard" {
		t.Errorf("PostgresURL %q", got)
	}
	// User and password with characters a URL must escape round-trip through net/url.
	c2 := mustParse(t, "postgres:\n  user: \"us er\"\n  password: \"p@ss/w:rd%\"\n  host: db.local\n  port: 5433\n  database: wb\n")
	u, err := url.Parse(c2.PostgresURL())
	if err != nil {
		t.Fatalf("PostgresURL %q does not parse: %v", c2.PostgresURL(), err)
	}
	pw, _ := u.User.Password()
	if u.Scheme != "postgres" || u.User.Username() != "us er" || pw != "p@ss/w:rd%" || u.Host != "db.local:5433" || u.Path != "/wb" {
		t.Errorf("PostgresURL %q: scheme %s user %q password %q host %s path %s", c2.PostgresURL(), u.Scheme, u.User.Username(), pw, u.Host, u.Path)
	}
	c3 := mustParse(t, "server:\n  host: 0.0.0.0\n  port: 80\n")
	if got := c3.ListenAddr(); got != "0.0.0.0:80" {
		t.Errorf("ListenAddr %q, want 0.0.0.0:80", got)
	}
}

// TestParseIsPure: the defaults are not changed by an override, and Parse runs concurrently.
func TestParseIsPure(t *testing.T) {
	before := string(config.DefaultYAML)
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			override := []byte("server:\n  port: 9000\n")
			if i%2 == 1 {
				override = nil
			}
			c, err := config.Parse(config.DefaultYAML, override)
			if err != nil {
				t.Errorf("Parse: %v", err)
				return
			}
			want := 8788
			if i%2 == 0 {
				want = 9000
			}
			if c.Server.Port != want {
				t.Errorf("port %d, want %d", c.Server.Port, want)
			}
		}(i)
	}
	wg.Wait()
	if string(config.DefaultYAML) != before {
		t.Errorf("DefaultYAML changed")
	}
	a := mustParse(t, "server:\n  port: 1\n")
	b := mustParse(t, "")
	if a.Server.Port == b.Server.Port {
		t.Errorf("one Parse leaked into the next")
	}
}

func TestClusterSection(t *testing.T) {
	c := mustParse(t, "")
	want := config.Cluster{
		Edges: 0, Processors: 2, SocketDir: "", InternMinBytes: 1024, IPCHighWaterBytes: 8388608, MaxFrameBytes: 67108864,
		StateIntervalMs: 250, MetricsTimeoutMs: 1000, ControlTimeoutMs: 2000,
		Restart: config.ClusterRestart{BaseMs: 1000, MaxMs: 30000},
	}
	if c.Cluster != want {
		t.Errorf("cluster defaults\n got %+v\nwant %+v", c.Cluster, want)
	}
	if c.Server.ListenMode != "cluster" {
		t.Errorf("server.listenMode %q, want cluster", c.Server.ListenMode)
	}

	// An override merges key by key, the nested restart mapping too.
	o := mustParse(t, "server:\n  listenMode: reusePort\ncluster:\n  edges: 4\n  socketDir: /run/wb2\n  restart:\n    maxMs: 5000\n")
	want.Edges, want.SocketDir, want.Restart.MaxMs = 4, "/run/wb2", 5000
	if o.Cluster != want {
		t.Errorf("cluster override\n got %+v\nwant %+v", o.Cluster, want)
	}
	if o.Server.ListenMode != "reusePort" {
		t.Errorf("server.listenMode %q, want reusePort", o.Server.ListenMode)
	}

	for name, override := range map[string]string{
		"unknown key":            "cluster:\n  edgs: 2\n",
		"unknown key in restart": "cluster:\n  restart:\n    baseMS: 2\n",
	} {
		if _, err := config.Parse(config.DefaultYAML, []byte(override)); !errors.Is(err, config.ErrUnknownKey) {
			t.Errorf("%s: %v, want ErrUnknownKey", name, err)
		}
	}
	if _, err := config.Parse(config.DefaultYAML, []byte("cluster:\n  edges: two\n")); err == nil {
		t.Errorf("cluster.edges: two was accepted")
	}
}
