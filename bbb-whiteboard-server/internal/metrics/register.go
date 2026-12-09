package metrics

import (
	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/collectors"
)

// families is every family of this package, in the order of api.go.
func families() []prometheus.Collector {
	return []prometheus.Collector{
		Connections, BoardsLoaded, ElementsInMemory, WriteQueueRows, StorageHealthy, Commits, Changes,
		CommitSeconds, FlushSeconds, FlushRows, BroadcastFrames, BroadcastBytes, PreviewsDropped, SlowConsumers,
		StorageErrors, StageSeconds, Recipients, Repairs, BatchCommits, PreviewBatch, MessagesIn, BytesIn,
		FramesOut, BytesOut,

		Hello, FeaturesGranted, Catchups, CatchupElements, Dedup, SubscriptionsPerSocket, AkkaSnapshotSeconds,
		LegacySockets, ClientDeliverySeconds, ClientRTTSeconds, ClientApplySeconds, ClientLongtasks,
		ClientReconnects, ClientPreviews, ClientStats, BuildInfo,

		Sockets, StateTransitions, Closes, Heartbeats, SocketRTTSeconds, Upgrades, ByeSent, Superseded,

		TickIntervalSeconds, TickDurationSeconds, TickBudgetRatio, TickOverruns, TickIntervalAtMax, TickFrames,
		TickBytes, FrameParts, WritesPerTick, DeliverySeconds, AckTickWaitSeconds, FlushTickOffsetMs,
		OrderViolations,

		PreviewStreamsActive, PreviewItemsOut, PreviewKeyframes, PreviewResync, PreviewStreamsPerReceiver,

		BytesWire, CompressSeconds, CompressFrames, SharedFrameReceivers,

		UnpersistedAnnounce, CatchupSharedRatio, CatchupSnapshots, TombstonesResident, HorizonFull, PagesResident,
		PageLoadSeconds,

		ConnState, ConnStateTransitions, OutboundQueuedBytes, WriterQueueDepth, GlobalQueuedBytes,
		SocketWriteSeconds, WriterBlocked, FramesDropped, PreparedFrames, FrameCompressRatio, FrameBuildSeconds,
		FanoutSeconds, ActorMailboxDepth, ActorTickSeconds, BusyRejections, AdmissionRejected, AuthRejects,
		UpgradesOutcome, CloseTotal, Reconnects, MergeSeconds, RepairSeconds, BoardSeqGap, ConformanceMismatch,
		FlushBatchRows, FlushBatchCommits, PersistWaitSeconds, WriteQueueOldest, PgPoolAcquireSeconds, PgPoolConns,
		TombstonesInMemory, PageLoads, PageUnloads, TxDedup, FullResync, TombstoneGCRows, RecentTxBytes,
		AkkaEvents, AkkaFiltered, AkkaSnapshotTimeouts, AkkaSnapshotCoalesced, RedisPublish, RedisPublishSeconds,
		AkkaPublishQueueDepth, LoopbackRequests, LoopbackSeconds, SchemaVersion, ConfigReloads, BoardLoads,
		GoroutinesExpected,

		IPCQueueBytes, IPCBacklogTicks, IPCLagSeconds, WorkerRestarts,
	}
}

func init() {
	Registry.MustRegister(families()...)
	// go_sched_latencies_seconds, go_gc_pauses_seconds and go_sched_gomaxprocs_threads come from the
	// runtime/metrics of these two classes; go_goroutines and go_memstats_* are the collector's
	// defaults.
	Registry.MustRegister(
		collectors.NewGoCollector(collectors.WithGoCollectorRuntimeMetrics(collectors.MetricsGC, collectors.MetricsScheduler)),
		collectors.NewProcessCollector(collectors.ProcessCollectorOpts{}),
	)
	seriesAtIdle()
}

// counters touches every combination of values, one list per label, so the series exist at 0.
func counters(v *prometheus.CounterVec, lists ...[]string) {
	combine(lists, func(values []string) { v.WithLabelValues(values...) })
}

func gauges(v *prometheus.GaugeVec, lists ...[]string) {
	combine(lists, func(values []string) { v.WithLabelValues(values...) })
}

func combine(lists [][]string, f func([]string)) {
	values := make([]string, len(lists))
	var walk func(i int)
	walk = func(i int) {
		if i == len(lists) {
			f(append([]string(nil), values...))
			return
		}
		for _, v := range lists[i] {
			values[i] = v
			walk(i + 1)
		}
	}
	walk(0)
}

func one(values ...string) []string { return values }

