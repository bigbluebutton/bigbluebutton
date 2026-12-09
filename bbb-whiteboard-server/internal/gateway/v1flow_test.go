package gateway_test

import (
	"errors"
	"fmt"
	"strings"
	"testing"
	"time"

	"bbb-whiteboard-server/internal/akka"
	"bbb-whiteboard-server/internal/gateway"
	"bbb-whiteboard-server/internal/meeting"
	"bbb-whiteboard-server/internal/meeting/meetingtest"
	"bbb-whiteboard-server/internal/model"
)

const helloFirst = `{"t":"error","code":"protocol","message":"hello first"}`

// TestWelcomeV1: a hello, with or without features, gets the V0 welcome (nothing offered).
func TestWelcomeV1(t *testing.T) {
	e := newEnv(t, nil, nil)
	for _, hello := range []string{
		`{"t":"hello","protocol":1,"clientId":"c1"}`,
		`{"t":"hello","protocol":1,"clientId":"c2","features":["batch","hb","telemetry"]}`,
		`{"t":"hello","protocol":1.0,"clientId":"c3","features":[]}`,
	} {
		c := e.dial("writer", "")
		c.send(hello)
		c.expect(string(meeting.EncodeWelcome("writer", 0, model.Permissions{CanWrite: true})))
	}
	v := e.dial("viewer", "")
	v.send(`{"t":"hello","protocol":1,"clientId":"v"}`)
	v.expect(string(meeting.EncodeWelcome("viewer", 0, model.Permissions{})))
}

// TestBeforeHello: invalid JSON and binary frames are answered as such; anything else before a
// valid hello, malformed included, is "hello first".
func TestBeforeHello(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.send(`{`)
	c.expect(`{"t":"error","code":"protocol","message":"invalid JSON"}`)
	c.sendBinary([]byte{0, '{', '}'})
	c.expect(`{"t":"error","code":"protocol","message":"binary frames are not supported"}`)
	for _, msg := range []string{
		fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1),
		`{"t":"commit"}`,
		`{"t":"hb"}`,
		`{"t":"preview","pageId":"x"}`,
		`[]`,
		`5`,
		`{}`,
	} {
		c.send(msg)
		c.expect(helloFirst)
	}
	// Without a valid clientId: an error only, the socket stays open.
	c.send(`{"t":"hello","protocol":1}`)
	c.expect(`{"t":"error","code":"protocol","message":"clientId required"}`)
	c.send(`{"t":"hello","protocol":1,"clientId":""}`)
	c.expect(`{"t":"error","code":"protocol","message":"clientId required"}`)
	c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
	c.expect(helloFirst)
	c.hello()
	c.subscribe(page1)
}

// TestInvalidJSONBeforeLoad: invalid JSON is answered even while the meeting loads; the rest waits
// for the load.
func TestInvalidJSONBeforeLoad(t *testing.T) {
	e := newEnv(t, nil, nil)
	release := e.snaps.Gate()
	c := e.dial("writer", "")
	c.send(`not json`)
	c.expect(`{"t":"error","code":"protocol","message":"invalid JSON"}`)
	c.send(`{"t":"hello","protocol":1,"clientId":"c"}`)
	if m, ok := c.tryNext(meetingtest.Quiet); ok {
		t.Fatalf("answered before the load: %s", m)
	}
	release()
	if f := c.next(); f["t"] != "welcome" {
		t.Fatalf("after the load: %v", f)
	}
}

// TestWrongProtocol: hello with another protocol: error, then close 4005 "protocol".
func TestWrongProtocol(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.send(`{"t":"hello","protocol":2,"clientId":"c"}`)
	c.expect(`{"t":"error","code":"protocol","message":"protocol 1 required"}`)
	c.expectClose(4005, "protocol")
}

