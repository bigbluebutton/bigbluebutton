// Package gateway is the websocket side (src/http/server.ts upgrade rules, src/ws/connection.ts for
// a client without capabilities): the identity of the six nginx headers, the upgrade with
// github.com/gobwas/ws (the B0 decision), and per connection one reader and one writer goroutine.
//
// Reader goroutine: reads frames (a message over server.maxMessageBytes closes with 1009, as ws's
// maxPayload does), decodes each text with protocol.DecodeClientMessage and hands it to the
// connection's dispatcher. Invalid JSON and binary frames are answered at once, even before the
// meeting is loaded (connection.ts answers them before awaiting the board).
//
// Dispatcher: applies the connection rules (hello first, the v1 message set, the token buckets) and
// hands hello, subscribe, commit and clearPage to the meeting through meeting.Session.Post
// (blocking: TCP backpressure), previews through Session.Preview. Its own answers (errors, the hello
// refusal) are posted as replies too, so they leave in the order of the messages, behind the actor's
// answers to the earlier ones. While the meeting loads (Registry.Join, started when the socket
// opens) a joiner goroutine waits for it with a short queue of messages from the reader, handles
// them once the meeting is open, then hands the dispatcher to the reader and ends: an open socket
// runs two goroutines.
//
// Writer goroutine: the only one that writes to the socket. It drains the lane in order (expanding
// a meeting.PageAnswer into its frames and calling Done); previews, pings, pongs and the close frame
// are lane items, written in the order they were queued, as ws does. A write that does not finish within Options.WriteTimeout
// closes the socket.
//
// Answers for a client without features (connection.ts dispatch):
//   - invalid JSON: error protocol "invalid JSON", answered even before the meeting is loaded;
//   - a binary frame: error protocol "binary frames are not supported";
//   - before a valid hello, any other message (malformed ones included): error protocol "hello first";
//   - hello with a wrong protocol: error, then close 4005; without a valid clientId: error only;
//   - previewResync, view, unsubscribe, hb, ping, stats and unknown types: error unknown-message
//     "unknown message type <t>" (the capability messages are unknown without the capability, even
//     when malformed);
//   - decoding errors of subscribe, commit, clearPage: the decoder's error frame;
//   - commit: TooManyChanges goes to the actor before the token is taken (connection.ts order); a
//     commit or clearPage without a token is posted with RateLimited;
//   - preview: dropped silently unless Session.CanPreview, a preview token and maxElementBytes allow it.
//
// A load failure answers {t:"error",code,message} and closes with the LoadError's code.
package gateway

import (
	"bufio"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/gobwas/ws"

	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/jstext"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/telemetry"
)

// Path is the websocket path behind nginx's /whiteboard-v2/ws.
const Path = "/ws"

// Joiner opens a socket's meeting (meeting.Registry in production).
type Joiner interface {
	Join(ctx context.Context, id meeting.Identity, peer meeting.Peer) (*meeting.Session, error)
}

// Options are the connection settings.
type Options struct {
	MaxMessageBytes               int
	MaxConnectionsPerSessionToken int
	// HeartbeatInterval: a ping per interval; a socket with two pings unanswered is terminated
	// without a close frame (the V0 rule of connection.ts ping(), lifecycle.enabled false).
	HeartbeatInterval    time.Duration
	MaxCommitsPerSecond  float64
	MaxPreviewsPerSecond float64
	MaxElementBytes      int
	MaxChangesPerCommit  int
	// MaxQueuedBytes is the hard bound of a connection's lane: past it the connection is closed with
	// 4009 by itself, whatever the actor checks (2 x limits.maxBufferedBytes).
	MaxQueuedBytes int64
	// PreviewMaxBufferedBytes: SendPreview skips while more is queued.
	PreviewMaxBufferedBytes int64
	// WriteTimeout bounds one socket write (10 s).
	WriteTimeout time.Duration

	// Protocol is the output protocol (B4): capabilities, the connection life, the tick.
	Protocol meeting.ProtocolOptions
}

