package telemetry

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"math"
	"math/rand/v2"
	"runtime"
	"slices"
	"sort"
	"strings"
	"time"

	"github.com/prometheus/client_golang/prometheus"

	"bbb-whiteboard-server2/internal/metrics"
)

const (
	// slowLogInterval is SLOW_LOG_INTERVAL_MS of telemetry.ts.
	slowLogInterval = 5 * time.Second
	// windowSampleCap is WINDOW_SAMPLE_CAP of telemetry.ts.
	windowSampleCap = 20000
	// topMeetings is how many meetings the summary names.
	topMeetings = 3
)

var (
	messageTypes = map[string]bool{"hello": true, "subscribe": true, "commit": true, "clearPage": true, "preview": true}
	// frameKinds are FRAME_KINDS of telemetry.ts.
	frameKinds = map[string]string{
		"ack": "ack", "elements": "elements", "preview": "preview", "previews": "previews", "page": "page", "error": "error",
		"welcome": "welcome", "permissions": "permissions", "batch": "batch",
	}
)

// The children of the fixed label sets, resolved once (the hot paths never hash label values).
var (
	messagesIn = children(metrics.MessagesIn, "hello", "subscribe", "commit", "clearPage", "preview", "other")
	bytesIn    = children(metrics.BytesIn, "hello", "subscribe", "commit", "clearPage", "preview", "other")
	framesOut  = children(metrics.FramesOut, "ack", "elements", "preview", "previews", "page", "error", "welcome", "permissions", "batch", "other")
	bytesOut   = children(metrics.BytesOut, "ack", "elements", "preview", "previews", "page", "error", "welcome", "permissions", "batch", "other")
	heartbeats = children(metrics.Heartbeats, "pong", "alive_by_message", "skipped_backlog", "terminated")
)

func children(v *prometheus.CounterVec, values ...string) map[string]prometheus.Counter {
	m := make(map[string]prometheus.Counter, len(values))
	for _, value := range values {
		m[value] = v.WithLabelValues(value)
	}
	return m
}

// stageTotal is the count, sum and max of one stage name in the window.
type stageTotal struct {
	count    int
	sum, max float64
}

// window is the Window class of telemetry.ts: stage samples by name (stage, or stage:kind), the
// commits by meeting, messages in, heartbeat and close counts.
type window struct {
	samples    map[string][]float64
	totals     map[string]*stageTotal
	order      []string
	commits    map[string]int
	meetings   []string
	messagesIn int
	heartbeat  map[string]int
	closes     map[string]int
}

func newWindow() *window {
	return &window{
		samples:   map[string][]float64{},
		totals:    map[string]*stageTotal{},
		commits:   map[string]int{},
		heartbeat: map[string]int{"skipped_backlog": 0, "terminated": 0},
		closes:    map[string]int{},
	}
}

func (w *window) add(name string, seconds float64) {
	t := w.totals[name]
	if t == nil {
		t = &stageTotal{}
		w.totals[name] = t
		w.order = append(w.order, name)
	}
	t.count++
	t.sum += seconds
	t.max = math.Max(t.max, seconds)
	list := w.samples[name]
	// Past the cap a random sample is replaced, so the quantiles still describe the whole window.
	if len(list) < windowSampleCap {
		w.samples[name] = append(list, seconds)
	} else {
		list[rand.IntN(windowSampleCap)] = seconds
	}
}

// New writes its summary lines to out; now is the clock (time.Now in production).
func New(s Settings, now func() time.Time, out io.Writer) *Telemetry {
	if now == nil {
		now = time.Now
	}
	if out == nil {
		out = io.Discard
	}
	start := now()
	return &Telemetry{
		settings:    s,
		now:         now,
		out:         out,
		window:      newWindow(),
		windowStart: start,
		runtimeAt:   ReadRuntime(start),
		lastSlowLog: map[string]time.Time{},
		suppressed:  map[string]int{},
	}
}

// Enabled is telemetry.stageTimings.
func (t *Telemetry) Enabled() bool { return t.settings.StageTimings }

// Stage records one stage of one message: wb_stage_seconds{stage[,kind]}, the window, the slow stage
// WARN. kind is "" except for catchup (full, since). Nothing is recorded with stage timings off.
func (t *Telemetry) Stage(stage, kind string, d time.Duration, ctx StageContext) {
	if !t.settings.StageTimings {
		return
	}
	seconds := d.Seconds()
	metrics.StageSeconds.With(stage, kind).Observe(seconds)
	name := stage
	if kind != "" {
		name = stage + ":" + kind
	}
	t.mu.Lock()
	t.window.add(name, seconds)
	t.mu.Unlock()
	// seconds*1000 >= slowStageMs of telemetry.ts: 0 logs every stage (one per stage every 5 s).
	if d >= t.settings.SlowStage {
		t.slow(stage, d, ctx)
	}
}

