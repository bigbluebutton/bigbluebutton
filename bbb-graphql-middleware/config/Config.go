package config

import (
	"fmt"
	"io/ioutil"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"sync"

	"dario.cat/mergo"
	log "github.com/sirupsen/logrus"
	"gopkg.in/yaml.v3"
)

var (
	instance *Config
	once     sync.Once
)

var (
	DefaultConfigPath  = "/usr/share/bbb-graphql-middleware/config.yml"
	OverrideConfigPath = "/etc/bigbluebutton/bbb-graphql-middleware.yml"
)

type Config struct {
	Server struct {
		Host                                 string `yaml:"listen_host"`
		Port                                 int    `yaml:"listen_port"`
		MaxConnections                       int    `yaml:"max_connections"`
		MaxConnectionsPerSecond              int    `yaml:"max_connections_per_second"`
		MaxConnectionsPerSessionToken        int    `yaml:"max_connections_per_session_token"`
		MaxConnectionQueriesPerMinute        int    `yaml:"max_connection_queries_per_minute"`
		MaxConnectionMutationsPerMinute      int    `yaml:"max_connection_mutations_per_minute"`
		MaxConnectionConcurrentSubscriptions int    `yaml:"max_connection_concurrent_subscriptions"`
		MaxQueryLength                       int    `yaml:"max_query_length"`
		MaxQueryDepth                        int    `yaml:"max_query_depth"`
		MaxQueryVariablesLength              int    `yaml:"max_query_variables_length"`
		MaxMutationLength                    int    `yaml:"max_mutation_length"`
		AuthorizedCrossOrigin                string `yaml:"authorized_cross_origin"`
		JsonPatchDisabled                    bool   `yaml:"json_patch_disabled"`
		SubscriptionAllowedList              string `yaml:"subscriptions_allowed_list"`
		SubscriptionsDeniedList              string `yaml:"subscriptions_denied_list"`
		WebsocketIdleTimeoutSeconds          int    `yaml:"websocket_idle_timeout_seconds"`
	} `yaml:"server"`
	Redis struct {
		Host     string `yaml:"host"`
		Port     int32  `yaml:"port"`
		Password string `yaml:"password"`
	} `yaml:"redis"`
	Hasura struct {
		Url string `yaml:"url"`
	} `yaml:"hasura"`
	GraphqlActions struct {
		Url string `yaml:"url"`
	} `yaml:"graphql-actions"`
	AuthHook struct {
		Url string `yaml:"url"`
	} `yaml:"auth_hook"`
	SessionVarsHook struct {
		Url string `yaml:"url"`
	} `yaml:"session_vars_hook"`
	LogLevel                           string `yaml:"log_level"`
	PrometheusAdvancedMetricsEnabled   bool   `yaml:"prometheus_advanced_metrics_enabled"`
	PrometheusOperationNameLimit       int    `yaml:"prometheus_operation_name_limit"`
	PrometheusClientOperationNamesFile string `yaml:"prometheus_client_operation_names_file"`
	DumpQueriesDir                     string `yaml:"dump_queries_dir"`
}

func GetConfig() *Config {
	once.Do(func() {
		instance = &Config{}
		instance.loadConfigs()
	})
	return instance
}

