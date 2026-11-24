// Routing by meeting id (Subscriber.Handle): every parsed message but the snapshot response goes to
// the Router with its meeting id; a snapshot response goes to the Snapshotter.
package akka_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
)

func newTestSubscriber(t *testing.T) (*akka.Subscriber, *fakeRouter, *akka.Snapshotter, *fakePublisher) {
	t.Helper()
	router := &fakeRouter{}
	pub := &fakePublisher{}
	ids := 0
	snaps := akka.NewSnapshotter(pub, 5*time.Second, clock.NewFake(time.Unix(1700000000, 0)), func() string {
		ids++
		return "req-" + string(rune('0'+ids))
	})
	// No Redis client: Handle is driven directly.
	sub := akka.NewSubscriber(nil, "wbtest-unit", snaps, router, discardLog())
	return sub, router, snaps, pub
}

func TestHandleRoutesByMeetingID(t *testing.T) {
	sub, router, _, _ := newTestSubscriber(t)
	sub.Handle(akkaRaw("PresenterAssignedEvtMsg", "m1", `{"presenterId":"p1","presenterName":"P","assignedBy":"a"}`))
	sub.Handle(akkaRaw("SetUserWhiteboardWriteAccessEvtMsg", "m2", `{"userId":"u2","whiteboardWriteAccess":true,"changedBy":"a"}`))
	sub.Handle(akkaRaw("UserLeftMeetingEvtMsg", "m1", `{"intId":"u1","eject":false}`))
	// Name in the envelope only, meeting id in the body.
	sub.Handle([]byte(`{"envelope":{"name":"MeetingEndingEvtMsg"},"core":{"body":{"meetingId":"m3"}}}`))

	got := router.routed()
	want := []struct{ name, meeting string }{
		{"PresenterAssignedEvtMsg", "m1"},
		{"SetUserWhiteboardWriteAccessEvtMsg", "m2"},
		{"UserLeftMeetingEvtMsg", "m1"},
		{"MeetingEndingEvtMsg", "m3"},
	}
	if len(got) != len(want) {
		t.Fatalf("%d messages routed, want %d: %+v", len(got), len(want), got)
	}
	for i, w := range want {
		if got[i].Name != w.name || got[i].MeetingID != w.meeting {
			t.Errorf("routed[%d] = {%q %q}, want {%q %q}", i, got[i].Name, got[i].MeetingID, w.name, w.meeting)
		}
	}
	if v, _ := got[0].Body["presenterId"].(string); v != "p1" {
		t.Errorf("routed[0].Body.presenterId = %#v, want p1", got[0].Body["presenterId"])
	}
	if v, _ := got[1].Body["whiteboardWriteAccess"].(bool); !v {
		t.Errorf("routed[1].Body.whiteboardWriteAccess = %#v, want true", got[1].Body["whiteboardWriteAccess"])
	}
	if v, _ := got[3].Body["meetingId"].(string); v != "m3" {
		t.Errorf("routed[3].Body keeps the body as parsed: %#v", got[3].Body)
	}
}

func TestHandleDropsWhatParseDrops(t *testing.T) {
	sub, router, _, _ := newTestSubscriber(t)
	dropped := [][]byte{
		akkaRaw("UserJoinedVoiceConfToClientEvtMsg", "m1", `{"intId":"u1"}`),
		akkaRaw("GetUsersMeetingRespMsg", "m1", `{"users":[]}`),
		[]byte(`{"core":{"header":{"name":"MeetingEndingEvtMsg"},"body":{}}}`), // no meeting id
		[]byte(`{"core":{"header":{"name":"MeetingEndingEvtMsg","meetingId":"m1"},"body":`),
		[]byte(``),
		[]byte(`null`),
		[]byte(`"MeetingEndingEvtMsg"`),
	}
	for _, raw := range dropped {
		sub.Handle(raw)
	}
	time.Sleep(settleTime)
	if got := router.routed(); len(got) != 0 {
		t.Fatalf("dropped messages were routed: %+v", got)
	}
}

func TestHandleSnapshotResponseGoesToTheSnapshotter(t *testing.T) {
	sub, router, snaps, pub := newTestSubscriber(t)

	type result struct {
		snap akka.Snapshot
		err  error
	}
	done := make(chan result, 1)
	go func() {
		snap, err := snaps.Request(context.Background(), "m1", false)
		done <- result{snap, err}
	}()
	reqs := pub.waitCount(t, 1)
	id := reqs[0].bodyField(t, "requestId")

	// A response to a request nobody made is not an error and is not routed.
	sub.Handle(akkaRaw("WhiteboardAccessSnapshotRespMsg", "m1", `{"requestId":"someone-elses","whiteboardEngine":"tldraw","users":[]}`))
	select {
	case r := <-done:
		t.Fatalf("a foreign response answered the request: %+v", r)
	case <-time.After(settleTime):
	}

	body, _ := json.Marshal(map[string]any{
		"requestId":                  id,
		"whiteboardEngine":           "excalidraw",
		"users":                      []map[string]any{{"userId": "u1", "role": "MODERATOR", "presenter": true, "whiteboardWriteAccess": false, "locked": false}},
		"hideViewersAnnotation":      true,
		"multiUserWhiteboardEnabled": true,
	})
	sub.Handle(akkaRaw("WhiteboardAccessSnapshotRespMsg", "m1", string(body)))
	select {
	case r := <-done:
		if r.err != nil {
			t.Fatalf("Request: %v", r.err)
		}
		want := akka.Snapshot{
			RequestID:                  id,
			WhiteboardEngine:           "excalidraw",
			Users:                      []akka.SnapshotUser{{UserID: "u1", Role: "MODERATOR", Presenter: true}},
			HideViewersAnnotation:      true,
			MultiUserWhiteboardEnabled: true,
		}
		if len(r.snap.Users) != 1 || r.snap.Users[0] != want.Users[0] || r.snap.RequestID != want.RequestID ||
			r.snap.WhiteboardEngine != want.WhiteboardEngine || r.snap.HideViewersAnnotation != want.HideViewersAnnotation ||
			r.snap.MultiUserWhiteboardEnabled != want.MultiUserWhiteboardEnabled {
			t.Fatalf("snapshot %+v, want %+v", r.snap, want)
		}
	case <-time.After(waitTimeout):
		t.Fatal("the snapshot response did not resolve the request")
	}
	if got := router.routed(); len(got) != 0 {
		t.Fatalf("snapshot responses were routed to the registry: %+v", got)
	}
}

// TestHandleRoutesEveryHandledEventButTheSnapshot: the ten events reach the router, each with its
// meeting id; the snapshot response never does.
func TestHandleRoutesEveryHandledEventButTheSnapshot(t *testing.T) {
	sub, router, _, _ := newTestSubscriber(t)
	for i, name := range handledNames {
		sub.Handle(akkaRaw(name, "meeting-"+string(rune('a'+i)), `{"requestId":"none"}`))
	}
	got := router.routed()
	var want []string
	for i, name := range handledNames {
		if name == akka.SnapshotResp {
			continue
		}
		want = append(want, name+"@meeting-"+string(rune('a'+i)))
	}
	var have []string
	for _, m := range got {
		have = append(have, m.Name+"@"+m.MeetingID)
	}
	if len(have) != len(want) {
		t.Fatalf("routed %v, want %v", have, want)
	}
	for i := range want {
		if have[i] != want[i] {
			t.Errorf("routed[%d] = %s, want %s", i, have[i], want[i])
		}
	}
}
