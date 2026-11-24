// Package loopback is the HTTP routes beside the websocket (src/http/server.ts handleHttp): /health
// and the two routes export and recording read finished pages from (nginx does not expose them).
// The elements are read from Postgres after the meeting's writes up to its lastSeq are committed.
// Handlers run on net/http's goroutines.
package loopback

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"strconv"
	"strings"
	"time"

	"bbb-whiteboard-server2/internal/jstext"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/store"
)

// Reader is the loopback reads (store.PG in production).
type Reader interface {
	PageElements(ctx context.Context, meetingID, pageID string) ([]json.RawMessage, error)
	MeetingElements(ctx context.Context, meetingID string) ([]store.PageElements, error)
}

// Waiter waits for a loaded meeting's writes (meeting.Registry.WhenPersisted).
type Waiter interface {
	WhenPersisted(ctx context.Context, meetingID string) error
}

// Health is what /health reports.
type Health interface {
	// StorageHealthy is the flusher's Healthy (no failed flush pending).
	StorageHealthy() bool
	// Ping is SELECT 1.
	Ping(ctx context.Context) bool
	// RedisHealthy: the publisher and the subscriber are both ready.
	RedisHealthy() bool
	Meetings() int
	Connections() int
}

// Options of the routes.
type Options struct {
	// PersistWait bounds the wait for the meeting's writes; past it the routes answer what Postgres
	// has committed (logged), as the Node server always does (5 s).
	PersistWait time.Duration
}

// NewHandler serves, for GET only (anything else is 404 {"error":"not found"}):
//   - /health: 200 or 503 with {"status":"ok"|"unhealthy","postgres","redis","meetings",
//     "connections"}; postgres is StorageHealthy and Ping, status ok when both are true.
//   - /loopback/meetings/<id>/pages/<page>/elements (id /^[A-Za-z0-9-]{1,100}$/, page the rest of the
//     path up to /elements, decodeURIComponent'd and checked with protocol.ValidPageID: 400
//     {"error":"invalid pageId"} when it fails): 200 {"meetingId","pageId","elements":[...]}.
//   - /loopback/meetings/<id>/elements: 200 {"meetingId","pages":{"<page>":[...],...}}, pages in the
//     order of MeetingElements.
//
// Each element is written as JSON.stringify writes what JSON.parse made of Postgres' jsonb text: the
// key order of the text, numbers as ECMAScript number text, strings escaped as JavaScript does. A
// read error is 500 with an empty body, as handleHttp's catch. Content-Type application/json.
func NewHandler(opts Options, r Reader, w Waiter, h Health, log *slog.Logger) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	return &handler{opts: opts, reader: r, waiter: w, health: h, log: log}
}

type handler struct {
	opts   Options
	reader Reader
	waiter Waiter
	health Health
	log    *slog.Logger
}

var notFound = []byte(`{"error":"not found"}`)

func writeJSON(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}

// fail is the catch of startHttpServer: 500 and an empty body.
func (h *handler) fail(w http.ResponseWriter, r *http.Request, err error) {
	h.log.Error("request failed", "url", r.RequestURI, "error", err.Error())
	w.WriteHeader(http.StatusInternalServerError)
}

// pathOf is url.pathname of new URL(req.url): the path as sent, escapes kept.
func pathOf(r *http.Request) string {
	if strings.HasPrefix(r.RequestURI, "/") {
		p, _, _ := strings.Cut(r.RequestURI, "?")
		p, _, _ = strings.Cut(p, "#")
		return p
	}
	return r.URL.EscapedPath()
}

// statusWriter remembers the status written, for wb_loopback_requests_total.
type statusWriter struct {
	http.ResponseWriter
	status int
}

func (s *statusWriter) WriteHeader(code int) {
	if s.status == 0 {
		s.status = code
	}
	s.ResponseWriter.WriteHeader(code)
}

func (s *statusWriter) Write(b []byte) (int, error) {
	if s.status == 0 {
		s.status = http.StatusOK
	}
	return s.ResponseWriter.Write(b)
}

// routeOf is the route label of a request: health, page, meeting or other.
func routeOf(r *http.Request) string {
	path := pathOf(r)
	if path == "/health" {
		return "health"
	}
	if _, _, isPage, ok := matchLoopback(path); ok {
		if isPage {
			return "page"
		}
		return "meeting"
	}
	return "other"
}

// ServeHTTP serves the routes and counts them (wb_loopback_requests_total{route,status},
// wb_loopback_seconds{route}).
func (h *handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	started := time.Now()
	sw := &statusWriter{ResponseWriter: w}
	h.serve(sw, r)
	status := sw.status
	if status == 0 {
		status = http.StatusOK
	}
	route := routeOf(r)
	metrics.LoopbackRequests.WithLabelValues(route, strconv.Itoa(status)).Inc()
	metrics.LoopbackSeconds.WithLabelValues(route).Observe(time.Since(started).Seconds())
}