// TestUnknownMessages: after the hello, the capability messages are unknown to a client without
// them, malformed or not, and so is any other type.
func TestUnknownMessages(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.hello()
	cases := []struct{ msg, t string }{
		{`{"t":"hb"}`, "hb"},
		{`{"t":"ping","id":"1","ts":5}`, "ping"},
		{`{"t":"ping"}`, "ping"},
		{`{"t":"stats"}`, "stats"},
		{`{"t":"view","pageId":"slide-1/1","visible":true}`, "view"},
		{`{"t":"unsubscribe","pageId":"slide-1/1"}`, "unsubscribe"},
		{`{"t":"previewResync","pageId":"slide-1/1","s":1}`, "previewResync"},
		{`{"t":"bogus"}`, "bogus"},
		{`{"t":5}`, "5"},
		{`{"t":null}`, "null"},
		{`{}`, "undefined"},
		{`[]`, "undefined"},
	}
	for _, tc := range cases {
		c.send(tc.msg)
		c.expect(fmt.Sprintf(`{"t":"error","code":"unknown-message","message":"unknown message type %s"}`, tc.t))
	}
}

// TestDecodeErrors: the decoder's answers for subscribe, commit and clearPage; a malformed preview
// is dropped silently.
func TestDecodeErrors(t *testing.T) {
	e := newEnv(t, nil, nil)
	c := e.dial("writer", "")
	c.hello()
	cases := []struct{ msg, want string }{
		{`{"t":"subscribe","pageId":"no slash"}`, `{"t":"error","code":"invalid-page","message":"invalid pageId"}`},
		{`{"t":"subscribe"}`, `{"t":"error","code":"invalid-page","message":"invalid pageId"}`},
		{`{"t":"commit","pageId":"slide-1/1","changes":[{}]}`, `{"t":"error","code":"protocol","message":"txId required"}`},
		{`{"t":"commit","txId":"t","pageId":"bad/page","changes":[{}]}`, `{"t":"error","code":"invalid-page","message":"invalid pageId"}`},
		{`{"t":"commit","txId":"t","pageId":"slide-1/1","changes":[]}`, `{"t":"error","code":"protocol","message":"changes required"}`},
		{`{"t":"clearPage","pageId":"slide-1/1"}`, `{"t":"error","code":"protocol","message":"txId required"}`},
		{`{"t":"clearPage","txId":"t","pageId":"x/"}`, `{"t":"error","code":"invalid-page","message":"invalid pageId"}`},
	}
	for _, tc := range cases {
		c.send(tc.msg)
		c.expect(tc.want)
	}
	c.send(`{"t":"preview","pageId":"slide-1/1","element":"x"}`)
	c.send(`{"t":"preview"}`)
	c.quiet("malformed previews")
	if n := len(e.st.Writes()); n != 0 {
		t.Fatalf("decode errors wrote %d", n)
	}
}

// TestCommitFlow: the commit reaches the meeting; the ack and the elements to the other subscriber
// come after the COMMIT, in that order per socket.
func TestCommitFlow(t *testing.T) {
	e := newEnv(t, nil, nil)
	w := e.dial("writer", "")
	r := e.dial("viewer", "")
	w.hello()
	r.hello()
	w.subscribe(page1)
	r.subscribe(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	e.st.WaitWrites(t, 1)
	w.quiet("no ack before the COMMIT")
	r.quiet("no elements before the COMMIT")
	e.st.PersistAll()
	ack := w.next()
	if ack["t"] != "ack" || ack["txId"] != "tx-1" || fmt.Sprint(ack["seq"]) != "1" {
		t.Fatalf("ack %v", ack)
	}
	res := ack["results"].([]any)[0].(map[string]any)
	if res["id"] != "e1" || res["status"] != "accepted" {
		t.Fatalf("result %v", res)
	}
	el := r.next()
	if el["t"] != "elements" || el["pageId"] != page1 || fmt.Sprint(el["seq"]) != "1" || el["by"] != "writer" {
		t.Fatalf("elements %v", el)
	}
	if got := e.pub.WaitNamed(t, akka.Committed, 1); got[0].MeetingID != mID {
		t.Fatalf("published %+v", got)
	}
	// Ack and elements frames have the same element text.
	if a, b := fmt.Sprint(res["element"]), fmt.Sprint(el["elements"].([]any)[0]); a != b {
		t.Fatalf("ack element %s, broadcast %s", a, b)
	}
}

// TestRateLimit: maxCommitsPerSecond per socket; a commit without a token is refused at once at
// sentSeq; a clearPage without one gets an empty ack; tokens come back with time.
func TestRateLimit(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) { o.MaxCommitsPerSecond = 2 }, nil)
	w := e.dial("writer", "")
	w.hello()
	w.subscribe(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1")))
	w.send(commitText("tx-2", page1, createChange("e2", "a2")))
	w.send(commitText("tx-3", page1, createChange("e3", "a3")))
	w.expect(`{"t":"ack","txId":"tx-3","seq":0,"results":[{"id":"e3","status":"rejected","reason":"rate-limited"}]}`)
	w.send(fmt.Sprintf(`{"t":"clearPage","txId":"tx-4","pageId":%q}`, page1))
	w.expect(`{"t":"ack","txId":"tx-4","seq":0,"results":[]}`)
	if n := len(e.st.WaitWrites(t, 2)); n != 2 {
		t.Fatalf("writes %d", n)
	}
	e.gclk.Advance(500 * time.Millisecond)
	w.send(commitText("tx-5", page1, createChange("e5", "a5")))
	e.st.WaitWrites(t, 3)
	w.quiet("the refilled token was taken")
}

