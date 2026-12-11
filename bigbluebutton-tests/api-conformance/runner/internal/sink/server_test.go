package sink

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"runtime"
	"runtime/debug"
	"strings"
	"testing"
	"time"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/convfix"
)

type world struct {
	sink   *Server
	srv    *httptest.Server
	client *Client
	dir    string
}

// startWorld starts a sink over TLS, serving a fixtures directory with
// plugins/manifest.json in it, and a file outside it.
func startWorld(t *testing.T) *world {
	t.Helper()
	top := t.TempDir()
	dir := filepath.Join(top, "fixtures")
	if err := os.MkdirAll(filepath.Join(dir, "plugins"), 0o755); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(dir, "plugins", "manifest.json"), `{"name":"p"}`)
	write(t, filepath.Join(dir, "plugins", "list.json"), `[{"url":"{{origin}}/k/fixtures/plugins/manifest.json"}]`)
	write(t, filepath.Join(top, "secret.txt"), "outside")
	s, err := New(Config{Fixtures: dir, MaxBytes: 1 << 20, MaxAge: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	srv := httptest.NewTLSServer(s)
	t.Cleanup(srv.Close)
	tr := srv.Client().Transport.(*http.Transport)
	return &world{sink: s, srv: srv, client: NewClient(srv.URL, tr.TLSClientConfig, ""), dir: dir}
}

func write(t *testing.T, path, contents string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(contents), 0o644); err != nil {
		t.Fatal(err)
	}
}

func ctx(t *testing.T) context.Context {
	c, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	t.Cleanup(cancel)
	return c
}

// send makes a request to the sink, without following redirects, and
// returns the answer with its body read.
func (w *world) send(t *testing.T, method, path, body string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, w.srv.URL+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	c := w.srv.Client()
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	resp, err := c.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return resp, string(b)
}

func TestRecordsAndAnswers(t *testing.T) {
	w := startWorld(t)
	resp, body := w.send(t, "GET", "/k1/end?meetingID=m1&recordingmarks=false", "")
	if resp.StatusCode != 200 || body != "" {
		t.Errorf("default answer: %d %q", resp.StatusCode, body)
	}
	w.send(t, "POST", "/k2", "signed_parameters=x")
	w.send(t, "PUT", "/k1/again", "\xff\xfe")
	r, err := w.client.Received(ctx(t), Query{Key: "k1"})
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Requests) != 2 || r.Seq != 3 || r.Instance == "" {
		t.Fatalf("k1: %+v", r)
	}
	first, second := r.Requests[0], r.Requests[1]
	if first.Method != "GET" || first.Path != "/k1/end" || first.RawQuery != "meetingID=m1&recordingmarks=false" ||
		first.Header.Get("Host") == "" || first.Body != "" || first.BodySize != 0 {
		t.Errorf("first: %+v", first)
	}
	if second.Body != "//4=" || second.BodyEncoding != "base64" || second.BodySize != 2 {
		t.Errorf("a binary body: %+v", second)
	}
	r, err = w.client.Received(ctx(t), Query{Key: "k2", Instance: r.Instance})
	if err != nil || len(r.Requests) != 1 || r.Requests[0].Body != "signed_parameters=x" {
		t.Errorf("k2: %+v %v", r, err)
	}
	// Continuing after the last answer finds nothing new.
	r, err = w.client.Received(ctx(t), Query{Key: "k1", After: 3})
	if err != nil || len(r.Requests) != 0 || r.Seq != 3 {
		t.Errorf("after 3: %+v %v", r, err)
	}
}

func TestLongBodyIsCut(t *testing.T) {
	w := startWorld(t)
	w.send(t, "POST", "/k", strings.Repeat("a", MaxBody+10))
	r, err := w.client.Received(ctx(t), Query{Key: "k"})
	if err != nil || len(r.Requests) != 1 {
		t.Fatalf("%+v %v", r, err)
	}
	if q := r.Requests[0]; len(q.Body) != MaxBody || q.BodySize != MaxBody+10 || !q.BodyTruncated {
		t.Errorf("body %d bytes, size %d, truncated %v", len(q.Body), q.BodySize, q.BodyTruncated)
	}
}

