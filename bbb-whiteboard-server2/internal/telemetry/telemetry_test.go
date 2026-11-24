package telemetry_test

// The port of test/telemetry.test.ts of the Node server (B4B5-SPEC section 2 item 2): the helpers,
// the stage window and its summary, the slow stage throttling, the summary line in the Node logger's
// format with cpuUtil and schedLatencyMs in place of elu and loopDelayMs (what ladder/readout.py
// reads from the journal), and the runtime readings behind those two.

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"net/http"
	"net/http/httptest"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// near is equality after the summary's rounding to 3 decimals.
func near(a, b float64) bool { return math.Abs(a-b) < 1e-9 }

// syncBuffer is a bytes.Buffer the summary loop may write while the test reads.
type syncBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// pageValue is the value of one series line of /metrics (a counter, or the _count of a histogram).
func pageValue(t *testing.T, line string) float64 {
	t.Helper()
	rec := httptest.NewRecorder()
	metrics.Handler().ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/metrics", nil))
	for _, l := range strings.Split(rec.Body.String(), "\n") {
		if strings.HasPrefix(l, line+" ") {
			v, err := strconv.ParseFloat(strings.TrimSpace(l[len(line):]), 64)
			if err != nil {
				t.Fatalf("%s: %v", l, err)
			}
			return v
		}
	}
	return 0
}

func TestSettingsFrom(t *testing.T) {
	got := telemetry.SettingsFrom(config.Telemetry{StageTimings: true, SummaryIntervalSeconds: 10, SlowStageMs: 100})
	want := telemetry.Settings{StageTimings: true, SummaryInterval: 10 * time.Second, SlowStage: 100 * time.Millisecond}
	if got != want {
		t.Errorf("SettingsFrom = %+v, want %+v", got, want)
	}
	if telemetry.SettingsFrom(config.Telemetry{}).StageTimings {
		t.Error("stageTimings false must stay false")
	}
}

func TestQuantileOfASortedWindow(t *testing.T) {
	sorted := make([]float64, 100)
	for i := range sorted {
		sorted[i] = float64(i + 1)
	}
	for _, c := range []struct {
		q    float64
		want float64
	}{{0.5, 51}, {0.95, 96}, {0.99, 100}, {1, 100}, {0, 1}} {
		if got := telemetry.Quantile(sorted, c.q); got != c.want {
			t.Errorf("Quantile(1..100, %v) = %v, want %v", c.q, got, c.want)
		}
	}
	if got := telemetry.Quantile(nil, 0.5); got != 0 {
		t.Errorf("Quantile(empty) = %v, want 0", got)
	}
	if got := telemetry.Quantile([]float64{7}, 0.99); got != 7 {
		t.Errorf("Quantile([7], 0.99) = %v, want 7", got)
	}
}

func TestFrameKindsAndMessageTypesAreFixedEnums(t *testing.T) {
	for _, c := range []struct{ text, want string }{
		{`{"t":"elements","pageId":"p/1"}`, "elements"},
		{`{"t":"page","full":true}`, "page"},
		{`{"t":"ack","txId":"a"}`, "ack"},
		{`{"t":"preview","pageId":"p"}`, "preview"},
		{`{"t":"previews","pageId":"p"}`, "previews"},
		{`{"t":"error","code":"x"}`, "error"},
		{`{"t":"welcome","userId":"u"}`, "welcome"},
		{`{"t":"permissions"}`, "permissions"},
		{`{"t":"batch","ts":1,"items":[]}`, "batch"},
		{`{"t":"something-new"}`, "other"},
		{`{"t":"pong"}`, "other"},
		{`not json`, "other"},
		{`{"pageId":"p","t":"elements"}`, "other"},
		{``, "other"},
		{`{"t":"`, "other"},
	} {
		if got := telemetry.FrameKind([]byte(c.text)); got != c.want {
			t.Errorf("FrameKind(%s) = %q, want %q", c.text, got, c.want)
		}
	}
	for _, c := range []struct{ in, want string }{
		{"hello", "hello"}, {"subscribe", "subscribe"}, {"commit", "commit"}, {"clearPage", "clearPage"},
		{"preview", "preview"}, {"drop table", "other"}, {"", "other"}, {"stats", "other"}, {"ping", "other"},
	} {
		if got := telemetry.MessageType(c.in); got != c.want {
			t.Errorf("MessageType(%q) = %q, want %q", c.in, got, c.want)
		}
	}
}

