// Package compress is compress once (M5-SPEC sections 1, 2 and 6; src/compress/settings.ts,
// cache.ts and the units of src/tick/ticker.ts): the settings, the rule of what is compressed, the
// LRU of compressed page answers, and the units of one tick, each deflated once for every deflate
// socket that gets it. The frame bytes themselves are frame.DeflateFrame and frame.JSONFrame.
//
// The meeting actor plans the units of its tick and calls Plan.Run; Run never blocks the actor on a
// large text: those are deflated on their own goroutine, and a connection's writer waits for
// Unit.Done before it writes the unit (so the order of each socket's lane is the order I1, see
// INTERFACES.md).
package compress

import (
	"container/list"
	"sync"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/frame"
)

// Mode is compress.mode.
type Mode string

// The modes.
const (
	Legacy Mode = "legacy"
	Shared Mode = "shared"
)

// Settings are the compress section, clamped as compressSettings: Mode shared only for "shared";
// MinBytes and OffThreadBytes at least 0; Level rounded into [0, 9]; CacheEntries at least 0.
type Settings struct {
	Mode           Mode
	MinBytes       int
	Level          int
	OffThreadBytes int
	CacheEntries   int
}

// SettingsFrom reads config.Compress.
func SettingsFrom(c config.Compress) Settings {
	mode := Legacy
	if c.Mode == string(Shared) {
		mode = Shared
	}
	return Settings{
		Mode:           mode,
		MinBytes:       max(0, c.MinBytes),
		Level:          min(9, max(0, c.Level)),
		OffThreadBytes: max(0, c.OffThreadBytes),
		CacheEntries:   max(0, c.CacheEntries),
	}
}

// Kind is what a text is (the wb_compress_* kind label for page and shared).
type Kind string

// The kinds.
const (
	KindPage     Kind = "page"
	KindShared   Kind = "shared"
	KindPersonal Kind = "personal"
)

// ShouldCompress is shouldCompress: personal messages never, page answers and shared texts from
// minBytes on.
func ShouldCompress(kind Kind, bytes, minBytes int) bool {
	return kind != KindPersonal && bytes >= minBytes
}

// Result is how a unit was made (wb_compress_frames_total{result}).
type Result string

// The results.
const (
	Compressed   Result = "compressed"
	SkippedSmall Result = "skipped_small"
	SkippedWorse Result = "skipped_worse"
	CacheHit     Result = "cache_hit"
)

// SyncBudget is the deflate time a Run spends on its caller's goroutine; the rest of the tick's
// units go to their own goroutines whatever their size.
const SyncBudget = 8 * time.Millisecond

// FrameCache is FrameCache of cache.ts: an LRU of compressed page frames by key, at most maxEntries
// (0 keeps nothing). Safe for concurrent use: one cache per process, shared by every meeting.
type FrameCache struct {
	max int

	mu      sync.Mutex
	order   *list.List // of *entry, most recent at the front
	entries map[string]*list.Element
	making  map[string]*making
}

type entry struct {
	key   string
	frame []byte
}

// making is a GetOrMake in progress: its waiters read frame once done is closed.
type making struct {
	done  chan struct{}
	frame []byte
}

// NewFrameCache is empty.
func NewFrameCache(maxEntries int) *FrameCache {
	return &FrameCache{max: maxEntries, order: list.New(), entries: map[string]*list.Element{}, making: map[string]*making{}}
}

// Len is the number of entries.
func (c *FrameCache) Len() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.order.Len()
}

// Get is the frame of key, now the most recent.
func (c *FrameCache) Get(key string) ([]byte, bool) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.getLocked(key)
}

func (c *FrameCache) getLocked(key string) ([]byte, bool) {
	e, ok := c.entries[key]
	if !ok {
		return nil, false
	}
	c.order.MoveToFront(e)
	return e.Value.(*entry).frame, true
}

// Set stores the frame of key as the most recent and drops the least recent past maxEntries.
func (c *FrameCache) Set(key string, frame []byte) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.setLocked(key, frame)
}

func (c *FrameCache) setLocked(key string, frame []byte) {
	if c.max <= 0 {
		return
	}
	if e, ok := c.entries[key]; ok {
		e.Value.(*entry).frame = frame
		c.order.MoveToFront(e)
		return
	}
	c.entries[key] = c.order.PushFront(&entry{key: key, frame: frame})
	for c.order.Len() > c.max {
		oldest := c.order.Back()
		c.order.Remove(oldest)
		delete(c.entries, oldest.Value.(*entry).key)
	}
}

// GetOrMake is the frame of key from the cache (hit true), or made once by mk while concurrent
// callers of the same key wait for it, then stored (hit false for the maker, true for the waiters).
// With maxEntries 0 nothing is kept, but concurrent callers still share one mk call. The writers of the
// deflate sockets compress the chunks of a cacheable page answer through it (M5-SPEC section 1 item 4:
// once per page, seq, class and from), so a page is never deflated on a meeting actor.
func (c *FrameCache) GetOrMake(key string, mk func() []byte) (frame []byte, hit bool) {
	c.mu.Lock()
	if f, ok := c.getLocked(key); ok {
		c.mu.Unlock()
		return f, true
	}
	if m, ok := c.making[key]; ok {
		c.mu.Unlock()
		<-m.done
		return m.frame, true
	}
	m := &making{done: make(chan struct{})}
	c.making[key] = m
	c.mu.Unlock()
	// The waiters are released even if mk panics (they get a nil frame; the panic goes on).
	defer func() {
		c.mu.Lock()
		delete(c.making, key)
		if m.frame != nil {
			c.setLocked(key, m.frame)
		}
		c.mu.Unlock()
		close(m.done)
	}()
	m.frame = mk()
	return m.frame, false
}

