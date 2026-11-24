//go:build integration

// Round trips over the environment's Redis (WB_TEST_REDIS_ADDR) on channels of this test only
// (wbtest-<random>-*); the real akka channels are never touched.
package akka_test

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"testing"
	"time"

	"github.com/redis/go-redis/v9"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
)

func redisClient(t *testing.T) *redis.Client {
	t.Helper()
	addr := os.Getenv("WB_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("WB_TEST_REDIS_ADDR not set")
	}
	rdb := redis.NewClient(&redis.Options{Addr: addr})
	ctx, cancel := context.WithTimeout(context.Background(), waitTimeout)
	defer cancel()
	if err := rdb.Ping(ctx).Err(); err != nil {
		t.Fatalf("redis %s: %v", addr, err)
	}
	t.Cleanup(func() { rdb.Close() })
	return rdb
}

// testChannels gives the subscribe and publish channels of one test.
func testChannels(t *testing.T) (sub, pub string) {
	t.Helper()
	var b [8]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	prefix := "wbtest-" + hex.EncodeToString(b[:])
	return prefix + "-from-akka", prefix + "-to-akka"
}

// listen subscribes to channel as akka-apps would and returns the messages.
func listen(t *testing.T, rdb *redis.Client, channel string) <-chan *redis.Message {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	ps := rdb.Subscribe(ctx, channel)
	if _, err := ps.Receive(ctx); err != nil { // the subscription confirmation
		cancel()
		t.Fatalf("subscribe %s: %v", channel, err)
	}
	t.Cleanup(func() { ps.Close(); cancel() })
	return ps.Channel()
}

func receive(t *testing.T, ch <-chan *redis.Message, what string) []byte {
	t.Helper()
	select {
	case m := <-ch:
		return []byte(m.Payload)
	case <-time.After(waitTimeout):
		t.Fatalf("%s: nothing received", what)
		return nil
	}
}

func publishFunc(rdb *redis.Client) akka.PublishFunc {
	return func(ctx context.Context, channel string, payload []byte) error {
		return rdb.Publish(ctx, channel, payload).Err()
	}
}

// runUntilCleanup runs f until the test ends and waits for it to return.
func runUntilCleanup(t *testing.T, what string, f func(ctx context.Context) error) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- f(ctx) }()
	t.Cleanup(func() {
		cancel()
		select {
		case <-done:
		case <-time.After(waitTimeout):
			t.Errorf("%s did not return after cancel", what)
		}
	})
}

func TestIntegrationPublishRoundTrip(t *testing.T) {
	rdb := redisClient(t)
	_, pubCh := testChannels(t)
	got := listen(t, rdb, pubCh)

	pub := akka.NewPublisher(publishFunc(rdb), pubCh, 1000, clock.Real{}, discardLog())
	runUntilCleanup(t, "publisher", pub.Run)

	const n = 50
	before := time.Now().UnixMilli()
	for seq := int64(1); seq <= n; seq++ {
		pub.Publish(akka.Committed, "m1", akka.CommittedBody{PageID: "p/1", UserID: "u1", Seq: seq,
			Elements: []json.RawMessage{json.RawMessage(fmt.Sprintf(`{"id":"e%d","type":"rectangle"}`, seq))}})
	}
	after := time.Now().UnixMilli() + 1
	for seq := int64(1); seq <= n; seq++ {
		raw := receive(t, got, fmt.Sprintf("commit %d", seq))
		e := decodeEnvelope(t, raw)
		if e.Envelope.Name != akka.Committed || e.Core.Header.Name != akka.Committed ||
			e.Core.Header.MeetingID != "m1" || e.Envelope.Routing.Sender != akka.Sender {
			t.Fatalf("commit %d envelope %+v", seq, e)
		}
		if e.Envelope.Timestamp < before || e.Envelope.Timestamp > after+waitTimeout.Milliseconds() {
			t.Fatalf("commit %d timestamp %d outside [%d, %d]", seq, e.Envelope.Timestamp, before, after)
		}
		var body akka.CommittedBody
		if err := json.Unmarshal(e.Core.Body, &body); err != nil {
			t.Fatalf("commit %d body: %v", seq, err)
		}
		if body.Seq != seq || len(body.Elements) != 1 || string(body.Elements[0]) != fmt.Sprintf(`{"id":"e%d","type":"rectangle"}`, seq) {
			t.Fatalf("commit %d body %+v, want seq %d and its element", seq, body, seq)
		}
		if want := akka.Envelope(akka.Committed, "m1", body, e.Envelope.Timestamp); string(want) != string(raw) {
			t.Fatalf("commit %d on the wire\n got %s\nwant %s", seq, raw, want)
		}
	}
	if !pub.Healthy() || pub.Dropped() != 0 {
		t.Errorf("Healthy %v Dropped %d after %d publishes", pub.Healthy(), pub.Dropped(), n)
	}
}

