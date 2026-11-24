// Package edge is the edge process of a cluster (B6-SPEC section 1 item 3): the HTTP entry of the
// sockets (identity, handshake, admission), a channel (remote.Pump) per processor carrying the raw
// bytes of each socket to the processor of its meeting, and the relay of every other request to the
// primary. The wiring of the process is in cmd/bbb-whiteboard-server2.
package edge

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httputil"
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/cluster"
	"bbb-whiteboard-server2/internal/cluster/control"
	"bbb-whiteboard-server2/internal/cluster/primary"
	"bbb-whiteboard-server2/internal/cluster/remote"
	"bbb-whiteboard-server2/internal/cluster/wire"
	"bbb-whiteboard-server2/internal/gateway"
	"bbb-whiteboard-server2/internal/meeting"
)

// Upgrader is the gateway's upgrade split (gateway.Server).
type Upgrader interface {
	Upgrade(w http.ResponseWriter, r *http.Request) (net.Conn, *bufio.Reader, meeting.Identity, bool)
	Admit() bool
	Refuse(nc net.Conn, br io.Reader, code int, reason string)
}

// Opener hands an upgraded socket to a processor (remote.Pump).
type Opener interface {
	Open(nc net.Conn, br io.Reader, id wire.Identity) bool
}

// WireIdentity is the identity of an Open message.
func WireIdentity(id meeting.Identity, remoteAddr string) wire.Identity {
	return wire.Identity{
		Remote: remoteAddr, MeetingID: id.MeetingID, UserID: id.UserID, UserName: id.UserName,
		IsModerator: id.IsModerator, IsPresenter: id.IsPresenter, SessionToken: id.SessionToken,
	}
}

// NewHandler is the edge's HTTP: an upgrade is the gateway's Upgrade (the 401 rules, the handshake),
// Admit (over the rate: 1013 busy), then the Open of the meeting's processor channel (no channel:
// 4006 unavailable, a bye first with the connection life on); any other request goes to relay.
// opener returns nil when processor j has no channel.
func NewHandler(gw Upgrader, processors int, opener func(j int) Opener, relay http.Handler, log *slog.Logger) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !gateway.IsUpgrade(r) {
			relay.ServeHTTP(w, r)
			return
		}
		nc, br, id, ok := gw.Upgrade(w, r)
		if !ok {
			return
		}
		if !gw.Admit() {
			gw.Refuse(nc, br, meeting.CloseBusy, "busy")
			return
		}
		j := cluster.ProcessorOf(id.MeetingID, processors)
		o := opener(j)
		if o == nil || !o.Open(nc, br, WireIdentity(id, nc.RemoteAddr().String())) {
			log.Warn("no channel to the meeting's processor, socket refused", "meetingId", id.MeetingID, "processor", j)
			gw.Refuse(nc, br, meeting.CloseUnavailable, "unavailable")
			return
		}
	})
}

// NewRelay is a reverse proxy to the primary's HTTP over its unix socket. The client's address goes
// in primary.RemoteAddrHeader, set here whatever the client sent, so the primary's loopback-only
// routes stay loopback-only.
func NewRelay(socketPath string, log *slog.Logger) http.Handler {
	if log == nil {
		log = slog.Default()
	}
	tr := &http.Transport{
		DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", socketPath)
		},
		MaxIdleConnsPerHost: 8,
		IdleConnTimeout:     30 * time.Second,
	}
	return &httputil.ReverseProxy{
		Rewrite: func(pr *httputil.ProxyRequest) {
			pr.Out.URL.Scheme = "http"
			pr.Out.URL.Host = "primary"
			pr.Out.Host = pr.In.Host
			pr.Out.Header.Set(primary.RemoteAddrHeader, pr.In.RemoteAddr)
		},
		Transport: tr,
		ErrorHandler: func(w http.ResponseWriter, r *http.Request, err error) {
			log.Warn("relay to the primary failed", "url", r.RequestURI, "error", err.Error())
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusBadGateway)
			_, _ = w.Write([]byte(`{"error":"primary unavailable"}`))
		},
	}
}

// Pumps is the channel of this edge to each processor: connected at start, again every second
// while one is missing, at once on Connect (processorUp); a new Pump after a lost one.
type Pumps struct {
	dir   string
	edge  int
	n     int
	opts  func(j int) remote.Options
	log   *slog.Logger
	dial  func(ctx context.Context, path string) (net.Conn, error)
	start func(c net.Conn, edge, processor int, opts remote.Options) *remote.Pump

	mu      sync.Mutex
	ctx     context.Context
	pumps   []*remote.Pump
	dialing []bool
	// live is every Pump whose Run has not returned (a lost one still answers its sockets).
	live    map[*remote.Pump]struct{}
	stopped bool
	changed chan struct{}
}

