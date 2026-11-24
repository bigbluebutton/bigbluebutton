package primary

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net"
	"net/http"
	"net/http/pprof"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	dto "github.com/prometheus/client_model/go"
	"github.com/prometheus/common/expfmt"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/metrics"
)

// RemoteAddrHeader carries the client's address from an edge to the primary. The primary trusts it
// because it serves only on its unix socket, which only the edges reach; an edge always sets it
// (overwriting what a client sent).
const RemoteAddrHeader = "X-Wb-Remote-Addr"

const pprofPrefix = "/debug/pprof/"

// HTTPDeps is what the primary's HTTP reads.
type HTTPDeps struct {
	Statuses func() []Status
	Metrics  *Metrics
	// Own is the primary's own families (metrics.Registry, through control.Page).
	Own func() []*dto.MetricFamily
	// Ping is Postgres' SELECT 1.
	Ping func(ctx context.Context) bool
	// Subscribed: the akka subscription is up.
	Subscribed     func() bool
	ControlTimeout time.Duration
	// Loopback serves the /loopback routes (loopback.NewHandler with a PersistWaiter).
	Loopback http.Handler
	Log      *slog.Logger
}

// NewHandler is the HTTP of the primary on <socketDir>/primary.sock (B6-SPEC section 4): GET
// /metrics (the aggregate), GET /health (ComposeHealth), /debug/pprof/ (the primary's, from a
// loopback client only), everything else to Loopback.
func NewHandler(d HTTPDeps) http.Handler {
	if d.Log == nil {
		d.Log = slog.Default()
	}
	profiles := pprofMux()
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		// The client's address as the edge saw it; a request without it is not from a loopback
		// client.
		r.RemoteAddr = r.Header.Get(RemoteAddrHeader)
		r.Header.Del(RemoteAddrHeader)
		path := r.URL.Path
		switch {
		case path == "/metrics" && r.Method == http.MethodGet:
			serveMetrics(d, w, r)
		case path == "/health" && r.Method == http.MethodGet:
			serveHealth(d, w, r)
		case strings.HasPrefix(path, pprofPrefix):
			if !FromLoopback(r) {
				d.Log.Warn("pprof refused off loopback", "remote", r.RemoteAddr)
				http.Error(w, "forbidden", http.StatusForbidden)
				return
			}
			profiles.ServeHTTP(w, r)
		default:
			d.Loopback.ServeHTTP(w, r)
		}
	})
}

func serveMetrics(d HTTPDeps, w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	pages := append([]cluster.Page{{Worker: cluster.WorkerName(cluster.RolePrimary, 0), Role: cluster.RolePrimary, Families: d.Own()}},
		d.Metrics.Collect(r.Context(), d.Statuses())...)
	fams := cluster.Aggregate(pages)
	format := expfmt.NewFormat(expfmt.TypeTextPlain)
	var b bytes.Buffer
	enc := expfmt.NewEncoder(&b, format)
	for _, mf := range fams {
		if err := enc.Encode(mf); err != nil {
			d.Log.Error("metrics encoding failed", "family", mf.GetName(), "error", err.Error())
			metrics.LoopbackRequests.WithLabelValues("metrics", "500").Inc()
			http.Error(w, "metrics encoding failed", http.StatusInternalServerError)
			return
		}
	}
	w.Header().Set("Content-Type", string(format))
	_, _ = w.Write(b.Bytes())
	metrics.LoopbackRequests.WithLabelValues("metrics", "200").Inc()
	metrics.LoopbackSeconds.WithLabelValues("metrics").Observe(time.Since(start).Seconds())
}

func serveHealth(d HTTPDeps, w http.ResponseWriter, r *http.Request) {
	start := time.Now()
	// controlTimeoutMs, not metricsTimeoutMs: a processor inside a long tick answers late, and
	// /health must not flap to 503 under load for that.
	ctx, cancel := context.WithTimeout(r.Context(), d.ControlTimeout)
	defer cancel()
	// The primary is the first of the workers (it answers, so it is up).
	self := Status{Spec: Spec{Role: cluster.RolePrimary, Worker: cluster.WorkerName(cluster.RolePrimary, 0)}, Pid: os.Getpid(), Up: true}
	statuses := append([]Status{self}, d.Statuses()...)
	var ping bool
	var wg sync.WaitGroup
	wg.Add(1)
	go func() {
		defer wg.Done()
		ping = d.Ping(ctx)
	}()
	reports := AskHealth(ctx, statuses)
	wg.Wait()
	code, body := ComposeHealth(ping, d.Subscribed(), statuses, reports)
	b, _ := json.Marshal(body)
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(code)
	_, _ = w.Write(b)
	metrics.LoopbackRequests.WithLabelValues("health", strconv.Itoa(code)).Inc()
	metrics.LoopbackSeconds.WithLabelValues("health").Observe(time.Since(start).Seconds())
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

// FromLoopback is whether the client of r is a loopback address (127.0.0.0/8 or ::1).
func FromLoopback(r *http.Request) bool {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	ip := net.ParseIP(host)
	return ip != nil && ip.IsLoopback()
}

// PersistWaiter is the loopback.Waiter of the primary: it asks the meeting's processor.
type PersistWaiter struct {
	Up         func(role cluster.Role, index int) Child
	Processors int
	// Timeout is cluster.controlTimeoutMs: the processor gives up after it; the primary waits a
	// little more for the answer to travel.
	Timeout time.Duration
}

var errNotPersisted = errors.New("the meeting's processor did not confirm its writes in time")

// WhenPersisted is nil once the meeting's processor confirmed that its writes up to the meeting's
// lastSeq are committed; an error when that processor is down or does not confirm in time (the
// loopback reads anyway, logged).
func (p PersistWaiter) WhenPersisted(ctx context.Context, meetingID string) error {
	j := cluster.ProcessorOf(meetingID, p.Processors)
	child := p.Up(cluster.RoleProcessor, j)
	if child == nil {
		return errors.New("the meeting's processor " + cluster.WorkerName(cluster.RoleProcessor, j) + " is down")
	}
	ctx, cancel := context.WithTimeout(ctx, p.Timeout+500*time.Millisecond)
	defer cancel()
	b, err := child.Request(ctx, control.PersistedReq, []byte(meetingID))
	if err != nil {
		return err
	}
	if len(b) < 1 || b[0] != 1 {
		return errNotPersisted
	}
	return nil
}