// seriesAtIdle gives every labeled family its series before any traffic: client_golang leaves a
// vector without children off the page, and case 30 would call the family missing. Counters and
// gauges get every value of a fixed enum (rate() then starts from 0); histograms get one series,
// the others appear when observed.
func seriesAtIdle() {
	tiers := tierLabels
	parts := []string{"page", "elements", "previews", "ack", "seq"}
	counters(Commits, one("applied", "duplicate", "rate-limited"))
	Changes.With("accepted", "")
	StageSeconds.With("parse", "")
	Recipients.WithLabelValues("elements")
	counters(Repairs, one("skipped", "changed", "checked"))
	counters(PreviewsDropped, one("slow-recipient", "rate-limited", "too-large", "bytes-rate", "stream-cap", "tier-cadence",
		"page-pending", "out-of-order", "congested", "passive", "hub-full"))
	messageTypes := one("hello", "subscribe", "commit", "clearPage", "preview", "other")
	counters(MessagesIn, messageTypes)
	counters(BytesIn, messageTypes)
	frameKinds := one("ack", "elements", "preview", "previews", "page", "error", "welcome", "permissions", "other", "batch")
	counters(FramesOut, frameKinds)
	counters(BytesOut, frameKinds)

	counters(Hello, one("ok", "rejected"))
	counters(FeaturesGranted, one("telemetry", "hb", "batch", "preview-delta", "view", "deflate"))
	counters(Catchups, one("since", "full"), one("requested", "horizon", "ahead", "visibility"))
	CatchupElements.WithLabelValues("full")
	counters(Dedup, one("hit", "exists", "stale_base"))
	AkkaSnapshotSeconds.WithLabelValues("load", "ok")
	// The parts of CLIENT_PARTS (client-stats.ts) by tier, so the delta of a first report reads
	// from 0; the client measures its RTT as part ack.
	combine([][]string{one("page", "elements", "previews", "ack"), tiers}, func(v []string) {
		ClientDeliverySeconds.Merge(nil, 0, v...)
		ClientApplySeconds.Merge(nil, 0, v...)
	})
	for _, tier := range tiers {
		ClientRTTSeconds.Merge(nil, 0, "ack", tier)
	}
	counters(ClientLongtasks, tiers)
	counters(ClientReconnects, tiers)
	counters(ClientPreviews, one("applied", "dropped"), tiers)
	counters(ClientStats, one("accepted", "rate-limited", "invalid"))
	SetBuildInfo("unknown", "unknown")

	gauges(Sockets, tiers, stateLabels)
	for _, ft := range [][2]string{{"ok", "congested"}, {"congested", "ok"}, {"congested", "dead"}, {"ok", "dead"}} {
		StateTransitions.WithLabelValues(ft[0], ft[1])
	}
	Closes.WithLabelValues("1000", "client")
	counters(Heartbeats, one("pong", "alive_by_message", "skipped_backlog", "terminated"))
	SocketRTTSeconds.WithLabelValues("editor")
	counters(Upgrades, one("accepted", "busy", "refused_token"))
	ByeSent.WithLabelValues("1012")
	Superseded.WithLabelValues("4008")

	TickFrames.WithLabelValues("editor")
	TickBytes.WithLabelValues("editor")
	counters(FrameParts, parts, tiers)
	DeliverySeconds.WithLabelValues("elements", "editor")
	counters(OrderViolations, one("page", "elements", "ack"))

	gauges(PreviewStreamsActive, tiers)
	counters(PreviewItemsOut, one("delta", "keyframe", "set", "end"), one("json"))
	counters(PreviewKeyframes, one("start", "subscribe", "skipped", "resync", "fields"))
	PreviewStreamsPerReceiver.WithLabelValues("editor")

	counters(BytesWire, tiers, one("true", "false"))
	CompressSeconds.WithLabelValues("shared")
	counters(CompressFrames, one("shared", "page"), one("compressed", "skipped_small", "skipped_worse", "cache_hit"))
	SharedFrameReceivers.WithLabelValues("shared")

	counters(CatchupSnapshots, one("built", "shared"))

	gauges(ConnState, stateLabels, tiers)
	ConnStateTransitions.WithLabelValues("ok", "congested", "bytes")
	SocketWriteSeconds.WithLabelValues("false")
	FramesDropped.WithLabelValues("elements", "closed")
	counters(PreparedFrames, one("full", "restricted"), one("hit", "miss"))
	FrameCompressRatio.WithLabelValues("shared")
	FrameBuildSeconds.WithLabelValues("elements")
	FanoutSeconds.WithLabelValues("elements")
	ActorTickSeconds.WithLabelValues("build")
	AdmissionRejected.WithLabelValues("global", "rate")
	AuthRejects.WithLabelValues("no-identity")
	counters(UpgradesOutcome, one("accepted", "busy", "refused_token"))
	CloseTotal.WithLabelValues("1000", "client")
	counters(Reconnects, one("true", "false"))
	counters(ConformanceMismatch, one("ack", "written", "repair", "order"))
	gauges(PgPoolConns, poolStates)
	counters(PageLoads, one("subscribe", "commit"))
	counters(PageUnloads, one("idle", "lru"))
	counters(TxDedup, one("memory"))
	counters(FullResync, one("horizon", "ahead", "visibility"))
	counters(TombstoneGCRows, one("age", "count"))
	AkkaFiltered.WithLabelValues("other")
	AkkaEvents.WithLabelValues("UserJoinedMeetingEvtMsg")
	RedisPublish.WithLabelValues("WhiteboardElementsCommittedEvtMsg", "ok")
	RedisPublishSeconds.WithLabelValues("WhiteboardElementsCommittedEvtMsg")
	LoopbackRequests.WithLabelValues("health", "200")
	LoopbackSeconds.WithLabelValues("health")
	counters(BoardLoads, one("new", "resume"))
	IPCLagSeconds.WithLabelValues("edge->proc")
	IPCLagSeconds.WithLabelValues("proc->edge")
	counters(WorkerRestarts, one("primary", "edge", "processor"))
}
