package main

// observability (B4B5-SPEC section 2 items 1 to 3): GET /metrics in the text format with the build
// info and the sources, /debug/pprof/ served on the loopback listener only, every other request to
// the loopback routes, and the summary loop writing the [telemetry] summary line.

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"regexp"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

type lockedBuffer struct {
	mu  sync.Mutex
	buf strings.Builder
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

func defaultConfig(t *testing.T) *config.Config {
	t.Helper()
	cfg, err := config.Parse(config.DefaultYAML, nil)
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

// next is the loopback handler behind the observability routes; it answers 418 "next" so a request
// that reached it is told apart from one the wrapper served.
func next() (http.Handler, *[]string) {
	var seen []string
	var mu sync.Mutex
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		seen = append(seen, r.Method+" "+r.URL.Path)
		mu.Unlock()
		w.WriteHeader(http.StatusTeapot)
		_, _ = io.WriteString(w, "next")
	}), &seen
}

func get(h http.Handler, path, remote string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(http.MethodGet, path, nil)
	req.RemoteAddr = remote
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestObservabilityRoutes(t *testing.T) {
	version, commit = "test-1.2.3", "abc1234"
	defer func() { version, commit = "unknown", "unknown" }()
	cfg := defaultConfig(t)
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	sockets := metrics.SocketCensus{Open: 3, Legacy: 1, QueuedBytes: 4096}
	sockets.ByTierState[0][0] = 2 // editor ok
	sockets.ByTierState[1][1] = 1 // viewer congested
	obs := observability(cfg, log, io.Discard, metrics.Sources{
		Sockets: func() metrics.SocketCensus { return sockets },
		Meetings: func() metrics.MeetingCensus {
			return metrics.MeetingCensus{Actors: 2, Boards: 2, Elements: 40, PagesResident: 3, TombstonesResident: 1, MailboxDepthMax: 5, PreviewStreams: map[string]int{"editor": 1}, RecentTxBytes: 100}
		},
		Store: func() metrics.StoreCensus {
			return metrics.StoreCensus{QueuedRows: 7, Healthy: true, OldestQueued: 250 * time.Millisecond, PoolConns: map[string]int{"idle": 4}, SchemaVersion: 3}
		},
		AkkaPublishQueueDepth: func() int { return 9 },
	}, func() telemetry.Gauges { return telemetry.Gauges{} })
	if obs.Wrap == nil || obs.Run == nil {
		t.Fatal("observability returned no Wrap or no Run")
	}
	lb, seen := next()
	h := obs.Wrap(lb)
	loop := "127.0.0.1:40000"

	t.Run("GET /metrics is the page in the text format", func(t *testing.T) {
		rec := get(h, "/metrics", loop)
		if rec.Code != http.StatusOK {
			t.Fatalf("status %d body %q", rec.Code, rec.Body.String())
		}
		if ct := rec.Header().Get("Content-Type"); !strings.HasPrefix(ct, "text/plain") || !strings.Contains(ct, "version=0.0.4") {
			t.Errorf("Content-Type %q, want text/plain; version=0.0.4", ct)
		}
		body := rec.Body.String()
		for _, want := range []string{
			"# TYPE wb_connections gauge\n", "# TYPE wb_commits_total counter\n", "# TYPE wb_commit_ack_seconds histogram\n",
			"# TYPE go_sched_latencies_seconds histogram\n", "# TYPE go_goroutines gauge\n", "# TYPE process_cpu_seconds_total counter\n",
			"# TYPE process_start_time_seconds gauge\n",
		} {
			if !strings.Contains(body, want) {
				t.Errorf("page without %q", strings.TrimSpace(want))
			}
		}
		// The sources are read at scrape time.
		for _, want := range []string{
			"\nwb_connections 3\n", "\nwb_legacy_sockets 1\n", "\nwb_global_queued_bytes 4096\n",
			`wb_sockets{state="ok",tier="editor"} 2` + "\n", `wb_sockets{state="congested",tier="viewer"} 1` + "\n",
			`wb_conn_state{state="congested",tier="viewer"} 1` + "\n",
			"\nwb_boards_loaded 2\n", "\nwb_elements_in_memory 40\n", "\nwb_pages_resident 3\n", "\nwb_tombstones_resident 1\n",
			"\nwb_actor_mailbox_depth 5\n", `wb_preview_streams_active{tier="editor"} 1` + "\n", "\nwb_recent_tx_bytes 100\n",
			"\nwb_write_queue_rows 7\n", "\nwb_storage_healthy 1\n", "\nwb_write_queue_oldest_seconds 0.25\n",
			`wb_pg_pool_conns{state="idle"} 4` + "\n", "\nwb_schema_version 3\n", "\nwb_akka_publish_queue_depth 9\n",
			// 2 x connections + 3 x actors + 50.
			"\nwb_goroutines_expected 62\n",
		} {
			if !strings.Contains(body, want) {
				t.Errorf("page without %q", strings.TrimSpace(want))
			}
		}
		buildInfo := regexp.MustCompile(`(?m)^wb_build_info\{([^}]*)\} 1$`).FindAllStringSubmatch(body, -1)
		if len(buildInfo) != 1 {
			t.Fatalf("%d wb_build_info series at 1, want 1:\n%v", len(buildInfo), buildInfo)
		}
		for _, want := range []string{`version="test-1.2.3"`, `commit="abc1234"`, `impl="go"`, `go_version="` + runtime.Version() + `"`} {
			if !strings.Contains(buildInfo[0][1], want) {
				t.Errorf("wb_build_info{%s} without %s", buildInfo[0][1], want)
			}
		}
	})

	t.Run("/debug/pprof/ is served on loopback", func(t *testing.T) {
		rec := get(h, "/debug/pprof/", loop)
		if rec.Code != http.StatusOK || !strings.Contains(rec.Body.String(), "goroutine") {
			t.Errorf("GET /debug/pprof/: %d %q, want the pprof index", rec.Code, rec.Body.String())
		}
		rec = get(h, "/debug/pprof/goroutine?debug=1", loop)
		if rec.Code != http.StatusOK || !strings.HasPrefix(rec.Body.String(), "goroutine profile:") {
			t.Errorf("GET /debug/pprof/goroutine?debug=1: %d %q, want a goroutine profile", rec.Code, rec.Body.String())
		}
		rec = get(h, "/debug/pprof/cmdline", loop)
		if rec.Code != http.StatusOK {
			t.Errorf("GET /debug/pprof/cmdline: %d", rec.Code)
		}
		rec = get(h, "/debug/pprof/", "[::1]:40000")
		if rec.Code != http.StatusOK {
			t.Errorf("GET /debug/pprof/ from ::1: %d, want 200 (IPv6 loopback)", rec.Code)
		}
	})

	t.Run("/debug/pprof/ is refused off loopback", func(t *testing.T) {
		// The listener is 127.0.0.1 by configuration; a host override to another address must not
		// open the profiles to the network.
		for _, remote := range []string{"10.1.2.3:4444", "[2001:db8::1]:4444"} {
			rec := get(h, "/debug/pprof/", remote)
			if rec.Code != http.StatusForbidden && rec.Code != http.StatusNotFound {
				t.Errorf("GET /debug/pprof/ from %s: %d, want 403 or 404", remote, rec.Code)
			}
			if strings.Contains(rec.Body.String(), "goroutine") {
				t.Errorf("GET /debug/pprof/ from %s served the index", remote)
			}
			rec = get(h, "/debug/pprof/heap", remote)
			if rec.Code == http.StatusOK {
				t.Errorf("GET /debug/pprof/heap from %s: 200", remote)
			}
		}
	})

	t.Run("every other request goes to the loopback routes", func(t *testing.T) {
		before := len(*seen)
		for _, path := range []string{"/health", "/loopback/meetings/m-1/elements", "/ws", "/metricsx", "/debug", "/"} {
			rec := get(h, path, loop)
			if rec.Code != http.StatusTeapot || rec.Body.String() != "next" {
				t.Errorf("GET %s: %d %q, want the next handler's 418 next", path, rec.Code, rec.Body.String())
			}
		}
		req := httptest.NewRequest(http.MethodPost, "/metrics", strings.NewReader(""))
		req.RemoteAddr = loop
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusTeapot {
			t.Errorf("POST /metrics: %d, want the next handler (only GET is the page)", rec.Code)
		}
		if got := len(*seen) - before; got != 7 {
			t.Errorf("the next handler saw %d requests, want 7", got)
		}
	})
}

func TestObservabilityRunWritesTheSummaryLine(t *testing.T) {
	cfg := defaultConfig(t)
	cfg.Telemetry.SummaryIntervalSeconds = 1
	var out lockedBuffer
	log := slog.New(slog.NewTextHandler(io.Discard, nil))
	obs := observability(cfg, log, &out, metrics.Sources{}, func() telemetry.Gauges {
		return telemetry.Gauges{Connections: 7, Sockets: map[string]int{"ok": 7}}
	})
	// The hooks of the server go through telemetry.Default, which observability replaced.
	telemetry.Default.MessageIn("commit", 300)
	telemetry.Default.Stage("merge", "", time.Millisecond, telemetry.StageContext{})
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- obs.Run(ctx) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not return after the context ended")
	}
	var line string
	for _, l := range strings.Split(out.String(), "\n") {
		if strings.Contains(l, " INFO [telemetry] summary {") {
			line = l
			break
		}
	}
	if line == "" {
		t.Fatalf("no summary line in 2.5 s with summaryIntervalSeconds 1:\n%s", out.String())
	}
	if !regexp.MustCompile(`^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z INFO \[telemetry\] summary \{"windowS":`).MatchString(line) {
		t.Errorf("line %q is not in the Node logger's format", line)
	}
	for _, want := range []string{`"cpuUtil":`, `"schedLatencyMs":{"p50":`, `"connections":7`, `"sockets":{"ok":7}`, `"stages":{"merge":{"n":1`} {
		if !strings.Contains(line, want) {
			t.Errorf("line without %s:\n%s", want, line)
		}
	}
	for _, reject := range []string{`"elu":`, `"loopDelayMs":`, `"libuvBusy":`, `"level":`, `"msg":`} {
		if strings.Contains(line, reject) {
			t.Errorf("line carries %s (a Node field or a slog record):\n%s", reject, line)
		}
	}
}

func TestTheDefaultListenerIsLoopback(t *testing.T) {
	// B4B5-SPEC section 2 item 3: /metrics and pprof are on 127.0.0.1:8788, never on a routable
	// address by default.
	cfg := defaultConfig(t)
	host, port, err := net.SplitHostPort(cfg.ListenAddr())
	if err != nil {
		t.Fatal(err)
	}
	if ip := net.ParseIP(host); ip == nil || !ip.IsLoopback() {
		t.Errorf("default host %q, want a loopback address", host)
	}
	if port != "8788" {
		t.Errorf("default port %s, want 8788", port)
	}
}