func TestReceivedWaits(t *testing.T) {
	w := startWorld(t)
	go func() {
		time.Sleep(200 * time.Millisecond)
		w.send(t, "GET", "/other", "")
		w.send(t, "GET", "/late", "")
	}()
	start := time.Now()
	r, err := w.client.Received(ctx(t), Query{Key: "late", Wait: 5 * time.Second})
	if err != nil || len(r.Requests) != 1 {
		t.Fatalf("%+v %v", r, err)
	}
	if took := time.Since(start); took > 4*time.Second {
		t.Errorf("waited %v for a request that came after 200ms", took)
	}
	start = time.Now()
	r, err = w.client.Received(ctx(t), Query{Key: "never", Wait: 300 * time.Millisecond})
	if err != nil || len(r.Requests) != 0 || r.Seq != 2 {
		t.Errorf("never: %+v %v", r, err)
	}
	if took := time.Since(start); took < 250*time.Millisecond {
		t.Errorf("gave up after %v of a 300ms wait", took)
	}
}

func TestReceivedErrors(t *testing.T) {
	w := startWorld(t)
	var se *Error
	if _, err := w.client.Received(ctx(t), Query{Key: "k", Instance: "restarted"}); !errors.As(err, &se) || se.Status != http.StatusConflict {
		t.Errorf("another instance: %v", err)
	}
	if _, err := w.client.Received(ctx(t), Query{}); !errors.As(err, &se) || se.Status != http.StatusBadRequest {
		t.Errorf("no key: %v", err)
	}
	for _, p := range []string{"/", "/_nothing", "/_received?key=k&after=-1", "/_received?key=k&wait=soon", "/_received?key=_x",
		"/_received?key=fixtures", "/_received?key=a%2Fb"} {
		resp, body := w.send(t, "GET", p, "")
		if resp.StatusCode/100 != 4 || !strings.Contains(body, `"error"`) {
			t.Errorf("%s: %d %s", p, resp.StatusCode, body)
		}
	}
	info, err := w.client.Info(ctx(t))
	if err != nil || info.Instance == "" || info.Seq != 0 || info.Fixtures != w.dir {
		t.Errorf("info: %+v %v", info, err)
	}
}

