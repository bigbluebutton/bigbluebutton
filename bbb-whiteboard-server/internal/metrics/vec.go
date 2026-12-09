package metrics

import (
	"strings"
	"sync"

	"github.com/prometheus/client_golang/prometheus"
)

// sparseSeries holds the series of a sparse family by their label values. Each series is a plain
// client_golang metric with its labels as const labels, so a series renders only the labels it has.
// The zero value is ready to use.
type sparseSeries[M prometheus.Collector] struct {
	mu      sync.RWMutex
	byKey   map[string]M
	ordered []M
}

// get is the series of values, made once by mk with the labels that have a value.
func (s *sparseSeries[M]) get(labels, values []string, mk func(prometheus.Labels) M) M {
	key := strings.Join(values, "\xff")
	s.mu.RLock()
	m, ok := s.byKey[key]
	s.mu.RUnlock()
	if ok {
		return m
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if m, ok = s.byKey[key]; ok {
		return m
	}
	constLabels := prometheus.Labels{}
	for i, v := range values {
		if i < len(labels) && v != "" {
			constLabels[labels[i]] = v
		}
	}
	m = mk(constLabels)
	if s.byKey == nil {
		s.byKey = map[string]M{}
	}
	s.byKey[key] = m
	s.ordered = append(s.ordered, m)
	return m
}

func (s *sparseSeries[M]) collect(ch chan<- prometheus.Metric) {
	s.mu.RLock()
	list := s.ordered
	s.mu.RUnlock()
	for _, m := range list {
		m.Collect(ch)
	}
}

// With is the series of these values, in label order; an empty value leaves that label off. Callers
// on hot paths keep the result.
func (v *SparseCounterVec) With(values ...string) prometheus.Counter {
	return v.series.get(v.labels, values, func(l prometheus.Labels) prometheus.Counter {
		return prometheus.NewCounter(prometheus.CounterOpts{Name: v.name, Help: v.help, ConstLabels: l})
	})
}

// Describe implements prometheus.Collector (unchecked: the label sets vary).
func (v *SparseCounterVec) Describe(ch chan<- *prometheus.Desc) {}

// Collect implements prometheus.Collector.
func (v *SparseCounterVec) Collect(ch chan<- prometheus.Metric) { v.series.collect(ch) }

// With is the series of these values, in label order; an empty value leaves that label off.
func (v *SparseHistogramVec) With(values ...string) prometheus.Observer {
	return v.series.get(v.labels, values, func(l prometheus.Labels) prometheus.Histogram {
		return prometheus.NewHistogram(prometheus.HistogramOpts{Name: v.name, Help: v.help, Buckets: v.buckets, ConstLabels: l})
	})
}

// Describe implements prometheus.Collector (unchecked).
func (v *SparseHistogramVec) Describe(ch chan<- *prometheus.Desc) {}

// Collect implements prometheus.Collector.
func (v *SparseHistogramVec) Collect(ch chan<- prometheus.Metric) { v.series.collect(ch) }

// mergeSeries is one series of a MergeHistogramVec: cumulative bucket counts as rendered.
type mergeSeries struct {
	values     []string
	cumulative []uint64
	count      uint64
	sum        float64
}

// Merge adds a report: counts per bucket, not cumulative, len(buckets)+1 with the overflow last
// (missing entries are 0); sum in seconds. The count grows by every entry, overflow included.
// Negative entries count as 0 (the gateway validates the reports first).
func (v *MergeHistogramVec) Merge(counts []int64, sum float64, values ...string) {
	at := func(i int) uint64 {
		if i < len(counts) && counts[i] > 0 {
			return uint64(counts[i])
		}
		return 0
	}
	key := strings.Join(values, "\xff")
	v.mu.Lock()
	defer v.mu.Unlock()
	s := v.series[key]
	if s == nil {
		s = &mergeSeries{values: append([]string(nil), values...), cumulative: make([]uint64, len(v.buckets))}
		v.series[key] = s
	}
	var running uint64
	for i := range v.buckets {
		running += at(i)
		s.cumulative[i] += running
	}
	s.count += running + at(len(v.buckets))
	s.sum += sum
}

// Describe implements prometheus.Collector.
func (v *MergeHistogramVec) Describe(ch chan<- *prometheus.Desc) { ch <- v.desc }

// Collect implements prometheus.Collector (const histograms with the cumulative counts).
func (v *MergeHistogramVec) Collect(ch chan<- prometheus.Metric) {
	v.mu.Lock()
	metrics := make([]prometheus.Metric, 0, len(v.series))
	for _, s := range v.series {
		buckets := make(map[float64]uint64, len(v.buckets))
		for i, upper := range v.buckets {
			buckets[upper] = s.cumulative[i]
		}
		m, err := prometheus.NewConstHistogram(v.desc, s.count, s.sum, buckets, s.values...)
		if err != nil {
			m = prometheus.NewInvalidMetric(v.desc, err)
		}
		metrics = append(metrics, m)
	}
	v.mu.Unlock()
	for _, m := range metrics {
		ch <- m
	}
}
