package cluster

import (
	"math"
	"sort"
	"strings"

	dto "github.com/prometheus/client_model/go"
)

// gaugeRules classifies every gauge family of the registry (internal/metrics plus the Go and process
// collectors). A test gathers the registry and fails on a gauge family missing here, so a new gauge is
// a decision, not a silent sum. Max: settings, ratios, levels, timestamps, the build and the largest of
// one process; min: healthy only when every process is; sum: the rest (counts, bytes, queues).
var gaugeRules = map[string]GaugeRule{
	// internal/metrics
	"wb_actor_mailbox_depth":        GaugeMax, // the fullest mailbox of one process
	"wb_akka_publish_queue_depth":   GaugeSum,
	"wb_boards_loaded":              GaugeSum,
	"wb_build_info":                 GaugeMax,
	"wb_catchup_shared_ratio":       GaugeMax,
	"wb_conn_state":                 GaugeSum,
	"wb_connections":                GaugeSum,
	"wb_elements_in_memory":         GaugeSum,
	"wb_global_queued_bytes":        GaugeSum,
	"wb_goroutines_expected":        GaugeSum, // compared with go_goroutines, summed too
	"wb_ipc_backlog_ticks":          GaugeMax, // one writer per {from,to}: a run length, never a sum
	"wb_ipc_queue_bytes":            GaugeSum,
	"wb_legacy_sockets":             GaugeSum,
	"wb_pages_resident":             GaugeSum,
	"wb_pg_pool_conns":              GaugeSum,
	"wb_preview_streams_active":     GaugeSum,
	"wb_recent_tx_bytes":            GaugeSum,
	"wb_schema_version":             GaugeMax,
	"wb_sockets":                    GaugeSum,
	"wb_storage_healthy":            GaugeMin,
	"wb_tick_budget_ratio":          GaugeMax,
	"wb_tick_interval_at_max":       GaugeMax,
	"wb_tombstones_in_memory":       GaugeSum,
	"wb_tombstones_resident":        GaugeSum,
	"wb_write_queue_oldest_seconds": GaugeMax,
	"wb_write_queue_rows":           GaugeSum,

	// The Go collector (go_memstats_*, go_goroutines, go_threads, go_info and the runtime/metrics of
	// the GC and scheduler classes).
	"go_gc_gogc_percent":                       GaugeMax, // a setting
	"go_gc_gomemlimit_bytes":                   GaugeMax, // a setting
	"go_gc_heap_goal_bytes":                    GaugeSum,
	"go_gc_heap_live_bytes":                    GaugeSum,
	"go_gc_heap_objects_objects":               GaugeSum,
	"go_gc_limiter_last_enabled_gc_cycle":      GaugeMax, // a cycle number of one process
	"go_gc_scan_globals_bytes":                 GaugeSum,
	"go_gc_scan_heap_bytes":                    GaugeSum,
	"go_gc_scan_stack_bytes":                   GaugeSum,
	"go_gc_scan_total_bytes":                   GaugeSum,
	"go_gc_stack_starting_size_bytes":          GaugeMax, // a size of one process
	"go_goroutines":                            GaugeSum,
	"go_info":                                  GaugeMax, // the build
	"go_memstats_alloc_bytes":                  GaugeSum,
	"go_memstats_buck_hash_sys_bytes":          GaugeSum,
	"go_memstats_gc_sys_bytes":                 GaugeSum,
	"go_memstats_heap_alloc_bytes":             GaugeSum,
	"go_memstats_heap_idle_bytes":              GaugeSum,
	"go_memstats_heap_inuse_bytes":             GaugeSum,
	"go_memstats_heap_objects":                 GaugeSum,
	"go_memstats_heap_released_bytes":          GaugeSum,
	"go_memstats_heap_sys_bytes":               GaugeSum,
	"go_memstats_last_gc_time_seconds":         GaugeMax, // a timestamp: the latest GC of any process
	"go_memstats_mcache_inuse_bytes":           GaugeSum,
	"go_memstats_mcache_sys_bytes":             GaugeSum,
	"go_memstats_mspan_inuse_bytes":            GaugeSum,
	"go_memstats_mspan_sys_bytes":              GaugeSum,
	"go_memstats_next_gc_bytes":                GaugeSum,
	"go_memstats_other_sys_bytes":              GaugeSum,
	"go_memstats_stack_inuse_bytes":            GaugeSum,
	"go_memstats_stack_sys_bytes":              GaugeSum,
	"go_memstats_sys_bytes":                    GaugeSum,
	"go_sched_gomaxprocs_threads":              GaugeMax, // a setting of one process
	"go_sched_goroutines_goroutines":           GaugeSum,
	"go_sched_goroutines_not_in_go_goroutines": GaugeSum,
	"go_sched_goroutines_runnable_goroutines":  GaugeSum,
	"go_sched_goroutines_running_goroutines":   GaugeSum,
	"go_sched_goroutines_waiting_goroutines":   GaugeSum,
	"go_sched_threads_total_threads":           GaugeSum,
	"go_threads":                               GaugeSum,

	// The process collector.
	"process_max_fds":                  GaugeMax, // a limit of one process
	"process_open_fds":                 GaugeSum,
	"process_resident_memory_bytes":    GaugeSum,
	"process_start_time_seconds":       GaugeMax, // a timestamp: the youngest process (a respawn shows)
	"process_virtual_memory_bytes":     GaugeSum,
	"process_virtual_memory_max_bytes": GaugeMax, // a limit of one process
}

