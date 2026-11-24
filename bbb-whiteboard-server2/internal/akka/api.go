package akka

// The B5 surface of the akka bridge. The families wb_akka_events_total, wb_akka_filtered_total,
// wb_akka_snapshot_timeouts_total, wb_akka_snapshot_coalesced_total, wb_redis_publish_total and
// wb_redis_publish_seconds are counted where they happen in this package; wb_akka_snapshot_seconds
// is the caller's (the meeting knows the reason: load, join or resync).

// QueueDepth is how many messages wait to be published (wb_akka_publish_queue_depth).
func (p *RedisPublisher) QueueDepth() int { return len(p.queue) }
