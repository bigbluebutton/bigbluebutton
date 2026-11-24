package cluster

import (
	"bytes"
	"os"
	"regexp"
	"sort"
	"strings"
	"testing"

	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"
	"github.com/prometheus/common/model"

	"bbb-whiteboard-server2/internal/metrics"
)

// lp is a label set as "k=v,k=v" (no spaces), in any order.
func lp(s string) []*dto.LabelPair {
	if s == "" {
		return nil
	}
	var out []*dto.LabelPair
	for _, kv := range strings.Split(s, ",") {
		k, v, _ := strings.Cut(kv, "=")
		out = append(out, &dto.LabelPair{Name: ptr(k), Value: ptr(v)})
	}
	return out
}

type sample struct {
	labels string
	value  float64
}

func fam(name string, typ dto.MetricType, samples ...sample) *dto.MetricFamily {
	mf := &dto.MetricFamily{Name: ptr(name), Help: ptr("help of " + name), Type: ptr(typ)}
	for _, s := range samples {
		m := &dto.Metric{Label: lp(s.labels)}
		switch typ {
		case dto.MetricType_COUNTER:
			m.Counter = &dto.Counter{Value: ptr(s.value)}
		case dto.MetricType_GAUGE:
			m.Gauge = &dto.Gauge{Value: ptr(s.value)}
		case dto.MetricType_UNTYPED:
			m.Untyped = &dto.Untyped{Value: ptr(s.value)}
		}
		mf.Metric = append(mf.Metric, m)
	}
	return mf
}

func counter(name string, s ...sample) *dto.MetricFamily {
	return fam(name, dto.MetricType_COUNTER, s...)
}
func gauge(name string, s ...sample) *dto.MetricFamily { return fam(name, dto.MetricType_GAUGE, s...) }

// hist is a histogram family of one series: bounds and their cumulative counts, then sum and count.
func hist(name, labels string, bounds []float64, cum []uint64, sum float64, count uint64) *dto.MetricFamily {
	h := &dto.Histogram{SampleSum: ptr(sum), SampleCount: ptr(count)}
	for i, b := range bounds {
		h.Bucket = append(h.Bucket, &dto.Bucket{UpperBound: ptr(b), CumulativeCount: ptr(cum[i])})
	}
	return &dto.MetricFamily{Name: ptr(name), Help: ptr("h"), Type: ptr(dto.MetricType_HISTOGRAM), Metric: []*dto.Metric{{Label: lp(labels), Histogram: h}}}
}

func page(worker string, role Role, fs ...*dto.MetricFamily) Page {
	return Page{Worker: worker, Role: role, Families: fs}
}

// text renders the families as the /metrics page does.
func text(t *testing.T, fs []*dto.MetricFamily) string {
	t.Helper()
	var b bytes.Buffer
	for _, f := range fs {
		if _, err := expfmt.MetricFamilyToText(&b, f); err != nil {
			t.Fatalf("render %s: %v", f.GetName(), err)
		}
	}
	return b.String()
}

// values maps "name{k=v,...}" (labels sorted) to the value of counters, gauges and untyped.
func values(fs []*dto.MetricFamily) map[string]float64 {
	out := map[string]float64{}
	for _, f := range fs {
		for _, m := range f.Metric {
			var ls []string
			for _, l := range m.Label {
				ls = append(ls, l.GetName()+"="+l.GetValue())
			}
			sort.Strings(ls)
			key := f.GetName() + "{" + strings.Join(ls, ",") + "}"
			switch {
			case m.Counter != nil:
				out[key] = m.Counter.GetValue()
			case m.Gauge != nil:
				out[key] = m.Gauge.GetValue()
			case m.Untyped != nil:
				out[key] = m.Untyped.GetValue()
			}
		}
	}
	return out
}

func find(fs []*dto.MetricFamily, name string) *dto.MetricFamily {
	for _, f := range fs {
		if f.GetName() == name {
			return f
		}
	}
	return nil
}

