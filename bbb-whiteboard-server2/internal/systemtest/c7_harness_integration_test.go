//go:build integration

package systemtest

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/gobwas/ws"
	"github.com/jackc/pgx/v5"
	"github.com/redis/go-redis/v9"
	"gopkg.in/yaml.v3"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/fracdex"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/loopback"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/store"
)

const (
	c7TestDB = "bbb_whiteboard_go_test"
	c7Page   = "slide-1/1"
	c7Wait   = 10 * time.Second
)

func c7RandomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		panic(err)
	}
	return hex.EncodeToString(b)
}

// c7PGURL is WB_TEST_PG_URL; only the throwaway database is accepted.
func c7PGURL(t testing.TB) *url.URL {
	t.Helper()
	raw := os.Getenv("WB_TEST_PG_URL")
	if raw == "" {
		t.Skip("WB_TEST_PG_URL not set")
	}
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatalf("WB_TEST_PG_URL: %v", err)
	}
	if strings.TrimPrefix(u.Path, "/") != c7TestDB {
		t.Fatalf("WB_TEST_PG_URL must name the database %s, got %q", c7TestDB, u.Path)
	}
	return u
}

func c7RedisAddr(t testing.TB) string {
	t.Helper()
	addr := os.Getenv("WB_TEST_REDIS_ADDR")
	if addr == "" {
		t.Skip("WB_TEST_REDIS_ADDR not set")
	}
	return addr
}

// c7Schema is a schema of its own in the throwaway database, so another package's integration
// tests that drop and recreate the tables of the default schema (internal/store) cannot pull them
// from under a running stack; it is dropped at the end.
func c7Schema(t testing.TB, raw string) string {
	t.Helper()
	schema := "c7_" + c7RandomHex(6)
	ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
	defer cancel()
	conn, err := pgx.Connect(ctx, raw)
	if err != nil {
		t.Fatalf("connection for the schema: %v", err)
	}
	defer conn.Close(context.Background())
	if _, err := conn.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatalf("create schema %s: %v", schema, err)
	}
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
		defer cancel()
		conn, err := pgx.Connect(ctx, raw)
		if err != nil {
			t.Errorf("connection to drop schema %s: %v", schema, err)
			return
		}
		defer conn.Close(context.Background())
		if _, err := conn.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE"); err != nil {
			t.Errorf("drop schema %s: %v", schema, err)
		}
	})
	return schema
}

func c7WithSearchPath(raw, schema string) string {
	u, err := url.Parse(raw)
	if err != nil {
		panic(err)
	}
	q := u.Query()
	q.Set("search_path", schema)
	u.RawQuery = q.Encode()
	return u.String()
}

// c7Direct is a connection straight to Postgres (never through the proxy) for the test's checks.
func c7Direct(t testing.TB, pgURL string) *pgx.Conn {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
	defer cancel()
	conn, err := pgx.Connect(ctx, pgURL)
	if err != nil {
		t.Fatalf("direct connection: %v", err)
	}
	t.Cleanup(func() { conn.Close(context.Background()) })
	return conn
}

// ---------------------------------------------------------------------------------------------
// The TCP proxy between the store and Postgres: while refusing, it closes every new connection at
// once and has cut the ones it carried.

type c7Proxy struct {
	listener net.Listener
	target   string
	refusing atomic.Bool
	mu       sync.Mutex
	conns    map[net.Conn]struct{}
	accepted atomic.Int64
	refused  atomic.Int64
	cut      atomic.Int64
	wg       sync.WaitGroup
}

func newC7Proxy(t testing.TB, target string) *c7Proxy {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("proxy listen: %v", err)
	}
	p := &c7Proxy{listener: l, target: target, conns: map[net.Conn]struct{}{}}
	p.wg.Add(1)
	go p.serve()
	return p
}

func (p *c7Proxy) port() int { return p.listener.Addr().(*net.TCPAddr).Port }