func TestStageTimingsOffRecordsNothing(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	tl := telemetry.New(telemetry.Settings{StageTimings: false, SlowStage: time.Millisecond}, func() time.Time { return now }, io.Discard)
	if tl.Enabled() {
		t.Fatal("Enabled with stageTimings off")
	}
	tl.Stage("merge", "", 50*time.Millisecond, telemetry.StageContext{})
	now = now.Add(10 * time.Second)
	if s, ok := tl.Summarize(telemetry.Gauges{}); ok || len(s.Stages) != 0 {
		t.Errorf("a stage was recorded with the timings off: %+v", s)
	}
	on := telemetry.New(telemetry.Settings{StageTimings: true}, func() time.Time { return now }, io.Discard)
	if !on.Enabled() {
		t.Error("Enabled false with stageTimings on")
	}
}

func TestTheSummaryOfOneWindow(t *testing.T) {
	now := time.Unix(2_000_000, 0)
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SlowStage: time.Second}, func() time.Time { return now }, io.Discard)
	now = now.Add(10 * time.Second)
	if _, ok := tl.Summarize(telemetry.Gauges{}); ok {
		t.Fatal("a window without traffic gives a summary")
	}

	for i := 1; i <= 100; i++ {
		tl.Stage("broadcast", "", time.Duration(i)*time.Millisecond, telemetry.StageContext{})
	}
	tl.Stage("catchup", "full", 2*time.Millisecond, telemetry.StageContext{})
	tl.Stage("persist_wait", "", 2*time.Second, telemetry.StageContext{})
	tl.MessageIn("commit", 5120)
	for i := 0; i < 20; i++ {
		tl.FrameOut("ack", 512)
	}
	tl.CommitApplied("m-busy")
	tl.CommitApplied("m-busy")
	tl.CommitApplied("m-quiet")
	tl.Heartbeat("pong")
	tl.Heartbeat("skipped_backlog")
	tl.Heartbeat("skipped_backlog")
	tl.Heartbeat("terminated")
	tl.SocketClosed("4007", "server", false)
	tl.SocketClosed("1000", "client", false)
	tl.SocketClosed("1006", "transport", true)
	now = now.Add(10 * time.Second)
	s, ok := tl.Summarize(telemetry.Gauges{Connections: 5, Sockets: map[string]int{"ok": 5}})
	if !ok {
		t.Fatal("a window with traffic gives no summary")
	}
	if !near(s.WindowS, 10) {
		t.Errorf("windowS %v, want 10", s.WindowS)
	}
	b, found := s.Stages["broadcast"]
	if !found {
		t.Fatalf("no broadcast stage in %v", s.Stages)
	}
	if b.N != 100 || !near(b.P50ms, 51) || !near(b.P95ms, 96) || !near(b.Maxms, 100) || !near(b.Busy, 0.505) {
		t.Errorf("broadcast = %+v, want n 100, p50 51, p95 96, max 100, busy 0.505 (5.05 s of 10)", b)
	}
	if c, found := s.Stages["catchup:full"]; !found || c.N != 1 || !near(c.Maxms, 2) {
		t.Errorf("catchup:full = %+v (found %v), want n 1, max 2 ms (the kind suffixes the stage name)", c, found)
	}
	if p, found := s.Stages["persist_wait"]; !found || p.N != 1 || !near(p.Busy, 0.2) {
		t.Errorf("persist_wait = %+v (found %v), want n 1, busy 0.2", p, found)
	}
	if s.Connections != 5 || s.Sockets["ok"] != 5 {
		t.Errorf("gauges %+v, want connections 5 and sockets ok 5", s.Gauges)
	}
	if len(s.TopMeetings) != 2 || s.TopMeetings[0] != (telemetry.MeetingCommits{MeetingID: "m-busy", Commits: 2}) ||
		s.TopMeetings[1] != (telemetry.MeetingCommits{MeetingID: "m-quiet", Commits: 1}) {
		t.Errorf("topMeetings %v, want m-busy 2 then m-quiet 1", s.TopMeetings)
	}
	if !near(s.MessagesPerS, 0.1) {
		t.Errorf("messagesPerS %v, want 0.1", s.MessagesPerS)
	}
	if !near(s.KbInPerS, 0.5) {
		t.Errorf("kbInPerS %v, want 0.5 (5120 bytes in 10 s)", s.KbInPerS)
	}
	if !near(s.FramesOutPerS, 2) {
		t.Errorf("framesOutPerS %v, want 2", s.FramesOutPerS)
	}
	if !near(s.KbOutPerS, 1) {
		t.Errorf("kbOutPerS %v, want 1 (20 x 512 bytes in 10 s)", s.KbOutPerS)
	}
	// persist_wait is waiting, so it is not part of the stages' busy share; the catchup's 0.2 ms
	// rounds away.
	if !near(s.StagesBusy, 0.505) {
		t.Errorf("stagesBusy %v, want 0.505", s.StagesBusy)
	}
	if s.CPUUtil < 0 || s.CPUUtil > 1 {
		t.Errorf("cpuUtil %v, want within 0..1", s.CPUUtil)
	}
	if want := math.Max(0, s.CPUUtil-s.StagesBusy); math.Abs(s.UnattributedBusy-want) > 0.002 || s.UnattributedBusy < 0 {
		t.Errorf("unattributedBusy %v, want max(0, cpuUtil - stagesBusy) = %v", s.UnattributedBusy, want)
	}
	if s.SchedLatencyMs.P50 < 0 || s.SchedLatencyMs.P99 < s.SchedLatencyMs.P50 || s.SchedLatencyMs.Max < s.SchedLatencyMs.P99 {
		t.Errorf("schedLatencyMs %+v, want 0 <= p50 <= p99 <= max", s.SchedLatencyMs)
	}
	if s.Heartbeat["skipped_backlog"] != 2 || s.Heartbeat["terminated"] != 1 {
		t.Errorf("heartbeat %v, want skipped_backlog 2 and terminated 1", s.Heartbeat)
	}
	if _, has := s.Heartbeat["pong"]; has {
		t.Errorf("heartbeat %v counts pong; the Node window counts only skipped_backlog and terminated", s.Heartbeat)
	}
	if s.Closes["4007"] != 1 || s.Closes["1000"] != 1 || s.Closes["1006"] != 1 || len(s.Closes) != 3 {
		t.Errorf("closes %v, want 4007, 1000 and 1006 once each", s.Closes)
	}

	// The window starts over: the rates of the next one count only its traffic, and an idle one
	// is not written.
	for i := 0; i < 10; i++ {
		tl.FrameOut("elements", 1024)
	}
	tl.MessageIn("preview", 100)
	now = now.Add(10 * time.Second)
	s2, ok := tl.Summarize(telemetry.Gauges{})
	if !ok {
		t.Fatal("the second window had traffic")
	}
	if !near(s2.FramesOutPerS, 1) || !near(s2.KbOutPerS, 1) || len(s2.Stages) != 0 || len(s2.TopMeetings) != 0 || len(s2.Closes) != 0 {
		t.Errorf("second window %+v, want framesOutPerS 1, kbOutPerS 1 and no stages, meetings or closes", s2)
	}
	now = now.Add(10 * time.Second)
	if _, ok := tl.Summarize(telemetry.Gauges{}); ok {
		t.Error("an idle window gives a summary")
	}
}

