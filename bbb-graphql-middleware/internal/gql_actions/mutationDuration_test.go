package gql_actions

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"bbb-graphql-middleware/internal/common"
	"bbb-graphql-middleware/internal/metricstest"

	"github.com/prometheus/client_golang/prometheus"
	"golang.org/x/time/rate"
)

// A mutation is timed under its capped label, as ok when bbb-graphql-actions accepts it and as
// error when it refuses it.
func TestMutationDurationIsObservedByResult(t *testing.T) {
	c := startClient(t, rate.NewLimiter(rate.Inf, 1))
	observed := func(result string) float64 {
		return metricstest.Value(common.GqlMutationDuration.WithLabelValues("SetMuted", result).(prometheus.Metric))
	}
	ok, failed := observed(common.HookRequestOk), observed(common.HookRequestError)

	if reply := c.mutate(t, "SetMuted"); reply != "next" {
		t.Fatalf("the mutation was answered with %q", reply)
	}
	if got := observed(common.HookRequestOk); got != ok+1 {
		t.Errorf("gql_mutation_duration_seconds{result=ok}: %v -> %v, want +1", ok, got)
	}

	// A new client: the first one still holds the complete of the accepted mutation.
	refused := startClient(t, rate.NewLimiter(rate.Inf, 1))
	refusing := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusBadRequest)
	}))
	defer refusing.Close()
	graphqlActionsUrl = refusing.URL // restored by startClient's cleanup

	if reply := refused.mutate(t, "SetMuted"); reply != "error" {
		t.Fatalf("the refused mutation was answered with %q", reply)
	}
	if got := observed(common.HookRequestError); got != failed+1 {
		t.Errorf("gql_mutation_duration_seconds{result=error}: %v -> %v, want +1", failed, got)
	}
}
