// Package metrics is the operational numbers of the Go server, served at GET /metrics on the loopback
// address (B4B5-SPEC section 2 item 1): one variable per family of
// bbb-whiteboard-server/test/metrics-contract.json that applies to runtime go at target V-B (the V0
// and V-P families listing go, and the V-B Go-only families), with the contract's name, type and
// labels, the buckets of src/metrics.ts where Node states them, plus the Go runtime and process
// collectors (go_sched_latencies_seconds, go_gc_pauses_seconds, go_goroutines, go_memstats_*,
// go_sched_gomaxprocs_threads, process_*).
//
// Rules (spec B 8): labels take fixed values only, never a meeting or user id; hot paths resolve
// their children once (WithLabelValues at setup, not per write). Every family has at least one series
// from init on, so an idle server's page lists every family (client_golang leaves a vector without
// children off the page, and case 30 would call it missing).
//
// Gauges that describe the whole process (sockets, boards, queues) are read at scrape time from the
// Sources the owners register (SetSources); the other gauges are set by their owners as Node's
// tickGauges are. The package imports nothing of the server: every other package may use it.
package metrics

import (
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus"
)

// Bucket sets of src/metrics.ts.
var (
	// ClientBuckets are CLIENT_BUCKETS (seconds); client reports add one overflow bucket.
	ClientBuckets = []float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}
	// TickSeconds are TICK_SECONDS.
	TickSeconds = []float64{0.01, 0.025, 0.05, 0.06, 0.075, 0.1, 0.12, 0.15, 0.2, 0.25, 0.5, 1, 2.5}
	// Seconds are SECONDS.
	Seconds = []float64{0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}
	// StageBuckets are the buckets of wb_stage_seconds.
	StageBuckets = []float64{0.00005, 0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}
	// QueueBytes are the buckets of wb_socket_buffered_bytes (Node), used by wb_outbound_queued_bytes.
	QueueBytes = []float64{0, 1024, 16384, 65536, 262144, 1048576, 8388608, 33554432}
	// WriteSeconds are the buckets of wb_write_seconds (Node), used by wb_socket_write_seconds.
	WriteSeconds = []float64{0.000005, 0.00001, 0.000025, 0.00005, 0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01}
	// Counts are the buckets of the Go-only count histograms (queue depth, rows and commits per flush).
	Counts = []float64{1, 2, 5, 10, 25, 50, 100, 250, 500, 1000, 5000}
	// Ratios are the buckets of wb_frame_compress_ratio (compressed over plain bytes).
	Ratios = []float64{0.05, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1}
)

// Registry holds every family of this package and the runtime collectors (not the default registry,
// so tests and the server read the same set and nothing else registers into it by accident).
var Registry = prometheus.NewRegistry()

func counter(name, help string) prometheus.Counter {
	return prometheus.NewCounter(prometheus.CounterOpts{Name: name, Help: help})
}

func counterVec(name, help string, labels ...string) *prometheus.CounterVec {
	return prometheus.NewCounterVec(prometheus.CounterOpts{Name: name, Help: help}, labels)
}

func gauge(name, help string) prometheus.Gauge {
	return prometheus.NewGauge(prometheus.GaugeOpts{Name: name, Help: help})
}

func gaugeVec(name, help string, labels ...string) *prometheus.GaugeVec {
	return prometheus.NewGaugeVec(prometheus.GaugeOpts{Name: name, Help: help}, labels)
}

func histogram(name, help string, buckets []float64) prometheus.Histogram {
	return prometheus.NewHistogram(prometheus.HistogramOpts{Name: name, Help: help, Buckets: buckets})
}

func histogramVec(name, help string, buckets []float64, labels ...string) *prometheus.HistogramVec {
	return prometheus.NewHistogramVec(prometheus.HistogramOpts{Name: name, Help: help, Buckets: buckets}, labels)
}

// SparseCounterVec is a counter family whose series carry only the labels given a value (Node
// renders wb_changes_total{status="accepted"} without reason; an empty label value would be
// reason="", which the contract refuses). Safe for concurrent use. Implementation in vec.go.
type SparseCounterVec struct {
	name, help string
	labels     []string
	series     sparseSeries[prometheus.Counter]
}

