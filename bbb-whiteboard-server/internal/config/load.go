package config

import (
	"errors"
	"fmt"
	"io/fs"
	"net"
	"net/url"
	"os"
	"reflect"
	"strconv"
	"strings"

	"gopkg.in/yaml.v3"
)

// Parse is the defaults merged with an override, as deepMerge of src/config/index.ts: a mapping
// merges key by key into the mapping below it, any other value (a list, a scalar, null) replaces it.
// An empty or absent override (nil, or a YAML document that is only comments) is the defaults. A
// key that Config does not have, in either document, is an error wrapping ErrUnknownKey; so is a
// value of the wrong type (a string for a number). Pure; safe for concurrent use.
func Parse(defaults, override []byte) (*Config, error) {
	return parse(defaults, "default.yml", override, "override")
}

func parse(defaults []byte, defaultsName string, override []byte, overrideName string) (*Config, error) {
	base, err := document(defaults, defaultsName)
	if err != nil {
		return nil, err
	}
	over, err := document(override, overrideName)
	if err != nil {
		return nil, err
	}
	merged := base
	if over != nil {
		if merged == nil {
			merged = over
		} else {
			merged = merge(base, over)
		}
	}
	c := &Config{}
	if merged != nil {
		if err := merged.Decode(c); err != nil {
			return nil, fmt.Errorf("config: %w", err)
		}
	}
	if err := c.Validate(); err != nil {
		return nil, err
	}
	return c, nil
}

// document is the top mapping of one YAML text, its keys checked against Config; nil for a document
// with no content.
func document(text []byte, name string) (*yaml.Node, error) {
	var doc yaml.Node
	if err := yaml.Unmarshal(text, &doc); err != nil {
		return nil, fmt.Errorf("config: %s: %w", name, err)
	}
	if doc.Kind == 0 || len(doc.Content) == 0 {
		return nil, nil
	}
	root := doc.Content[0]
	if root.Kind == yaml.ScalarNode && root.Tag == "!!null" {
		// load() of js-yaml gives null for "~" or "null"; the Node server takes it as no override.
		return nil, nil
	}
	if root.Kind != yaml.MappingNode {
		return nil, fmt.Errorf("config: %s: line %d: the document is not a mapping", name, root.Line)
	}
	if err := checkKeys(root, reflect.TypeOf(Config{}), "", name); err != nil {
		return nil, err
	}
	return root, nil
}

// checkKeys refuses a key the settings do not have (and a key given twice). Only mappings that face
// a struct are walked; a value of the wrong shape is left to Decode, which reports its type.
func checkKeys(n *yaml.Node, t reflect.Type, path, name string) error {
	if n.Kind != yaml.MappingNode || t.Kind() != reflect.Struct {
		return nil
	}
	fields := make(map[string]reflect.Type, t.NumField())
	for i := 0; i < t.NumField(); i++ {
		f := t.Field(i)
		tag := strings.Split(f.Tag.Get("yaml"), ",")[0]
		if tag != "" && tag != "-" {
			fields[tag] = f.Type
		}
	}
	seen := make(map[string]bool, len(n.Content)/2)
	for i := 0; i+1 < len(n.Content); i += 2 {
		k, v := n.Content[i], n.Content[i+1]
		key := path + k.Value
		ft, ok := fields[k.Value]
		if !ok || k.Kind != yaml.ScalarNode {
			return fmt.Errorf("%w: %s (%s, line %d)", ErrUnknownKey, key, name, k.Line)
		}
		if seen[k.Value] {
			return fmt.Errorf("config: %s: line %d: key %s given twice", name, k.Line, key)
		}
		seen[k.Value] = true
		if err := checkKeys(v, ft, key+".", name); err != nil {
			return err
		}
	}
	return nil
}

// merge is deepMerge on YAML nodes: a mapping over a mapping merges, anything else replaces. Neither
// input is changed.
func merge(base, over *yaml.Node) *yaml.Node {
	if base.Kind != yaml.MappingNode || over.Kind != yaml.MappingNode {
		return over
	}
	out := *base
	out.Content = append([]*yaml.Node(nil), base.Content...)
	for i := 0; i+1 < len(over.Content); i += 2 {
		k, v := over.Content[i], over.Content[i+1]
		found := false
		for j := 0; j+1 < len(out.Content); j += 2 {
			if out.Content[j].Value == k.Value {
				out.Content[j+1] = merge(out.Content[j+1], v)
				found = true
				break
			}
		}
		if !found {
			out.Content = append(out.Content, k, v)
		}
	}
	return &out
}