func TestTheHooksFeedTheMetricsFamilies(t *testing.T) {
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SlowStage: time.Second}, time.Now, io.Discard)
	before := map[string]float64{}
	lines := []string{
		`wb_stage_seconds_count{stage="broadcast"}`,
		`wb_stage_seconds_count{kind="since",stage="catchup"}`,
		`wb_messages_in_total{type="commit"}`,
		`wb_bytes_in_total{type="other"}`,
		`wb_frames_out_total{kind="batch"}`,
		`wb_bytes_out_total{kind="batch"}`,
		`wb_heartbeat_total{outcome="skipped_backlog"}`,
		`wb_socket_closes_total{by="transport",code="1006"}`,
		`wb_close_total{by="heartbeat",code="1006"}`,
		`wb_close_total{by="server",code="4007"}`,
	}
	for _, l := range lines {
		before[l] = pageValue(t, l)
	}
	tl.Stage("broadcast", "", 3*time.Millisecond, telemetry.StageContext{})
	tl.Stage("catchup", "since", 3*time.Millisecond, telemetry.StageContext{})
	tl.MessageIn("commit", 240)
	tl.MessageIn("other", 3)
	tl.FrameOut("batch", 777)
	tl.Heartbeat("skipped_backlog")
	tl.SocketClosed("1006", "transport", true)
	tl.SocketClosed("4007", "server", false)
	want := map[string]float64{
		lines[0]: 1, lines[1]: 1, lines[2]: 1, lines[3]: 3, lines[4]: 1, lines[5]: 777, lines[6]: 1, lines[7]: 1, lines[8]: 1, lines[9]: 1,
	}
	for _, l := range lines {
		if d := pageValue(t, l) - before[l]; d != want[l] {
			t.Errorf("%s grew by %v, want %v", l, d, want[l])
		}
	}
	// wb_close_total says heartbeat where wb_socket_closes_total says transport, when the heartbeat
	// cut the socket; a client close is client on both.
	if d := pageValue(t, `wb_close_total{by="transport",code="1006"}`); d != 0 {
		t.Errorf("wb_close_total{by=transport} = %v; the heartbeat cut is by=heartbeat there", d)
	}
}