func TestModifiers(t *testing.T) {
	w := startWorld(t)
	tests := []struct {
		path     string
		status   int
		location string
		ctype    string
		inBody   string
	}{
		{"/k/a?_status=503", 503, "", "text/plain; charset=utf-8", ""},
		{"/k/a?_redirect=https://example.test/x", 302, "https://example.test/x", "", ""},
		{"/k/a?_redirect=https://example.test/y&_status=307", 307, "https://example.test/y", "", ""},
		{"/k/a?_type=application/json", 200, "", "application/json", ""},
		{"/k/a?_status=307", 307, "", "", ""},
		{"/k/a?_status=99", 400, "", "", "bad _status"},
		{"/k/a?_status=200&_redirect=https://example.test", 400, "", "", "isn't a redirect"},
		{"/k/a?_delay=1h", 400, "", "", "bad _delay"},
		{"/k/a?_status=500&_first=x", 400, "", "", "bad _first"},
		{"/k/a?_status=500&_first=0", 400, "", "", "bad _first"},
		{"/k/a?_first=1", 400, "", "", "none is given"},
		{"/k/a?_status=500&_after=x", 400, "", "", "bad _after"},
		{"/k/a?_status=500&_after=0", 400, "", "", "bad _after"},
		{"/k/a?_after=1", 400, "", "", "none is given"},
		{"/k/a?_stauts=500", 400, "", "", "unknown modifier _stauts"},
		{"/k/a?_size=10", 400, "", "", "_size is for fixture files"},
		{"/k/generated/a.txt?_size=10", 400, "", "", "_size is for fixture files"},
		{"/k/fixtures/plugins/manifest.json?_size=10", 400, "", "", "the fixture is 12 bytes, more than _size"},
		{"/k/fixtures/plugins/manifest.json?_size=x", 400, "", "", "bad _size"},
		{"/k/fixtures/plugins/manifest.json?_size=", 400, "", "", "bad _size"},
		{"/k/fixtures/plugins/manifest.json?_size=12", 200, "", "application/json", `{"name":"p"}`},
		{"/k/fixtures/plugins/manifest.json?_size=20&_status=201", 201, "", "application/json", `{"name":"p"}        `},
		{"/k/fixtures/plugins/list.json?_expand=1", 200, "", "application/json", `[{"url":"https://127.0.0.1:`},
		{"/fixtures/plugins/list.json?_expand=1&_status=203", 203, "", "application/json", `/k/fixtures/plugins/manifest.json"}]`},
		{"/k/fixtures/plugins/list.json", 200, "", "", `{{origin}}`},
		{"/k/fixtures/plugins/list.json?_expand=yes", 400, "", "", "bad _expand"},
		{"/k/a?_expand=1", 400, "", "", "_expand is for fixture files"},
		{"/k/fixtures/generated/a.json?_size=10&_expand=1", 400, "", "", "_expand is for fixture files"},
		{"/fixtures/plugins/manifest.json?_status=201", 201, "", "application/json", `{"name":"p"}`},
	}
	for _, tt := range tests {
		resp, body := w.send(t, "GET", tt.path, "")
		if resp.StatusCode != tt.status || resp.Header.Get("Location") != tt.location ||
			(tt.ctype != "" && resp.Header.Get("Content-Type") != tt.ctype) || !strings.Contains(body, tt.inBody) {
			t.Errorf("%s: %d, Location %q, Content-Type %q, body %q", tt.path, resp.StatusCode,
				resp.Header.Get("Location"), resp.Header.Get("Content-Type"), body)
		}
	}
	// _first and _after count what the sink recorded, so they need a key.
	for _, m := range []string{"_first", "_after"} {
		if resp, body := w.send(t, "GET", "/fixtures/plugins/manifest.json?_status=500&"+m+"=1", ""); resp.StatusCode != 400 || !strings.Contains(body, "need a key") {
			t.Errorf("%s without a key: %d %q", m, resp.StatusCode, body)
		}
	}
	// Every request to a key is recorded, those it refused included.
	keyed := 0
	for _, tt := range tests {
		if strings.HasPrefix(tt.path, "/k/") {
			keyed++
		}
	}
	r, err := w.client.Received(ctx(t), Query{Key: "k"})
	if err != nil || len(r.Requests) != keyed {
		t.Errorf("recorded %d of %d: %v", len(r.Requests), keyed, err)
	}
}

func TestFirst(t *testing.T) {
	w := startWorld(t)
	var got []int
	for range 4 {
		resp, _ := w.send(t, "GET", "/k/cb?_status=500&_first=2", "")
		got = append(got, resp.StatusCode)
	}
	// Another path counts on its own.
	resp, _ := w.send(t, "GET", "/k/other?_status=500&_first=1", "")
	got = append(got, resp.StatusCode)
	// A redirect, too, is for the first requests only.
	for range 2 {
		resp, _ := w.send(t, "GET", "/k/moved?_redirect=https://example.test/x&_first=1", "")
		got = append(got, resp.StatusCode)
	}
	if want := "[500 500 200 200 500 302 200]"; fmt.Sprint(got) != want {
		t.Errorf("statuses %v, want %s", got, want)
	}
	// _redirect=self sends the request back where it came from.
	resp, _ = w.send(t, "GET", "/k/loop?_redirect=self&_first=2&x=1", "")
	if loc := resp.Header.Get("Location"); resp.StatusCode != 302 || loc != "/k/loop?_redirect=self&_first=2&x=1" {
		t.Errorf("_redirect=self: %d, Location %q", resp.StatusCode, loc)
	}
	// So is a delay: the second request is answered at once.
	var took []time.Duration
	for range 2 {
		start := time.Now()
		w.send(t, "GET", "/k/slow?_delay=300ms&_first=1", "")
		took = append(took, time.Since(start))
	}
	if took[0] < 300*time.Millisecond || took[1] >= 300*time.Millisecond {
		t.Errorf("answered after %v, want the first delayed and the second not", took)
	}
}

