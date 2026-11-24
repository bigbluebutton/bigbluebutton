package primary

import (
	"context"
	"log/slog"
	"sync"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
)

// MaxPageAge: the last page of a live child that did not answer in time stands in for it only while
// it is this recent (several scrape intervals), so a hung child does not freeze its page for ever.
const MaxPageAge = 60 * time.Second

type answer struct {
	page      cluster.Page
	at        time.Time
	startedAt time.Time
}

// Metrics asks the children for their families and keeps the last answer of each.
type Metrics struct {
	timeout time.Duration
	clk     clock.Clock
	log     *slog.Logger

	mu   sync.Mutex
	last map[string]answer
}

// NewMetrics asks each child within timeout (cluster.metricsTimeoutMs).
func NewMetrics(timeout time.Duration, clk clock.Clock, log *slog.Logger) *Metrics {
	if clk == nil {
		clk = clock.Real{}
	}
	if log == nil {
		log = slog.Default()
	}
	return &Metrics{timeout: timeout, clk: clk, log: log, last: map[string]answer{}}
}

// Collect asks every up child for its families (each within the timeout) and returns the pages that
// describe a process alive now (Current).
func (m *Metrics) Collect(ctx context.Context, statuses []Status) []cluster.Page {
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	var wg sync.WaitGroup
	for _, st := range statuses {
		if !st.Up || st.Child == nil {
			continue
		}
		wg.Add(1)
		go func(st Status) {
			defer wg.Done()
			b, err := st.Child.Request(ctx, control.MetricsReq, nil)
			if err != nil {
				return
			}
			fams, err := control.DecodeFamilies(b)
			if err != nil {
				m.log.Warn("unreadable metrics of a child", "child", st.Worker, "error", err.Error())
				return
			}
			m.Record(st, fams)
		}(st)
	}
	wg.Wait()
	return m.Current(statuses)
}

// Record keeps the answer of st's current life, stamped now.
func (m *Metrics) Record(st Status, fams []*dto.MetricFamily) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.last[st.Worker] = answer{page: cluster.Page{Worker: st.Worker, Role: st.Role, Families: fams}, at: m.clk.Now(), startedAt: st.StartedAt}
}

// Current is the last page of each child that is up, answered in its current life, and answered at
// most MaxPageAge ago. Without the life rule a dead processor's connections, sockets and boards
// would stay on the page through its restart, and its last wb_storage_healthy 0 would pin the
// cluster's minimum.
func (m *Metrics) Current(statuses []Status) []cluster.Page {
	now := m.clk.Now()
	m.mu.Lock()
	defer m.mu.Unlock()
	var pages []cluster.Page
	var skipped []string
	for _, st := range statuses {
		a, ok := m.last[st.Worker]
		if !ok {
			continue
		}
		if !st.Up || st.Pid == 0 || !a.startedAt.Equal(st.StartedAt) || now.Sub(a.at) > MaxPageAge {
			skipped = append(skipped, st.Worker)
			if !a.startedAt.Equal(st.StartedAt) {
				// A page of an older life never comes back.
				delete(m.last, st.Worker)
			}
			continue
		}
		pages = append(pages, a.page)
	}
	if len(skipped) > 0 {
		m.log.Warn("metrics without the stale pages of these workers", "skipped", skipped)
	}
	return pages
}