func TestASlowStageIsLoggedOncePerFiveSeconds(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	var out syncBuffer
	var logged syncBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logged, nil)))
	defer slog.SetDefault(previous)
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SlowStage: 10 * time.Millisecond}, func() time.Time { return now }, &out)
	tl.Stage("broadcast", "", 50*time.Millisecond, telemetry.StageContext{MeetingID: "m-1", PageID: "p/1", Seq: 7, Recipients: 100})
	tl.Stage("broadcast", "", 60*time.Millisecond, telemetry.StageContext{})
	tl.Stage("broadcast", "", 70*time.Millisecond, telemetry.StageContext{})
	tl.Stage("merge", "", time.Millisecond, telemetry.StageContext{}) // under the threshold
	now = now.Add(5001 * time.Millisecond)
	tl.Stage("broadcast", "", 80*time.Millisecond, telemetry.StageContext{})

	var lines []string
	for _, l := range strings.Split(out.String()+"\n"+logged.String(), "\n") {
		if strings.Contains(l, "slow stage") {
			lines = append(lines, l)
		}
	}
	if len(lines) != 2 {
		t.Fatalf("%d slow stage lines, want 2 (one, then one after 5 s with the suppressed count):\n%s", len(lines), strings.Join(lines, "\n"))
	}
	if !strings.Contains(lines[0], "WARN") || !strings.Contains(lines[0], "broadcast") || !strings.Contains(lines[0], "m-1") || !strings.Contains(lines[0], "100") {
		t.Errorf("first line %q, want a WARN naming the stage, the meeting and the recipients", lines[0])
	}
	if !regexp.MustCompile(`suppressedSinceLast["=: ]+2`).MatchString(lines[1]) {
		t.Errorf("second line %q, want suppressedSinceLast 2", lines[1])
	}
	if strings.Contains(lines[0], "suppressedSinceLast") {
		t.Errorf("first line %q carries a suppressed count", lines[0])
	}
}

// TestASlowStageThresholdOfZeroLogsEveryStage: telemetry.ts compares seconds*1000 >= slowStageMs,
// so slowStageMs 0 logs a WARN for any stage (still one per stage every 5 s).
func TestASlowStageThresholdOfZeroLogsEveryStage(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	var logged syncBuffer
	previous := slog.Default()
	slog.SetDefault(slog.New(slog.NewJSONHandler(&logged, nil)))
	defer slog.SetDefault(previous)
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SlowStage: 0}, func() time.Time { return now }, io.Discard)
	tl.Stage("merge", "", 0, telemetry.StageContext{})
	tl.Stage("parse", "", time.Microsecond, telemetry.StageContext{})
	n := strings.Count(logged.String(), "slow stage")
	if n != 2 {
		t.Fatalf("%d slow stage lines with slowStageMs 0, want 2 (one per stage):\n%s", n, logged.String())
	}
}