func (c *Config) loadConfigs() {
	// Load default config file
	configDefault, err := loadConfigFile(DefaultConfigPath)
	if err != nil {
		log.Fatalf("Error while loading config file (%s): %v", DefaultConfigPath, err)
	}

	// Load override config file if exists
	if _, err := os.Stat(OverrideConfigPath); err == nil {
		configOverride, err := loadConfigFile(OverrideConfigPath)
		if err != nil {
			log.Fatalf("Error while loading override config file (%s): %v", OverrideConfigPath, err)
		}

		log.Info("Override config found at " + OverrideConfigPath)

		// Use mergo to merge configs
		err = mergo.Merge(&configDefault, configOverride, mergo.WithOverride)
		if err != nil {
			log.Fatalf("Erro ao mesclar as configurações: %v", err)
		}
	}

	// These variables, if set, win over the default and the override file
	for name, value := range map[string]*string{
		"SERVER_HOST":                            &configDefault.Server.Host,
		"REDIS_HOST":                             &configDefault.Redis.Host,
		"REDIS_PASSWORD":                         &configDefault.Redis.Password,
		"HASURA_URL":                             &configDefault.Hasura.Url,
		"HASURA_BBB_GRAPHQL_ACTIONS_ADAPTER_URL": &configDefault.GraphqlActions.Url,
		"AUTH_HOOK_URL":                          &configDefault.AuthHook.Url,
		"SESSION_VARS_HOOK_URL":                  &configDefault.SessionVarsHook.Url,
	} {
		if env := os.Getenv(name); env != "" {
			*value = env
		}
	}

	// Kubernetes sets REDIS_PORT=tcp://<address>:6379 for a Service named redis: a value that is not
	// a port number keeps the one from the files
	if env := os.Getenv("REDIS_PORT"); env != "" {
		if port, err := strconv.ParseInt(env, 10, 32); err == nil {
			configDefault.Redis.Port = int32(port)
		} else {
			log.Warnf("REDIS_PORT=%s is not a port number, using %d", env, configDefault.Redis.Port)
		}
	}

	// Update the singleton instance with the merged config
	*instance = configDefault
}

func loadConfigFile(path string) (Config, error) {
	var config Config
	data, err := ioutil.ReadFile(filepath.Clean(path))
	if err != nil {
		return config, err
	}

	err = yaml.Unmarshal(data, &config)
	if err != nil {
		return config, err
	}

	return config, nil
}

var AllowedSubscriptionsForNotInMeetingUsers = []string{
	"getUserInfo",
	"getMeetingEndData",
	"PluginConfigurationQuery",
	"getGuestLobbyInfo",
	"getRoomModeGuestPolicy",
	"userCurrentSubscription",
	"Patched_userCurrentSubscription",
}

// ReconnectionReasonsPreservingMembership lists the reconnection reasons that cannot have changed
// a user's meeting membership - they carry role, lock or presenter changes only.
//
// This is an allowlist, and it must stay one. Any reason not listed here, including one this list
// has never seen, is treated as possibly membership-changing. The inverse formulation is not
// available: the eject paths in akka-apps forward a human-readable sentence rather than a reason
// code, so the set of reasons that DO change membership is open-ended. Entries here correspond to
// fixed literals in akka-apps; anything dynamic belongs outside the list.
var ReconnectionReasonsPreservingMembership = []string{
	"role_changed",
	"lock_user_changed",
	"assigned_presenter",
	"assigned_presenter_automatically",
}

// Operation names of the subscriptions the Middleware answers itself. Declared once and used by
// name everywhere, so the handler that fans a stream out, the list below and the teardown that
// removes it cannot drift apart.
const (
	OpCursorCoordinatesStream = "getCursorCoordinatesStream"
	OpNotificationStream      = "getNotificationStream"
	OpChatMessageStream       = "getChatMessageStream"
	OpUserVoiceStateStream    = "getUserVoiceStateStream"
	OpLiveStrokeStream        = "getLiveStrokeStream"
)

var StreamingSubscriptionsManagedByMiddleware = []string{
	OpCursorCoordinatesStream,
	OpNotificationStream,
	OpChatMessageStream,
	OpUserVoiceStateStream,
	OpLiveStrokeStream,
}

// ValidateSubscriptionLists reports a middleware-managed stream that also appears in the
// not-in-meeting allowlist.
//
// The two lists express the same invariant - what a connection that is not a meeting member may
// receive - by different means. AllowedSubscriptionsForNotInMeetingUsers governs subscriptions
// forwarded to Hasura; the streaming server answers its own and does not consult that list, denying
// every one of them to a non-member. An operation named in both would therefore read as permitted
// before joining and behave as denied, so it is refused at startup rather than silently doing
// nothing.
func ValidateSubscriptionLists() error {
	for _, operationName := range StreamingSubscriptionsManagedByMiddleware {
		if slices.Contains(AllowedSubscriptionsForNotInMeetingUsers, operationName) {
			return fmt.Errorf("operation %q is both middleware-managed and in the not-in-meeting allowlist", operationName)
		}
	}

	return nil
}
