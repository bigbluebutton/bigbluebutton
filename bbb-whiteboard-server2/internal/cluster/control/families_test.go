package control_test

import (
	"testing"

	"github.com/prometheus/client_golang/prometheus"
	"github.com/prometheus/client_golang/prometheus/promhttp"

	"bbb-whiteboard-server2/internal/cluster/control"
)

// A child's page crosses as delimited protobuf and decodes to the same families.
func TestPageRoundTrip(t *testing.T) {
	reg := prometheus.NewRegistry()
	c := prometheus.NewCounterVec(prometheus.CounterOpts{Name: "wb_test_total", Help: "h"}, []string{"k"})
	g := prometheus.NewGauge(prometheus.GaugeOpts{Name: "wb_test_gauge", Help: "h"})
	reg.MustRegister(c, g)
	c.WithLabelValues("a").Add(3)
	g.Set(7)
	b := control.Page(promhttp.HandlerFor(reg, promhttp.HandlerOpts{}))
	fams, err := control.DecodeFamilies(b)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]float64{}
	for _, mf := range fams {
		for _, m := range mf.GetMetric() {
			got[mf.GetName()] += m.GetCounter().GetValue() + m.GetGauge().GetValue()
		}
	}
	if len(fams) != 2 || got["wb_test_total"] != 3 || got["wb_test_gauge"] != 7 {
		t.Fatalf("families %v", got)
	}
	again, err := control.EncodeFamilies(fams)
	if err != nil {
		t.Fatal(err)
	}
	back, err := control.DecodeFamilies(again)
	if err != nil || len(back) != 2 {
		t.Fatalf("re-decoded %d, %v", len(back), err)
	}
}
