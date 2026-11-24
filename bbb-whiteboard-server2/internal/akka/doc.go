// Package akka is the bridge to akka-apps over Redis (src/redis/*.ts): one subscriber with a name
// pre-filter, the ordered publisher, the decoding of the 11 events and the coalesced access
// snapshot request.
//
// Goroutines: the Subscriber's Run goroutine reads the channel and calls Snapshotter.Resolve and
// Router.Route on it (both must not block for long). The Publisher's Run goroutine writes to Redis;
// Publish only enqueues. Snapshotter.Request blocks its caller (a meeting load or refresh helper
// goroutine, never an actor).
package akka
