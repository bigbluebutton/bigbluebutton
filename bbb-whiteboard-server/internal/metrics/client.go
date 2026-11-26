package metrics

// MergeClientStats is mergeStats of client-stats.ts for an accepted report of a socket of tier
// (apply and delivery per part, rtt as part "ack", the counters when positive). The report's types
// are those of internal/protocol, passed as plain values so this package imports nothing of the
// server.
func MergeClientStats(tier string, apply, delivery map[string]ClientHistogram, rtt *ClientHistogram, longtasks, reconnects, applied, dropped int64) {
	for part, h := range apply {
		ClientApplySeconds.Merge(h.Counts, h.Sum, part, tier)
	}
	for part, h := range delivery {
		ClientDeliverySeconds.Merge(h.Counts, h.Sum, part, tier)
	}
	// The client measures its RTT like an ack (client-stats.ts).
	if rtt != nil {
		ClientRTTSeconds.Merge(rtt.Counts, rtt.Sum, "ack", tier)
	}
	if longtasks > 0 {
		ClientLongtasks.WithLabelValues(tier).Add(float64(longtasks))
	}
	if reconnects > 0 {
		ClientReconnects.WithLabelValues(tier).Add(float64(reconnects))
	}
	if applied > 0 {
		ClientPreviews.WithLabelValues("applied", tier).Add(float64(applied))
	}
	if dropped > 0 {
		ClientPreviews.WithLabelValues("dropped", tier).Add(float64(dropped))
	}
}