func TestAfter(t *testing.T) {
	w := startWorld(t)
	var got []int
	for range 3 {
		resp, _ := w.send(t, "GET", "/k/dl?_status=500&_after=1", "")
		got = append(got, resp.StatusCode)
	}
	// With _first, only that many after the first _after.
	for range 4 {
		resp, _ := w.send(t, "GET", "/k/one?_status=503&_after=1&_first=2", "")
		got = append(got, resp.StatusCode)
	}
	// A fixture is served plain first, then as asked.
	for range 2 {
		resp, _ := w.send(t, "GET", "/k/fixtures/plugins/manifest.json?_status=404&_after=1", "")
		got = append(got, resp.StatusCode)
	}
	if want := "[200 500 500 200 503 503 200 200 404]"; fmt.Sprint(got) != want {
		t.Errorf("statuses %v, want %s", got, want)
	}
	// A delay, too: the first request is answered at once.
	var took []time.Duration
	for range 2 {
		start := time.Now()
		w.send(t, "GET", "/k/slow?_delay=300ms&_after=1", "")
		took = append(took, time.Since(start))
	}
	if took[0] >= 300*time.Millisecond || took[1] < 300*time.Millisecond {
		t.Errorf("answered after %v, want the first at once and the second delayed", took)
	}
}

func TestDelay(t *testing.T) {
	w := startWorld(t)
	start := time.Now()
	if resp, _ := w.send(t, "GET", "/k?_delay=300ms", ""); resp.StatusCode != 200 {
		t.Errorf("status %d", resp.StatusCode)
	}
	if took := time.Since(start); took < 300*time.Millisecond {
		t.Errorf("answered after %v", took)
	}
	// The request is recorded on arrival, before the delay: a client that
	// gives up still counts as having called.
	req, _ := http.NewRequest("GET", w.srv.URL+"/slow?_delay=1m", nil)
	short, cancel := context.WithTimeout(context.Background(), 200*time.Millisecond)
	defer cancel()
	if _, err := w.srv.Client().Do(req.WithContext(short)); err == nil {
		t.Error("a 1m delay answered within 200ms")
	}
	r, err := w.client.Received(ctx(t), Query{Key: "slow", Wait: 2 * time.Second})
	if err != nil || len(r.Requests) != 1 {
		t.Errorf("the abandoned request: %+v %v", r, err)
	}
}

// A fixture too large to expand is refused, and closed: each such request
// would otherwise leave a file open, and so would padding one.
func TestExpandTooLargeClosesFixture(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("counts open files in /proc/self/fd")
	}
	// No collection: it would close the leaked files behind the test's back.
	defer debug.SetGCPercent(debug.SetGCPercent(-1))
	w := startWorld(t)
	write(t, filepath.Join(w.dir, "big.json"), strings.Repeat("x", maxRewrite+1))
	openFiles := func() int {
		entries, err := os.ReadDir("/proc/self/fd")
		if err != nil {
			t.Fatal(err)
		}
		return len(entries)
	}
	w.send(t, "GET", "/k/fixtures/plugins/manifest.json", "") // the connection, open from here on
	before := openFiles()
	for i := range 20 {
		p, want := "/k/fixtures/big.json?_expand=1", "_expand reads fixtures of up to"
		if i%2 == 1 {
			p, want = "/k/fixtures/big.json?_size=2000000", "_size pads fixtures of up to"
		}
		resp, body := w.send(t, "GET", p, "")
		if resp.StatusCode != http.StatusInternalServerError || !strings.Contains(body, want) {
			t.Fatalf("%d %s", resp.StatusCode, body)
		}
	}
	if after := openFiles(); after-before >= 10 {
		t.Errorf("%d files open after 20 refused rewrites, %d before", after, before)
	}
}