func (p *c7Proxy) serve() {
	defer p.wg.Done()
	for {
		c, err := p.listener.Accept()
		if err != nil {
			return
		}
		if p.refusing.Load() {
			p.refused.Add(1)
			c.Close()
			continue
		}
		up, err := net.DialTimeout("tcp", p.target, 5*time.Second)
		if err != nil {
			c.Close()
			continue
		}
		p.accepted.Add(1)
		p.mu.Lock()
		p.conns[c] = struct{}{}
		p.conns[up] = struct{}{}
		p.mu.Unlock()
		p.wg.Add(2)
		go p.pipe(c, up)
		go p.pipe(up, c)
	}
}

func (p *c7Proxy) pipe(dst, src net.Conn) {
	defer p.wg.Done()
	_, _ = io.Copy(dst, src)
	dst.Close()
	src.Close()
	p.mu.Lock()
	delete(p.conns, dst)
	delete(p.conns, src)
	p.mu.Unlock()
}

// outage starts refusing and cuts every connection in flight.
func (p *c7Proxy) outage() {
	p.refusing.Store(true)
	p.mu.Lock()
	for c := range p.conns {
		c.Close()
		p.cut.Add(1)
	}
	p.mu.Unlock()
}

func (p *c7Proxy) recover() { p.refusing.Store(false) }

func (p *c7Proxy) close() {
	p.listener.Close()
	p.outage()
	p.wg.Wait()
}

// ---------------------------------------------------------------------------------------------
// Violations of "nothing announced before its COMMIT", collected from every checker.

type c7Violations struct {
	mu   sync.Mutex
	list []string
}

func (v *c7Violations) add(format string, args ...any) {
	v.mu.Lock()
	defer v.mu.Unlock()
	v.list = append(v.list, fmt.Sprintf(format, args...))
}

func (v *c7Violations) all() []string {
	v.mu.Lock()
	defer v.mu.Unlock()
	return append([]string(nil), v.list...)
}

// c7Checker reads Postgres on its own direct connection (one goroutine only).
type c7Checker struct {
	conn    *pgx.Conn
	meeting string
	checks  atomic.Int64
}

type c7ElementVersion struct {
	id      string
	version int64
}

// committed reports why seq and the element versions are not all committed yet ("" when they are):
// wb_meeting.last_seq must be at least seq and each element's row at least at its version.
func (c *c7Checker) committed(seq int64, els []c7ElementVersion) string {
	c.checks.Add(1)
	ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
	defer cancel()
	var lastSeq int64
	if err := c.conn.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", c.meeting).Scan(&lastSeq); err != nil {
		return fmt.Sprintf("reading last_seq: %v", err)
	}
	if lastSeq < seq {
		return fmt.Sprintf("seq %d announced while wb_meeting.last_seq is %d", seq, lastSeq)
	}
	if len(els) == 0 {
		return ""
	}
	ids := make([]string, len(els))
	for i, e := range els {
		ids[i] = e.id
	}
	rows, err := c.conn.Query(ctx, "SELECT element_id, version FROM wb_element WHERE meeting_id = $1 AND element_id = ANY($2)", c.meeting, ids)
	if err != nil {
		return fmt.Sprintf("reading rows: %v", err)
	}
	inDB := map[string]int64{}
	for rows.Next() {
		var id string
		var v int64
		if err := rows.Scan(&id, &v); err != nil {
			rows.Close()
			return fmt.Sprintf("scan: %v", err)
		}
		inDB[id] = v
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return fmt.Sprintf("rows: %v", err)
	}
	var bad []string
	for _, e := range els {
		v, ok := inDB[e.id]
		if !ok {
			bad = append(bad, fmt.Sprintf("%s v%d not in wb_element", e.id, e.version))
		} else if v < e.version {
			bad = append(bad, fmt.Sprintf("%s v%d announced, wb_element has v%d", e.id, e.version, v))
		}
	}
	if len(bad) > 0 {
		return fmt.Sprintf("seq %d (last_seq %d): %s", seq, lastSeq, strings.Join(bad, "; "))
	}
	return ""
}

