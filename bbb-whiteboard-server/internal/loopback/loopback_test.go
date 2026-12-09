package loopback_test

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server/internal/loopback"
	"bbb-whiteboard-server/internal/store"
)

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

type fakeReader struct {
	mu       sync.Mutex
	pages    map[string][]json.RawMessage // "meeting\x00page"
	meetings map[string][]store.PageElements
	err      error
	calls    []string
	after    func() // called at each read (to check the wait came first)
}

func (f *fakeReader) PageElements(ctx context.Context, meetingID, pageID string) ([]json.RawMessage, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "page "+meetingID+" "+pageID)
	if f.after != nil {
		f.after()
	}
	if f.err != nil {
		return nil, f.err
	}
	return f.pages[meetingID+"\x00"+pageID], nil
}

func (f *fakeReader) MeetingElements(ctx context.Context, meetingID string) ([]store.PageElements, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.calls = append(f.calls, "meeting "+meetingID)
	if f.after != nil {
		f.after()
	}
	if f.err != nil {
		return nil, f.err
	}
	return f.meetings[meetingID], nil
}

func (f *fakeReader) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

type fakeWaiter struct {
	mu     sync.Mutex
	waited []string
	block  bool
	err    error
}

func (w *fakeWaiter) WhenPersisted(ctx context.Context, meetingID string) error {
	w.mu.Lock()
	w.waited = append(w.waited, meetingID)
	block, err := w.block, w.err
	w.mu.Unlock()
	if block {
		<-ctx.Done()
		return ctx.Err()
	}
	return err
}

func (w *fakeWaiter) Waited() []string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return append([]string(nil), w.waited...)
}

type fakeHealth struct {
	storage, ping, redis bool
	meetings, conns      int
	pings                int
	mu                   sync.Mutex
}

func (h *fakeHealth) StorageHealthy() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.storage }
func (h *fakeHealth) Ping(ctx context.Context) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.pings++
	return h.ping
}
func (h *fakeHealth) RedisHealthy() bool { h.mu.Lock(); defer h.mu.Unlock(); return h.redis }
func (h *fakeHealth) Meetings() int      { h.mu.Lock(); defer h.mu.Unlock(); return h.meetings }
func (h *fakeHealth) Connections() int   { h.mu.Lock(); defer h.mu.Unlock(); return h.conns }

func (h *fakeHealth) set(storage, ping, redis bool) {
	h.mu.Lock()
	defer h.mu.Unlock()
	h.storage, h.ping, h.redis = storage, ping, redis
}

func (h *fakeHealth) pingCount() int {
	h.mu.Lock()
	defer h.mu.Unlock()
	return h.pings
}

func (f *fakeReader) set(fn func(f *fakeReader)) {
	f.mu.Lock()
	defer f.mu.Unlock()
	fn(f)
}

func (w *fakeWaiter) set(block bool, err error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.block, w.err = block, err
}

type env struct {
	r *fakeReader
	w *fakeWaiter
	h *fakeHealth
	s *httptest.Server
}

func newEnv(t *testing.T, wait time.Duration) *env {
	t.Helper()
	e := &env{
		r: &fakeReader{pages: map[string][]json.RawMessage{}, meetings: map[string][]store.PageElements{}},
		w: &fakeWaiter{},
		h: &fakeHealth{storage: true, ping: true, redis: true, meetings: 2, conns: 5},
	}
	e.s = httptest.NewServer(loopback.NewHandler(loopback.Options{PersistWait: wait}, e.r, e.w, e.h, discardLog()))
	t.Cleanup(e.s.Close)
	return e
}

func (e *env) do(t *testing.T, method, path string) (int, string, http.Header) {
	t.Helper()
	req, err := http.NewRequest(method, e.s.URL+path, nil)
	if err != nil {
		t.Fatalf("request %s: %v", path, err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, path, err)
	}
	defer resp.Body.Close()
	body, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(body), resp.Header
}