// TestPad pads a fixture to exactly _size bytes, after _expand: a list of
// plugin manifests as long as a server's limit, or a byte longer.
func TestPad(t *testing.T) {
	w := startWorld(t)
	for _, method := range []string{"GET", "HEAD"} {
		resp, body := w.send(t, method, "/k/fixtures/plugins/list.json?_expand=1&_size=300", "")
		if resp.StatusCode != 200 || resp.ContentLength != 300 {
			t.Fatalf("%s: %d, %d bytes", method, resp.StatusCode, resp.ContentLength)
		}
		if method == "HEAD" {
			continue
		}
		head, rest, _ := strings.Cut(body, `/k/fixtures/plugins/manifest.json"}]`)
		if len(body) != 300 || !strings.HasPrefix(head, `[{"url":"https://127.0.0.1:`) || strings.Trim(rest, " ") != "" {
			t.Errorf("%d bytes: %q", len(body), body)
		}
	}
}

func TestFixtures(t *testing.T) {
	w := startWorld(t)
	if err := os.Symlink(filepath.Join(filepath.Dir(w.dir), "secret.txt"), filepath.Join(w.dir, "link.txt")); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{"/fixtures/plugins/manifest.json", "/k/fixtures/plugins/manifest.json"} {
		resp, body := w.send(t, "GET", p, "")
		if resp.StatusCode != 200 || body != `{"name":"p"}` || resp.Header.Get("Content-Type") != "application/json" {
			t.Errorf("%s: %d %q %q", p, resp.StatusCode, resp.Header.Get("Content-Type"), body)
		}
	}
	for _, p := range []string{
		"/fixtures/plugins/missing.json",
		"/fixtures/plugins",
		"/fixtures/../secret.txt",
		"/k/fixtures/plugins/../../secret.txt",
		"/k/fixtures//etc/passwd",
		"/k/fixtures/link.txt",
		"/k/fixtures/",
	} {
		resp, body := w.send(t, "GET", p, "")
		if resp.StatusCode != 404 || strings.Contains(body, "outside") || strings.Contains(body, "root:") {
			t.Errorf("%s: %d %q", p, resp.StatusCode, body)
		}
	}
	// Only keyed requests are recorded: the log holds k's and nothing else.
	r, err := w.client.Received(ctx(t), Query{Key: "k"})
	if err != nil || len(r.Requests) != 5 || r.Seq != 5 {
		t.Errorf("k: %d requests, seq %d, %v", len(r.Requests), r.Seq, err)
	}
}