// summaryKeys are the fields of the Node line in its order, elu and loopDelayMs renamed, no
// libuvBusy (readout.py reads cpuUtil and schedLatencyMs for V-B).
var summaryKeys = []string{
	"windowS", "cpuUtil", "schedLatencyMs", "messagesPerS", "framesOutPerS", "kbOutPerS", "kbInPerS",
	"connections", "boards", "elements", "writeQueueRows", "socketBufferedMaxKb", "sockets",
	"heartbeat", "closes", "topMeetings", "stages", "stagesBusy", "unattributedBusy",
}

// topLevelKeys are the keys of one JSON object in the order written.
func topLevelKeys(t *testing.T, text string) []string {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(text))
	var keys []string
	depth := 0
	expectKey := false
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("summary JSON: %v", err)
		}
		switch v := tok.(type) {
		case json.Delim:
			switch v {
			case '{', '[':
				depth++
				expectKey = v == '{' && depth == 1
			case '}', ']':
				depth--
				expectKey = depth == 1
			}
			continue
		case string:
			if depth == 1 && expectKey {
				keys = append(keys, v)
				expectKey = false
				continue
			}
		}
		if depth == 1 {
			expectKey = true
		}
	}
	return keys
}

var summaryLine = regexp.MustCompile(`^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z) INFO \[telemetry\] summary (\{.*\})$`)

func TestRunWritesTheSummaryLineInTheNodeFormat(t *testing.T) {
	base := time.Date(2026, 10, 26, 13, 25, 0, 0, time.UTC)
	start := time.Now()
	clock := func() time.Time { return base.Add(time.Since(start)) }
	var out syncBuffer
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SummaryInterval: 40 * time.Millisecond, SlowStage: time.Second}, clock, &out)
	tl.MessageIn("commit", 2048)
	tl.Stage("merge", "", time.Millisecond, telemetry.StageContext{})
	tl.CommitApplied("m-1")
	gauges := func() telemetry.Gauges {
		return telemetry.Gauges{Connections: 7, Boards: 2, Elements: 30, WriteQueueRows: 1, SocketBufferedMaxKb: 4, Sockets: map[string]int{"ok": 6, "congested": 1, "dead": 0}}
	}
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	if err := tl.Run(ctx, gauges); err != nil && err != context.DeadlineExceeded && err != context.Canceled {
		t.Fatalf("Run: %v", err)
	}

	var lines []string
	for _, l := range strings.Split(out.String(), "\n") {
		if strings.Contains(l, " summary ") {
			lines = append(lines, l)
		}
	}
	// One window had traffic; the ones after it were idle and are not written.
	if len(lines) != 1 {
		t.Fatalf("%d summary lines in 400 ms with one window of traffic, want 1:\n%s", len(lines), out.String())
	}
	m := summaryLine.FindStringSubmatch(lines[0])
	if m == nil {
		t.Fatalf("line %q is not `<ISO time> INFO [telemetry] summary {json}`", lines[0])
	}
	if !strings.HasPrefix(m[1], "2026-10-26T13:25:0") {
		t.Errorf("the line is stamped %s, want the clock's time", m[1])
	}
	var j map[string]any
	if err := json.Unmarshal([]byte(strings.SplitN(lines[0], " summary ", 2)[1]), &j); err != nil {
		t.Fatalf("the JSON after ` summary `, as readout.py splits it: %v", err)
	}
	for _, k := range summaryKeys {
		if _, ok := j[k]; !ok {
			t.Errorf("summary without %s", k)
		}
	}
	for _, k := range []string{"elu", "loopDelayMs", "libuvBusy"} {
		if _, ok := j[k]; ok {
			t.Errorf("summary carries the Node field %s", k)
		}
	}
	if got := topLevelKeys(t, m[2]); strings.Join(got, ",") != strings.Join(summaryKeys, ",") {
		t.Errorf("field order\n got  %v\n want %v", got, summaryKeys)
	}
	lat, _ := j["schedLatencyMs"].(map[string]any)
	for _, k := range []string{"p50", "p99", "max"} {
		if _, ok := lat[k].(float64); !ok {
			t.Errorf("schedLatencyMs %v without a numeric %s", j["schedLatencyMs"], k)
		}
	}
	if v, _ := j["cpuUtil"].(float64); v < 0 || v > 1 {
		t.Errorf("cpuUtil %v, want within 0..1", j["cpuUtil"])
	}
	if v, _ := j["connections"].(float64); v != 7 {
		t.Errorf("connections %v, want the gauges' 7", j["connections"])
	}
	sockets, _ := j["sockets"].(map[string]any)
	if v, _ := sockets["congested"].(float64); v != 1 {
		t.Errorf("sockets %v, want the gauges' congested 1", j["sockets"])
	}
	if v, _ := j["messagesPerS"].(float64); v <= 0 {
		t.Errorf("messagesPerS %v, want above 0 for the window with the message", j["messagesPerS"])
	}
	stages, _ := j["stages"].(map[string]any)
	if _, ok := stages["merge"]; !ok {
		t.Errorf("stages %v, want merge", j["stages"])
	}
	top, _ := j["topMeetings"].([]any)
	if len(top) != 1 {
		t.Errorf("topMeetings %v, want m-1 alone", j["topMeetings"])
	}
}