func (e *env) get(t *testing.T, path string) (int, string) {
	t.Helper()
	status, body, h := e.do(t, http.MethodGet, path)
	if status != http.StatusInternalServerError && h.Get("Content-Type") != "application/json" {
		t.Fatalf("GET %s: Content-Type %q, want application/json", path, h.Get("Content-Type"))
	}
	return status, body
}

func want(t *testing.T, what string, status int, body string, wantStatus int, wantBody string) {
	t.Helper()
	if status != wantStatus || body != wantBody {
		t.Fatalf("%s: %d %s\nwant %d %s", what, status, body, wantStatus, wantBody)
	}
}

// TestHealth: /health of handleHttp: postgres is store.healthy && ping (ping only when healthy),
// 200 ok only when postgres and redis are both fine.
func TestHealth(t *testing.T) {
	cases := []struct {
		name                 string
		storage, ping, redis bool
		status               int
		body                 string
		pings                int
	}{
		{"ok", true, true, true, 200, `{"status":"ok","postgres":true,"redis":true,"meetings":2,"connections":5}`, 1},
		{"ping fails", true, false, true, 503, `{"status":"unhealthy","postgres":false,"redis":true,"meetings":2,"connections":5}`, 1},
		{"flush failing", false, true, true, 503, `{"status":"unhealthy","postgres":false,"redis":true,"meetings":2,"connections":5}`, 0},
		{"redis down", true, true, false, 503, `{"status":"unhealthy","postgres":true,"redis":false,"meetings":2,"connections":5}`, 1},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			e := newEnv(t, time.Second)
			e.h.set(c.storage, c.ping, c.redis)
			status, body := e.get(t, "/health")
			want(t, "/health", status, body, c.status, c.body)
			if n := e.h.pingCount(); n != c.pings {
				t.Fatalf("pings %d, want %d", n, c.pings)
			}
		})
	}
	e := newEnv(t, time.Second)
	status, body := e.get(t, "/health?x=1")
	want(t, "/health with a query", status, body, 200, `{"status":"ok","postgres":true,"redis":true,"meetings":2,"connections":5}`)
}

// TestPageRoute: /loopback/meetings/<id>/pages/<page>/elements: the page is the rest of the path,
// decodeURIComponent'd, checked with protocol.ValidPageID; the elements as JSON.stringify(JSON.parse())
// of the jsonb text, after the meeting's writes are committed.
func TestPageRoute(t *testing.T) {
	e := newEnv(t, time.Second)
	e.r.set(func(f *fakeReader) {
		f.pages["m-1\x00slide.1/3"] = []json.RawMessage{
			json.RawMessage(`{"id": "e1", "x": 1.50, "big": 1e21, "small": 1e-7, "neg": -0.0, "n": null}`),
			json.RawMessage(`{"b": 1, "10": "x", "a": [1.0, 2e3, -0], "1": true}`),
		}
	})
	wantBody := `{"meetingId":"m-1","pageId":"slide.1/3","elements":[` +
		`{"id":"e1","x":1.5,"big":1e+21,"small":1e-7,"neg":0,"n":null},` +
		`{"1":true,"10":"x","b":1,"a":[1,2000,0]}]}`
	for _, path := range []string{
		"/loopback/meetings/m-1/pages/slide.1/3/elements",
		"/loopback/meetings/m-1/pages/slide.1%2F3/elements",
		"/loopback/meetings/m-1/pages/slide%2E1%2f3/elements?ignored=1",
	} {
		status, body := e.get(t, path)
		want(t, path, status, body, 200, wantBody)
	}
	if got := e.w.Waited(); len(got) != 3 || got[0] != "m-1" {
		t.Fatalf("waited %v, want m-1 before each read", got)
	}
	// A page without elements.
	status, body := e.get(t, "/loopback/meetings/m-1/pages/empty/7/elements")
	want(t, "empty page", status, body, 200, `{"meetingId":"m-1","pageId":"empty/7","elements":[]}`)
}

