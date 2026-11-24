package metrics_test

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/metrics"
)

// TestThePoolConnsCarryOnlyTheFixedStates: wb_pg_pool_conns is idle, acquired and constructing; a
// state the store census does not name reads 0 and any other key never becomes a series.
func TestThePoolConnsCarryOnlyTheFixedStates(t *testing.T) {
	defer metrics.SetSources(metrics.Sources{})
	metrics.SetSources(metrics.Sources{Store: func() metrics.StoreCensus {
		return metrics.StoreCensus{Healthy: true, PoolConns: map[string]int{"idle": 2, "total": 9}}
	}})
	rec := httptest.NewRecorder()
	metrics.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	body, _ := io.ReadAll(rec.Result().Body)
	var lines []string
	for _, l := range strings.Split(string(body), "\n") {
		if strings.HasPrefix(l, "wb_pg_pool_conns{") {
			lines = append(lines, l)
		}
	}
	want := []string{
		`wb_pg_pool_conns{state="acquired"} 0`,
		`wb_pg_pool_conns{state="constructing"} 0`,
		`wb_pg_pool_conns{state="idle"} 2`,
	}
	if strings.Join(lines, "\n") != strings.Join(want, "\n") {
		t.Errorf("series:\n%s\nwant:\n%s", strings.Join(lines, "\n"), strings.Join(want, "\n"))
	}
}
