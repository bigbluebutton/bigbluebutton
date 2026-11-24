package main

// The observability glue of B5 (B4B5-SPEC section 2), owned by the metrics implementer so that
// main.go (core) only calls it: GET /metrics and /debug/pprof/ on the loopback listener in front of
// the loopback routes, the scrape time sources, the build info, and the telemetry summary loop.

import (
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/pprof"
	"strconv"
	"strings"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// Build stamps, set with -ldflags "-X main.version=... -X main.commit=..." by build.sh.
var (
	version = "unknown"
	commit  = "unknown"
)

// observed is what observability gives main.
type observed struct {
	// Wrap puts GET /metrics (metrics.Handler) and /debug/pprof/ (net/http/pprof) in front of next;
	// every other request goes to next. The listener is 127.0.0.1 only, so pprof stays on loopback.
	Wrap func(next http.Handler) http.Handler
	// Run is the telemetry summary loop until ctx is done.
	Run func(ctx context.Context) error
}

const pprofPrefix = "/debug/pprof/"

// metricsHandler is the /metrics page (a variable so a test can make it fail).
var metricsHandler = metrics.Handler

// observability sets telemetry.Default (summary lines to out, the Node format), the build info and
// the sources, and returns the routes and the summary loop. gauges feeds the summary line.
func observability(cfg *config.Config, log *slog.Logger, out io.Writer, src metrics.Sources, gauges func() telemetry.Gauges) observed {
	if log == nil {
		log = slog.Default()
	}
	tl := telemetry.New(telemetry.SettingsFrom(cfg.Telemetry), time.Now, out)
	telemetry.Default = tl
	metrics.SetBuildInfo(version, commit)
	metrics.SetSources(src)
	page := metricsHandler()
	scraped := metrics.LoopbackRequests.WithLabelValues("metrics", "200")
	scrapeSeconds := metrics.LoopbackSeconds.WithLabelValues("metrics")
	profiles := pprofMux()
	return observed{
		Wrap: func(next http.Handler) http.Handler {
			return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.URL.Path == "/metrics" && r.Method == http.MethodGet:
					start := time.Now()
					sw := &scrapeWriter{ResponseWriter: w}
					page.ServeHTTP(sw, r)
					// promhttp answers 500 when the gathering fails without any family.
					if sw.status == 0 || sw.status == http.StatusOK {
						scraped.Inc()
					} else {
						metrics.LoopbackRequests.WithLabelValues("metrics", strconv.Itoa(sw.status)).Inc()
					}
					scrapeSeconds.Observe(time.Since(start).Seconds())
				case strings.HasPrefix(r.URL.Path, pprofPrefix):
					// The listener is 127.0.0.1 by configuration; a host override to a routable
					// address must not open the profiles to the network.
					if !fromLoopback(r) {
						log.Warn("pprof refused off loopback", "remote", r.RemoteAddr)
						http.Error(w, "forbidden", http.StatusForbidden)
						return
					}
					profiles.ServeHTTP(w, r)
				default:
					next.ServeHTTP(w, r)
				}
			})
		},
		Run: func(ctx context.Context) error { return tl.Run(ctx, gauges) },
	}
}

// scrapeWriter remembers the status of the /metrics answer, for wb_loopback_requests_total.
type scrapeWriter struct {
	http.ResponseWriter
	status int
}

func (s *scrapeWriter) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *scrapeWriter) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

// pprofMux is net/http/pprof's routes on their own mux (never http.DefaultServeMux).
func pprofMux() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc(pprofPrefix, pprof.Index)
	mux.HandleFunc(pprofPrefix+"cmdline", pprof.Cmdline)
	mux.HandleFunc(pprofPrefix+"profile", pprof.Profile)
	mux.HandleFunc(pprofPrefix+"symbol", pprof.Symbol)
	mux.HandleFunc(pprofPrefix+"trace", pprof.Trace)
	return mux
}

// fromLoopback is whether the peer of r is a loopback address (127.0.0.0/8 or ::1).
func fromLoopback(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}