// GaugeRuleOf is the rule of a gauge family; false when the family is not classified.
func GaugeRuleOf(name string) (GaugeRule, bool) {
	r, ok := gaugeRules[name]
	return r, ok
}

// OwnsGauge says the gauges of family name are taken from a process of this role: always for a
// processor; for the primary and the edges only go_*, process_*, wb_build_info and wb_ipc_*.
func OwnsGauge(role Role, name string) bool {
	if role == RoleProcessor {
		return true
	}
	return strings.HasPrefix(name, "go_") || strings.HasPrefix(name, "process_") ||
		name == "wb_build_info" || strings.HasPrefix(name, "wb_ipc_")
}

type family struct {
	name, help string
	typ        dto.MetricType
	metrics    map[string]*series
}

type series struct {
	labels []*dto.LabelPair
	// counter, gauge, untyped
	value float64
	// histogram: the cumulative buckets of each page, merged at the end (pages may differ in bounds)
	count   uint64
	sum     float64
	buckets [][]*dto.Bucket
	// summary: quantile -> largest value
	quantiles map[float64]float64
}

// Aggregate is the cluster's families (B6-SPEC section 3): counters, histograms, summaries and
// untyped summed by label set over every page; gauges from the pages whose role owns them, combined
// by GaugeRuleOf (an unclassified gauge is summed). Families sorted by name, metrics by label set.
//
// A summary's count and sum are summed; its quantiles cannot be, the largest of each is kept. A family
// whose type differs from the first page that had it is skipped on the later page. Timestamps,
// exemplars, created timestamps and native histogram fields are dropped.
func Aggregate(pages []Page) []*dto.MetricFamily {
	families := map[string]*family{}
	for _, p := range pages {
		for _, mf := range p.Families {
			if mf == nil || len(mf.Metric) == 0 {
				continue
			}
			name := mf.GetName()
			typ := mf.GetType()
			if typ == dto.MetricType_GAUGE && !OwnsGauge(p.Role, name) {
				continue
			}
			f := families[name]
			if f == nil {
				f = &family{name: name, help: mf.GetHelp(), typ: typ, metrics: map[string]*series{}}
				families[name] = f
			} else if f.typ != typ {
				continue
			}
			rule, _ := GaugeRuleOf(name)
			for _, m := range mf.Metric {
				f.add(m, rule)
			}
		}
	}
	names := make([]string, 0, len(families))
	for n := range families {
		names = append(names, n)
	}
	sort.Strings(names)
	out := make([]*dto.MetricFamily, 0, len(names))
	for _, n := range names {
		out = append(out, families[n].render())
	}
	return out
}

func (f *family) add(m *dto.Metric, rule GaugeRule) {
	labels := sortedLabels(m.Label)
	key := labelKey(labels)
	s, seen := f.metrics[key]
	if !seen {
		s = &series{labels: labels}
		f.metrics[key] = s
	}
	switch f.typ {
	case dto.MetricType_COUNTER:
		s.value += m.GetCounter().GetValue()
	case dto.MetricType_UNTYPED:
		s.value += m.GetUntyped().GetValue()
	case dto.MetricType_GAUGE:
		v := m.GetGauge().GetValue()
		switch {
		case !seen:
			s.value = v
		case rule == GaugeMax:
			s.value = math.Max(s.value, v)
		case rule == GaugeMin:
			s.value = math.Min(s.value, v)
		default:
			s.value += v
		}
	case dto.MetricType_HISTOGRAM, dto.MetricType_GAUGE_HISTOGRAM:
		h := m.GetHistogram()
		s.count += h.GetSampleCount()
		s.sum += h.GetSampleSum()
		b := append([]*dto.Bucket(nil), h.GetBucket()...)
		sort.Slice(b, func(i, j int) bool { return b[i].GetUpperBound() < b[j].GetUpperBound() })
		s.buckets = append(s.buckets, b)
	case dto.MetricType_SUMMARY:
		sm := m.GetSummary()
		s.count += sm.GetSampleCount()
		s.sum += sm.GetSampleSum()
		if s.quantiles == nil {
			s.quantiles = map[float64]float64{}
		}
		for _, q := range sm.GetQuantile() {
			v, ok := s.quantiles[q.GetQuantile()]
			if !ok || q.GetValue() > v || math.IsNaN(v) {
				s.quantiles[q.GetQuantile()] = q.GetValue()
			}
		}
	}
}

