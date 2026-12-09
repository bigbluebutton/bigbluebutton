package telemetry

import (
	"math"
	"runtime/metrics"
	"slices"
	"time"
)

// schedLatencies is the runtime/metrics histogram of the time goroutines wait runnable before they
// run: the Go reading of Node's event loop delay.
const schedLatencies = "/sched/latencies:seconds"

// RuntimeSample is what one reading of the runtime gives the summary.
type RuntimeSample struct {
	At time.Time
	// CPUSeconds is the user and system CPU time of the process.
	CPUSeconds float64
	// SchedCounts and SchedBuckets are /sched/latencies:seconds (cumulative since start).
	SchedCounts  []uint64
	SchedBuckets []float64
}

// ReadRuntime reads the process CPU time and the scheduler latency histogram.
func ReadRuntime(now time.Time) RuntimeSample {
	s := RuntimeSample{At: now, CPUSeconds: processCPUSeconds()}
	sample := []metrics.Sample{{Name: schedLatencies}}
	metrics.Read(sample)
	if sample[0].Value.Kind() == metrics.KindFloat64Histogram {
		h := sample[0].Value.Float64Histogram()
		// The runtime may reuse its slices on the next read: keep copies.
		s.SchedCounts = slices.Clone(h.Counts)
		s.SchedBuckets = slices.Clone(h.Buckets)
	}
	return s
}

// CPUUtil is the CPU time between two samples over the elapsed time times procs (GOMAXPROCS): the
// share of the cores the process may use that it used, the Go reading of elu. Within 0..1.
func CPUUtil(before, after RuntimeSample, procs int) float64 {
	elapsed := after.At.Sub(before.At).Seconds()
	if elapsed <= 0 || procs < 1 {
		return 0
	}
	u := (after.CPUSeconds - before.CPUSeconds) / (elapsed * float64(procs))
	return math.Min(1, math.Max(0, u))
}

// SchedLatency is p50, p99 and max in ms of the scheduler latencies between two samples (the
// difference of the cumulative counts; a bucket's upper bound stands for its samples, the lower one
// for the last bucket, whose upper bound is +Inf).
func SchedLatency(before, after RuntimeSample) Latency {
	n := len(after.SchedCounts)
	if n == 0 || len(after.SchedBuckets) != n+1 {
		return Latency{}
	}
	diff := make([]uint64, n)
	var total uint64
	for i, c := range after.SchedCounts {
		if i < len(before.SchedCounts) && before.SchedCounts[i] <= c {
			c -= before.SchedCounts[i]
		}
		diff[i] = c
		total += c
	}
	if total == 0 {
		return Latency{}
	}
	bound := func(i int) float64 {
		b := after.SchedBuckets[i+1]
		if math.IsInf(b, 1) {
			b = after.SchedBuckets[i]
		}
		if math.IsInf(b, -1) || b < 0 {
			return 0
		}
		return b * 1000
	}
	// The value of the sample at index floor(total*q) of the sorted window, as Quantile does.
	at := func(q float64) float64 {
		rank := min(total-1, uint64(math.Floor(float64(total)*q)))
		var seen uint64
		for i, c := range diff {
			seen += c
			if seen > rank {
				return bound(i)
			}
		}
		return 0
	}
	maxMs := 0.0
	for i := n - 1; i >= 0; i-- {
		if diff[i] > 0 {
			maxMs = bound(i)
			break
		}
	}
	return Latency{P50: at(0.5), P99: at(0.99), Max: maxMs}
}
