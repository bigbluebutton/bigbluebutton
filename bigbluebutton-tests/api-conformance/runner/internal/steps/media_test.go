package steps

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/fakebbb"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/report"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/signer"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/target"
)

// fakeMedia is a media service that answers at once: every session gets
// the audio asked for, except one refuse names.
type fakeMedia struct {
	mu      sync.Mutex
	calls   []string // "METHOD path audio"
	joinURL string
	auth    string
	refuse  string // an audio mode it answers 422 for
	broken  bool   // every call answers 500
	closes  []int  // the statuses the next closes answer, before 200s
	open    map[string]bool
	next    int
}

func (f *fakeMedia) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	f.mu.Lock()
	defer f.mu.Unlock()
	var in struct {
		URL   string `json:"url"`
		Audio string `json:"audio"`
	}
	_ = json.NewDecoder(r.Body).Decode(&in)
	f.calls = append(f.calls, strings.TrimSpace(r.Method+" "+r.URL.Path+" "+in.Audio))
	f.auth = r.Header.Get("Authorization")
	answer := func(status int, v any) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(status)
		_ = json.NewEncoder(w).Encode(v)
	}
	switch {
	case f.broken:
		answer(http.StatusInternalServerError, map[string]string{"error": "the browser crashed"})
	case r.URL.Path == "/healthz":
		answer(http.StatusOK, map[string]bool{"ok": true})
	case in.Audio != "" && in.Audio == f.refuse:
		answer(http.StatusUnprocessableEntity, map[string]string{"error": "not in " + in.Audio + " audio within 1s"})
	case r.Method == http.MethodPost && r.URL.Path == "/sessions":
		f.next++
		id := "s" + string(rune('0'+f.next))
		f.open[id] = true
		f.joinURL = in.URL
		answer(http.StatusOK, map[string]string{"id": id, "audio": in.Audio})
	case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/audio"):
		answer(http.StatusOK, map[string]string{"audio": in.Audio})
	case r.Method == http.MethodDelete && len(f.closes) > 0:
		status := f.closes[0]
		f.closes = f.closes[1:]
		if status == http.StatusNotFound {
			delete(f.open, strings.TrimPrefix(r.URL.Path, "/sessions/"))
		}
		answer(status, map[string]string{"error": http.StatusText(status)})
	case r.Method == http.MethodDelete:
		delete(f.open, strings.TrimPrefix(r.URL.Path, "/sessions/"))
		answer(http.StatusOK, map[string]string{})
	default:
		answer(http.StatusNotFound, map[string]string{"error": "no such session"})
	}
}

func runMedia(t *testing.T, f *fakeMedia, token, src string) *report.CaseResult {
	t.Helper()
	f.open = map[string]bool{}
	ms := httptest.NewServer(f)
	defer ms.Close()
	srv := httptest.NewServer(fakebbb.New(salt))
	defer srv.Close()
	t.Setenv("BBB_MEDIA_TOKEN", token)
	cases, probs := spec.LoadBytes("case.yaml", []byte(header(src)), spec.Options{})
	if len(probs) > 0 {
		t.Fatalf("problems: %v", probs)
	}
	tg := &target.Target{Name: "fake", BaseURL: srv.URL, APIPrefix: "/bigbluebutton/api/", Salt: salt, DefaultSign: "sha1",
		MediaURL: ms.URL, MediaToken: token, Capabilities: []string{"media"}}
	r, err := NewRunner(tg, "", "test")
	if err != nil {
		t.Fatal(err)
	}
	run := r.RunAll(context.Background(), cases, 1)
	return run.Cases[0]
}

func TestMediaJoinAudioLeave(t *testing.T) {
	f := &fakeMedia{}
	res := runMedia(t, f, "media-secret", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic, role: viewer}, audio: microphone}
    expect: {jsonpath: {$.audio: microphone}}
  - media: {action: audio, as: vic, audio: none}
    expect: {jsonpath: {$.audio: none}}
  - media: {action: leave, as: vic}