// NewPumps is the channels of edge `edge` to n processors listening in dir.
func NewPumps(dir string, edge, n int, opts func(j int) remote.Options, log *slog.Logger) *Pumps {
	if log == nil {
		log = slog.Default()
	}
	return &Pumps{
		dir: dir, edge: edge, n: n, opts: opts, log: log,
		dial: func(ctx context.Context, path string) (net.Conn, error) {
			var d net.Dialer
			return d.DialContext(ctx, "unix", path)
		},
		start:   remote.NewPump,
		pumps:   make([]*remote.Pump, n),
		dialing: make([]bool, n),
		live:    map[*remote.Pump]struct{}{},
		changed: make(chan struct{}),
	}
}

// Run connects every processor now, then every second the missing ones, until ctx is done.
func (p *Pumps) Run(ctx context.Context) error {
	p.mu.Lock()
	p.ctx = ctx
	p.mu.Unlock()
	t := time.NewTicker(time.Second)
	defer t.Stop()
	for {
		for j := range p.n {
			p.Connect(j)
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-t.C:
		}
	}
}

// Connect opens the channel to processor j unless it is up or being opened.
func (p *Pumps) Connect(j int) {
	if j < 0 || j >= p.n {
		return
	}
	p.mu.Lock()
	ctx := p.ctx
	if ctx == nil || p.stopped || p.dialing[j] || p.pumps[j] != nil && p.pumps[j].Up() {
		p.mu.Unlock()
		return
	}
	p.dialing[j] = true
	p.mu.Unlock()
	go p.connect(ctx, j)
}

func (p *Pumps) connect(ctx context.Context, j int) {
	dctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	c, err := p.dial(dctx, cluster.SocketPath(p.dir, j))
	cancel()
	p.mu.Lock()
	p.dialing[j] = false
	if err != nil || p.stopped {
		p.mu.Unlock()
		if err == nil {
			_ = c.Close()
		} else {
			p.log.Debug("processor not reachable yet", "processor", j, "error", err.Error())
		}
		return
	}
	pump := p.start(c, p.edge, j, p.opts(j))
	p.pumps[j] = pump
	p.live[pump] = struct{}{}
	p.notifyLocked()
	p.mu.Unlock()
	p.log.Info("channel to a processor open", "processor", j)
	go func() {
		err := pump.Run(ctx)
		p.mu.Lock()
		if p.pumps[j] == pump {
			p.pumps[j] = nil
		}
		delete(p.live, pump)
		p.notifyLocked()
		p.mu.Unlock()
		reason := ""
		if err != nil {
			reason = err.Error()
		}
		p.log.Warn("channel to a processor lost", "processor", j, "reason", reason)
	}()
}

func (p *Pumps) notifyLocked() {
	close(p.changed)
	p.changed = make(chan struct{})
}

// Opener is the Pump of processor j when its channel is up, else nil.
func (p *Pumps) Opener(j int) Opener {
	p.mu.Lock()
	defer p.mu.Unlock()
	if j < 0 || j >= p.n || p.pumps[j] == nil || !p.pumps[j].Up() {
		return nil
	}
	return p.pumps[j]
}

// Sockets is the open sockets over every channel, the lost ones still closing included.
func (p *Pumps) Sockets() int {
	p.mu.Lock()
	defer p.mu.Unlock()
	n := 0
	for pump := range p.live {
		n += pump.Sockets()
	}
	return n
}

// Channels is the processors with a channel up.
func (p *Pumps) Channels() []int {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := []int{}
	for j, pump := range p.pumps {
		if pump != nil && pump.Up() {
			out = append(out, j)
		}
	}
	return out
}

// QueuedBytes is what waits on each channel that is up, by processor.
func (p *Pumps) QueuedBytes() map[int]int64 {
	p.mu.Lock()
	defer p.mu.Unlock()
	out := map[int]int64{}
	for j, pump := range p.pumps {
		if pump != nil {
			out[j] = pump.QueuedBytes()
		}
	}
	return out
}

// Stop stops connecting (the drain): the channels up stay, so the processors can close the sockets.
func (p *Pumps) Stop() {
	p.mu.Lock()
	p.stopped = true
	p.mu.Unlock()
}

// WaitSockets waits until no socket is open, at most d; it returns the sockets left.
func (p *Pumps) WaitSockets(d time.Duration) int {
	deadline := time.Now().Add(d)
	for {
		n := p.Sockets()
		if n == 0 || !time.Now().Before(deadline) {
			return n
		}
		p.mu.Lock()
		ch := p.changed
		p.mu.Unlock()
		select {
		case <-ch:
		case <-time.After(50 * time.Millisecond):
		}
	}
}

// Close closes every channel.
func (p *Pumps) Close() {
	p.mu.Lock()
	var all []*remote.Pump
	for pump := range p.live {
		all = append(all, pump)
	}
	p.mu.Unlock()
	for _, pump := range all {
		_ = pump.Close()
	}
}

// HealthJSON is the edge's HealthReport: connections its open sockets, channels its processors.
func (p *Pumps) HealthJSON() []byte {
	b, _ := json.Marshal(control.HealthReport{Connections: p.Sockets(), Channels: p.Channels(), Storage: true, Redis: true})
	return b
}