// c7DBVersions is {element id -> version} of the meeting's rows.
func c7DBVersions(t testing.TB, conn *pgx.Conn, meetingID string) map[string]int64 {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
	defer cancel()
	rows, err := conn.Query(ctx, "SELECT element_id, version FROM wb_element WHERE meeting_id = $1", meetingID)
	if err != nil {
		t.Fatalf("reading wb_element: %v", err)
	}
	defer rows.Close()
	out := map[string]int64{}
	for rows.Next() {
		var id string
		var v int64
		if err := rows.Scan(&id, &v); err != nil {
			t.Fatalf("scan: %v", err)
		}
		out[id] = v
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("rows: %v", err)
	}
	return out
}

func c7LastSeq(t testing.TB, conn *pgx.Conn, meetingID string) int64 {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), c7Wait)
	defer cancel()
	var s int64
	if err := conn.QueryRow(ctx, "SELECT last_seq FROM wb_meeting WHERE meeting_id = $1", meetingID).Scan(&s); err != nil {
		t.Fatalf("reading last_seq: %v", err)
	}
	return s
}

// ---------------------------------------------------------------------------------------------
// A fake akka-apps on the test channels: it answers the snapshot request and checks every
// published commit against Postgres.

type c7Akka struct {
	rdb      *redis.Client
	subCh    string
	users    []map[string]any
	checker  *c7Checker
	viol     *c7Violations
	mu       sync.Mutex
	requests int
	lastSeq  map[string]int64
	commits  map[string]int
}

func (a *c7Akka) run(ctx context.Context, ps *redis.PubSub) {
	ch := ps.Channel()
	for {
		select {
		case <-ctx.Done():
			return
		case m, ok := <-ch:
			if !ok {
				return
			}
			a.handle(ctx, []byte(m.Payload))
		}
	}
}

func (a *c7Akka) handle(ctx context.Context, raw []byte) {
	var e struct {
		Core struct {
			Header struct {
				Name      string `json:"name"`
				MeetingID string `json:"meetingId"`
			} `json:"header"`
			Body json.RawMessage `json:"body"`
		} `json:"core"`
	}
	if err := json.Unmarshal(raw, &e); err != nil {
		a.viol.add("akka-apps got a payload that is not an envelope: %q", raw)
		return
	}
	switch e.Core.Header.Name {
	case akka.SnapshotReq:
		var body akka.SnapshotReqBody
		_ = json.Unmarshal(e.Core.Body, &body)
		a.mu.Lock()
		a.requests++
		a.mu.Unlock()
		resp, _ := json.Marshal(map[string]any{
			"requestId": body.RequestID, "whiteboardEngine": "excalidraw", "users": a.users,
			"hideViewersAnnotation": false, "multiUserWhiteboardEnabled": true,
		})
		msg := `{"envelope":{"name":"` + akka.SnapshotResp + `","routing":{"sender":"bbb-apps-akka"},"timestamp":` +
			strconv.FormatInt(time.Now().UnixMilli(), 10) + `},"core":{"header":{"name":"` + akka.SnapshotResp +
			`","meetingId":"` + e.Core.Header.MeetingID + `"},"body":` + string(resp) + `}}`
		if err := a.rdb.Publish(ctx, a.subCh, msg).Err(); err != nil && ctx.Err() == nil {
			a.viol.add("akka-apps could not answer the snapshot: %v", err)
		}
	case akka.Committed:
		var body akka.CommittedBody
		if err := json.Unmarshal(e.Core.Body, &body); err != nil {
			a.viol.add("committed body %q: %v", e.Core.Body, err)
			return
		}
		a.mu.Lock()
		prev := a.lastSeq[e.Core.Header.MeetingID]
		a.lastSeq[e.Core.Header.MeetingID] = body.Seq
		a.commits[e.Core.Header.MeetingID]++
		a.mu.Unlock()
		if body.Seq <= prev {
			a.viol.add("akka: commit seq %d published after %d", body.Seq, prev)
		}
		if e.Core.Header.MeetingID == a.checker.meeting {
			var els []c7ElementVersion
			for _, rawEl := range body.Elements {
				var el map[string]any
				dec := json.NewDecoder(bytes.NewReader(rawEl))
				dec.UseNumber()
				if dec.Decode(&el) == nil {
					els = append(els, c7Version(el))
				}
			}
			if why := a.checker.committed(body.Seq, els); why != "" {
				a.viol.add("akka-apps got WhiteboardElementsCommittedEvtMsg before its COMMIT: %s", why)
			}
		}
	}
}