func TestAggregateEmpty(t *testing.T) {
	if got := Aggregate(nil); len(got) != 0 {
		t.Errorf("Aggregate(nil) = %v", got)
	}
	if got := Aggregate([]Page{page("main", RolePrimary)}); len(got) != 0 {
		t.Errorf("a page without families = %v", got)
	}
	// A family without metrics is not rendered (the text format refuses it).
	if got := Aggregate([]Page{page("p0", RoleProcessor, counter("wb_x_total"))}); len(got) != 0 {
		t.Errorf("a family without metrics = %v", got)
	}
}

func TestAggregateOnePageIsItself(t *testing.T) {
	fs := []*dto.MetricFamily{
		counter("wb_frames_total", sample{"kind=binary", 2}, sample{"kind=text", 5}),
		gauge("wb_connections", sample{"", 3}),
		hist("wb_tick_seconds", "", []float64{0.01, 0.1}, []uint64{1, 3}, 0.25, 4),
	}
	got := text(t, Aggregate([]Page{page("p0", RoleProcessor, fs...)}))
	sort.Slice(fs, func(i, j int) bool { return fs[i].GetName() < fs[j].GetName() })
	if want := text(t, fs); got != want {
		t.Errorf("one page:\n%s\nwant:\n%s", got, want)
	}
}

func TestAggregateCounters(t *testing.T) {
	a := page("p0", RoleProcessor, counter("wb_socket_closes_total", sample{"by=server,code=4009", 3}, sample{"by=client,code=1000", 1}))
	b := page("p1", RoleProcessor, counter("wb_socket_closes_total", sample{"code=4009,by=server", 4}, sample{"by=transport,code=1006", 2}))
	main := page("main", RolePrimary, counter("wb_worker_restarts_total", sample{"role=edge", 2}, sample{"role=processor", 0}))
	e0 := page("e0", RoleEdge, counter("wb_upgrades_total", sample{"result=accepted", 10}), counter("wb_order_violations_total", sample{"", 0}))
	e1 := page("e1", RoleEdge, counter("wb_upgrades_total", sample{"result=accepted", 11}, sample{"result=busy", 1}), counter("wb_order_violations_total", sample{"", 7}))
	got := values(Aggregate([]Page{a, b, main, e0, e1}))
	want := map[string]float64{
		"wb_socket_closes_total{by=server,code=4009}":    7,
		"wb_socket_closes_total{by=client,code=1000}":    1,
		"wb_socket_closes_total{by=transport,code=1006}": 2,
		"wb_worker_restarts_total{role=edge}":            2,
		"wb_worker_restarts_total{role=processor}":       0,
		"wb_upgrades_total{result=accepted}":             21,
		"wb_upgrades_total{result=busy}":                 1,
		"wb_order_violations_total{}":                    7,
	}
	if len(got) != len(want) {
		t.Errorf("got %d series, want %d: %v", len(got), len(want), got)
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v", k, got[k], v)
		}
	}
	// Untyped is summed too, and fractions sum exactly when representable.
	u := Aggregate([]Page{
		page("p0", RoleProcessor, fam("x_untyped", dto.MetricType_UNTYPED, sample{"", 0.5})),
		page("e0", RoleEdge, fam("x_untyped", dto.MetricType_UNTYPED, sample{"", 0.25})),
		page("main", RolePrimary, fam("x_untyped", dto.MetricType_UNTYPED, sample{"", 0.125})),
	})
	if v := values(u)["x_untyped{}"]; v != 0.875 {
		t.Errorf("untyped = %v", v)
	}
}