`)
	logSteps(t, res)
	if res.Status != report.Pass {
		t.Fatalf("status %s: %s", res.Status, res.Reason)
	}
	want := []string{"GET /healthz", "POST /sessions microphone", "POST /sessions/s1/audio none", "DELETE /sessions/s1"}
	if strings.Join(f.calls, "|") != strings.Join(want, "|") {
		t.Errorf("calls %q, want %q", f.calls, want)
	}
	if f.auth != "Bearer media-secret" {
		t.Errorf("Authorization %q", f.auth)
	}
	// The browser gets a join URL the runner signed, and sends it itself.
	u, err := url.Parse(f.joinURL)
	if err != nil || !strings.HasSuffix(u.Path, "/bigbluebutton/api/join") {
		t.Fatalf("join URL %q", f.joinURL)
	}
	q := u.RawQuery[:strings.LastIndex(u.RawQuery, "&checksum=")]
	if sum, _ := signer.Checksum("sha1", "join", q, salt); u.Query().Get("checksum") != sum {
		t.Errorf("join URL %q isn't signed", f.joinURL)
	}
	if u.Query().Get("fullName") != "Vic" || res.Steps[0].Request == nil {
		t.Errorf("join URL %q, request %+v", f.joinURL, res.Steps[0].Request)
	}
	if strings.Contains(res.Steps[0].Document, "s1") {
		t.Errorf("the document holds the session's id: %s", res.Steps[0].Document)
	}
}

func TestMediaClosesSessionsAtTheEnd(t *testing.T) {
	f := &fakeMedia{}
	res := runMedia(t, f, "", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic}, audio: microphone}
  - call: getMeetings
    expect: {returncode: FAILED}
`)
	if res.Status != report.Fail {
		t.Fatalf("status %s, want FAIL", res.Status)
	}
	if len(f.open) != 0 || f.calls[len(f.calls)-1] != "DELETE /sessions/s1" {
		t.Errorf("calls %q, open %v: the session wasn't closed", f.calls, f.open)
	}
	if f.auth != "" {
		t.Errorf("Authorization %q without a token", f.auth)
	}
}

func TestMediaLeaveThatFailsIsClosedAgain(t *testing.T) {
	for _, tt := range []struct {
		status int
		closes string // the DELETEs the case sends
	}{
		{http.StatusInternalServerError, "DELETE /sessions/s1|DELETE /sessions/s1"},
		// A session the service doesn't know is gone already.
		{http.StatusNotFound, "DELETE /sessions/s1"},
	} {
		f := &fakeMedia{closes: []int{tt.status}}
		res := runMedia(t, f, "", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic}, audio: microphone}
  - media: {action: leave, as: vic}
`)
		logSteps(t, res)
		if res.Status != report.Error || res.Steps[1].Status != report.Error {
			t.Errorf("%d: status %s, leave %s, want ERROR", tt.status, res.Status, res.Steps[1].Status)
		}
		var deletes []string
		for _, c := range f.calls {
			if strings.HasPrefix(c, "DELETE") {
				deletes = append(deletes, c)
			}
		}
		if strings.Join(deletes, "|") != tt.closes || len(f.open) != 0 {
			t.Errorf("%d: closes %q, want %q; open %v", tt.status, deletes, tt.closes, f.open)
		}
	}
}

func TestMediaRefusedJoinFails(t *testing.T) {
	f := &fakeMedia{refuse: "listen-only"}
	res := runMedia(t, f, "", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic}, audio: listen-only}
  - call: getMeetings
`)
	logSteps(t, res)
	if res.Status != report.Fail || len(res.Steps) != 1 {
		t.Fatalf("status %s after %d step(s), want FAIL after the join", res.Status, len(res.Steps))
	}
	if s := res.Steps[0]; s.Status != report.Fail || !strings.Contains(s.Assertions[0].Actual, "not in listen-only audio") {
		t.Errorf("step %+v", s)
	}
}

func TestMediaServiceErrorIsAnError(t *testing.T) {
	f := &fakeMedia{}
	res := runMedia(t, f, "", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic}, audio: microphone}
  - media: {action: audio, as: vic, audio: listen-only}
`)
	if res.Status != report.Pass {
		t.Fatalf("status %s", res.Status)
	}
	f.broken = true
	res = runMedia(t, f, "", `steps:
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic}, audio: microphone}
`)
	// The health check already fails, so no step runs.
	if res.Status != report.Error || !strings.Contains(res.Reason, "didn't answer before the run") {
		t.Fatalf("status %s: %s", res.Status, res.Reason)
	}
}

func TestMediaStepsNeedTheCapability(t *testing.T) {
	srv := httptest.NewServer(fakebbb.New(salt))
	defer srv.Close()
	cases, probs := spec.LoadBytes("case.yaml", []byte(header(`steps:
  - media: {action: join, as: vic, args: {meetingID: m}, audio: microphone}
`)), spec.Options{})
	if len(probs) > 0 {
		t.Fatalf("problems: %v", probs)
	}
	r, err := NewRunner(&target.Target{Name: "fake", BaseURL: srv.URL, APIPrefix: "/bigbluebutton/api/", Salt: salt, DefaultSign: "sha1"}, "", "test")
	if err != nil {
		t.Fatal(err)
	}
	res := r.RunCase(context.Background(), cases[0], "u")
	if res.Status != report.Skip || res.Reason != "target lacks media" {
		t.Fatalf("status %s: %s", res.Status, res.Reason)
	}
}