// TestTooManyChangesNoToken: too many changes is refused before the token is taken.
func TestTooManyChangesNoToken(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) {
		o.MaxCommitsPerSecond = 1
		o.MaxChangesPerCommit = 2
	}, nil)
	w := e.dial("writer", "")
	w.hello()
	w.subscribe(page1)
	w.send(commitText("tx-1", page1, createChange("e1", "a1"), createChange("e2", "a2"), `{"x":1}`))
	w.expect(`{"t":"ack","txId":"tx-1","seq":0,"results":[` +
		`{"id":"e1","status":"rejected","reason":"too-many-changes"},` +
		`{"id":"e2","status":"rejected","reason":"too-many-changes"},` +
		`{"id":"undefined","status":"rejected","reason":"too-many-changes"}]}`)
	w.send(commitText("tx-2", page1, createChange("e1", "a1")))
	e.st.WaitWrites(t, 1)
	w.quiet("the commit took the only token")
}

// TestMessageTooLarge: a message over maxMessageBytes closes with 1009 (ws maxPayload).
func TestMessageTooLarge(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) { o.MaxMessageBytes = 1024 }, nil)
	c := e.dial("writer", "")
	c.hello()
	c.send(`{"t":"hb","pad":"` + strings.Repeat("x", 1024) + `"}`)
	c.expectClose(1009, "")
}

// TestLoadFailure: a meeting that cannot be opened answers {t:"error",code,message} and closes
// with the code of CLOSE[code] and the code as reason (connection.ts attach).
func TestLoadFailure(t *testing.T) {
	t.Run("wrong engine", func(t *testing.T) {
		e := newEnv(t, nil, nil)
		s := baseSnapshot()
		s.WhiteboardEngine = "tldraw"
		e.snaps.Set(mID, s)
		c := e.dial("writer", "")
		c.expect(`{"t":"error","code":"wrongEngine","message":"meeting runs the tldraw whiteboard"}`)
		c.expectClose(4004, "wrongEngine")
	})
	t.Run("unavailable", func(t *testing.T) {
		e := newEnv(t, nil, nil)
		e.snaps.Fail(akka.ErrSnapshotTimeout)
		c := e.dial("writer", "")
		f := c.next()
		if f["t"] != "error" || f["code"] != "unavailable" {
			t.Fatalf("error %v", f)
		}
		c.expectClose(4006, "unavailable")
	})
	t.Run("ended", func(t *testing.T) {
		e := newEnv(t, nil, nil)
		e.dial("mod", "").hello()
		e.reg.Route(akka.Message{Name: akka.MeetingEnding, MeetingID: mID, Body: map[string]any{}})
		meetingtest.Eventually(t, "the end", func() bool { return e.reg.Meetings() == 0 })
		c := e.dial("writer", "")
		c.expect(`{"t":"error","code":"meetingEnded","message":"meeting ended"}`)
		c.expectClose(4003, "meetingEnded")
	})
}