// OptionsFrom reads the settings (WriteTimeout 10 s).
func OptionsFrom(c *config.Config) Options {
	protocol, _ := meeting.ProtocolOptionsFrom(c)
	return Options{
		MaxMessageBytes:               c.Server.MaxMessageBytes,
		MaxConnectionsPerSessionToken: c.Server.MaxConnectionsPerSessionToken,
		HeartbeatInterval:             time.Duration(c.Server.HeartbeatIntervalMs) * time.Millisecond,
		MaxCommitsPerSecond:           float64(c.Limits.MaxCommitsPerSecond),
		MaxPreviewsPerSecond:          float64(c.Limits.MaxPreviewsPerSecond),
		MaxElementBytes:               c.Limits.MaxElementBytes,
		MaxChangesPerCommit:           c.Limits.MaxChangesPerCommit,
		MaxQueuedBytes:                2 * int64(c.Limits.MaxBufferedBytes),
		PreviewMaxBufferedBytes:       int64(c.Limits.PreviewMaxBufferedBytes),
		WriteTimeout:                  10 * time.Second,
		Protocol:                      protocol,
	}
}

// header is req.headers[name] of Node: the values of a repeated header joined with ", ".
func header(r *http.Request, name string) string {
	return strings.Join(r.Header.Values(name), ", ")
}

// Identify is identify() of server.ts for a request to Path: Meeting-Id and User-Id not empty,
// User-Currently-Online exactly "true", and a meetingId query parameter, when present and not empty,
// equal to Meeting-Id; false is a 401 before the upgrade. User-Name is decodeURIComponent of the
// header with "+" as space (kept raw when that fails: a bad escape or invalid UTF-8);
// User-Is-Moderator and User-Is-Presenter are exactly "true"; SessionToken is the sessionToken query
// parameter. A repeated header is its values joined with ", " (Node's req.headers).
func Identify(r *http.Request) (meeting.Identity, bool) {
	meetingID := header(r, "Meeting-Id")
	userID := header(r, "User-Id")
	if meetingID == "" || userID == "" || header(r, "User-Currently-Online") != "true" {
		return meeting.Identity{}, false
	}
	query := searchParams(r.URL.RawQuery)
	if hint, ok := query.get("meetingId"); ok && hint != "" && hint != meetingID {
		return meeting.Identity{}, false
	}
	userName := header(r, "User-Name")
	if decoded, err := jstext.DecodeURIComponent(strings.ReplaceAll(userName, "+", " ")); err == nil {
		userName = decoded
	}
	token, _ := query.get("sessionToken")
	return meeting.Identity{
		MeetingID:    meetingID,
		UserID:       userID,
		UserName:     userName,
		IsModerator:  header(r, "User-Is-Moderator") == "true",
		IsPresenter:  header(r, "User-Is-Presenter") == "true",
		SessionToken: token,
	}, true
}

// params is URLSearchParams of a raw query, in order.
type params [][2]string

func (p params) get(name string) (string, bool) {
	for _, kv := range p {
		if kv[0] == name {
			return kv[1], true
		}
	}
	return "", false
}

// searchParams parses as application/x-www-form-urlencoded does: "+" is a space, a "%" that is not
// followed by two hex digits stays as it is, invalid UTF-8 becomes U+FFFD.
func searchParams(raw string) params {
	var out params
	for _, part := range strings.Split(raw, "&") {
		if part == "" {
			continue
		}
		name, value, _ := strings.Cut(part, "=")
		out = append(out, [2]string{formDecode(name), formDecode(value)})
	}
	return out
}

func unhex(c byte) (byte, bool) {
	switch {
	case c >= '0' && c <= '9':
		return c - '0', true
	case c >= 'a' && c <= 'f':
		return c - 'a' + 10, true
	case c >= 'A' && c <= 'F':
		return c - 'A' + 10, true
	}
	return 0, false
}

func formDecode(s string) string {
	b := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '+':
			b = append(b, ' ')
		case c == '%' && i+2 < len(s):
			h, ok1 := unhex(s[i+1])
			l, ok2 := unhex(s[i+2])
			if ok1 && ok2 {
				b = append(b, h<<4|l)
				i += 2
			} else {
				b = append(b, c)
			}
		default:
			b = append(b, c)
		}
	}
	return strings.ToValidUTF8(string(b), "�")
}

// TokenBucket is takeToken of connection.ts: rate tokens per second, at most rate, starting full;
// refilled by elapsed time at each Take. Not safe for concurrent use (one per reader).
type TokenBucket struct {
	rate   float64
	tokens float64
	at     time.Time
}