// Load is Parse of DefaultYAML and the file at overridePath; a missing file is no override, any
// other read error is returned.
func Load(overridePath string) (*Config, error) {
	text, err := os.ReadFile(overridePath)
	if errors.Is(err, fs.ErrNotExist) {
		text, err = nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("config: %w", err)
	}
	return parse(DefaultYAML, "default.yml", text, overridePath)
}

// FromEnv is Load of $BBB_WB2_CONFIG_OVERRIDE (DefaultOverridePath when unset), then server.port
// replaced by $BBB_WB2_PORT when set (a value that is not a port number is an error).
func FromEnv() (*Config, error) {
	path := os.Getenv(EnvOverridePath)
	if path == "" {
		path = DefaultOverridePath
	}
	c, err := Load(path)
	if err != nil {
		return nil, err
	}
	if p := os.Getenv(EnvPort); p != "" {
		port, err := strconv.Atoi(p)
		if err != nil || port < 1 || port > 65535 {
			return nil, fmt.Errorf("config: %s=%q is not a port number", EnvPort, p)
		}
		c.Server.Port = port
	}
	return c, nil
}

// Validate refuses settings the server cannot run with (a zero or negative interval, chunk size,
// rate or limit; flushMaxRows below 1; a port outside 1..65535). Parse calls it.
func (c *Config) Validate() error {
	ports := []struct {
		key string
		v   int
	}{
		{"server.port", c.Server.Port},
		{"redis.port", c.Redis.Port},
		{"postgres.port", c.Postgres.Port},
	}
	for _, p := range ports {
		if p.v < 1 || p.v > 65535 {
			return fmt.Errorf("config: %s %d is not a port (1..65535)", p.key, p.v)
		}
	}
	positive := []struct {
		key string
		v   int
	}{
		{"server.maxMessageBytes", c.Server.MaxMessageBytes},
		{"server.heartbeatIntervalMs", c.Server.HeartbeatIntervalMs},
		{"server.snapshotTimeoutMs", c.Server.SnapshotTimeoutMs},
		{"limits.maxElementsPerPage", c.Limits.MaxElementsPerPage},
		{"limits.maxElementBytes", c.Limits.MaxElementBytes},
		{"limits.maxChangesPerCommit", c.Limits.MaxChangesPerCommit},
		{"limits.maxCommitsPerSecond", c.Limits.MaxCommitsPerSecond},
		{"limits.pageChunkSize", c.Limits.PageChunkSize},
		{"limits.maxPreviewsPerSecond", c.Limits.MaxPreviewsPerSecond},
		{"limits.maxBufferedBytes", c.Limits.MaxBufferedBytes},
		{"persistence.flushIntervalMs", c.Persistence.FlushIntervalMs},
		{"persistence.flushMaxRows", c.Persistence.FlushMaxRows},
		{"persistence.retryDelayMs", c.Persistence.RetryDelayMs},
		{"persistence.maxQueuedRows", c.Persistence.MaxQueuedRows},
		{"persistence.purgeIntervalSeconds", c.Persistence.PurgeIntervalSeconds},
		{"postgres.poolSize", c.Postgres.PoolSize},
	}
	for _, p := range positive {
		if p.v < 1 {
			return fmt.Errorf("config: %s %d must be at least 1", p.key, p.v)
		}
	}
	nonNegative := []struct {
		key string
		v   float64
	}{
		{"broadcast.previewBatchMs", float64(c.Broadcast.PreviewBatchMs)},
		{"persistence.purgeAfterMinutes", float64(c.Persistence.PurgeAfterMinutes)},
		{"memory.pageIdleMinutes", c.Memory.PageIdleMinutes},
		{"memory.tombstoneHorizonMinutes", c.Memory.TombstoneHorizonMinutes},
		{"memory.maxResidentElements", float64(c.Memory.MaxResidentElements)},
	}
	for _, p := range nonNegative {
		if p.v < 0 {
			return fmt.Errorf("config: %s %v must not be negative", p.key, p.v)
		}
	}
	return nil
}

// ListenAddr is host:port of the server.
func (c *Config) ListenAddr() string {
	return net.JoinHostPort(c.Server.Host, strconv.Itoa(c.Server.Port))
}

// PostgresURL is the postgres:// URL of the Postgres section (user and password escaped).
func (c *Config) PostgresURL() string {
	u := url.URL{
		Scheme: "postgres",
		User:   url.UserPassword(c.Postgres.User, c.Postgres.Password),
		Host:   net.JoinHostPort(c.Postgres.Host, strconv.Itoa(c.Postgres.Port)),
		Path:   "/" + c.Postgres.Database,
	}
	return u.String()
}

// RedisAddr is host:port of the Redis section.
func (c *Config) RedisAddr() string {
	return net.JoinHostPort(c.Redis.Host, strconv.Itoa(c.Redis.Port))
}