// TestServerCloses: the close codes the meeting decides reach the socket.
func TestServerCloses(t *testing.T) {
	e := newEnv(t, nil, nil)
	w := e.dial("writer", "")
	v := e.dial("viewer", "")
	m := e.dial("mod", "")
	for _, c := range []*wsClient{w, v, m} {
		c.hello()
	}
	meetingtest.Eventually(t, "three connections", func() bool { return e.srv.Connections() == 3 && e.reg.Peers() == 3 })
	e.reg.Route(akka.Message{Name: akka.UserLeft, MeetingID: mID, Body: map[string]any{"intId": "writer"}})
	w.expectClose(4002, "user left")
	meetingtest.Eventually(t, "the left socket detached", func() bool { return e.reg.Peers() == 2 && e.srv.Connections() == 2 })

	e.reg.StorageFailed([]string{mID})
	v.expect(`{"t":"error","code":"storage-unavailable","message":"changes are kept and retried"}`)

	e.reg.Route(akka.Message{Name: akka.MeetingDestroyed, MeetingID: mID, Body: map[string]any{}})
	v.expectClose(4003, "meeting ended")
	m.expectClose(4003, "meeting ended")
}

// TestShutdown: every socket gets the close code and reason given.
func TestShutdown(t *testing.T) {
	e := newEnv(t, nil, nil)
	a := e.dial("writer", "")
	b := e.dial("viewer", "")
	a.hello()
	b.hello()
	ctx := e.ctx
	if err := e.srv.Shutdown(ctx, meeting.CloseRestart, "restart"); err != nil && !errors.Is(err, ctx.Err()) {
		t.Fatalf("Shutdown: %v", err)
	}
	a.expectClose(1012, "restart")
	b.expectClose(1012, "restart")
	if n := e.srv.Connections(); n != 0 {
		t.Fatalf("Connections %d after Shutdown", n)
	}
}

// TestPreviewRules: a preview is relayed only for a subscribed page, by a user who may write,
// within the preview rate and maxElementBytes; the others are dropped silently.
func TestPreviewRules(t *testing.T) {
	e := newEnv(t, func(o *gateway.Options) {
		o.MaxPreviewsPerSecond = 3
		o.MaxElementBytes = 64
	}, nil)
	w := e.dial("writer", "")
	r := e.dial("mod", "")
	v := e.dial("viewer", "")
	for _, c := range []*wsClient{w, r, v} {
		c.hello()
	}
	// Not subscribed yet: dropped.
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"early"}}`, page1))
	for _, c := range []*wsClient{w, r, v} {
		c.subscribe(page1)
	}
	w.sync()
	// A viewer may not write: dropped.
	v.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"by-viewer"}}`, page1))
	// Too large: dropped (the element JSON over maxElementBytes), after it took a token (onPreview order).
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"big","pad":%q}}`, page1, strings.Repeat("x", 64)))
	// Three tokens: big, p1 and p2 take them (the early one took none), p3 is over the rate.
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"p1"}}`, page1))
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"p2"}}`, page1))
	w.send(fmt.Sprintf(`{"t":"preview","pageId":%q,"element":{"id":"p3"}}`, page1))
	w.sync()
	v.sync()
	time.Sleep(meetingtest.Quiet)
	var got []byte
	deadline := time.Now().Add(meetingtest.Wait)
	for got == nil && time.Now().Before(deadline) {
		e.mclk.Advance(e.mopts.PreviewBatch)
		if m, ok := r.tryNext(5 * time.Millisecond); ok {
			got = m
		}
	}
	want := fmt.Sprintf(`{"t":"previews","pageId":%q,"previews":[{"by":"writer","element":{"id":"p1"}},{"by":"writer","element":{"id":"p2"}}]}`, page1)
	if string(got) != want {
		t.Fatalf("relayed %s\nwant %s", got, want)
	}
	if m, ok := w.tryNext(meetingtest.Quiet); ok {
		t.Fatalf("the author got %s", m)
	}
}
