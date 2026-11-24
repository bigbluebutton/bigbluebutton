package gateway_test

import (
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
)

// TestPreviewAfterSubscribe: a preview sent right after a subscribe is handled after it, as
// connection.ts handles every message of a socket in order (a preview waits behind a page load in
// its input queue): it is relayed, not dropped because the subscription is not visible yet.
func TestPreviewAfterSubscribe(t *testing.T) {
	e := newEnv(t, nil, nil)
	e.st.Seed(mID, 1, model.Stored{Element: model.Element{
		"id": "e1", "type": "rectangle", "x": json.Number("0"), "y": json.Number("0"), "version": json.Number("1"),
		"versionNonce": json.Number("7"), "isDeleted": false, "index": "a0",
		"customData": map[string]any{"bbb": map[string]any{"createdBy": "writer", "pageId": page1}},
	}, PageID: page1, Seq: 1, CreatedBy: "writer", UpdatedBy: "writer"})
	w := e.dial("writer", "")
	r := e.dial("mod", "")
	w.hello()
	r.hello()
	release := e.st.GatePages()
	w.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"p1"}}`, page1))
	r.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	time.Sleep(meetingtest.Quiet)
	release()
	for _, c := range []*wsClient{w, r} {
		if f := c.next(); f["t"] != "page" {
			t.Fatalf("%s: expected the page answer, got %v", c.user, f)
		}
	}
	var got []byte
	deadline := time.Now().Add(meetingtest.Wait)
	for got == nil && time.Now().Before(deadline) {
		e.mclk.Advance(e.mopts.PreviewBatch)
		if m, ok := r.tryNext(5 * time.Millisecond); ok {
			got = m
		}
	}
	want := fmt.Sprintf(`{"t":"previews","pageId":%q,"previews":[{"by":"writer","element":{"id":"p1"}}]}`, page1)
	if string(got) != want {
		t.Fatalf("relayed %s\nwant %s", got, want)
	}
}