func (a *c7Akka) published(meetingID string) (last int64, count int) {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.lastSeq[meetingID], a.commits[meetingID]
}

// ---------------------------------------------------------------------------------------------
// The server, wired as cmd/bbb-whiteboard-server2 wires it, with the store behind the proxy.

type c7Stack struct {
	t       *testing.T
	meeting string
	cfg     *config.Config
	proxy   *c7Proxy
	pg      *store.PG
	flusher *store.Flusher
	reg     *meeting.Registry
	gw      *gateway.Server
	ts      *httptest.Server
	akka    *c7Akka
	viol    *c7Violations
	logs    *c7LogBuffer
	direct  *pgx.Conn
	// pgURL reaches the stack's schema directly (search_path set).
	pgURL string
}

type c7LogBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *c7LogBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *c7LogBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

type c7Health struct {
	pg  *store.PG
	fl  *store.Flusher
	pub *akka.RedisPublisher
	sub *akka.Subscriber
	reg *meeting.Registry
}

func (h c7Health) StorageHealthy() bool { return h.fl.Healthy() }
func (h c7Health) Ping(ctx context.Context) bool {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	return h.pg.Ping(ctx)
}
func (h c7Health) RedisHealthy() bool { return h.pub.Healthy() && h.sub.Healthy() }
func (h c7Health) Meetings() int      { return h.reg.Meetings() }
func (h c7Health) Connections() int   { return h.reg.Peers() }

// c7Users is the access snapshot akka-apps answers: two writers and a viewer who only watches.
var c7Users = []map[string]any{
	{"userId": "writer-a", "role": "VIEWER", "presenter": false, "whiteboardWriteAccess": true, "locked": false},
	{"userId": "writer-b", "role": "VIEWER", "presenter": false, "whiteboardWriteAccess": true, "locked": false},
	{"userId": "watcher", "role": "VIEWER", "presenter": false, "whiteboardWriteAccess": false, "locked": false},
}