func TestIntegrationSubscribeRoundTrip(t *testing.T) {
	rdb := redisClient(t)
	subCh, _ := testChannels(t)
	router := &fakeRouter{}
	snaps := akka.NewSnapshotter(&fakePublisher{}, snapshotTimeout, clock.Real{}, func() string { return "unused" })
	sub := akka.NewSubscriber(rdb, subCh, snaps, router, discardLog())
	if sub.Healthy() {
		t.Fatal("Healthy() before Run")
	}
	runUntilCleanup(t, "subscriber", sub.Run)
	waitFor(t, "the subscription", sub.Healthy)

	ctx := context.Background()
	messages := [][]byte{
		akkaRaw("PresenterAssignedEvtMsg", "m1", `{"presenterId":"p1","presenterName":"P","assignedBy":"a"}`),
		akkaRaw("UserJoinedVoiceConfToClientEvtMsg", "m1", `{"intId":"u1"}`), // ignored
		akkaRaw("UserLeftMeetingEvtMsg", "m2", `{"intId":"u2","eject":false}`),
		[]byte(`not json at all`),
		akkaRaw("MeetingDestroyedEvtMsg", "m1", `{}`),
	}
	for _, raw := range messages {
		if err := rdb.Publish(ctx, subCh, raw).Err(); err != nil {
			t.Fatal(err)
		}
	}
	waitFor(t, "three routed messages", func() bool { return len(router.routed()) >= 3 })
	time.Sleep(settleTime)
	got := router.routed()
	want := []string{"PresenterAssignedEvtMsg@m1", "UserLeftMeetingEvtMsg@m2", "MeetingDestroyedEvtMsg@m1"}
	if len(got) != len(want) {
		t.Fatalf("routed %+v, want %v", got, want)
	}
	for i, m := range got {
		if m.Name+"@"+m.MeetingID != want[i] {
			t.Errorf("routed[%d] = %s@%s, want %s", i, m.Name, m.MeetingID, want[i])
		}
	}
	if v, _ := got[0].Body["presenterId"].(string); v != "p1" {
		t.Errorf("routed[0] body %v", got[0].Body)
	}
}

// TestIntegrationSnapshotLoop: the request leaves on the publish channel, the answer comes back on
// the subscribe channel, the Request returns; a response for an unknown id is ignored.
func TestIntegrationSnapshotLoop(t *testing.T) {
	rdb := redisClient(t)
	subCh, pubCh := testChannels(t)
	akkaSide := listen(t, rdb, pubCh)

	pub := akka.NewPublisher(publishFunc(rdb), pubCh, 100, clock.Real{}, discardLog())
	runUntilCleanup(t, "publisher", pub.Run)
	ids := 0
	snaps := akka.NewSnapshotter(pub, snapshotTimeout, clock.Real{}, func() string {
		ids++
		return fmt.Sprintf("it-%d", ids)
	})
	router := &fakeRouter{}
	sub := akka.NewSubscriber(rdb, subCh, snaps, router, discardLog())
	runUntilCleanup(t, "subscriber", sub.Run)
	waitFor(t, "the subscription", sub.Healthy)

	type result struct {
		snap akka.Snapshot
		err  error
	}
	results := make(chan result, 3)
	for i := 0; i < 3; i++ {
		go func() {
			snap, err := snaps.Request(context.Background(), "meeting-x", false)
			results <- result{snap, err}
		}()
	}
	raw := receive(t, akkaSide, "the snapshot request")
	e := decodeEnvelope(t, raw)
	if e.Core.Header.Name != akka.SnapshotReq || e.Core.Header.MeetingID != "meeting-x" {
		t.Fatalf("request envelope %+v", e)
	}
	var body akka.SnapshotReqBody
	if err := json.Unmarshal(e.Core.Body, &body); err != nil || body.RequestID == "" {
		t.Fatalf("request body %s: %v", e.Core.Body, err)
	}
	select {
	case m := <-akkaSide:
		t.Fatalf("a second request for the same meeting: %s", m.Payload)
	case <-time.After(settleTime):
	}

	ctx := context.Background()
	stale := akkaRaw(akka.SnapshotResp, "meeting-x", `{"requestId":"not-ours","whiteboardEngine":"tldraw","users":[]}`)
	if err := rdb.Publish(ctx, subCh, stale).Err(); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-results:
		t.Fatalf("a foreign response answered: %+v", r)
	case <-time.After(settleTime):
	}
	answer, _ := json.Marshal(map[string]any{
		"requestId":                  body.RequestID,
		"whiteboardEngine":           "excalidraw",
		"users":                      []map[string]any{{"userId": "u1", "role": "VIEWER", "presenter": false, "whiteboardWriteAccess": true, "locked": false}},
		"hideViewersAnnotation":      false,
		"multiUserWhiteboardEnabled": true,
	})
	if err := rdb.Publish(ctx, subCh, akkaRaw(akka.SnapshotResp, "meeting-x", string(answer))).Err(); err != nil {
		t.Fatal(err)
	}
	for i := 0; i < 3; i++ {
		select {
		case r := <-results:
			if r.err != nil {
				t.Fatalf("Request %d: %v", i, r.err)
			}
			if r.snap.RequestID != body.RequestID || r.snap.WhiteboardEngine != "excalidraw" || len(r.snap.Users) != 1 ||
				r.snap.Users[0] != (akka.SnapshotUser{UserID: "u1", Role: "VIEWER", WhiteboardWriteAccess: true}) || !r.snap.MultiUserWhiteboardEnabled {
				t.Fatalf("Request %d snapshot %+v", i, r.snap)
			}
		case <-time.After(waitTimeout):
			t.Fatalf("Request %d did not return", i)
		}
	}
	if got := router.routed(); len(got) != 0 {
		t.Errorf("snapshot responses were routed: %+v", got)
	}
}