// Unit is one text compressed once for every deflate socket of a tick that gets it: a shared message
// (an envelope, or one v1 text of a level 0 socket). Page chunks go through FrameCache.GetOrMake.
type Unit struct {
	kind      Kind
	text      []byte
	cacheKey  string
	receivers int

	done     chan struct{}
	frame    []byte
	compiled *frame.Compiled
	result   Result
	took     time.Duration
}

// Kind of the unit.
func (u *Unit) Kind() Kind { return u.kind }

// Text is the JSON text.
func (u *Unit) Text() []byte { return u.text }

// CacheKey is the page cache key ("" for a shared text or a restricted view's page chunk).
func (u *Unit) CacheKey() string { return u.cacheKey }

// Receivers is how many sockets of the tick get the unit.
func (u *Unit) Receivers() int { return u.receivers }

// Done is closed once Frame and Compiled are ready.
func (u *Unit) Done() <-chan struct{} { return u.done }

// Frame is the 0x00 or 0x01 frame payload; valid after Done.
func (u *Unit) Frame() []byte { return u.frame }

// Compiled is Frame as a binary websocket frame, compiled once; valid after Done.
func (u *Unit) Compiled() *frame.Compiled { return u.compiled }

// Result is how the frame was made; valid after Done.
func (u *Unit) Result() Result { return u.result }

// Took is the deflate time (0 unless Result is Compressed or SkippedWorse); valid after Done.
func (u *Unit) Took() time.Duration { return u.took }

// Plan is the units of one meeting's tick by key (the planning of runShared: "e:" envelopes, "s:"
// v1 texts). Not safe for concurrent use until Run.
type Plan struct {
	units map[string]*Unit
	order []*Unit // first use order, the order Run makes them in (Node's Map order)
}

// NewPlan has no unit.
func NewPlan() *Plan { return &Plan{units: map[string]*Unit{}} }

// Unit is the unit of key, made on first use with kind, text and cacheKey; every call counts one
// receiver.
func (p *Plan) Unit(key string, kind Kind, text []byte, cacheKey string) *Unit {
	u, ok := p.units[key]
	if !ok {
		u = &Unit{kind: kind, text: text, cacheKey: cacheKey, done: make(chan struct{})}
		p.units[key] = u
		p.order = append(p.order, u)
	}
	u.receivers++
	return u
}

// Len is the number of units.
func (p *Plan) Len() int { return len(p.order) }

// Run makes every unit's frame once: a page unit found in cache is a CacheHit (KindPage units are
// allowed for tests and a later use; the tick plans shared units only); a text under
// s.MinBytes is SkippedSmall (0x00); one under s.OffThreadBytes is deflated at s.Level on the calling
// goroutine while SyncBudget lasts; the others on their own goroutines. A deflate that is not smaller
// is SkippedWorse (0x00); a failed one is sent as 0x00. A page unit made here is stored in cache.
// done is called once per unit when its frame is ready (from any goroutine: the caller counts
// wb_compress_seconds, wb_compress_frames_total and wb_shared_frame_receivers there). Run returns
// without waiting for the goroutines. A failed deflate (it cannot fail for a level in [0, 9]) is the
// 0x00 frame with no Result, so nothing counts it as compressed (Node counts nothing either).
func (p *Plan) Run(s Settings, cache *FrameCache, done func(u *Unit)) {
	var spent time.Duration
	for _, u := range p.order {
		if u.kind == KindPage && u.cacheKey != "" && cache != nil {
			if f, ok := cache.Get(u.cacheKey); ok {
				u.frame, u.result = f, CacheHit
				u.finish(done)
				continue
			}
		}
		if !ShouldCompress(u.kind, len(u.text), s.MinBytes) {
			u.frame, u.result = frame.JSONFrame(u.text), SkippedSmall
			u.finish(done)
			continue
		}
		if len(u.text) >= s.OffThreadBytes || spent >= SyncBudget {
			go func(u *Unit) {
				u.deflate(s.Level, cache)
				u.finish(done)
			}(u)
			continue
		}
		u.deflate(s.Level, cache)
		spent += u.took
		u.finish(done)
	}
}

// deflate makes the frame of a unit that is worth compressing; a page unit with a key is stored in
// cache for the next ticks.
func (u *Unit) deflate(level int, cache *FrameCache) {
	start := time.Now()
	f, err := frame.DeflateFrame(u.text, level)
	took := time.Since(start)
	switch {
	case err != nil:
		u.frame = frame.JSONFrame(u.text)
		return
	case f[0] == frame.PrefixDeflate:
		u.result = Compressed
	default:
		u.result = SkippedWorse
	}
	u.frame, u.took = f, max(took, time.Nanosecond)
	if u.kind == KindPage && u.cacheKey != "" && cache != nil {
		cache.Set(u.cacheKey, f)
	}
}

// finish compiles the frame once, releases the writers waiting on Done, then reports the unit.
func (u *Unit) finish(done func(u *Unit)) {
	u.compiled = frame.CompileBinary(u.frame)
	close(u.done)
	if done != nil {
		done(u)
	}
}
