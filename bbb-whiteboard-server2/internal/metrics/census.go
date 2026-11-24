package metrics

import (
	"net/http"
	"runtime"
	"sync"
	"time"

	"github.com/prometheus/client_golang/prometheus/promhttp"
)

// tierLabels and stateLabels are the index order of SocketCensus.ByTierState.
var (
	tierLabels  = []string{"editor", "viewer", "passive"}
	stateLabels = []string{"ok", "congested", "dead"}
	poolStates  = []string{"idle", "acquired", "constructing"}
)

var (
	sourcesMu sync.Mutex
	sources   Sources
)

// SetSources registers the scrape time sources (main, once at startup).
func SetSources(s Sources) {
	sourcesMu.Lock()
	sources = s
	sourcesMu.Unlock()
}

// refresh sets the gauges read at scrape time. Scrapes are serialized here, so two scrapes never
// interleave their writes of one gauge set.
func refresh(now time.Time) {
	sourcesMu.Lock()
	defer sourcesMu.Unlock()
	s := sources
	var sockets SocketCensus
	var meetings MeetingCensus
	if s.Sockets != nil {
		sockets = s.Sockets()
		Connections.Set(float64(sockets.Open))
		LegacySockets.Set(float64(sockets.Legacy))
		GlobalQueuedBytes.Set(float64(sockets.QueuedBytes))
		for ti, tier := range tierLabels {
			for si, state := range stateLabels {
				n := float64(sockets.ByTierState[ti][si])
				Sockets.WithLabelValues(tier, state).Set(n)
				ConnState.WithLabelValues(state, tier).Set(n)
			}
		}
	}
	if s.Meetings != nil {
		meetings = s.Meetings()
		BoardsLoaded.Set(float64(meetings.Boards))
		ElementsInMemory.Set(float64(meetings.Elements))
		PagesResident.Set(float64(meetings.PagesResident))
		TombstonesResident.Set(float64(meetings.TombstonesResident))
		TombstonesInMemory.Set(float64(meetings.TombstonesResident))
		ActorMailboxDepth.Set(float64(meetings.MailboxDepthMax))
		RecentTxBytes.Set(float64(meetings.RecentTxBytes))
		for _, tier := range tierLabels {
			PreviewStreamsActive.WithLabelValues(tier).Set(float64(meetings.PreviewStreams[tier]))
		}
	}
	if s.Sockets != nil || s.Meetings != nil {
		GoroutinesExpected.Set(float64(2*sockets.Open + 3*meetings.Actors + 50))
	}
	if s.Store != nil {
		st := s.Store()
		WriteQueueRows.Set(float64(st.QueuedRows))
		if st.Healthy {
			StorageHealthy.Set(1)
		} else {
			StorageHealthy.Set(0)
		}
		WriteQueueOldest.Set(st.OldestQueued.Seconds())
		// The fixed states only: a missing one reads 0, and no other label value reaches the page.
		for _, state := range poolStates {
			PgPoolConns.WithLabelValues(state).Set(float64(st.PoolConns[state]))
		}
		SchemaVersion.Set(float64(st.SchemaVersion))
	}
	if s.AkkaPublishQueueDepth != nil {
		AkkaPublishQueueDepth.Set(float64(s.AkkaPublishQueueDepth()))
	}
	CatchupSharedRatio.Set(SharedRatio(now))
}

// page is the text format writer of Registry. ContinueOnError: one collector failing must not take
// the whole page down during an incident.
var page = promhttp.HandlerFor(Registry, promhttp.HandlerOpts{ErrorHandling: promhttp.ContinueOnError})

// Handler serves the page: it refreshes the Sources gauges, then writes Registry in the text format
// (Content-Type text/plain; version=0.0.4).
func Handler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		refresh(time.Now())
		page.ServeHTTP(w, r)
	})
}

// SetBuildInfo sets wb_build_info{version,commit,impl="go",go_version=runtime.Version()} to 1, the
// only series of the family.
func SetBuildInfo(version, commit string) {
	BuildInfo.Reset()
	BuildInfo.WithLabelValues(version, commit, "go", runtime.Version()).Set(1)
}

// snapshotWindowS is SNAPSHOT_WINDOW_S of metrics.ts.
const snapshotWindowS = 60

type snapshotSlot struct {
	second        int64
	built, shared int
}

var (
	snapshotMu     sync.Mutex
	snapshotWindow = func() (w [snapshotWindowS]snapshotSlot) {
		for i := range w {
			w[i].second = -1
		}
		return w
	}()
)

// RecordSnapshot is recordSnapshot of metrics.ts: wb_catchup_snapshot_total{result} and the 60 s
// window of wb_catchup_shared_ratio. result is "built" or "shared".
func RecordSnapshot(result string, now time.Time) {
	CatchupSnapshots.WithLabelValues(result).Inc()
	second := floorDiv(now.UnixMilli(), 1000)
	snapshotMu.Lock()
	defer snapshotMu.Unlock()
	slot := &snapshotWindow[mod(second, snapshotWindowS)]
	if slot.second != second {
		*slot = snapshotSlot{second: second}
	}
	switch result {
	case "built":
		slot.built++
	case "shared":
		slot.shared++
	}
}

// SharedRatio is catchupSharedRatio of metrics.ts: shared / (built + shared) of the last 60 s; 0
// without any.
func SharedRatio(now time.Time) float64 {
	second := floorDiv(now.UnixMilli(), 1000)
	built, shared := 0, 0
	snapshotMu.Lock()
	for _, slot := range snapshotWindow {
		if slot.second < 0 || second-slot.second >= snapshotWindowS || slot.second > second {
			continue
		}
		built += slot.built
		shared += slot.shared
	}
	snapshotMu.Unlock()
	if built+shared == 0 {
		return 0
	}
	return float64(shared) / float64(built+shared)
}

func floorDiv(a, b int64) int64 {
	q := a / b
	if a%b != 0 && (a < 0) != (b < 0) {
		q--
	}
	return q
}

func mod(a, b int64) int64 {
	m := a % b
	if m < 0 {
		m += b
	}
	return m
}
