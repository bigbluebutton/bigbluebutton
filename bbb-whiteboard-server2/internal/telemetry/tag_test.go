package telemetry_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/telemetry"
)

// A child of a cluster tags its summary line with its worker (B6-SPEC section 3).
func TestSummaryLineTag(t *testing.T) {
	var out syncBuffer
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SummaryInterval: 20 * time.Millisecond, SlowStage: time.Second}, nil, &out)
	tl.SetTag("p0/telemetry")
	tl.MessageIn("commit", 10)
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	_ = tl.Run(ctx, nil)
	if !strings.Contains(out.String(), " INFO [p0/telemetry] summary {") {
		t.Fatalf("no tagged summary line in %q", out.String())
	}
}