// NewTokenBucket is a full bucket at now.
func NewTokenBucket(rate float64, now time.Time) *TokenBucket {
	return &TokenBucket{rate: rate, tokens: rate, at: now}
}

// Take refills to now and takes one token; false when less than one is left. The elapsed time is
// the difference of the two Date.now() values, so sub-millisecond remainders are kept, not lost.
func (b *TokenBucket) Take(now time.Time) bool {
	elapsed := float64(now.UnixMilli() - b.at.UnixMilli())
	b.tokens = min(b.rate, b.tokens+elapsed/1000*b.rate)
	b.at = now
	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// Server accepts the websocket connections. Safe for concurrent use.
type Server struct {
	opts   Options
	joiner Joiner
	clk    clock.Clock
	log    *slog.Logger

	mu       sync.Mutex
	conns    map[*conn]struct{}
	perToken map[string]int
	changed  chan struct{}
	// admission is the rate of new sockets (connection life on), guarded by mu.
	admission *lifecycle.Admission
}

// NewServer serves sockets whose meetings j opens.
func NewServer(opts Options, j Joiner, clk clock.Clock, log *slog.Logger) *Server {
	if clk == nil {
		clk = clock.Real{}
	}
	if log == nil {
		log = slog.Default()
	}
	if opts.WriteTimeout <= 0 {
		opts.WriteTimeout = 10 * time.Second
	}
	s := &Server{
		opts: opts, joiner: j, clk: clk, log: log,
		conns: map[*conn]struct{}{}, perToken: map[string]int{}, changed: make(chan struct{}),
	}
	if opts.Protocol.Lifecycle.Enabled {
		s.admission = lifecycle.NewAdmission(opts.Protocol.Lifecycle.AdmissionPerSecond, clk.Now())
	}
	return s
}

// lifeOn says the connection life is on.
func (s *Server) lifeOn() bool { return s.opts.Protocol.Lifecycle.Enabled }

// refused closes an upgraded socket that is not admitted, with its bye when the life is on.
func (s *Server) refused(nc net.Conn, br io.Reader, code int, reason string) {
	var bye []byte
	if s.lifeOn() {
		bye = lifecycle.ByeFrame(code, reason, lifecycle.RetryAfter(code, reason, s.opts.Protocol.Lifecycle.AdmissionRetryAfterMs))
		metrics.ByeSent.WithLabelValues(lifecycle.CodeLabel(code)).Inc()
	}
	telemetry.Default.SocketClosed(lifecycle.CodeLabel(code), "server", false)
	go refuseSocket(nc, br, code, reason, bye, s.opts.WriteTimeout)
}

// Refuse closes an upgraded socket that is not admitted with code and reason, after a bye when the
// connection life is on; br is what the socket is read from, as for Adopt (nil: nc).
func (s *Server) Refuse(nc net.Conn, br io.Reader, code int, reason string) {
	s.refused(nc, br, code, reason)
}

// IsUpgrade is what makes Node emit 'upgrade': a Connection header with the upgrade token and an
// Upgrade header.
func IsUpgrade(r *http.Request) bool {
	if r.Header.Get("Upgrade") == "" {
		return false
	}
	for _, v := range r.Header.Values("Connection") {
		for _, token := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(token), "upgrade") {
				return true
			}
		}
	}
	return false
}

// Handler is the HTTP entry: an upgrade request (Connection with the upgrade token and an Upgrade
// header) is answered here, anything else goes to next (the loopback routes). It is Upgrade, Admit,
// then Adopt: an upgrade to a path other than Path, or without an identity, is "HTTP/1.1 401
// Unauthorized" with Connection: close and no upgrade; a valid identity is upgraded (a bad handshake
// is 400, as ws answers it); over the admission rate the socket is closed with 1013 busy; then a
// session token (sessionToken, else the user id) with maxConnectionsPerSessionToken open sockets
// already gets its new socket closed with 4008 "too many connections"; otherwise the connection
// starts (reader, writer, Join).
func (s *Server) Handler(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !IsUpgrade(r) {
			next.ServeHTTP(w, r)
			return
		}
		nc, br, id, ok := s.Upgrade(w, r)
		if !ok {
			return
		}
		if !s.Admit() {
			s.refused(nc, br, meeting.CloseBusy, "busy")
			return
		}
		s.Adopt(nc, br, id)
	})
}

