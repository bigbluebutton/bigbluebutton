package lifecycle_test

import (
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/lifecycle"
)

// The capability negotiation (M0M1-SPEC section 2), ported from test/features.test.ts
// (grantFeatures), plus Offer (the filter of onHello in connection.ts) and the StatsGate of
// client-stats.ts. The protocol decoder already keeps only the string entries of hello.features and
// says whether the array was there (HasFeatures), so GrantFeatures takes a []string and a bool
// where Node takes unknown.

var offered = []string{"telemetry", "hb"}

func wantList(t *testing.T, what string, got, want []string) {
	t.Helper()
	if (got == nil) != (want == nil) || strings.Join(got, ",") != strings.Join(want, ",") || len(got) != len(want) {
		t.Fatalf("%s: %#v, want %#v", what, got, want)
	}
}

func TestGrantFeaturesOrderOfOffered(t *testing.T) {
	wantList(t, "hb, telemetry", lifecycle.GrantFeatures([]string{"hb", "telemetry"}, true, offered), []string{"telemetry", "hb"})
	wantList(t, "telemetry, hb", lifecycle.GrantFeatures([]string{"telemetry", "hb"}, true, offered), []string{"telemetry", "hb"})
}

func TestGrantFeaturesExactlyWhatWasAsked(t *testing.T) {
	wantList(t, "hb", lifecycle.GrantFeatures([]string{"hb"}, true, offered), []string{"hb"})
	wantList(t, "telemetry", lifecycle.GrantFeatures([]string{"telemetry"}, true, offered), []string{"telemetry"})
}

func TestGrantFeaturesUnknownIgnored(t *testing.T) {
	wantList(t, "foo, hb, bar", lifecycle.GrantFeatures([]string{"foo", "hb", "bar"}, true, offered), []string{"hb"})
	wantList(t, "foo", lifecycle.GrantFeatures([]string{"foo"}, true, offered), []string{})
}

func TestGrantFeaturesExactMatch(t *testing.T) {
	wantList(t, "case and whitespace", lifecycle.GrantFeatures([]string{"HB", " hb", "hb "}, true, offered), []string{})
}

func TestGrantFeaturesLongerList(t *testing.T) {
	long := []string{"a", "b", "c", "d", "e"}
	wantList(t, "e, c, a, z", lifecycle.GrantFeatures([]string{"e", "c", "a", "z"}, true, long), []string{"a", "c", "e"})
}

func TestGrantFeaturesDedup(t *testing.T) {
	wantList(t, "hb x3", lifecycle.GrantFeatures([]string{"hb", "hb", "hb"}, true, offered), []string{"hb"})
	wantList(t, "repeated pair", lifecycle.GrantFeatures([]string{"hb", "telemetry", "hb", "telemetry"}, true, offered), []string{"telemetry", "hb"})
	// Duplicates in offered are granted once too (new Set(offered) in features.ts).
	wantList(t, "offered twice", lifecycle.GrantFeatures([]string{"hb"}, true, []string{"hb", "telemetry", "hb"}), []string{"hb"})
}

func TestGrantFeaturesLegacyIsNil(t *testing.T) {
	if got := lifecycle.GrantFeatures(nil, false, offered); got != nil {
		t.Fatalf("a hello without features grants %#v, want nil (no features in the welcome)", got)
	}
	if got := lifecycle.GrantFeatures([]string{"hb"}, false, offered); got != nil {
		t.Fatalf("hasFeatures false wins over the list: %#v", got)
	}
	if got := lifecycle.GrantFeatures(nil, false, []string{}); got != nil {
		t.Fatalf("nothing offered, nothing asked: %#v, want nil", got)
	}
}

func TestGrantFeaturesEmptyLists(t *testing.T) {
	wantList(t, "nothing offered", lifecycle.GrantFeatures([]string{"hb", "telemetry"}, true, []string{}), []string{})
	wantList(t, "nothing offered, nil", lifecycle.GrantFeatures([]string{"hb"}, true, nil), []string{})
	wantList(t, "empty asked", lifecycle.GrantFeatures([]string{}, true, offered), []string{})
	wantList(t, "empty both", lifecycle.GrantFeatures([]string{}, true, []string{}), []string{})
	if got := lifecycle.GrantFeatures([]string{}, true, offered); got == nil {
		t.Fatalf("features: [] grants a non-nil empty list, not nil")
	}
}

