package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// TestTheScrapeIsCountedWithItsStatus: promhttp answers 500 when the gathering fails with no family,
// and wb_loopback_requests_total{route="metrics"} counts the status actually written.
func TestTheScrapeIsCountedWithItsStatus(t *testing.T) {
	previous, previousDefault := metricsHandler, telemetry.Default
	defer func() { metricsHandler, telemetry.Default = previous, previousDefault }()
	metricsHandler = func() http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "gathering failed", http.StatusInternalServerError)
		})
	}
	ok := metrics.LoopbackRequests.WithLabelValues("metrics", "200")
	failed := metrics.LoopbackRequests.WithLabelValues("metrics", "500")
	okBefore, failedBefore := counterValue(t, ok), counterValue(t, failed)

	nextHandler, _ := next()
	h := observability(defaultConfig(t), nil, io.Discard, metrics.Sources{}, nil).Wrap(nextHandler)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	if rec.Code != http.StatusInternalServerError {
		t.Fatalf("status %d, want 500 from the failing page", rec.Code)
	}
	if got := counterValue(t, failed) - failedBefore; got != 1 {
		t.Errorf("wb_loopback_requests_total{route=metrics,status=500} grew by %v, want 1", got)
	}
	if got := counterValue(t, ok) - okBefore; got != 0 {
		t.Errorf("wb_loopback_requests_total{route=metrics,status=200} grew by %v, want 0", got)
	}
}

func counterValue(t *testing.T, c prometheus.Counter) float64 {
	t.Helper()
	var m dto.Metric
	if err := c.Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetCounter().GetValue()
}