// Upgrade is the first half of an upgrade request: the path and the identity (else the 401, and
// false), then the websocket handshake (a bad one is answered 400 by gobwas, and false). On true nc
// is the hijacked connection and br holds what was read past the handshake.
func (s *Server) Upgrade(w http.ResponseWriter, r *http.Request) (nc net.Conn, br *bufio.Reader, id meeting.Identity, ok bool) {
	if pathname(r) == Path {
		id, ok = Identify(r)
	}
	if !ok {
		if pathname(r) == Path {
			// refused_token is the 401 of the identity rules; another path is not a refused token.
			metrics.Upgrades.WithLabelValues("refused_token").Inc()
			metrics.UpgradesOutcome.WithLabelValues("refused_token").Inc()
			metrics.AuthRejects.WithLabelValues("identity").Inc()
		}
		s.refuse(w)
		return nil, nil, meeting.Identity{}, false
	}
	nc, rw, _, err := ws.UpgradeHTTP(r, w)
	if err != nil {
		// gobwas wrote the error answer (400 for a bad handshake) on the hijacked connection.
		if nc != nil {
			_ = nc.Close()
		}
		metrics.UpgradesOutcome.WithLabelValues("bad_handshake").Inc()
		s.log.Debug("websocket handshake refused", "error", err.Error())
		return nil, nil, meeting.Identity{}, false
	}
	return nc, rw.Reader, id, true
}

// Admit takes one socket from the admission rate (always true with the connection life off). Over
// the rate the socket is still upgraded and then closed with a bye (Refuse with 1013 busy): a 429
// on the upgrade is a 1006 in the browser, without the retryAfterMs.
func (s *Server) Admit() bool {
	if s.admission != nil {
		s.mu.Lock()
		ok := s.admission.Take(s.clk.Now())
		s.mu.Unlock()
		if !ok {
			metrics.Upgrades.WithLabelValues("busy").Inc()
			metrics.UpgradesOutcome.WithLabelValues("busy").Inc()
			metrics.AdmissionRejected.WithLabelValues("global", "rate").Inc()
			return false
		}
	}
	metrics.Upgrades.WithLabelValues("accepted").Inc()
	return true
}

// Adopt starts the connection of an upgraded and admitted socket (reader, writer, Join), unless its
// session token (sessionToken, else the user id) already has maxConnectionsPerSessionToken open
// sockets: then the socket is closed with 4008 "too many connections". br is what the socket is read
// from (the bufio.Reader of the handshake, holding what was read past it), nil to read nc. In a
// cluster nc is a socket of an edge (remote.Conn).
func (s *Server) Adopt(nc net.Conn, br io.Reader, id meeting.Identity) {
	token := id.SessionToken
	if token == "" {
		token = id.UserID
	}
	s.mu.Lock()
	if s.perToken[token] >= s.opts.MaxConnectionsPerSessionToken {
		s.mu.Unlock()
		metrics.UpgradesOutcome.WithLabelValues("too_many").Inc()
		metrics.AdmissionRejected.WithLabelValues("session", "too_many").Inc()
		s.refused(nc, br, meeting.CloseTooManyConnections, "too many connections")
		return
	}
	metrics.UpgradesOutcome.WithLabelValues("accepted").Inc()
	s.perToken[token]++
	c := newConn(s, nc, br, id, token)
	s.conns[c] = struct{}{}
	s.notifyLocked()
	s.mu.Unlock()
	s.log.Info("connected", "meetingId", id.MeetingID, "userId", id.UserID)
	c.start()
}

// pathname is url.pathname of new URL(req.url): the path as sent, escapes kept.
func pathname(r *http.Request) string {
	if strings.HasPrefix(r.RequestURI, "/") {
		p, _, _ := strings.Cut(r.RequestURI, "?")
		p, _, _ = strings.Cut(p, "#")
		return p
	}
	return r.URL.EscapedPath()
}