func TestGrantFeaturesPure(t *testing.T) {
	asked := []string{"hb", "hb", "x", "telemetry"}
	off := []string{"telemetry", "hb"}
	granted := lifecycle.GrantFeatures(asked, true, off)
	wantList(t, "asked untouched", asked, []string{"hb", "hb", "x", "telemetry"})
	wantList(t, "offered untouched", off, []string{"telemetry", "hb"})
	wantList(t, "granted", granted, []string{"telemetry", "hb"})
	// A fresh slice: writing to it leaves offered as it was.
	granted[0] = "changed"
	if off[0] != "telemetry" {
		t.Fatalf("GrantFeatures returned offered itself")
	}
}

// --- Offer: what the server can grant now (the filter of onHello) ---

func TestOffer(t *testing.T) {
	all := []string{"telemetry", "hb", "batch", "preview-delta", "view", "deflate"}
	cases := []struct {
		name                string
		offered             []string
		tick, tiers, shared bool
		want                []string
	}{
		{"tick off keeps only the M0 capabilities", all, false, false, false, []string{"telemetry", "hb"}},
		{"tick off, tiers and shared on, still nothing of M2 to M5", all, false, true, true, []string{"telemetry", "hb"}},
		{"tick on: batch and preview-delta", all, true, false, false, []string{"telemetry", "hb", "batch", "preview-delta"}},
		{"tick and tiers: view", all, true, true, false, []string{"telemetry", "hb", "batch", "preview-delta", "view"}},
		{"tick and shared compression: deflate", all, true, false, true, []string{"telemetry", "hb", "batch", "preview-delta", "deflate"}},
		{"everything", all, true, true, true, all},
		{"order and duplicates of offered are kept", []string{"hb", "batch", "hb", "telemetry"}, true, false, false, []string{"hb", "batch", "hb", "telemetry"}},
		{"unknown names pass through (grantFeatures matches them only when asked)", []string{"foo", "view"}, false, false, false, []string{"foo"}},
		{"nothing offered", []string{}, true, true, true, []string{}},
		{"nil offered", nil, true, true, true, []string{}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := lifecycle.Offer(c.offered, c.tick, c.tiers, c.shared)
			if strings.Join(got, ",") != strings.Join(c.want, ",") || len(got) != len(c.want) {
				t.Fatalf("Offer(%v, tick %v, tiers %v, shared %v) = %v, want %v", c.offered, c.tick, c.tiers, c.shared, got, c.want)
			}
		})
	}
}

// --- StatsGate (client-stats.ts): at most one report per intervalS / 2 ---

func TestStatsGate(t *testing.T) {
	g := lifecycle.NewStatsGate(30)
	if !g.Allow(t0) {
		t.Fatalf("the first report is allowed at any time")
	}
	if g.Allow(at(14999)) {
		t.Fatalf("a report 14.999 s after the last accepted one")
	}
	if !g.Allow(at(15000)) {
		t.Fatalf("a report intervalS / 2 after the last accepted one")
	}
	// Counted from the last accepted report, not from a refused one.
	if g.Allow(at(29999)) {
		t.Fatalf("14.999 s after the second accepted report")
	}
	if !g.Allow(at(30000)) {
		t.Fatalf("15 s after the second accepted report")
	}
	early := lifecycle.NewStatsGate(30)
	if !early.Allow(time.UnixMilli(1)) {
		t.Fatalf("the first report of a new gate at any time")
	}
	one := lifecycle.NewStatsGate(1)
	if !one.Allow(t0) || one.Allow(at(499)) || !one.Allow(at(500)) {
		t.Fatalf("intervalS 1: one report per 500 ms")
	}
}

func TestClientPingInterval(t *testing.T) {
	if lifecycle.ClientPingInterval != time.Second {
		t.Fatalf("ClientPingInterval %v, want 1 s (CLIENT_PING_INTERVAL_MS)", lifecycle.ClientPingInterval)
	}
}