func newC7Stack(t *testing.T, persistence map[string]any) *c7Stack {
	t.Helper()
	pgu := c7PGURL(t)
	redisAddr := c7RedisAddr(t)
	rhost, rport, err := net.SplitHostPort(redisAddr)
	if err != nil {
		t.Fatalf("WB_TEST_REDIS_ADDR: %v", err)
	}
	rp, _ := strconv.Atoi(rport)
	pass, _ := pgu.User.Password()

	proxy := newC7Proxy(t, pgu.Host)
	prefix := "wbtest-" + c7RandomHex(8)
	subCh, pubCh := prefix+"-from-akka", prefix+"-to-akka"
	override := map[string]any{
		"log":         map[string]any{"level": "warn"},
		"persistence": persistence,
		"redis": map[string]any{"host": rhost, "port": rp,
			"channels": map[string]any{"publish": pubCh, "subscribe": subCh}},
		"postgres": map[string]any{"host": "127.0.0.1", "port": proxy.port(), "database": c7TestDB,
			"user": pgu.User.Username(), "password": pass},
	}
	text, err := yaml.Marshal(override)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Parse(config.DefaultYAML, text)
	if err != nil {
		t.Fatalf("config: %v", err)
	}

	s := &c7Stack{t: t, meeting: prefix + "-c7", cfg: cfg, proxy: proxy, viol: &c7Violations{}, logs: &c7LogBuffer{}}
	schema := c7Schema(t, pgu.String())
	s.pgURL = c7WithSearchPath(pgu.String(), schema)
	s.direct = c7Direct(t, s.pgURL)
	level := slog.LevelWarn
	log := slog.New(slog.NewJSONHandler(s.logs, &slog.HandlerOptions{Level: level}))
	clk := clock.Real{}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()

	// main.go, in order: store, migrations, flusher, Redis, publisher, snapshots, meetings,
	// subscriber, gateway, loopback.
	// The URL of main.go, in the stack's schema.
	pg, err := store.Open(ctx, c7WithSearchPath(cfg.PostgresURL(), schema), cfg.Postgres.PoolSize)
	if err != nil {
		proxy.close()
		t.Fatalf("store.Open through the proxy: %v", err)
	}
	if err := store.Migrate(ctx, pg, store.Migrations); err != nil {
		pg.Close()
		proxy.close()
		t.Fatalf("migrations: %v", err)
	}
	s.pg = pg
	tracker := store.NewTracker()
	flusher := store.NewFlusher(pg, tracker, store.FlusherConfigFrom(cfg), clk)
	s.flusher = flusher
	st := store.Store{PG: pg, Flusher: flusher, Tracker: tracker}

	rdb := redis.NewClient(&redis.Options{Addr: cfg.RedisAddr()})
	pub := akka.NewPublisher(func(ctx context.Context, channel string, payload []byte) error {
		return rdb.Publish(ctx, channel, payload).Err()
	}, cfg.Redis.Channels.Publish, 65536, clk, log.With("component", "publisher"))
	snaps := akka.NewSnapshotter(pub, time.Duration(cfg.Server.SnapshotTimeoutMs)*time.Millisecond, clk, func() string { return c7RandomHex(16) })
	reg := meeting.NewRegistry(meeting.OptionsFrom(cfg), meeting.Deps{
		Store: st, Snapshots: snaps, Publisher: pub, Clock: clk, Log: log.With("component", "meetings"),
	})
	s.reg = reg
	flusher.SetListener(reg)
	sub := akka.NewSubscriber(rdb, cfg.Redis.Channels.Subscribe, snaps, reg, log.With("component", "subscriber"))
	gw := gateway.NewServer(gateway.OptionsFrom(cfg), reg, clk, log.With("component", "connection"))
	s.gw = gw
	lb := loopback.NewHandler(loopback.Options{PersistWait: 5 * time.Second}, pg, reg,
		c7Health{pg: pg, fl: flusher, pub: pub, sub: sub, reg: reg}, log.With("component", "http"))
	s.ts = httptest.NewServer(gw.Handler(lb))

	// The fake akka-apps listens on the publish channel before anything is published.
	akkaRDB := redis.NewClient(&redis.Options{Addr: redisAddr})
	actx, acancel := context.WithCancel(context.Background())
	ps := akkaRDB.Subscribe(actx, pubCh)
	if _, err := ps.Receive(ctx); err != nil {
		t.Fatalf("akka-apps subscribe: %v", err)
	}
	s.akka = &c7Akka{rdb: akkaRDB, subCh: subCh, users: c7Users, viol: s.viol,
		checker: &c7Checker{conn: c7Direct(t, s.pgURL), meeting: s.meeting}, lastSeq: map[string]int64{}, commits: map[string]int{}}
	akkaDone := make(chan struct{})
	go func() { defer close(akkaDone); s.akka.run(actx, ps) }()

	var wg sync.WaitGroup
	start := func(name string, f func(context.Context) error) context.CancelFunc {
		c, cancel := context.WithCancel(context.Background())
		wg.Add(1)
		go func() {
			defer wg.Done()
			if err := f(c); err != nil && !errors.Is(err, context.Canceled) {
				log.Error("stopped", "part", name, "error", err.Error())
			}
		}()
		return cancel
	}
	stopFlusher := start("flusher", flusher.Run)
	stopPublisher := start("publisher", pub.Run)
	stopSubscriber := start("subscriber", sub.Run)
	stopMeetings := start("meetings", reg.Run)
	stopHeartbeat := start("heartbeat", gw.Run)

	t.Cleanup(func() {
		// The shutdown of main.go: sockets, subscriber, heartbeat, drain, meetings, publisher, flusher.
		sctx, scancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = gw.Shutdown(sctx, meeting.CloseRestart, "restart")
		scancel()
		s.ts.Close()
		stopSubscriber()
		stopHeartbeat()
		proxy.recover()
		dctx, dcancel := context.WithTimeout(context.Background(), 20*time.Second)
		if !flusher.Drain(dctx) {
			t.Errorf("shutdown: the drain left %d rows", flusher.QueuedRows())
		}
		dcancel()
		time.Sleep(200 * time.Millisecond)
		stopMeetings()
		stopPublisher()
		stopFlusher()
		wg.Wait()
		acancel()
		ps.Close()
		<-akkaDone
		akkaRDB.Close()
		rdb.Close()
		pg.Close()
		proxy.close()
		cctx, ccancel := context.WithTimeout(context.Background(), c7Wait)
		_, _ = s.direct.Exec(cctx, "DELETE FROM wb_meeting WHERE meeting_id = $1", s.meeting)
		ccancel()
		if t.Failed() {
			t.Logf("server log (warn and above):\n%s", s.logs.String())
		}
	})

	deadline := time.Now().Add(c7Wait)
	for !sub.Healthy() || !pub.Healthy() {
		if time.Now().After(deadline) {
			t.Fatalf("the akka subscriber or publisher never became ready")
		}
		time.Sleep(20 * time.Millisecond)
	}
	return s
}