// TestPageRouteRefusals: the answers of handleHttp for ids and pages that do not match.
func TestPageRouteRefusals(t *testing.T) {
	e := newEnv(t, time.Second)
	notFound := `{"error":"not found"}`
	cases := []struct {
		path   string
		status int
		body   string
	}{
		{"/loopback/meetings/m-1/pages/no%20slash/elements", 400, `{"error":"invalid pageId"}`},
		{"/loopback/meetings/m-1/pages/a/123456/elements", 400, `{"error":"invalid pageId"}`},
		{"/loopback/meetings/m-1/pages/a%20b/1/elements", 400, `{"error":"invalid pageId"}`},
		{"/loopback/meetings/m_1/pages/a/1/elements", 404, notFound},
		{"/loopback/meetings/" + strings.Repeat("m", 101) + "/pages/a/1/elements", 404, notFound},
		{"/loopback/meetings/m-1/pages//elements", 404, notFound},
		{"/loopback/meetings/m-1/pages/a/1/elements/", 404, notFound},
		{"/loopback/meetings//elements", 404, notFound},
		{"/loopback/meetings/m-1", 404, notFound},
		{"/", 404, notFound},
		{"/metricsx", 404, notFound},
		// decodeURIComponent throws on a bad escape: the catch of the server answers 500, empty.
		{"/loopback/meetings/m-1/pages/a%E0/1/elements", 500, ""},
	}
	for _, c := range cases {
		status, body := e.get(t, c.path)
		want(t, c.path, status, body, c.status, c.body)
	}
	for _, method := range []string{http.MethodPost, http.MethodPut, http.MethodDelete} {
		for _, path := range []string{"/health", "/loopback/meetings/m-1/elements", "/loopback/meetings/m-1/pages/a/1/elements"} {
			status, body, _ := e.do(t, method, path)
			want(t, method+" "+path, status, body, 404, notFound)
		}
	}
	if got := e.r.Calls(); len(got) != 0 {
		t.Fatalf("refused requests read Postgres: %v", got)
	}
}

// TestMeetingRoute: /loopback/meetings/<id>/elements: {"meetingId","pages":{page:[...]}} in the
// order of MeetingElements.
func TestMeetingRoute(t *testing.T) {
	e := newEnv(t, time.Second)
	e.r.set(func(f *fakeReader) {
		f.meetings["m-1"] = []store.PageElements{
			{PageID: "slide/2", Elements: []json.RawMessage{json.RawMessage(`{"id": "b", "y": 2.0}`)}},
			{PageID: "slide/10", Elements: []json.RawMessage{json.RawMessage(`{"id": "a"}`), json.RawMessage(`{"id": "c", "s": "\u00e9\u2028"}`)}},
		}
	})
	status, body := e.get(t, "/loopback/meetings/m-1/elements")
	want(t, "meeting", status, body, 200,
		`{"meetingId":"m-1","pages":{"slide/2":[{"id":"b","y":2}],"slide/10":[{"id":"a"},{"id":"c","s":"é`+"\u2028"+`"}]}}`)
	status, body = e.get(t, "/loopback/meetings/other/elements")
	want(t, "no rows", status, body, 200, `{"meetingId":"other","pages":{}}`)
	if got := e.r.Calls(); len(got) != 2 || got[0] != "meeting m-1" {
		t.Fatalf("reads %v", got)
	}
}

// TestReadError: a read error is 500 with an empty body.
func TestReadError(t *testing.T) {
	e := newEnv(t, time.Second)
	e.r.set(func(f *fakeReader) { f.err = errors.New("connection refused") })
	for _, path := range []string{"/loopback/meetings/m-1/elements", "/loopback/meetings/m-1/pages/a/1/elements"} {
		status, body, _ := e.do(t, http.MethodGet, path)
		want(t, path, status, body, 500, "")
	}
}