func TestAggregateSortedAndShaped(t *testing.T) {
	a := page("p0", RoleProcessor, counter("wb_b_total", sample{"k=z", 1}, sample{"k=a", 1}), gauge("wb_a", sample{"", 1}))
	b := page("e0", RoleEdge, counter("wb_c_total", sample{"k=m", 1}), counter("wb_b_total", sample{"k=m", 1}))
	fs := Aggregate([]Page{a, b})
	var names []string
	for _, f := range fs {
		names = append(names, f.GetName())
	}
	if strings.Join(names, " ") != "wb_a wb_b_total wb_c_total" {
		t.Errorf("families %v, want sorted by name", names)
	}
	var ks []string
	for _, m := range find(fs, "wb_b_total").Metric {
		ks = append(ks, m.Label[0].GetValue())
	}
	if strings.Join(ks, "") != "amz" {
		t.Errorf("metrics %v, want sorted by label set", ks)
	}
	if h := find(fs, "wb_a").GetHelp(); h != "help of wb_a" {
		t.Errorf("help %q", h)
	}
	// The inputs are not changed (the label sets are copied before sorting).
	if a.Families[0].Metric[0].Label[0].GetValue() != "z" {
		t.Errorf("an input page was changed")
	}
	// A family of another type on a later page is skipped there, not mixed.
	mixed := Aggregate([]Page{a, page("p1", RoleProcessor, gauge("wb_b_total", sample{"k=a", 50}))})
	if v := values(mixed)["wb_b_total{k=a}"]; v != 1 || find(mixed, "wb_b_total").GetType() != dto.MetricType_COUNTER {
		t.Errorf("type clash: %v %v", v, find(mixed, "wb_b_total").GetType())
	}
	text(t, mixed)
}

func TestAggregateHistograms(t *testing.T) {
	bounds := []float64{0.01, 0.1, 1}
	a := hist("wb_stage_seconds", "stage=parse", bounds, []uint64{1, 2, 3}, 0.5, 3)
	a.Metric = append(a.Metric, hist("wb_stage_seconds", "stage=write", bounds, []uint64{0, 0, 1}, 0.9, 1).Metric...)
	b := hist("wb_stage_seconds", "stage=parse", bounds, []uint64{10, 20, 30}, 5, 31)
	// An edge's histograms count too (everything but gauges is summed over every process).
	c := hist("wb_stage_seconds", "stage=parse", bounds, []uint64{0, 1, 1}, 0.5, 2)
	fs := Aggregate([]Page{page("p0", RoleProcessor, a), page("p1", RoleProcessor, b), page("e0", RoleEdge, c)})
	f := find(fs, "wb_stage_seconds")
	if f == nil || len(f.Metric) != 2 {
		t.Fatalf("got %v", f)
	}
	type want struct {
		cum        []uint64
		sum        float64
		count      uint64
		labelValue string
	}
	for i, w := range []want{{[]uint64{11, 23, 34}, 6, 36, "parse"}, {[]uint64{0, 0, 1}, 0.9, 1, "write"}} {
		m := f.Metric[i]
		if m.Label[0].GetValue() != w.labelValue {
			t.Fatalf("metric %d is %v", i, m.Label)
		}
		h := m.GetHistogram()
		if h.GetSampleSum() != w.sum || h.GetSampleCount() != w.count {
			t.Errorf("%s: sum %v count %v, want %v %v", w.labelValue, h.GetSampleSum(), h.GetSampleCount(), w.sum, w.count)
		}
		if len(h.Bucket) != len(bounds) {
			t.Fatalf("%s: %d buckets", w.labelValue, len(h.Bucket))
		}
		for j, bk := range h.Bucket {
			if bk.GetUpperBound() != bounds[j] || bk.GetCumulativeCount() != w.cum[j] {
				t.Errorf("%s bucket %v = %d, want %v %d", w.labelValue, bk.GetUpperBound(), bk.GetCumulativeCount(), bounds[j], w.cum[j])
			}
		}
	}
	text(t, fs)
}

// Pages of different bounds (never in one binary, but the result must stay cumulative).
func TestAggregateHistogramsOfDifferentBounds(t *testing.T) {
	a := hist("h", "", []float64{1, 10}, []uint64{2, 5}, 1, 6)
	b := hist("h", "", []float64{5, 10}, []uint64{3, 4}, 1, 4)
	h := find(Aggregate([]Page{page("p0", RoleProcessor, a), page("p1", RoleProcessor, b)}), "h").Metric[0].GetHistogram()
	var got []uint64
	for _, bk := range h.Bucket {
		got = append(got, bk.GetCumulativeCount())
	}
	// 1: 2 + 0; 5: 2 + 3; 10: 5 + 4.
	if len(got) != 3 || got[0] != 2 || got[1] != 5 || got[2] != 9 || h.GetSampleCount() != 10 {
		t.Errorf("buckets %v count %d", got, h.GetSampleCount())
	}
}