// ---------------------------------------------------------------------------------------------
// A websocket client with the identity headers nginx adds. Its reader checks every ack, elements
// and page frame against Postgres before it records it.

type c7Frame struct {
	at  time.Time
	raw string
	m   map[string]any
}

type c7Client struct {
	t       *testing.T
	user    string
	conn    net.Conn
	r       io.Reader
	wmu     sync.Mutex
	checker *c7Checker
	viol    *c7Violations

	mu         sync.Mutex
	change     chan struct{}
	frames     []c7Frame
	versions   map[string]int64 // element id -> latest version announced to this socket
	acks       map[string]c7Frame
	closed     bool
	closeFrame bool
	code       int
	reason     string
	closedAt   time.Time
}

func (s *c7Stack) dial(user string) *c7Client {
	s.t.Helper()
	h := http.Header{}
	h.Set("Meeting-Id", s.meeting)
	h.Set("User-Id", user)
	h.Set("User-Name", "User+"+user)
	h.Set("User-Is-Moderator", "false")
	h.Set("User-Is-Presenter", "false")
	h.Set("User-Currently-Online", "true")
	d := ws.Dialer{Header: ws.HandshakeHeaderHTTP(h), Timeout: c7Wait}
	conn, br, _, err := d.Dial(context.Background(), "ws"+strings.TrimPrefix(s.ts.URL, "http")+gateway.Path)
	if err != nil {
		s.t.Fatalf("dial %s: %v", user, err)
	}
	c := &c7Client{t: s.t, user: user, conn: conn, r: conn, change: make(chan struct{}),
		checker: &c7Checker{conn: c7Direct(s.t, s.pgURL), meeting: s.meeting}, viol: s.viol,
		versions: map[string]int64{}, acks: map[string]c7Frame{}}
	if br != nil {
		c.r = io.MultiReader(br, conn)
	}
	done := make(chan struct{})
	s.t.Cleanup(func() {
		_ = conn.Close()
		<-done
	})
	go func() { defer close(done); c.read() }()
	return c
}

func (c *c7Client) notify() {
	close(c.change)
	c.change = make(chan struct{})
}

func (c *c7Client) read() {
	var partial []byte
	for {
		f, err := ws.ReadFrame(c.r)
		if err != nil {
			c.mu.Lock()
			c.closed = true
			if c.closedAt.IsZero() {
				c.closedAt = time.Now()
			}
			c.notify()
			c.mu.Unlock()
			return
		}
		switch f.Header.OpCode {
		case ws.OpPing:
			_ = c.write(ws.NewPongFrame(f.Payload))
		case ws.OpClose:
			code, reason := ws.ParseCloseFrameData(f.Payload)
			c.mu.Lock()
			c.closeFrame, c.code, c.reason = true, int(code), reason
			c.closedAt = time.Now()
			c.notify()
			c.mu.Unlock()
			_ = c.write(ws.NewCloseFrame(ws.NewCloseFrameBody(code, "")))
		case ws.OpText, ws.OpBinary, ws.OpContinuation:
			if f.Header.OpCode != ws.OpContinuation {
				partial = partial[:0]
			}
			partial = append(partial, f.Payload...)
			if f.Header.Fin {
				c.received(append([]byte(nil), partial...))
			}
		}
	}
}