// slow logs one WARN per stage every 5 s, with how many were suppressed since the last one.
func (t *Telemetry) slow(stage string, d time.Duration, ctx StageContext) {
	now := t.now()
	t.mu.Lock()
	last, logged := t.lastSlowLog[stage]
	if logged && now.Sub(last) < slowLogInterval {
		t.suppressed[stage]++
		t.mu.Unlock()
		return
	}
	t.lastSlowLog[stage] = now
	suppressed := t.suppressed[stage]
	delete(t.suppressed, stage)
	t.mu.Unlock()
	attrs := []any{"stage", stage, "ms", math.Round(d.Seconds()*10000) / 10}
	if ctx.MeetingID != "" {
		attrs = append(attrs, "meetingId", ctx.MeetingID)
	}
	if ctx.PageID != "" {
		attrs = append(attrs, "pageId", ctx.PageID)
	}
	if ctx.Seq != 0 {
		attrs = append(attrs, "seq", ctx.Seq)
	}
	if ctx.Changes != 0 {
		attrs = append(attrs, "changes", ctx.Changes)
	}
	if ctx.Recipients != 0 {
		attrs = append(attrs, "recipients", ctx.Recipients)
	}
	if suppressed > 0 {
		attrs = append(attrs, "suppressedSinceLast", suppressed)
	}
	slog.Default().Warn("slow stage", attrs...)
}

// MessageIn counts a message received: wb_messages_in_total and wb_bytes_in_total by MessageType(t),
// and the window's message rate.
func (t *Telemetry) MessageIn(msgType string, bytes int) {
	label := MessageType(msgType)
	messagesIn[label].Inc()
	bytesIn[label].Add(float64(bytes))
	t.bytesIn.Add(int64(bytes))
	t.mu.Lock()
	t.window.messagesIn++
	t.mu.Unlock()
}

// FrameOut counts one text written to a socket: wb_frames_out_total and wb_bytes_out_total by kind
// (FrameKind of the text, or "batch" for an envelope). A kind outside FRAME_KINDS counts as other.
func (t *Telemetry) FrameOut(kind string, bytes int) {
	if frameKinds[kind] == "" {
		kind = "other"
	}
	framesOut[kind].Inc()
	bytesOut[kind].Add(float64(bytes))
	t.framesOut.Add(1)
	t.bytesOut.Add(int64(bytes))
}

// Heartbeat counts one heartbeat outcome (pong, alive_by_message, skipped_backlog, terminated).
func (t *Telemetry) Heartbeat(outcome string) {
	c, ok := heartbeats[outcome]
	if !ok {
		return
	}
	c.Inc()
	if outcome == "skipped_backlog" || outcome == "terminated" {
		t.mu.Lock()
		t.window.heartbeat[outcome]++
		t.mu.Unlock()
	}
}

// SocketClosed counts a closed socket: wb_socket_closes_total{code,by} (by server, client,
// transport), wb_close_total{code,by} and the window's closes. code is lifecycle.CodeLabel of the
// close code. wb_close_total knows server, client and heartbeat: a close the heartbeat decided is
// heartbeat whoever sent it, and a transport loss without it is the client's (the peer went away).
func (t *Telemetry) SocketClosed(code, by string, byHeartbeat bool) {
	metrics.Closes.WithLabelValues(code, by).Inc()
	closeBy := by
	switch {
	case byHeartbeat:
		closeBy = "heartbeat"
	case by == "transport":
		closeBy = "client"
	}
	metrics.CloseTotal.WithLabelValues(code, closeBy).Inc()
	t.mu.Lock()
	t.window.closes[code]++
	t.mu.Unlock()
}

// CommitApplied counts one applied commit of a meeting for topMeetings.
func (t *Telemetry) CommitApplied(meetingID string) {
	t.mu.Lock()
	if _, seen := t.window.commits[meetingID]; !seen {
		t.window.meetings = append(t.window.meetings, meetingID)
	}
	t.window.commits[meetingID]++
	t.mu.Unlock()
}

// round is Math.round(v * 1000) / 1000 (half up, as JavaScript rounds).
func round(v float64) float64 { return math.Floor(v*1000+0.5) / 1000 }