// NewSparseCounterVec declares the family with every label name it may carry.
func NewSparseCounterVec(name, help string, labels ...string) *SparseCounterVec {
	return &SparseCounterVec{name: name, help: help, labels: labels}
}

// SparseHistogramVec is SparseCounterVec for a histogram (wb_stage_seconds: kind only on catchup).
type SparseHistogramVec struct {
	name, help string
	buckets    []float64
	labels     []string
	series     sparseSeries[prometheus.Histogram]
}

// NewSparseHistogramVec declares the family.
func NewSparseHistogramVec(name, help string, buckets []float64, labels ...string) *SparseHistogramVec {
	return &SparseHistogramVec{name: name, help: help, buckets: buckets, labels: labels}
}

// MergeHistogramVec is a histogram family fed with histograms measured elsewhere (the client
// reports of M0M1-SPEC section 4): Histogram.merge of src/metrics.ts. Safe for concurrent use.
type MergeHistogramVec struct {
	name, help string
	buckets    []float64
	labels     []string
	desc       *prometheus.Desc
	mu         sync.Mutex
	series     map[string]*mergeSeries
}

// NewMergeHistogramVec declares the family.
func NewMergeHistogramVec(name, help string, buckets []float64, labels ...string) *MergeHistogramVec {
	return &MergeHistogramVec{
		name: name, help: help, buckets: buckets, labels: labels,
		desc:   prometheus.NewDesc(name, help, labels, nil),
		series: map[string]*mergeSeries{},
	}
}