func TestNoFixtures(t *testing.T) {
	s, err := New(Config{MaxBytes: 1 << 20, MaxAge: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s)
	defer srv.Close()
	resp, err := http.Get(srv.URL + "/fixtures/x.pdf")
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != 404 {
		t.Errorf("status %d", resp.StatusCode)
	}
	if _, err := New(Config{Fixtures: filepath.Join(t.TempDir(), "missing")}); err == nil {
		t.Error("a missing fixtures directory was accepted")
	}
}

func TestGeneratedOverHTTP(t *testing.T) {
	w := startWorld(t)
	resp, body := w.send(t, "GET", "/k/fixtures/generated/big.pdf?_size=5000", "")
	if resp.StatusCode != 200 || len(body) != 5000 || resp.Header.Get("Content-Type") != "application/pdf" {
		t.Errorf("pdf: %d, %d bytes, %q", resp.StatusCode, len(body), resp.Header.Get("Content-Type"))
	}
	resp, body = w.send(t, "HEAD", "/fixtures/generated/a.json?_size=100", "")
	if resp.StatusCode != 200 || body != "" || resp.ContentLength != 100 {
		t.Errorf("HEAD json: %d %d %q", resp.StatusCode, resp.ContentLength, body)
	}
	for _, p := range []string{"/fixtures/generated/a.pdf", "/fixtures/generated/a.pdf?_size=10", "/fixtures/generated/a.txt?_size=-1"} {
		if resp, body := w.send(t, "GET", p, ""); resp.StatusCode != 400 {
			t.Errorf("%s: %d %q", p, resp.StatusCode, body)
		}
	}
}

// TestConversionFixtures serves the conversion suite's fixtures by ID from
// a repository holding only convfix.Dirs: a manifest's own file, one in a
// borrowed directory, and a generated one. Nothing else is served.
func TestConversionFixtures(t *testing.T) {
	repo := t.TempDir()
	m := filepath.Join(repo, filepath.FromSlash(convfix.ManifestDir))
	media := filepath.Join(repo, "bigbluebutton-tests", "playwright", "core", "media")
	for _, d := range []string{filepath.Join(m, "synthetic"), filepath.Join(m, "variants"), filepath.Join(m, "runtime"), media} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	write(t, filepath.Join(m, "synthetic", "pdf-a.yaml"), "id: pdf-a\nfile: pdf-a.pdf\n")
	write(t, filepath.Join(m, "synthetic", "pdf-a.pdf"), "%PDF-a")
	write(t, filepath.Join(m, "variants", "var-b.yaml"), "id: var-b\nfile: ../../../playwright/core/media/b.png\n")
	write(t, filepath.Join(media, "b.png"), "png-b")
	write(t, filepath.Join(m, "runtime", "rt-c.yaml"), "id: rt-c\ngenerate: {kind: padded-pdf, bytes: 4000}\n")
	write(t, filepath.Join(m, "synthetic", "gone.yaml"), "id: gone\nfile: gone.pdf\n")
	write(t, filepath.Join(m, "synthetic", "out.yaml"), "id: out\nfile: ../../../../../secret.txt\n")
	s, err := New(Config{Repo: repo, MaxBytes: 1 << 20, MaxAge: time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(s.Close)
	srv := httptest.NewServer(s)
	t.Cleanup(srv.Close)
	get := func(p string) (int, string, string) {
		resp, err := http.Get(srv.URL + p)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header.Get("Content-Type"), string(b)
	}
	for p, want := range map[string]string{"/k/conversion/pdf-a": "%PDF-a", "/conversion/var-b": "png-b"} {
		if st, _, body := get(p); st != 200 || body != want {
			t.Errorf("%s: %d %q", p, st, body)
		}
	}
	if st, ct, body := get("/k/conversion/rt-c"); st != 200 || len(body) != 4000 || ct != "application/pdf" || !strings.HasPrefix(body, "%PDF-") {
		t.Errorf("rt-c: %d %q, %d bytes", st, ct, len(body))
	}
	for p, want := range map[string]int{
		"/k/conversion/missing":         404,
		"/k/conversion/gone":            404,
		"/k/conversion/out":             500,
		"/k/conversion/Bad_ID":          400,
		"/k/conversion/pdf-a?_size=10":  400,
		"/k/conversion/pdf-a?_expand=1": 400,
		"/conversion/../fixtures/x":     400,
		"/k/conversion/":                400,
	} {
		if st, _, body := get(p); st != want {
			t.Errorf("%s: %d %q; want %d", p, st, body, want)
		}
	}
	if err := CheckKey("conversion"); err == nil {
		t.Error("conversion was accepted as a key")
	}
	// A sink without --repo serves none.
	w := startWorld(t)
	if resp, body := w.send(t, "GET", "/conversion/pdf-a", ""); resp.StatusCode != 404 || !strings.Contains(body, "--repo") {
		t.Errorf("no repo: %d %q", resp.StatusCode, body)
	}
}

func TestCheckKey(t *testing.T) {
	for _, key := range []string{"bbbc-0123", "uid-1-meta", "a.b"} {
		if err := CheckKey(key); err != nil {
			t.Errorf("%q: %v", key, err)
		}
	}
	for _, key := range []string{"", "a/b", "fixtures", "_received", "_x"} {
		if err := CheckKey(key); err == nil {
			t.Errorf("%q was accepted", key)
		}
	}
}

// A keyed request the sink can't answer as asked is recorded with why, so
// a step can tell the server got an error from the sink, not the answer
// the case wanted.
func TestSinkErrorRecorded(t *testing.T) {
	w := startWorld(t)
	for _, p := range []string{"/k/fixtures/plugins/missing.json", "/k/x?_stauts=500", "/k/fixtures/generated/a.pdf"} {
		if resp, _ := w.send(t, "GET", p, ""); resp.StatusCode/100 != 4 {
			t.Errorf("%s: %d", p, resp.StatusCode)
		}
	}
	w.send(t, "GET", "/k/fine", "")
	r, err := w.client.Received(ctx(t), Query{Key: "k"})
	if err != nil || len(r.Requests) != 4 {
		t.Fatalf("%+v %v", r, err)
	}
	for i, want := range []string{"no fixture plugins/missing.json", "unknown modifier _stauts", "a generated file needs _size", ""} {
		if got := r.Requests[i].SinkError; !strings.Contains(got, want) || (want == "") != (got == "") {
			t.Errorf("request %d: sinkError %q, want %q", i+1, got, want)
		}
	}
}

// The path is recorded as sent, percent-encoding kept.
func TestPathAsSent(t *testing.T) {
	w := startWorld(t)
	w.send(t, "GET", "/k/a%2Fb/c%20d", "")
	r, err := w.client.Received(ctx(t), Query{Key: "k"})
	if err != nil || len(r.Requests) != 1 || r.Requests[0].Path != "/k/a%2Fb/c%20d" {
		t.Errorf("%+v %v", r, err)
	}
}

// What the sink recorded goes only to a request addressed to it by an IP
// address, localhost or a --hosts name, with its token when it has one.
// Recording and fixtures need neither: the server under test sends no
// token.
func TestReadNeedsHostAndToken(t *testing.T) {
	s, err := New(Config{MaxBytes: 1 << 20, MaxAge: time.Hour, Hosts: []string{"sink.test"}, Token: "tok"})
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(s)
	defer srv.Close()
	get := func(host, path, token string) int {
		req, _ := http.NewRequest("GET", srv.URL+path, nil)
		req.Host = host
		if token != "" {
			req.Header.Set("Authorization", "Bearer "+token)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp.StatusCode
	}
	for _, tt := range []struct {
		host, path, token string
		want              int
	}{
		{"evil.example", "/k/callback", "", 200},
		{"localhost:1", "/_received?key=k", "tok", 200},
		{"127.0.0.1", "/_received?key=k", "tok", 200},
		{"sink.test:8444", "/_received?key=k", "tok", 200},
		{"localhost", "/_received?key=k", "", 401},
		{"localhost", "/_received?key=k", "wrong", 401},
		{"evil.example", "/_received?key=k", "tok", 421},
		{"evil.example", "/_info", "", 200},
	} {
		if got := get(tt.host, tt.path, tt.token); got != tt.want {
			t.Errorf("%s %s token %q: %d, want %d", tt.host, tt.path, tt.token, got, tt.want)
		}
	}
	c := NewClient(srv.URL, nil, "tok")
	if r, err := c.Received(ctx(t), Query{Key: "k"}); err != nil || len(r.Requests) != 1 {
		t.Errorf("with the token: %+v %v", r, err)
	}
	var se *Error
	if _, err := NewClient(srv.URL, nil, "").Received(ctx(t), Query{Key: "k"}); !errors.As(err, &se) || se.Status != http.StatusUnauthorized {
		t.Errorf("without: %v", err)
	}
}