// Summarize closes the current window and starts a new one; the summary, and true when the window
// had traffic (only then is the line written by Run).
func (t *Telemetry) Summarize(g Gauges) (Summary, bool) {
	now := t.now()
	rt := ReadRuntime(now)
	framesOut, bytesOut, bytesIn := t.framesOut.Load(), t.bytesOut.Load(), t.bytesIn.Load()

	t.mu.Lock()
	w := t.window
	start, before, at := t.windowStart, t.runtimeAt, t.countsAtWindow
	t.window = newWindow()
	t.windowStart = now
	t.runtimeAt = rt
	t.countsAtWindow = [3]int64{framesOut, bytesOut, bytesIn}
	t.mu.Unlock()

	elapsed := math.Max(0.001, now.Sub(start).Seconds())
	cpu := CPUUtil(before, rt, runtime.GOMAXPROCS(0))
	stages := make(map[string]StageSummary, len(w.totals))
	stagesBusy := 0.0
	for _, name := range w.order {
		total := w.totals[name]
		sorted := slices.Clone(w.samples[name])
		sort.Float64s(sorted)
		stages[name] = StageSummary{
			N:     total.count,
			P50ms: round(Quantile(sorted, 0.5) * 1000),
			P95ms: round(Quantile(sorted, 0.95) * 1000),
			Maxms: round(total.max * 1000),
			Busy:  round(total.sum / elapsed),
		}
		// Waiting is not busy time.
		if !strings.HasPrefix(name, "persist_wait") {
			stagesBusy += total.sum / elapsed
		}
	}
	top := make([]MeetingCommits, 0, len(w.meetings))
	for _, m := range w.meetings {
		top = append(top, MeetingCommits{MeetingID: m, Commits: w.commits[m]})
	}
	sort.SliceStable(top, func(i, j int) bool { return top[i].Commits > top[j].Commits })
	if len(top) > topMeetings {
		top = top[:topMeetings]
	}
	if g.Sockets == nil {
		g.Sockets = map[string]int{}
	}
	sched := SchedLatency(before, rt)
	s := Summary{
		WindowS:        round(elapsed),
		CPUUtil:        round(cpu),
		SchedLatencyMs: Latency{P50: round(sched.P50), P99: round(sched.P99), Max: round(sched.Max)},
		MessagesPerS:   round(float64(w.messagesIn) / elapsed),
		FramesOutPerS:  round(float64(framesOut-at[0]) / elapsed),
		KbOutPerS:      round(float64(bytesOut-at[1]) / 1024 / elapsed),
		KbInPerS:       round(float64(bytesIn-at[2]) / 1024 / elapsed),
		Gauges:         g,
		Heartbeat:      w.heartbeat,
		Closes:         w.closes,
		TopMeetings:    top,
		Stages:         stages,
		StagesBusy:     round(stagesBusy),
		// Busy time no stage accounts for (socket reads and writes, compression, the drivers, GC).
		UnattributedBusy: round(math.Max(0, cpu-stagesBusy)),
	}
	traffic := w.messagesIn > 0 || len(w.totals) > 0
	return s, traffic
}

// SetTag sets the tag of the summary line: a child of a cluster tags it with its worker
// ("p0/telemetry"); the single process keeps "telemetry".
func (t *Telemetry) SetTag(tag string) { t.tag.Store(tag) }

func (t *Telemetry) tagOf() string {
	if tag, ok := t.tag.Load().(string); ok && tag != "" {
		return tag
	}
	return "telemetry"
}

// line is the summary in the Node logger's format: `<ISO time> INFO [<tag>] summary {json}`.
func line(at time.Time, tag string, s Summary) []byte {
	var b bytes.Buffer
	b.WriteString(at.UTC().Format("2006-01-02T15:04:05.000Z"))
	b.WriteString(" INFO [")
	b.WriteString(tag)
	b.WriteString("] summary ")
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s) // ends the line with \n
	return b.Bytes()
}

// Run writes a summary line every SummaryInterval (none when it is 0) until ctx is done.
func (t *Telemetry) Run(ctx context.Context, gauges func() Gauges) error {
	if t.settings.SummaryInterval <= 0 {
		<-ctx.Done()
		return ctx.Err()
	}
	ticker := time.NewTicker(t.settings.SummaryInterval)
	defer ticker.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
			var g Gauges
			if gauges != nil {
				g = gauges()
			}
			if s, ok := t.Summarize(g); ok {
				_, _ = t.out.Write(line(t.now(), t.tagOf(), s))
			}
		}
	}
}

// Quantile is the value at quantile q of a sorted list (sorted[min(n-1, floor(n*q))]), 0 when empty.
func Quantile(sorted []float64, q float64) float64 {
	n := len(sorted)
	if n == 0 {
		return 0
	}
	return sorted[min(n-1, int(math.Floor(float64(n)*q)))]
}

// FrameKind is the kind of an outgoing text from its {"t":"..." prefix: ack, elements, preview,
// previews, page, error, welcome, permissions, batch, else other.
func FrameKind(text []byte) string {
	const prefix = `{"t":"`
	if !bytes.HasPrefix(text, []byte(prefix)) {
		return "other"
	}
	rest := text[len(prefix):]
	end := bytes.IndexByte(rest, '"')
	if end < 0 {
		return "other"
	}
	if kind, ok := frameKinds[string(rest[:end])]; ok {
		return kind
	}
	return "other"
}

// MessageType is the type label of a received message: hello, subscribe, commit, clearPage, preview,
// else other.
func MessageType(t string) string {
	if messageTypes[t] {
		return t
	}
	return "other"
}