func TestAggregateSummaries(t *testing.T) {
	sum := func(q50, q99 float64, count uint64, s float64) *dto.MetricFamily {
		return &dto.MetricFamily{Name: ptr("go_gc_duration_seconds"), Help: ptr("h"), Type: ptr(dto.MetricType_SUMMARY), Metric: []*dto.Metric{{Summary: &dto.Summary{
			SampleCount: ptr(count), SampleSum: ptr(s),
			Quantile: []*dto.Quantile{{Quantile: ptr(0.5), Value: ptr(q50)}, {Quantile: ptr(0.99), Value: ptr(q99)}},
		}}}}
	}
	fs := Aggregate([]Page{page("main", RolePrimary, sum(1, 9, 3, 2)), page("p0", RoleProcessor, sum(2, 4, 5, 1.5))})
	s := find(fs, "go_gc_duration_seconds").Metric[0].GetSummary()
	if s.GetSampleCount() != 8 || s.GetSampleSum() != 3.5 {
		t.Errorf("count %d sum %v", s.GetSampleCount(), s.GetSampleSum())
	}
	if len(s.Quantile) != 2 || s.Quantile[0].GetValue() != 2 || s.Quantile[1].GetValue() != 9 {
		t.Errorf("quantiles %v, want the largest of each", s.Quantile)
	}
	text(t, fs)
}

func TestOwnsGauge(t *testing.T) {
	cases := []struct {
		role Role
		name string
		want bool
	}{
		{RoleProcessor, "wb_connections", true},
		{RoleProcessor, "go_goroutines", true},
		{RoleProcessor, "anything", true},
		{RolePrimary, "wb_connections", false},
		{RoleEdge, "wb_connections", false},
		{RoleEdge, "wb_storage_healthy", false},
		{RolePrimary, "go_goroutines", true},
		{RoleEdge, "process_resident_memory_bytes", true},
		{RoleEdge, "wb_build_info", true},
		{RolePrimary, "wb_build_info", true},
		{RoleEdge, "wb_ipc_queue_bytes", true},
		{RoleEdge, "wb_ipc_backlog_ticks", true},
		{RolePrimary, "wb_build_info_x", false},
		{RoleEdge, "wb_go_thing", false},
	}
	for _, c := range cases {
		if got := OwnsGauge(c.role, c.name); got != c.want {
			t.Errorf("OwnsGauge(%s, %s) = %v, want %v", c.role, c.name, got, c.want)
		}
	}
}