// The families. Names, types and labels are the contract's for runtime go at V-B; the comment after
// each states the labels, and the Node family it replaces when the contract names an equivalent.
var (
	// ---- V0 (src/metrics.ts) ----

	Connections      = gauge("wb_connections", "Open whiteboard sockets")                                     // Sources
	BoardsLoaded     = gauge("wb_boards_loaded", "Meeting boards held in memory")                             // Sources
	ElementsInMemory = gauge("wb_elements_in_memory", "Elements of the loaded boards, tombstones included")   // Sources
	WriteQueueRows   = gauge("wb_write_queue_rows", "Element rows waiting to be written to Postgres")         // Sources
	StorageHealthy   = gauge("wb_storage_healthy", "1 when the last Postgres write succeeded")                // Sources
	Commits          = counterVec("wb_commits_total", "Commit and clearPage messages, by outcome", "outcome") // applied, duplicate, rate-limited
	// Changes: {status} for accepted and merged, {status="rejected",reason} for the rejections.
	Changes       = NewSparseCounterVec("wb_changes_total", "Element changes, by status and rejection reason", "status", "reason")
	CommitSeconds = histogram("wb_commit_ack_seconds", "From a commit received to its ack sent (persisted in Postgres)",
		[]float64{0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10})
	FlushSeconds = histogram("wb_flush_seconds", "One group commit to Postgres (a transaction with every queued row)",
		[]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5})
	FlushRows       = counter("wb_flushed_rows_total", "Element rows written to Postgres")
	BroadcastFrames = counter("wb_broadcast_frames_total", "Element frames sent to other users")
	BroadcastBytes  = counter("wb_broadcast_bytes_total", "Bytes of the element frames sent to other users")
	// PreviewsDropped{reason}: slow-recipient, rate-limited, too-large, bytes-rate, stream-cap,
	// tier-cadence, page-pending, out-of-order (and the Go reasons congested, passive, hub-full).
	PreviewsDropped = counterVec("wb_previews_dropped_total", "Previews not relayed, by reason", "reason")
	SlowConsumers   = counter("wb_slow_consumer_closes_total", "Sockets closed because they did not read fast enough")
	StorageErrors   = counter("wb_storage_errors_total", "Failed Postgres writes (retried)")
	// StageSeconds{stage[,kind]}: the Node stages plus actor_queue_wait, frame_build,
	// writer_queue_wait, socket_write; kind (full, since) only on catchup. Replaces wb_request_seconds,
	// wb_catchup_seconds and wb_ipc_lag_seconds.
	StageSeconds = NewSparseHistogramVec("wb_stage_seconds",
		"Time of one stage of one message (persist_wait and the queue waits are waiting, the others work)", StageBuckets, "stage", "kind")
	Recipients = histogramVec("wb_broadcast_recipients", "Sockets one broadcast (kind=elements) or one preview (kind=preview) was sent to",
		[]float64{0, 1, 2, 5, 10, 25, 50, 100, 250, 500, 1000}, "kind")
	Repairs      = counterVec("wb_repairs_total", "Index repair decisions after a write: skipped, changed, checked", "outcome")
	BatchCommits = histogram("wb_broadcast_batch_commits", "Writes (commits and poll results) one elements frame of a batch carries",
		[]float64{1, 2, 3, 5, 10, 25, 50, 100})
	PreviewBatch = histogram("wb_preview_batch_size", "Previews one previews frame carries", []float64{1, 2, 3, 5, 10, 25, 50, 100})
	MessagesIn   = counterVec("wb_messages_in_total", "Messages received from clients, by type", "type")                 // hello, subscribe, commit, clearPage, preview, other
	BytesIn      = counterVec("wb_bytes_in_total", "Bytes received from clients, by message type", "type")               // same types
	FramesOut    = counterVec("wb_frames_out_total", "Frames written to sockets, by kind", "kind")                       // ack, elements, preview, previews, page, error, welcome, permissions, other, batch
	BytesOut     = counterVec("wb_bytes_out_total", "Bytes of the JSON texts written to sockets, by frame kind", "kind") // same kinds

	// ---- V-P, M0 (M0M1-SPEC section 5) ----

	Hello                  = counterVec("wb_hello_total", "hello messages, by result (rejected: wrong protocol or no clientId)", "result")
	FeaturesGranted        = counterVec("wb_features_granted_total", "Capabilities granted in a welcome, by feature", "feature")
	Catchups               = counterVec("wb_catchup_total", "Pages sent to one socket (full snapshot or since a seq), by mode and reason", "mode", "reason")
	CatchupElements        = histogramVec("wb_catchup_elements", "Elements of one page sent to one socket, by mode", []float64{0, 1, 10, 50, 100, 250, 500, 1000, 2500, 5000}, "mode")
	Dedup                  = counterVec("wb_dedup_total", "Commits and changes the server already had: hit (a re-sent commit), exists, stale_base", "outcome")
	SubscriptionsPerSocket = histogram("wb_subscriptions_per_socket", "Pages one socket is subscribed to, observed on each subscribe", []float64{1, 2, 3, 5, 10, 25, 50})
	AkkaSnapshotSeconds    = histogramVec("wb_akka_snapshot_seconds", "Access snapshot requests to akka-apps, by reason and result",
		[]float64{0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10}, "reason", "result")
	LegacySockets         = gauge("wb_legacy_sockets", "Open sockets whose hello asked for no features") // Sources
	ClientDeliverySeconds = NewMergeHistogramVec("wb_client_delivery_seconds", "Client reports: from the server time of a batch envelope (ts) to its arrival, by part and tier", ClientBuckets, "part", "tier")
	ClientRTTSeconds      = NewMergeHistogramVec("wb_client_rtt_seconds", "Client reports: round trip of ping and pong, by tier", ClientBuckets, "part", "tier")
	ClientApplySeconds    = NewMergeHistogramVec("wb_client_apply_seconds", "Client reports: handling of one server frame, by part and tier", ClientBuckets, "part", "tier")
	ClientLongtasks       = counterVec("wb_client_longtasks_total", "Client reports: long tasks of the browser main thread, by tier", "tier")
	ClientReconnects      = counterVec("wb_client_reconnects_total", "Client reports: reconnects, by tier", "tier")
	ClientPreviews        = counterVec("wb_client_previews_total", "Client reports: previews applied and dropped, by tier", "outcome", "tier")
	ClientStats           = counterVec("wb_client_stats_total", "stats messages, by outcome (accepted, rate-limited, invalid)", "outcome")
	// BuildInfo{version,commit,impl="go",go_version} 1; set by SetBuildInfo.
	BuildInfo = gaugeVec("wb_build_info", "The running build", "version", "commit", "impl", "go_version")

	// ---- V-P, M1 ----

	Sockets          = gaugeVec("wb_sockets", "Open sockets by tier and state", "tier", "state") // Sources
	StateTransitions = counterVec("wb_socket_state_transitions_total", "Socket state changes (ok, congested, dead), by from and to", "from", "to")
	Closes           = counterVec("wb_socket_closes_total", "Closed sockets, by code and by whom (server, client, transport)", "code", "by")
	Heartbeats       = counterVec("wb_heartbeat_total", "Heartbeat outcome per socket: pong, alive_by_message, skipped_backlog, terminated", "outcome")
	SocketRTTSeconds = histogramVec("wb_socket_rtt_seconds", "Protocol ping to pong of one socket, by tier", ClientBuckets, "tier")
	Upgrades         = counterVec("wb_upgrade_total", "WebSocket upgrades: accepted, busy (admission rate, closed 1013), refused_token (401)", "result")
	ByeSent          = counterVec("wb_bye_sent_total", "bye frames sent before a server close, by code", "code")
	Superseded       = counterVec("wb_connection_superseded_total", "Sockets closed because a newer socket said hello with the same clientId, by code", "code")

	// ---- V-P, M2 ----

	TickIntervalSeconds = histogram("wb_tick_interval_seconds", "Time between the starts of two ticks", TickSeconds) // replaces wb_tick_interval_ms
	TickDurationSeconds = histogram("wb_tick_duration_seconds", "Emission time of one tick (the actors' time building and queueing it)", Seconds)
	TickBudgetRatio     = gauge("wb_tick_budget_ratio", "Emission time of the last tick over the tick length")
	TickOverruns        = counter("wb_tick_overruns_total", "Ticks a meeting skipped because its previous one was still being emitted")
	TickIntervalAtMax   = gauge("wb_tick_interval_at_max", "1 when the tick is at tick.maxMs")
	TickFrames          = histogramVec("wb_tick_frames", "WebSocket messages written in one tick, by tier", []float64{0, 1, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000}, "tier")
	TickBytes           = histogramVec("wb_tick_bytes", "Bytes of the texts written in one tick, by tier",
		[]float64{0, 1024, 16384, 65536, 262144, 1048576, 4194304, 16777216, 67108864}, "tier")
	FrameParts      = counterVec("wb_frame_parts_total", "v1 messages written in ticks, by part and tier", "part", "tier")
	WritesPerTick   = histogram("wb_writes_per_tick", "Websocket messages to one socket in one tick", []float64{1, 2, 3, 4, 5, 10, 25, 50})
	DeliverySeconds = histogramVec("wb_delivery_seconds",
		"From an element released by the group commit, a preview or an ack received, or a page answer built, to the tick that queues it, by part and tier", Seconds, "part", "tier")
	AckTickWaitSeconds = histogram("wb_ack_tick_wait_seconds", "From an ack released by the group commit to the ack queued in a tick", Seconds)
	FlushTickOffsetMs  = histogram("wb_flush_tick_offset_ms", "From the first release of a group commit to the start of the tick that sends it, in ms",
		[]float64{1, 2.5, 5, 10, 25, 50, 75, 100, 150, 200, 250, 500})
	OrderViolations = counterVec("wb_order_violations_total", "Frames announcing a seq lower than one already announced to that socket for that page, by kind (must stay 0)", "kind")

	// ---- V-P, M3 and M4 ----

	PreviewStreamsActive      = gaugeVec("wb_preview_streams_active", "Live preview streams (in-progress elements), summed over pages, by tier of the author", "tier") // Sources
	PreviewItemsOut           = counterVec("wb_preview_items_out_total", "Preview items of the delta form written to sockets, by kind and encoding", "kind", "encoding")
	PreviewKeyframes          = counterVec("wb_preview_keyframes_total", "Keyframe items built, by reason (start, subscribe, skipped, resync, fields)", "reason")
	PreviewResync             = counter("wb_preview_resync_total", "previewResync messages received")
	PreviewStreamsPerReceiver = histogramVec("wb_preview_streams_per_receiver", "Preview streams written to one receiver in one tick, by tier of the receiver",
		[]float64{0, 1, 2, 4, 8, 12, 16, 24, 32, 64}, "tier")

	// ---- V-P, M5 ----

	BytesWire       = counterVec("wb_bytes_wire_total", "Bytes written to the sockets, by tier and compressed (true/false per frame)", "tier", "compressed")
	CompressSeconds = histogramVec("wb_compress_seconds", "Time of one compression of a shared text or page answer, by kind",
		[]float64{0.00005, 0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1}, "kind")
	CompressFrames       = counterVec("wb_compress_frames_total", "Shared texts and page answers for deflate sockets, by kind and result (compressed, skipped_small, skipped_worse, cache_hit)", "kind", "result")
	SharedFrameReceivers = histogramVec("wb_shared_frame_receivers", "Sockets one compressed text was written to, by kind",
		[]float64{1, 2, 5, 10, 25, 50, 100, 250, 500, 1000}, "kind")

	// ---- V-P, M6 ----

	UnpersistedAnnounce = counter("wb_unpersisted_announce_total", "Page or tick frames that would announce a seq above the one committed in Postgres (the guard; must stay 0)")
	CatchupSharedRatio  = gauge("wb_catchup_shared_ratio", "Full page answers of the last 60 s served from a shared snapshot: shared / (built + shared), 0 without any") // RecordSnapshot
	CatchupSnapshots    = counterVec("wb_catchup_snapshot_total", "Element lists of full page answers, by result: built, or shared", "result")
	TombstonesResident  = gauge("wb_tombstones_resident", "Tombstones (deleted elements) held in memory") // Sources
	HorizonFull         = counter("wb_horizon_full_total", "Full page answers because sinceSeq was below the tombstone horizon of the page")
	PagesResident       = gauge("wb_pages_resident", "Pages held in memory by the boards with pages on demand (memory.enabled)") // Sources
	PageLoadSeconds     = histogram("wb_page_load_seconds", "Loading one page from Postgres", Seconds)

	// ---- V-B (spec-opcaoB-rewrite-go.md 8.1) ----

	ConnState             = gaugeVec("wb_conn_state", "Open sockets by state and tier", "state", "tier") // Sources; replaces wb_sockets_by_state, wb_sockets_over_preview_limit
	ConnStateTransitions  = counterVec("wb_conn_state_transitions_total", "Socket state changes, by from, to and reason (bytes, channel_full, deadline, idle, client)", "from", "to", "reason")
	OutboundQueuedBytes   = histogram("wb_outbound_queued_bytes", "Output queue of one socket, sampled at every heartbeat", QueueBytes) // replaces wb_socket_buffered_bytes(_max)
	WriterQueueDepth      = histogram("wb_writer_queue_depth", "Messages waiting in one socket's lane, sampled at every heartbeat", Counts)
	GlobalQueuedBytes     = gauge("wb_global_queued_bytes", "Sum of the output queues of every open socket") // Sources; replaces wb_output_backlog_bytes
	SocketWriteSeconds    = histogramVec("wb_socket_write_seconds", "One socket write of a writer, timed every 16 writes, by compressed", WriteSeconds, "compressed")
	WriterBlocked         = counter("wb_writer_blocked_seconds_total", "Time writers spent blocked in a socket write")
	FramesDropped         = counterVec("wb_frames_dropped_total", "Frames not written to a socket, by kind and reason", "kind", "reason")
	PreparedFrames        = counterVec("wb_prepared_frames_total", "Compiled shared frames, by class (full, restricted) and result (hit: reused, miss: built)", "class", "result")
	FrameCompressRatio    = histogramVec("wb_frame_compress_ratio", "Compressed over plain bytes of one compressed frame, by kind", Ratios, "kind")
	FrameBuildSeconds     = histogramVec("wb_frame_build_seconds", "Building the shared texts of one tick of one meeting, by kind", Seconds, "kind") // replaces wb_tick_build_seconds
	FanoutSeconds         = histogramVec("wb_fanout_seconds", "From an element released by the group commit to its frame queued on the last socket, by kind", Seconds, "kind")
	ActorMailboxDepth     = gauge("wb_actor_mailbox_depth", "Messages waiting in the fullest meeting mailbox")                                          // Sources
	ActorTickSeconds      = histogramVec("wb_actor_tick_seconds", "One tick of one meeting actor, by phase (merge, build, dispatch)", Seconds, "phase") // replaces wb_tick_seconds
	BusyRejections        = counter("wb_busy_rejections_total", "Messages refused because a meeting mailbox was full")
	AdmissionRejected     = counterVec("wb_admission_rejected_total", "Sockets or messages refused by admission, by level (connection, session, meeting, global) and reason", "level", "reason") // replaces wb_admission_total
	AuthRejects           = counterVec("wb_auth_rejects_total", "Upgrades refused for their identity (401), by reason", "reason")
	UpgradesOutcome       = counterVec("wb_upgrades_total", "WebSocket upgrade attempts, by outcome", "outcome")
	CloseTotal            = counterVec("wb_close_total", "Closed sockets, by code and by whom (server, client, heartbeat)", "code", "by") // replaces wb_output_budget_closes_total
	Reconnects            = counterVec("wb_reconnects_total", "Subscribes after a reconnect, by with_since_seq", "with_since_seq")
	MergeSeconds          = histogram("wb_merge_seconds", "The merge of one commit", Seconds)
	RepairSeconds         = histogram("wb_repair_seconds", "One index repair of a page", Seconds)
	BoardSeqGap           = counter("wb_board_seq_gap_total", "Seqs skipped by a board (must stay 0)")
	ConformanceMismatch   = counterVec("wb_conformance_mismatch_total", "Differences from the oracle in a canary, by kind", "kind")
	FlushBatchRows        = histogram("wb_flush_rows", "Rows of one group commit", Counts)
	FlushBatchCommits     = histogram("wb_flush_commits", "Commits of one group commit", Counts)
	PersistWaitSeconds    = histogram("wb_persist_wait_seconds", "From a write queued for Postgres to its COMMIT", Seconds)
	WriteQueueOldest      = gauge("wb_write_queue_oldest_seconds", "Age of the oldest row waiting for Postgres") // Sources
	PgPoolAcquireSeconds  = histogram("wb_pg_pool_acquire_seconds", "Waiting for a Postgres connection of the pool", Seconds)
	PgPoolConns           = gaugeVec("wb_pg_pool_conns", "Postgres pool connections, by state (idle, acquired, constructing)", "state")          // Sources
	TombstonesInMemory    = gauge("wb_tombstones_in_memory", "Tombstones held in memory")                                                        // Sources
	PageLoads             = counterVec("wb_page_loads_total", "Pages loaded from Postgres into memory, by reason (subscribe, commit)", "reason") // replaces wb_pages_loaded_total
	PageUnloads           = counterVec("wb_page_unloads_total", "Pages that left memory, by reason (idle, lru)", "reason")                       // replaces wb_pages_unloaded_total
	TxDedup               = counterVec("wb_tx_dedup_total", "Re-sent commits answered from the dedup window, by source (memory)", "source")
	FullResync            = counterVec("wb_full_resync_total", "Full page answers sent instead of a catch-up, by reason (horizon, ahead, visibility)", "reason")
	TombstoneGCRows       = counterVec("wb_tombstone_gc_rows_total", "Tombstones dropped from memory, by reason (age, count)", "reason")
	RecentTxBytes         = gauge("wb_recent_tx_bytes", "Bytes of the acks kept for dedup") // Sources
	AkkaEvents            = counterVec("wb_akka_events_total", "akka-apps messages handled, by name", "name")
	AkkaFiltered          = counterVec("wb_akka_filtered_total", "akka-apps messages dropped by the name pre-filter, by name (other)", "name")
	AkkaSnapshotTimeouts  = counter("wb_akka_snapshot_timeouts_total", "Access snapshot requests that timed out")
	AkkaSnapshotCoalesced = counter("wb_akka_snapshot_coalesced_total", "Access snapshot requests that joined one already in flight")
	RedisPublish          = counterVec("wb_redis_publish_total", "Messages published to akka-apps, by name and outcome (ok, error: given up after the retries, dropped: queue full, retry: a failed attempt retried)", "name", "outcome")
	RedisPublishSeconds   = histogramVec("wb_redis_publish_seconds", "One publish to Redis, by name", Seconds, "name")
	AkkaPublishQueueDepth = gauge("wb_akka_publish_queue_depth", "Messages waiting to be published to akka-apps") // Sources
	LoopbackRequests      = counterVec("wb_loopback_requests_total", "Loopback HTTP requests, by route (health, meeting, page, metrics, other) and status", "route", "status")
	LoopbackSeconds       = histogramVec("wb_loopback_seconds", "One loopback HTTP request, by route", Seconds, "route")
	SchemaVersion         = gauge("wb_schema_version", "Highest schema migration applied") // Sources
	ConfigReloads         = counter("wb_config_reloads_total", "Settings reloaded without a restart (none yet: always 0)")
	BoardLoads            = counterVec("wb_board_load_total", "Meetings loaded, by kind (new: no row in Postgres, resume)", "kind")
	GoroutinesExpected    = gauge("wb_goroutines_expected", "2 x connections + 3 x actors + 50, to compare with go_goroutines") // Sources
)