func TestRunWithoutAnIntervalWaitsForTheContext(t *testing.T) {
	tl := telemetry.New(telemetry.Settings{StageTimings: true}, time.Now, io.Discard)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- tl.Run(ctx, func() telemetry.Gauges { return telemetry.Gauges{} }) }()
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("Run did not return after the context ended")
	}
}

func TestTheHooksAreSafeForConcurrentUse(t *testing.T) {
	now := time.Unix(3_000_000, 0)
	var mu sync.Mutex
	clock := func() time.Time {
		mu.Lock()
		defer mu.Unlock()
		return now
	}
	tl := telemetry.New(telemetry.Settings{StageTimings: true, SlowStage: time.Hour}, clock, io.Discard)
	var wg sync.WaitGroup
	for g := 0; g < 8; g++ {
		wg.Add(1)
		go func(g int) {
			defer wg.Done()
			for i := 0; i < 1000; i++ {
				tl.Stage("merge", "", time.Duration(i%50+1)*time.Microsecond, telemetry.StageContext{})
				tl.MessageIn("commit", 100)
				tl.FrameOut("ack", 50)
				tl.CommitApplied("m-" + strconv.Itoa(g))
				if i%100 == 0 {
					tl.Heartbeat("pong")
					tl.SocketClosed("1000", "client", false)
				}
			}
		}(g)
	}
	wg.Wait()
	mu.Lock()
	now = now.Add(10 * time.Second)
	mu.Unlock()
	s, ok := tl.Summarize(telemetry.Gauges{})
	if !ok {
		t.Fatal("no summary")
	}
	if s.Stages["merge"].N != 8000 {
		t.Errorf("merge n %d, want 8000", s.Stages["merge"].N)
	}
	if !near(s.MessagesPerS, 800) {
		t.Errorf("messagesPerS %v, want 800", s.MessagesPerS)
	}
	if len(s.TopMeetings) != 3 {
		t.Errorf("topMeetings %v, want the three busiest", s.TopMeetings)
	}
	if s.Closes["1000"] != 80 {
		t.Errorf("closes %v, want 1000: 80", s.Closes)
	}
}

func TestCPUUtilIsTheCPUShareOfTheProcsOverTheWindow(t *testing.T) {
	t0 := time.Unix(100, 0)
	before := telemetry.RuntimeSample{At: t0, CPUSeconds: 10}
	after := telemetry.RuntimeSample{At: t0.Add(10 * time.Second), CPUSeconds: 12}
	if got := telemetry.CPUUtil(before, after, 4); !near(got, 0.05) {
		t.Errorf("2 s of CPU in 10 s on 4 procs: %v, want 0.05", got)
	}
	if got := telemetry.CPUUtil(before, after, 1); !near(got, 0.2) {
		t.Errorf("2 s of CPU in 10 s on 1 proc: %v, want 0.2", got)
	}
	if got := telemetry.CPUUtil(before, before, 4); got != 0 {
		t.Errorf("no elapsed time: %v, want 0, not a division by zero", got)
	}
	if got := telemetry.CPUUtil(after, before, 4); got != 0 {
		t.Errorf("samples out of order: %v, want 0", got)
	}
}