func TestAggregateGauges(t *testing.T) {
	proc := func(w string, conns, healthy, ratio, rss float64) Page {
		return page(w, RoleProcessor,
			gauge("wb_connections", sample{"", conns}),
			gauge("wb_storage_healthy", sample{"", healthy}),
			gauge("wb_tick_budget_ratio", sample{"", ratio}),
			gauge("process_resident_memory_bytes", sample{"", rss}),
			gauge("wb_build_info", sample{"commit=abc,version=4.0", 1}),
			gauge("wb_sockets", sample{"tier=editor,state=ok", conns}, sample{"tier=viewer,state=dead", 0}),
			gauge("wb_ipc_queue_bytes", sample{"from=" + w + ",to=e0", conns}),
			gauge("wb_unclassified_thing", sample{"", 1}),
		)
	}
	// The primary and the edges render every gauge of the registry, at their own idle values: only the
	// ones they own count.
	other := func(w string, role Role) Page {
		return page(w, role,
			gauge("wb_connections", sample{"", 100}),
			gauge("wb_storage_healthy", sample{"", 0}),
			gauge("wb_tick_budget_ratio", sample{"", 9}),
			gauge("process_resident_memory_bytes", sample{"", 500}),
			gauge("wb_build_info", sample{"version=4.0,commit=abc", 1}),
			gauge("wb_ipc_queue_bytes", sample{"from=" + w + ",to=p0", 10}),
			gauge("wb_unclassified_thing", sample{"", 1}),
			gauge("wb_only_outside_processors", sample{"", 1}),
		)
	}
	pages := []Page{other("main", RolePrimary), other("e0", RoleEdge), proc("p0", 3, 1, 0.25, 1000), other("e1", RoleEdge), proc("p1", 5, 0, 0.75, 2000)}
	fs := Aggregate(pages)
	got := values(fs)
	want := map[string]float64{
		"wb_connections{}":                      8,
		"wb_storage_healthy{}":                  0,
		"wb_tick_budget_ratio{}":                0.75,
		"process_resident_memory_bytes{}":       4500,
		"wb_build_info{commit=abc,version=4.0}": 1,
		"wb_sockets{state=ok,tier=editor}":      8,
		"wb_sockets{state=dead,tier=viewer}":    0,
		"wb_ipc_queue_bytes{from=p0,to=e0}":     3,
		"wb_ipc_queue_bytes{from=p1,to=e0}":     5,
		"wb_ipc_queue_bytes{from=main,to=p0}":   10,
		"wb_ipc_queue_bytes{from=e0,to=p0}":     10,
		"wb_ipc_queue_bytes{from=e1,to=p0}":     10,
		"wb_unclassified_thing{}":               2,
	}
	if len(got) != len(want) {
		t.Errorf("got %d series, want %d: %v", len(got), len(want), got)
	}
	for k, v := range want {
		if g, ok := got[k]; !ok || g != v {
			t.Errorf("%s = %v (present %v), want %v", k, g, ok, v)
		}
	}
	if find(fs, "wb_only_outside_processors") != nil {
		t.Errorf("a gauge no owner rendered is in the aggregate")
	}
	text(t, fs)
	// wb_storage_healthy is 1 only when every processor is.
	all := values(Aggregate([]Page{proc("p0", 0, 1, 0, 0), proc("p1", 0, 1, 0, 0), other("main", RolePrimary)}))
	if all["wb_storage_healthy{}"] != 1 {
		t.Errorf("healthy processors (primary's 0 ignored) = %v", all["wb_storage_healthy{}"])
	}
}

// Every Max and Min rule takes the extreme whatever the page order; every Sum rule sums.
func TestAggregateEveryRule(t *testing.T) {
	for name, rule := range gaugeRules {
		for _, order := range [][2]float64{{2, 5}, {5, 2}} {
			fs := Aggregate([]Page{
				page("p0", RoleProcessor, gauge(name, sample{"x=1", order[0]})),
				page("p1", RoleProcessor, gauge(name, sample{"x=1", order[1]})),
			})
			want := map[GaugeRule]float64{GaugeSum: 7, GaugeMax: 5, GaugeMin: 2}[rule]
			if got := values(fs)[name+"{x=1}"]; got != want {
				t.Errorf("%s (rule %d) %v = %v, want %v", name, rule, order, got, want)
			}
		}
	}
	if r, ok := GaugeRuleOf("wb_storage_healthy"); !ok || r != GaugeMin {
		t.Errorf("wb_storage_healthy: %v %v", r, ok)
	}
	for _, n := range []string{"wb_build_info", "go_sched_gomaxprocs_threads", "wb_tick_budget_ratio", "wb_catchup_shared_ratio"} {
		if r, ok := GaugeRuleOf(n); !ok || r != GaugeMax {
			t.Errorf("%s: %v %v, want max", n, r, ok)
		}
	}
	if _, ok := GaugeRuleOf("wb_not_a_family"); ok {
		t.Errorf("an unknown family is classified")
	}
}

// gaugeDecl finds the gauges declared in internal/metrics, the ones without a series at idle too
// (a GaugeVec without a child is not in a Gather).
var gaugeDecl = regexp.MustCompile(`\bgauge(?:Vec)?\(\s*"([a-zA-Z_:][a-zA-Z0-9_:]*)"`)