// LagBuckets are the buckets of wb_ipc_lag_seconds (cluster-metrics.ts LAG_BUCKETS): a hop is under a
// millisecond on one machine, the upper buckets show a stalled process.
var LagBuckets = []float64{0.0001, 0.00025, 0.0005, 0.001, 0.0025, 0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5}

// The families of a cluster (B6, the contract's milestone A5). The channel gauges have series only in
// a cluster: from and to are worker names (e0, p1).
var (
	IPCQueueBytes   = gaugeVec("wb_ipc_queue_bytes", "Bytes queued on a channel of the cluster and not yet taken by the kernel, by the writing worker and the other end", "from", "to")
	IPCBacklogTicks = gaugeVec("wb_ipc_backlog_ticks", "Tick lengths in a row a channel's queue stayed non-empty, by the writing worker and the other end", "from", "to")
	IPCLagSeconds   = histogramVec("wb_ipc_lag_seconds", "From the stamp of the sending process to the handling in the receiving one, by hop", LagBuckets, "hop")
	WorkerRestarts  = counterVec("wb_worker_restarts_total", "Children the primary respawned after an exit, by role (primary stays 0: its restart is systemd's)", "role")
)

// SocketCensus is what the gateway counts at scrape time.
type SocketCensus struct {
	Open int
	// ByTierState counts the open sockets; index [tier][state] in the order of tiers.All and
	// editor, viewer, passive / ok, congested, dead.
	ByTierState [3][3]int
	Legacy      int
	QueuedBytes int64
}

// MeetingCensus is what the registry counts at scrape time.
type MeetingCensus struct {
	Actors             int
	Boards             int
	Elements           int
	PagesResident      int
	TombstonesResident int
	MailboxDepthMax    int
	// PreviewStreams by the author's tier label (editor, viewer).
	PreviewStreams map[string]int
	RecentTxBytes  int64
}

// StoreCensus is what the store counts at scrape time.
type StoreCensus struct {
	QueuedRows   int
	Healthy      bool
	OldestQueued time.Duration
	// PoolConns by state label (idle, acquired, constructing).
	PoolConns     map[string]int
	SchemaVersion int
}

// Sources are read on every scrape; a nil func leaves its gauges as they are.
type Sources struct {
	Sockets               func() SocketCensus
	Meetings              func() MeetingCensus
	Store                 func() StoreCensus
	AkkaPublishQueueDepth func() int
}

// SetSources, SetBuildInfo, RecordSnapshot, SharedRatio, MergeClientStats and Handler are in
// census.go and client.go.

// ClientHistogram is one histogram of a client report (protocol.HistogramCounts).
type ClientHistogram struct {
	Counts []int64
	Sum    float64
}