// refuse is the 401 of server.ts, written on the raw connection without an upgrade.
func (s *Server) refuse(w http.ResponseWriter) {
	hj, ok := w.(http.Hijacker)
	if !ok {
		w.Header().Set("Connection", "close")
		w.WriteHeader(http.StatusUnauthorized)
		return
	}
	nc, buf, err := hj.Hijack()
	if err != nil {
		return
	}
	_ = nc.SetWriteDeadline(time.Now().Add(s.opts.WriteTimeout))
	_, _ = buf.WriteString("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n")
	_ = buf.Flush()
	_ = nc.Close()
}

func (s *Server) notifyLocked() {
	close(s.changed)
	s.changed = make(chan struct{})
}

func (s *Server) remove(c *conn) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, ok := s.conns[c]; !ok {
		return
	}
	delete(s.conns, c)
	if left := s.perToken[c.token] - 1; left <= 0 {
		delete(s.perToken, c.token)
	} else {
		s.perToken[c.token] = left
	}
	s.notifyLocked()
}

func (s *Server) snapshot() []*conn {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make([]*conn, 0, len(s.conns))
	for c := range s.conns {
		out = append(out, c)
	}
	return out
}

// Run sends the heartbeats until ctx is done.
func (s *Server) Run(ctx context.Context) error {
	if s.opts.HeartbeatInterval <= 0 {
		<-ctx.Done()
		return ctx.Err()
	}
	t := s.clk.NewTicker(s.opts.HeartbeatInterval)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C():
			now := s.clk.Now()
			conns := s.snapshot()
			for _, c := range conns {
				c.heartbeat(now)
			}
			if s.lifeOn() {
				s.budget(conns, now)
			}
		}
	}
}

// budget is the output budget (heartbeat of server.ts): above lifecycle.outputBudgetBytes summed
// over every queue, the sockets congested for longest are closed until the sum is under it.
func (s *Server) budget(conns []*conn, now time.Time) {
	type entry struct {
		c      *conn
		since  time.Duration
		queued int64
	}
	var total int64
	var congested []entry
	for _, c := range conns {
		since, queued := c.congestedFor(now)
		c.mu.Lock()
		closing := c.closing
		c.mu.Unlock()
		if closing {
			continue
		}
		total += queued
		if since > 0 {
			congested = append(congested, entry{c, since, queued})
		}
	}
	limit := s.opts.Protocol.Lifecycle.OutputBudgetBytes
	if total <= limit {
		return
	}
	sort.SliceStable(congested, func(i, j int) bool { return congested[i].since > congested[j].since })
	for _, e := range congested {
		if total <= limit {
			break
		}
		total -= e.queued
		s.log.Warn("output budget exceeded, closing a congested socket", "meetingId", e.c.id.MeetingID, "userId", e.c.id.UserID, "buffered", e.queued, "totalBuffered", total)
		e.c.Close(meeting.CloseSlowConsumer, "slow consumer")
	}
}

// Closing says a close frame is queued (or the socket is gone): the meeting's supersede skips it.
func (c *conn) Closing() bool { return c.isClosing() }

// isClosing says a close frame is queued (or the socket is gone).
func (c *conn) isClosing() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closing
}

// Connections is the number of open sockets.
func (s *Server) Connections() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return len(s.conns)
}

// Shutdown closes every socket with code and reason and returns when all are closed or ctx ends.
// With the connection life on a restart (1012) is a drain: every socket gets bye 1012 with a
// retryAfterMs spread over lifecycle.drainWindowMs, so the clients do not all come back at once.
func (s *Server) Shutdown(ctx context.Context, code int, reason string) error {
	open := s.snapshot()
	if s.lifeOn() && code == meeting.CloseRestart {
		// Spread over the sockets not already closing (drainSockets filters !c.closing).
		open = slices.DeleteFunc(open, (*conn).isClosing)
		delays := lifecycle.DrainDelays(len(open), s.opts.Protocol.Lifecycle.DrainWindowMs)
		for i, c := range open {
			c.closeWith(code, reason, delays[i], false)
		}
	} else {
		for _, c := range open {
			c.Close(code, reason)
		}
	}
	for {
		s.mu.Lock()
		n, ch := len(s.conns), s.changed
		s.mu.Unlock()
		if n == 0 {
			return nil
		}
		select {
		case <-ch:
		case <-ctx.Done():
			for _, c := range s.snapshot() {
				c.terminate()
			}
			return ctx.Err()
		}
	}
}

var errClosed = errors.New("gateway: connection closed")