func c7Int(v any) int64 {
	switch n := v.(type) {
	case json.Number:
		i, err := n.Int64()
		if err != nil {
			f, _ := n.Float64()
			return int64(f)
		}
		return i
	case float64:
		return int64(n)
	}
	return -1
}

func c7Version(el map[string]any) c7ElementVersion {
	id, _ := el["id"].(string)
	return c7ElementVersion{id: id, version: c7Int(el["version"])}
}

// announced is the seq and the element versions a frame announces (ok false for other frames).
func c7Announced(m map[string]any) (seq int64, els []c7ElementVersion, ok bool) {
	switch m["t"] {
	case "ack":
		results, _ := m["results"].([]any)
		for _, r := range results {
			rm, _ := r.(map[string]any)
			if el, isObj := rm["element"].(map[string]any); isObj {
				els = append(els, c7Version(el))
			}
		}
	case "elements", "page":
		list, _ := m["elements"].([]any)
		for _, e := range list {
			if el, isObj := e.(map[string]any); isObj {
				els = append(els, c7Version(el))
			}
		}
	default:
		return 0, nil, false
	}
	return c7Int(m["seq"]), els, true
}

func (c *c7Client) received(raw []byte) {
	at := time.Now()
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		c.viol.add("%s: a frame that is not a JSON object: %q", c.user, raw)
		return
	}
	if seq, els, ok := c7Announced(m); ok {
		// Checked before anything else is read: the frame is on the client, so its seq must be
		// committed by now.
		if why := c.checker.committed(seq, els); why != "" {
			c.viol.add("%s got %s before its COMMIT: %s (frame %.300s)", c.user, m["t"], why, raw)
		}
	}
	fr := c7Frame{at: at, raw: string(raw), m: m}
	c.mu.Lock()
	c.frames = append(c.frames, fr)
	if _, els, ok := c7Announced(m); ok {
		for _, e := range els {
			if m["t"] == "ack" {
				// The ack's own written elements; a rejection's current copy counts too (it is stored).
				if e.version > c.versions[e.id] {
					c.versions[e.id] = e.version
				}
			} else {
				c.versions[e.id] = e.version
			}
		}
	}
	if m["t"] == "ack" {
		if tx, _ := m["txId"].(string); tx != "" {
			if _, dup := c.acks[tx]; dup {
				c.viol.add("%s: a second ack for %s: %.200s", c.user, tx, raw)
			}
			c.acks[tx] = fr
		}
	}
	c.notify()
	c.mu.Unlock()
}

func (c *c7Client) write(f ws.Frame) error {
	c.wmu.Lock()
	defer c.wmu.Unlock()
	_ = c.conn.SetWriteDeadline(time.Now().Add(c7Wait))
	return ws.WriteFrame(c.conn, ws.MaskFrame(f))
}

func (c *c7Client) send(text string) error { return c.write(ws.NewTextFrame([]byte(text))) }

func (c *c7Client) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return len(c.frames)
}

func (c *c7Client) snapshot() []c7Frame {
	c.mu.Lock()
	defer c.mu.Unlock()
	return append([]c7Frame(nil), c.frames...)
}

func (c *c7Client) version(id string) (int64, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	v, ok := c.versions[id]
	return v, ok
}

func (c *c7Client) versionMap() map[string]int64 {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make(map[string]int64, len(c.versions))
	for k, v := range c.versions {
		out[k] = v
	}
	return out
}

func (c *c7Client) ack(txID string) (c7Frame, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	f, ok := c.acks[txID]
	return f, ok
}

func (c *c7Client) closeState() (closed, frame bool, code int, reason string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.closed || c.closeFrame, c.closeFrame, c.code, c.reason
}