func (f *family) render() *dto.MetricFamily {
	keys := make([]string, 0, len(f.metrics))
	for k := range f.metrics {
		keys = append(keys, k)
	}
	sort.Slice(keys, func(i, j int) bool { return lessLabels(f.metrics[keys[i]].labels, f.metrics[keys[j]].labels) })
	typ := f.typ
	mf := &dto.MetricFamily{Name: ptr(f.name), Help: ptr(f.help), Type: &typ}
	for _, k := range keys {
		s := f.metrics[k]
		m := &dto.Metric{Label: s.labels}
		switch f.typ {
		case dto.MetricType_COUNTER:
			m.Counter = &dto.Counter{Value: ptr(s.value)}
		case dto.MetricType_UNTYPED:
			m.Untyped = &dto.Untyped{Value: ptr(s.value)}
		case dto.MetricType_GAUGE:
			m.Gauge = &dto.Gauge{Value: ptr(s.value)}
		case dto.MetricType_HISTOGRAM, dto.MetricType_GAUGE_HISTOGRAM:
			m.Histogram = &dto.Histogram{SampleCount: ptr(s.count), SampleSum: ptr(s.sum), Bucket: mergeBuckets(s.buckets)}
		case dto.MetricType_SUMMARY:
			qs := make([]float64, 0, len(s.quantiles))
			for q := range s.quantiles {
				qs = append(qs, q)
			}
			sort.Float64s(qs)
			sm := &dto.Summary{SampleCount: ptr(s.count), SampleSum: ptr(s.sum)}
			for _, q := range qs {
				sm.Quantile = append(sm.Quantile, &dto.Quantile{Quantile: ptr(q), Value: ptr(s.quantiles[q])})
			}
			m.Summary = sm
		}
		mf.Metric = append(mf.Metric, m)
	}
	return mf
}

// mergeBuckets sums cumulative buckets over pages. Every page has the same bounds in practice (one
// binary); if not, a page's count at a bound it lacks is its count at its largest bound below, which
// keeps the result cumulative.
func mergeBuckets(pages [][]*dto.Bucket) []*dto.Bucket {
	var bounds []float64
	seen := map[float64]bool{}
	for _, p := range pages {
		for _, b := range p {
			ub := b.GetUpperBound()
			if !seen[ub] {
				seen[ub] = true
				bounds = append(bounds, ub)
			}
		}
	}
	if len(bounds) == 0 {
		return nil
	}
	sort.Float64s(bounds)
	out := make([]*dto.Bucket, len(bounds))
	idx := make([]int, len(pages))
	last := make([]uint64, len(pages))
	for i, ub := range bounds {
		var total uint64
		for j, p := range pages {
			for idx[j] < len(p) && p[idx[j]].GetUpperBound() <= ub {
				last[j] = p[idx[j]].GetCumulativeCount()
				idx[j]++
			}
			total += last[j]
		}
		out[i] = &dto.Bucket{UpperBound: ptr(ub), CumulativeCount: ptr(total)}
	}
	return out
}

func sortedLabels(in []*dto.LabelPair) []*dto.LabelPair {
	out := make([]*dto.LabelPair, len(in))
	for i, l := range in {
		out[i] = &dto.LabelPair{Name: ptr(l.GetName()), Value: ptr(l.GetValue())}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].GetName() < out[j].GetName() })
	return out
}

// labelKey joins sorted labels with bytes that are not valid in a label name, so two different sets
// never meet.
func labelKey(labels []*dto.LabelPair) string {
	var b strings.Builder
	for _, l := range labels {
		b.WriteString(l.GetName())
		b.WriteByte(0)
		b.WriteString(l.GetValue())
		b.WriteByte(0xff)
	}
	return b.String()
}

func lessLabels(a, b []*dto.LabelPair) bool {
	for i := 0; i < len(a) && i < len(b); i++ {
		if a[i].GetName() != b[i].GetName() {
			return a[i].GetName() < b[i].GetName()
		}
		if a[i].GetValue() != b[i].GetValue() {
			return a[i].GetValue() < b[i].GetValue()
		}
	}
	return len(a) < len(b)
}

func ptr[T any](v T) *T { return &v }