// TestPersistWait: the routes wait for the meeting's writes at most PersistWait, then read what is
// committed; the read never comes before the wait.
func TestPersistWait(t *testing.T) {
	e := newEnv(t, 100*time.Millisecond)
	e.w.set(true, nil)
	reads := 0
	e.r.set(func(f *fakeReader) {
		f.after = func() {
			reads++
			if n := len(e.w.Waited()); n < reads {
				t.Errorf("read %d came before its wait (%d waits)", reads, n)
			}
		}
		f.pages["m-1\x00a/1"] = []json.RawMessage{json.RawMessage(`{"id":"x"}`)}
	})
	start := time.Now()
	status, body := e.get(t, "/loopback/meetings/m-1/pages/a/1/elements")
	took := time.Since(start)
	want(t, "after the bound", status, body, 200, `{"meetingId":"m-1","pageId":"a/1","elements":[{"id":"x"}]}`)
	if took < 100*time.Millisecond || took > 3*time.Second {
		t.Fatalf("answered after %v, want about the 100 ms bound", took)
	}

	// A wait that fails is not an error of the route either.
	e.w.set(false, errors.New("forgotten"))
	status, body = e.get(t, "/loopback/meetings/m-1/elements")
	want(t, "wait error", status, body, 200, `{"meetingId":"m-1","pages":{}}`)
}

// TestNormalizeElement: JSON.stringify(JSON.parse(text)) as V8 writes it (the outputs were taken
// from Node 20): keys that are canonical integers up to 4294967295 first, ascending, the others in
// text order; numbers as ECMAScript number text; strings escaped as JSON.stringify escapes them
// (a lone surrogate as \uXXXX, U+2028 literal).
func TestNormalizeElement(t *testing.T) {
	cases := []struct{ in, out string }{
		{`{"b": 1, "10": "x", "a": [1.0, 2e3, -0], "1": true}`, `{"1":true,"10":"x","b":1,"a":[1,2000,0]}`},
		{`{"id": "e1", "x": 1.50, "big": 1e21, "small": 1e-7, "neg": -0.0, "n": null}`, `{"id":"e1","x":1.5,"big":1e+21,"small":1e-7,"neg":0,"n":null}`},
		{`{"s": "a b\u0001c</script>\"\\", "u": "😀", "lone": "\ud800", "ls": "` + "\u2028" + `", "raw": "é"}`,
			`{"s":"a b\u0001c</script>\"\\","u":"😀","lone":"\ud800","ls":"` + "\u2028" + `","raw":"é"}`},
		{`{"nested": {"z": 1, "2": 2, "a": {"x": []}}, "e": {}}`, `{"nested":{"2":2,"z":1,"a":{"x":[]}},"e":{}}`},
		{`{"n": 123456789012345678901234567890, "f": 0.1, "g": 100, "h": 1E2, "i": 5e-324, "j": 0.000001, "k": 1.7976931348623157e308}`,
			`{"n":1.2345678901234568e+29,"f":0.1,"g":100,"h":100,"i":5e-324,"j":0.000001,"k":1.7976931348623157e+308}`},
		{`{"4294967295": 1, "4294967294": 2, "01": 3, "-1": 4, "0": 5}`, `{"0":5,"4294967294":2,"4294967295":1,"01":3,"-1":4}`},
		{`{"b": 0, "4294967296": 1, "9007199254740991": 2, "9007199254740992": 3, "5": 4}`, `{"5":4,"b":0,"4294967296":1,"9007199254740991":2,"9007199254740992":3}`},
		{`[1, "a", {"k": false}]`, `[1,"a",{"k":false}]`},
		{` {"a" : 1} `, `{"a":1}`},
	}
	for _, c := range cases {
		got, err := loopback.NormalizeElement([]byte(c.in))
		if err != nil {
			t.Errorf("NormalizeElement(%s): %v", c.in, err)
			continue
		}
		if string(got) != c.out {
			t.Errorf("NormalizeElement(%s)\n got %s\nwant %s", c.in, got, c.out)
		}
	}
	for _, bad := range []string{``, `{`, `{"a":1}x`, `{'a':1}`} {
		if _, err := loopback.NormalizeElement([]byte(bad)); err == nil {
			t.Errorf("NormalizeElement(%q) accepted invalid JSON", bad)
		}
	}
}