func (h *handler) serve(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusNotFound, notFound)
		return
	}
	path := pathOf(r)
	if path == "/health" {
		h.serveHealth(w, r)
		return
	}
	meetingID, rawPage, isPage, ok := matchLoopback(path)
	if !ok {
		writeJSON(w, http.StatusNotFound, notFound)
		return
	}
	if isPage {
		pageID, err := jstext.DecodeURIComponent(rawPage)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		if !protocol.ValidPageID(pageID) {
			writeJSON(w, http.StatusBadRequest, []byte(`{"error":"invalid pageId"}`))
			return
		}
		h.wait(r.Context(), meetingID)
		rows, err := h.reader.PageElements(r.Context(), meetingID, pageID)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		b := append([]byte(`{"meetingId":`), model.AppendJSON(nil, meetingID)...)
		b = append(b, `,"pageId":`...)
		b = model.AppendJSON(b, pageID)
		b = append(b, `,"elements":`...)
		b, err = appendElements(b, rows)
		if err != nil {
			h.fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, append(b, '}'))
		return
	}
	h.wait(r.Context(), meetingID)
	pages, err := h.reader.MeetingElements(r.Context(), meetingID)
	if err != nil {
		h.fail(w, r, err)
		return
	}
	b := append([]byte(`{"meetingId":`), model.AppendJSON(nil, meetingID)...)
	b = append(b, `,"pages":{`...)
	for i, p := range pages {
		if i > 0 {
			b = append(b, ',')
		}
		b = model.AppendJSON(b, p.PageID)
		b = append(b, ':')
		if b, err = appendElements(b, p.Elements); err != nil {
			h.fail(w, r, err)
			return
		}
	}
	writeJSON(w, http.StatusOK, append(b, '}', '}'))
}

func appendElements(b []byte, rows []json.RawMessage) ([]byte, error) {
	b = append(b, '[')
	for i, raw := range rows {
		if i > 0 {
			b = append(b, ',')
		}
		el, err := NormalizeElement(raw)
		if err != nil {
			return nil, err
		}
		b = append(b, el...)
	}
	return append(b, ']'), nil
}

// wait is the bounded whenPersisted before a read; past the bound, or on an error, the read goes on.
func (h *handler) wait(ctx context.Context, meetingID string) {
	if h.waiter == nil {
		return
	}
	wctx := ctx
	if h.opts.PersistWait > 0 {
		var cancel context.CancelFunc
		wctx, cancel = context.WithTimeout(ctx, h.opts.PersistWait)
		defer cancel()
	}
	if err := h.waiter.WhenPersisted(wctx, meetingID); err != nil {
		h.log.Warn("loopback read without waiting for the meeting's writes", "meetingId", meetingID, "error", err.Error())
	}
}

func (h *handler) serveHealth(w http.ResponseWriter, r *http.Request) {
	postgres := h.health.StorageHealthy() && h.health.Ping(r.Context())
	redis := h.health.RedisHealthy()
	status, code := "ok", http.StatusOK
	if !postgres || !redis {
		status, code = "unhealthy", http.StatusServiceUnavailable
	}
	b := append([]byte(`{"status":`), model.AppendJSON(nil, status)...)
	b = append(b, `,"postgres":`...)
	b = model.AppendJSON(b, postgres)
	b = append(b, `,"redis":`...)
	b = model.AppendJSON(b, redis)
	b = append(b, `,"meetings":`...)
	b = model.AppendJSON(b, int64(h.health.Meetings()))
	b = append(b, `,"connections":`...)
	b = model.AppendJSON(b, int64(h.health.Connections()))
	writeJSON(w, code, append(b, '}'))
}

// matchLoopback is the two regular expressions of handleHttp:
// /^\/loopback\/meetings\/([A-Za-z0-9-]{1,100})\/pages\/(.+)\/elements$/ and
// /^\/loopback\/meetings\/([A-Za-z0-9-]{1,100})\/elements$/.
func matchLoopback(path string) (meetingID, page string, isPage, ok bool) {
	rest, found := strings.CutPrefix(path, "/loopback/meetings/")
	if !found {
		return "", "", false, false
	}
	id, rest, found := strings.Cut(rest, "/")
	if !found || len(id) < 1 || len(id) > 100 {
		return "", "", false, false
	}
	for i := 0; i < len(id); i++ {
		c := id[i]
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '-') {
			return "", "", false, false
		}
	}
	if rest == "elements" {
		return id, "", false, true
	}
	const pre, post = "pages/", "/elements"
	if len(rest) > len(pre)+len(post) && strings.HasPrefix(rest, pre) && strings.HasSuffix(rest, post) {
		return id, rest[len(pre) : len(rest)-len(post)], true, true
	}
	return "", "", false, false
}

// NormalizeElement rewrites one jsonb text as JSON.stringify(JSON.parse(text)) does (the rule above).
// Exported for the export comparison tests.
func NormalizeElement(raw []byte) ([]byte, error) { return jstext.Stringify(raw) }
