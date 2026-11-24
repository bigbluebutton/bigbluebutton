package gateway_test

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
)

func request(target string, headers [][2]string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, target, nil)
	for _, h := range headers {
		r.Header.Add(h[0], h[1])
	}
	return r
}

func valid(extra ...[2]string) [][2]string {
	return append([][2]string{
		{"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "true"},
	}, extra...)
}

// TestIdentifyRules: identify() of server.ts: Meeting-Id and User-Id present, User-Currently-Online
// exactly "true", a meetingId hint (when present and not empty) equal to Meeting-Id.
func TestIdentifyRules(t *testing.T) {
	cases := []struct {
		name    string
		target  string
		headers [][2]string
		ok      bool
	}{
		{"valid", "/ws", valid(), true},
		{"no meeting", "/ws", [][2]string{{"User-Id", "u-1"}, {"User-Currently-Online", "true"}}, false},
		{"empty meeting", "/ws", [][2]string{{"Meeting-Id", ""}, {"User-Id", "u-1"}, {"User-Currently-Online", "true"}}, false},
		{"no user", "/ws", [][2]string{{"Meeting-Id", "m-1"}, {"User-Currently-Online", "true"}}, false},
		{"offline", "/ws", [][2]string{{"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "false"}}, false},
		{"online missing", "/ws", [][2]string{{"Meeting-Id", "m-1"}, {"User-Id", "u-1"}}, false},
		{"online not exact", "/ws", [][2]string{{"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "TRUE"}}, false},
		{"online repeated", "/ws", [][2]string{{"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "true"}, {"User-Currently-Online", "true"}}, false},
		{"hint equal", "/ws?meetingId=m-1", valid(), true},
		{"hint empty", "/ws?meetingId=", valid(), true},
		{"hint differs", "/ws?meetingId=m-2", valid(), false},
		{"first hint decides", "/ws?meetingId=m-2&meetingId=m-1", valid(), false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			_, ok := gateway.Identify(request(c.target, c.headers))
			if ok != c.ok {
				t.Fatalf("Identify ok %v, want %v", ok, c.ok)
			}
		})
	}
}

// TestIdentifyFields: the identity read from the headers and the query.
func TestIdentifyFields(t *testing.T) {
	id, ok := gateway.Identify(request("/ws?sessionToken=abc+def&meetingId=m-1", valid(
		[2]string{"User-Name", "Jo%C3%A3o+da+Silva"},
		[2]string{"User-Is-Moderator", "true"},
		[2]string{"User-Is-Presenter", "True"},
	)))
	if !ok {
		t.Fatalf("refused")
	}
	want := meeting.Identity{MeetingID: "m-1", UserID: "u-1", UserName: "João da Silva", IsModerator: true, IsPresenter: false, SessionToken: "abc def"}
	if id != want {
		t.Fatalf("identity %+v, want %+v", id, want)
	}
	id, _ = gateway.Identify(request("/ws", valid()))
	if id.SessionToken != "" || id.UserName != "" || id.IsModerator || id.IsPresenter {
		t.Fatalf("defaults %+v", id)
	}
}

// TestIdentifyUserName: decodeURIComponent after + to space; a failure keeps the raw header (with
// its plus signs).
func TestIdentifyUserName(t *testing.T) {
	cases := []struct{ raw, want string }{
		{"Ana", "Ana"},
		{"a+b", "a b"},
		{"%2B1", "+1"},
		{"%41%20B", "A B"},
		{"caf%C3%A9", "café"},
		{"100%", "100%"},
		{"a+100%25", "a 100%"},
		{"a+%ZZ", "a+%ZZ"},
		{"%FF", "%FF"},
		{"%C3", "%C3"},
		{"%ED%A0%80", "%ED%A0%80"},
		{"%F0%9F%98%80", "😀"},
	}
	for _, c := range cases {
		id, ok := gateway.Identify(request("/ws", valid([2]string{"User-Name", c.raw})))
		if !ok || id.UserName != c.want {
			t.Errorf("User-Name %q: %q (ok %v), want %q", c.raw, id.UserName, ok, c.want)
		}
	}
}

// TestIdentifyRepeatedHeaders: a repeated header is its values joined with ", " (req.headers).
func TestIdentifyRepeatedHeaders(t *testing.T) {
	id, ok := gateway.Identify(request("/ws", [][2]string{
		{"Meeting-Id", "m-1"}, {"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "true"},
		{"User-Is-Moderator", "true"}, {"User-Is-Moderator", "true"},
	}))
	if !ok || id.MeetingID != "m-1, m-1" || id.IsModerator {
		t.Fatalf("identity %+v ok %v, want meeting %q, not moderator", id, ok, "m-1, m-1")
	}
	if _, ok := gateway.Identify(request("/ws?meetingId=m-1", [][2]string{
		{"Meeting-Id", "m-1"}, {"Meeting-Id", "m-1"}, {"User-Id", "u-1"}, {"User-Currently-Online", "true"},
	})); ok {
		t.Fatalf("a joined Meeting-Id matched the hint")
	}
}

// TestTokenBucket: takeToken of connection.ts: full at start, refilled by elapsed time, capped.
func TestTokenBucket(t *testing.T) {
	b := gateway.NewTokenBucket(20, t0)
	for i := 0; i < 20; i++ {
		if !b.Take(t0) {
			t.Fatalf("take %d refused from a full bucket", i)
		}
	}
	if b.Take(t0) {
		t.Fatalf("21st take in the same instant allowed")
	}
	if b.Take(t0.Add(49 * time.Millisecond)) {
		t.Fatalf("0.98 token taken")
	}
	if !b.Take(t0.Add(50 * time.Millisecond)) {
		t.Fatalf("a refilled token refused")
	}
	// Capped at the rate: after an hour, 20 and no more.
	later := t0.Add(time.Hour)
	for i := 0; i < 20; i++ {
		if !b.Take(later) {
			t.Fatalf("take %d after an hour refused", i)
		}
	}
	if b.Take(later) {
		t.Fatalf("the bucket held more than its rate")
	}

	half := gateway.NewTokenBucket(2, t0)
	half.Take(t0)
	half.Take(t0)
	if half.Take(t0.Add(400 * time.Millisecond)) {
		t.Fatalf("0.8 token taken")
	}
	// The 0.8 is kept: 100 ms later it is 1.0.
	if !half.Take(t0.Add(500 * time.Millisecond)) {
		t.Fatalf("1.0 token refused")
	}
}

// TestTokenBucketSubMillisecond: takeToken works on Date.now integers, so the refill over many
// takes closer than 1 ms apart adds up to the whole elapsed milliseconds; none of it is lost.
func TestTokenBucketSubMillisecond(t *testing.T) {
	start := t0.Add(300 * time.Microsecond)
	b := gateway.NewTokenBucket(20, start)
	for i := 0; i < 20; i++ {
		b.Take(start)
	}
	// Takes every 0.9 ms: Date.now() advances 50 ms by the 56th one (50.4 ms), which is one token.
	for k := 1; k <= 56; k++ {
		at := start.Add(time.Duration(k) * 900 * time.Microsecond)
		got := b.Take(at)
		if want := k == 56; got != want {
			t.Fatalf("take at %v: got %v, want %v", at.Sub(start), got, want)
		}
	}
}