func TestSchedLatencyFromTheCumulativeHistogram(t *testing.T) {
	// /sched/latencies:seconds: Buckets are the boundaries (len(Counts)+1, the first -Inf and the
	// last +Inf), Counts[i] the samples in [Buckets[i], Buckets[i+1]); a bucket's upper bound stands
	// for its samples. The counts are cumulative since the start: the window is the difference.
	buckets := []float64{math.Inf(-1), 0.0001, 0.001, 0.01, math.Inf(1)}
	before := telemetry.RuntimeSample{At: time.Unix(0, 0), SchedCounts: []uint64{10, 5, 0, 0}, SchedBuckets: buckets}
	after := telemetry.RuntimeSample{At: time.Unix(10, 0), SchedCounts: []uint64{60, 50, 5, 0}, SchedBuckets: buckets}
	got := telemetry.SchedLatency(before, after)
	// 100 samples in the window: 50 of 0.1 ms, 45 of 1 ms, 5 of 10 ms.
	if !near(got.P50, 1) || !near(got.P99, 10) || !near(got.Max, 10) {
		t.Errorf("SchedLatency = %+v, want p50 1 ms, p99 10 ms, max 10 ms", got)
	}
	if got := telemetry.SchedLatency(before, before); got != (telemetry.Latency{}) {
		t.Errorf("an empty window gives %+v, want zeros", got)
	}
	only := telemetry.RuntimeSample{At: time.Unix(20, 0), SchedCounts: []uint64{60, 50, 5, 0}, SchedBuckets: buckets}
	first := telemetry.RuntimeSample{At: time.Unix(10, 0), SchedCounts: []uint64{60, 48, 5, 0}, SchedBuckets: buckets}
	if got := telemetry.SchedLatency(first, only); !near(got.P50, 1) || !near(got.Max, 1) {
		t.Errorf("two samples of 1 ms: %+v, want p50 1, max 1", got)
	}
}

func TestReadRuntimeReadsTheProcessCPUAndTheSchedulerHistogram(t *testing.T) {
	now := time.Now()
	s1 := telemetry.ReadRuntime(now)
	if !s1.At.Equal(now) {
		t.Errorf("At %v, want %v", s1.At, now)
	}
	if len(s1.SchedBuckets) == 0 || len(s1.SchedBuckets) != len(s1.SchedCounts)+1 {
		t.Fatalf("%d buckets for %d counts, want len(counts)+1 boundaries", len(s1.SchedBuckets), len(s1.SchedCounts))
	}
	if !math.IsInf(s1.SchedBuckets[0], -1) || !math.IsInf(s1.SchedBuckets[len(s1.SchedBuckets)-1], 1) {
		t.Errorf("boundaries %v .. %v, want -Inf .. +Inf as runtime/metrics gives them", s1.SchedBuckets[0], s1.SchedBuckets[len(s1.SchedBuckets)-1])
	}
	// Burn some CPU and let the scheduler run goroutines, then read again.
	deadline := time.Now().Add(60 * time.Millisecond)
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			x := 0
			for time.Now().Before(deadline) {
				x++
				if x%1000 == 0 {
					runtime.Gosched()
				}
			}
		}()
	}
	wg.Wait()
	s2 := telemetry.ReadRuntime(time.Now())
	if s2.CPUSeconds <= s1.CPUSeconds || s1.CPUSeconds < 0 {
		t.Errorf("CPUSeconds %v then %v, want a growing process CPU time", s1.CPUSeconds, s2.CPUSeconds)
	}
	var n1, n2 uint64
	for i := range s1.SchedCounts {
		n1 += s1.SchedCounts[i]
		n2 += s2.SchedCounts[i]
	}
	if n2 <= n1 {
		t.Errorf("scheduler latency samples %d then %d, want more after the goroutines ran", n1, n2)
	}
	if u := telemetry.CPUUtil(s1, s2, runtime.GOMAXPROCS(0)); u <= 0 {
		t.Errorf("CPUUtil of a busy window %v, want above 0", u)
	}
	if l := telemetry.SchedLatency(s1, s2); l.Max < l.P99 || l.P99 < l.P50 || l.P50 < 0 {
		t.Errorf("SchedLatency of a busy window %+v, want 0 <= p50 <= p99 <= max", l)
	}
}