// registryGauges is every gauge family the server can export: the gathered registry plus the
// declarations of internal/metrics.
func registryGauges(t *testing.T) map[string]bool {
	t.Helper()
	fs, err := metrics.Registry.Gather()
	if err != nil {
		t.Fatalf("Gather: %v", err)
	}
	out := map[string]bool{}
	for _, f := range fs {
		if f.GetType() == dto.MetricType_GAUGE {
			out[f.GetName()] = true
		}
	}
	src, err := os.ReadFile("../metrics/api.go")
	if err != nil {
		t.Fatalf("read the declarations: %v", err)
	}
	decl := gaugeDecl.FindAllSubmatch(src, -1)
	if len(decl) < 20 {
		t.Fatalf("found %d gauge declarations in api.go: the pattern no longer matches", len(decl))
	}
	for _, m := range decl {
		out[string(m[1])] = true
	}
	for _, n := range []string{"wb_ipc_queue_bytes", "wb_ipc_backlog_ticks", "go_goroutines", "process_resident_memory_bytes"} {
		if !out[n] {
			t.Fatalf("%s not found: the listing is broken", n)
		}
	}
	return out
}

func TestEveryRegistryGaugeIsClassified(t *testing.T) {
	gauges := registryGauges(t)
	for name := range gauges {
		if _, ok := GaugeRuleOf(name); !ok {
			t.Errorf("gauge family %s is not classified in gaugeRules (sum, max or min over the processes)", name)
		}
	}
	// No stale rule for a family of this server that is gone (go_* and process_* depend on the toolchain
	// and the platform).
	for name := range gaugeRules {
		if strings.HasPrefix(name, "wb_") && !gauges[name] {
			t.Errorf("gaugeRules has %s, which is not a gauge of the registry", name)
		}
	}
	// One-hot gauges (Node's wb_pressure_level) would need the worst-level rule; the Go server has none.
	for name := range gauges {
		if strings.Contains(name, "level") {
			t.Errorf("%s looks like a one-hot level gauge: Aggregate has no rule for it", name)
		}
	}
}

// Three pages of the real registry (a primary, an edge, a processor) aggregate and render as text.
func TestAggregateRealPages(t *testing.T) {
	gather := func() []*dto.MetricFamily {
		fs, err := metrics.Registry.Gather()
		if err != nil {
			t.Fatalf("Gather: %v", err)
		}
		return fs
	}
	one := gather()
	pages := []Page{page("main", RolePrimary, gather()...), page("e0", RoleEdge, gather()...), page("p0", RoleProcessor, gather()...)}
	fs := Aggregate(pages)
	out := text(t, fs)
	p := expfmt.NewTextParser(model.LegacyValidation)
	parsed, err := p.TextToMetricFamilies(strings.NewReader(out))
	if err != nil {
		t.Fatalf("the aggregate does not parse back: %v", err)
	}
	if len(parsed) != len(fs) {
		t.Errorf("parsed %d families, rendered %d", len(parsed), len(fs))
	}
	// Same page three times: an idle counter is 3 x its value; a processor-only gauge once.
	agg := values(fs)
	single := values(one)
	checked := 0
	for _, f := range one {
		if f.GetType() == dto.MetricType_COUNTER && strings.HasPrefix(f.GetName(), "wb_") {
			for k, v := range values([]*dto.MetricFamily{f}) {
				if agg[k] != 3*v {
					t.Errorf("%s = %v, want 3 x %v", k, agg[k], v)
				}
				checked++
			}
		}
	}
	if checked == 0 {
		t.Errorf("no wb_ counter checked")
	}
	if v, ok := single["wb_storage_healthy{}"]; ok && agg["wb_storage_healthy{}"] != v {
		t.Errorf("wb_storage_healthy %v, want the processor's %v", agg["wb_storage_healthy{}"], v)
	}
	if v, ok := single["wb_connections{}"]; ok && agg["wb_connections{}"] != v {
		t.Errorf("wb_connections %v, want the processor's %v", agg["wb_connections{}"], v)
	}
	for _, n := range []string{"go_goroutines", "process_start_time_seconds", "wb_ipc_lag_seconds", "wb_worker_restarts_total"} {
		if find(fs, n) == nil {
			t.Errorf("%s missing from the aggregate", n)
		}
	}
}