// waitFrame waits for the first frame at index from or later that match accepts; it returns the
// index, or -1 when the socket closed or the wait ran out first.
func (c *c7Client) waitFrame(from int, wait time.Duration, match func(c7Frame) bool) int {
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	for {
		c.mu.Lock()
		for i := from; i < len(c.frames); i++ {
			if match(c.frames[i]) {
				c.mu.Unlock()
				return i
			}
		}
		from = len(c.frames)
		gone := c.closed || c.closeFrame
		ch := c.change
		c.mu.Unlock()
		if gone {
			return -1
		}
		select {
		case <-ch:
		case <-deadline.C:
			return -1
		}
	}
}

func c7IsType(t string) func(c7Frame) bool {
	return func(f c7Frame) bool { return f.m["t"] == t }
}

// helloAndSubscribe is the v1 opening: hello, welcome, subscribe, the complete page answer.
func (c *c7Client) helloAndSubscribe() {
	c.t.Helper()
	from := c.count()
	if err := c.send(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":"client-%s"}`, c.user)); err != nil {
		c.t.Fatalf("%s: hello: %v", c.user, err)
	}
	i := c.waitFrame(from, c7Wait, c7IsType("welcome"))
	if i < 0 {
		c.t.Fatalf("%s: no welcome: %v", c.user, c.snapshot())
	}
	if err := c.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, c7Page)); err != nil {
		c.t.Fatalf("%s: subscribe: %v", c.user, err)
	}
	if c.waitFrame(i+1, c7Wait, func(f c7Frame) bool { return f.m["t"] == "page" && f.m["complete"] == true }) < 0 {
		c.t.Fatalf("%s: no complete page answer: %v", c.user, c.snapshot())
	}
}

// c7Indices hands out distinct, increasing fractional indices to every writer of the meeting, so
// the board never repairs.
type c7Indices struct {
	mu   sync.Mutex
	last string
	has  bool
}

func (x *c7Indices) next() string {
	x.mu.Lock()
	defer x.mu.Unlock()
	k, err := fracdex.KeyBetween(x.last, "", x.has, false)
	if err != nil {
		panic(err)
	}
	x.last, x.has = k, true
	return k
}

func c7Create(id, index string) string {
	return fmt.Sprintf(`{"id":%q,"baseVersion":null,"element":{"id":%q,"type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":1,"versionNonce":1,"isDeleted":false,"index":%q}}`, id, id, index)
}

func c7Patch(id string, base int64, x int) string {
	return fmt.Sprintf(`{"id":%q,"baseVersion":%d,"patch":{"x":%d,"version":%d}}`, id, base, x, base)
}

func c7Commit(txID string, changes []string) string {
	return fmt.Sprintf(`{"t":"commit","txId":%q,"pageId":%q,"changes":[%s]}`, txID, c7Page, strings.Join(changes, ","))
}

// c7Sent is one commit a writer sent.
type c7Sent struct {
	txID string
	at   time.Time
	ids  []string
	text string
}

// The answers of the Node server (index.ts onStorageError, connection.ts storageOverloaded).
const (
	c7StorageFailedFrame = `{"t":"error","code":"storage-unavailable","message":"changes are kept and retried"}`
	c7OverloadedFrame    = `{"t":"error","code":"storage-unavailable","message":"changes are kept by the client and sent again later"}`
	c7BarrierAnswer      = `{"t":"error","code":"unknown-message","message":"unknown message type sync-barrier"}`
)

func c7CountRaw(frames []c7Frame, raw string) (n int, at []time.Time) {
	for _, f := range frames {
		if f.raw == raw {
			n++
			at = append(at, f.at)
		}
	}
	return n, at
}

// c7Diff lists the differences of two {id -> version} maps (at most 10).
func c7Diff(got, want map[string]int64) []string {
	var out []string
	for id, w := range want {
		if g, ok := got[id]; !ok {
			out = append(out, fmt.Sprintf("%s missing (want v%d)", id, w))
		} else if g != w {
			out = append(out, fmt.Sprintf("%s v%d, want v%d", id, g, w))
		}
	}
	for id, g := range got {
		if _, ok := want[id]; !ok {
			out = append(out, fmt.Sprintf("%s v%d extra", id, g))
		}
	}
	if len(out) > 10 {
		out = append(out[:10], fmt.Sprintf("... %d more", len(out)-10))
	}
	return out
}
