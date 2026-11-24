package compress_test

// The units of one tick (M5-SPEC section 1 item 4 and section 6; the planning of runShared in
// src/tick/ticker.ts): one unit per key however many sockets get it, each made once; small units
// inline on the caller's goroutine within SyncBudget, large ones (OffThreadBytes) on their own
// goroutine; done called once per unit from wherever it finished; Run returns without waiting.

import (
	"bytes"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/frame"
)

func TestSyncBudgetIsEightMilliseconds(t *testing.T) {
	if compress.SyncBudget != 8*time.Millisecond {
		t.Fatalf("SyncBudget %v, want 8 ms (M5-SPEC section 6)", compress.SyncBudget)
	}
}

func TestPlanOneUnitPerKey(t *testing.T) {
	p := compress.NewPlan()
	if p.Len() != 0 {
		t.Fatalf("a new plan has %d units", p.Len())
	}
	text := elementsJSON(10)
	a := p.Unit("e:1", compress.KindShared, text, "")
	b := p.Unit("e:1", compress.KindShared, text, "")
	c := p.Unit("e:1", compress.KindShared, text, "")
	if a != b || b != c {
		t.Fatalf("the same key gave different units")
	}
	if a.Receivers() != 3 {
		t.Fatalf("Receivers %d, want 3 (every call counts one)", a.Receivers())
	}
	d := p.Unit("s:7", compress.KindShared, []byte(`{"t":"elements"}`), "")
	if d == a || d.Receivers() != 1 {
		t.Fatalf("another key: same unit %v receivers %d", d == a, d.Receivers())
	}
	if p.Len() != 2 {
		t.Fatalf("Len %d, want 2", p.Len())
	}
	if !bytes.Equal(a.Text(), text) || a.Kind() != compress.KindShared || a.CacheKey() != "" {
		t.Fatalf("the unit does not keep its text, kind and key")
	}
	pg := p.Unit("p:1", compress.KindPage, text, "page\x001\x00full\x000")
	if pg.Kind() != compress.KindPage || pg.CacheKey() != "page\x001\x00full\x000" {
		t.Fatalf("page unit kind %q key %q", pg.Kind(), pg.CacheKey())
	}
	// Before Run nothing is ready.
	select {
	case <-a.Done():
		t.Fatalf("Done before Run")
	default:
	}
}

func TestPlanRunMakesEveryUnitOnceAndCallsDoneOnce(t *testing.T) {
	p := compress.NewPlan()
	big := p.Unit("e:big", compress.KindShared, elementsJSON(225), "")
	small := p.Unit("s:small", compress.KindShared, []byte(`{"t":"ack"}`), "")
	for i := 0; i < 6; i++ {
		p.Unit("e:big", compress.KindShared, elementsJSON(225), "")
	}
	var mu sync.Mutex
	done := map[*compress.Unit]int{}
	start := time.Now()
	p.Run(shared, compress.NewFrameCache(0), func(u *compress.Unit) {
		select {
		case <-u.Done():
		default:
			t.Errorf("done called before the unit's Done closed")
		}
		mu.Lock()
		done[u]++
		mu.Unlock()
	})
	for _, u := range []*compress.Unit{big, small} {
		select {
		case <-u.Done():
		case <-time.After(5 * time.Second):
			t.Fatalf("a unit never finished")
		}
	}
	if time.Since(start) > 2*time.Second {
		t.Fatalf("Run took %v", time.Since(start))
	}
	waitCalls(func() int { mu.Lock(); defer mu.Unlock(); return done[big] + done[small] }, 2)
	mu.Lock()
	defer mu.Unlock()
	if done[big] != 1 || done[small] != 1 || len(done) != 2 {
		t.Fatalf("done calls %v, want once per unit", done)
	}
	if big.Result() != compress.Compressed || big.Receivers() != 7 {
		t.Fatalf("big: %q receivers %d", big.Result(), big.Receivers())
	}
	if small.Result() != compress.SkippedSmall || !bytes.Equal(small.Frame(), frame.JSONFrame([]byte(`{"t":"ack"}`))) {
		t.Fatalf("small: %q %q", small.Result(), small.Frame())
	}
	// The frames are the same bytes whoever reads them (one compression for the seven receivers).
	if !bytes.Equal(big.Compiled().Wire()[len(big.Compiled().Wire())-len(big.Frame()):], big.Frame()) {
		t.Fatalf("the compiled frame does not end with the payload")
	}
}

// A text at or over OffThreadBytes is deflated on its own goroutine: Run returns before it is
// done, and the caller's goroutine is free meanwhile; the unit still completes and done runs once.
func TestPlanLargeUnitsGoOffTheCallerGoroutine(t *testing.T) {
	s := compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64}
	p := compress.NewPlan()
	huge := p.Unit("e:huge", compress.KindShared, elementsJSON(3600), "") // about 1 MB
	tiny := p.Unit("e:tiny", compress.KindShared, elementsJSON(4), "")    // about 1 KB, inline
	var doneCalls atomic.Int32
	returned := make(chan struct{})
	go func() {
		p.Run(s, compress.NewFrameCache(0), func(*compress.Unit) { doneCalls.Add(1) })
		close(returned)
	}()
	select {
	case <-returned:
	case <-time.After(5 * time.Second):
		t.Fatalf("Run did not return")
	}
	// The inline unit is ready when Run returns; the large one may still be in flight.
	select {
	case <-tiny.Done():
	default:
		t.Fatalf("a unit under OffThreadBytes was not made inline")
	}
	select {
	case <-huge.Done():
	case <-time.After(10 * time.Second):
		t.Fatalf("the off goroutine unit never finished")
	}
	if huge.Result() != compress.Compressed || huge.Frame()[0] != frame.PrefixDeflate {
		t.Fatalf("huge: %q", huge.Result())
	}
	if !bytes.Equal(inflateRaw(t, huge.Frame()[1:]), elementsJSON(3600)) {
		t.Fatalf("huge does not inflate to its text")
	}
	if n := waitCalls(func() int { return int(doneCalls.Load()) }, 2); n != 2 {
		t.Fatalf("done calls %d, want 2", n)
	}
	// With OffThreadBytes 0 every unit goes to a goroutine: Run still returns at once and the
	// units complete.
	p2 := compress.NewPlan()
	u := p2.Unit("e:1", compress.KindShared, elementsJSON(10), "")
	p2.Run(compress.Settings{Mode: compress.Shared, MinBytes: 0, Level: 1, OffThreadBytes: 0}, compress.NewFrameCache(0), func(*compress.Unit) {})
	select {
	case <-u.Done():
	case <-time.After(5 * time.Second):
		t.Fatalf("the unit with OffThreadBytes 0 never finished")
	}
	if u.Result() != compress.Compressed {
		t.Fatalf("result %q", u.Result())
	}
}

// Once SyncBudget of deflate time was spent on the caller's goroutine, the remaining units of the
// tick go to their own goroutines whatever their size: Run returns well under the time the whole
// plan takes, and every unit still completes.
func TestPlanSyncBudgetBoundsTheCallerTime(t *testing.T) {
	// 40 units of about 64 KB at level 9: far more than 8 ms of deflate in total.
	s := compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 9, OffThreadBytes: 1 << 30}
	p := compress.NewPlan()
	var units []*compress.Unit
	for i := 0; i < 40; i++ {
		units = append(units, p.Unit("e:"+string(rune('a'+i)), compress.KindShared, elementsJSON(225+i), ""))
	}
	var doneCalls atomic.Int32
	start := time.Now()
	p.Run(s, compress.NewFrameCache(0), func(*compress.Unit) { doneCalls.Add(1) })
	elapsed := time.Since(start)
	var total time.Duration
	for _, u := range units {
		select {
		case <-u.Done():
		case <-time.After(10 * time.Second):
			t.Fatalf("a unit never finished")
		}
		if u.Result() != compress.Compressed {
			t.Fatalf("result %q", u.Result())
		}
		total += u.Took()
	}
	if n := waitCalls(func() int { return int(doneCalls.Load()) }, 40); n != 40 {
		t.Fatalf("done calls %d", n)
	}
	if total < 4*compress.SyncBudget {
		t.Skipf("the plan deflated in %v in total: too fast on this machine to show the budget", total)
	}
	if elapsed > total/2 {
		t.Fatalf("Run spent %v on the caller for %v of deflate in total: the budget of %v did not move the rest off", elapsed, total, compress.SyncBudget)
	}
}

// A page unit: found in cache it is a cache_hit with the cached bytes and no deflate; made here it is
// stored in cache under its key, so the next plan hits.
func TestPlanPageUnitsUseTheCache(t *testing.T) {
	cache := compress.NewFrameCache(8)
	text := elementsJSON(10)
	k := "pres-1/1\x001\x00full\x000"
	p := compress.NewPlan()
	u := p.Unit("p:1", compress.KindPage, text, k)
	p.Run(shared, cache, func(*compress.Unit) {})
	waitUnit(t, u)
	if u.Result() != compress.Compressed || u.Frame()[0] != frame.PrefixDeflate {
		t.Fatalf("first: %q", u.Result())
	}
	cached, ok := cache.Get(k)
	if !ok || !bytes.Equal(cached, u.Frame()) {
		t.Fatalf("the page frame was not stored in cache")
	}
	p2 := compress.NewPlan()
	hit := p2.Unit("p:1", compress.KindPage, text, k)
	p2.Run(shared, cache, func(*compress.Unit) {})
	waitUnit(t, hit)
	if hit.Result() != compress.CacheHit || !bytes.Equal(hit.Frame(), cached) || hit.Took() != 0 {
		t.Fatalf("second: %q took %v same bytes %v", hit.Result(), hit.Took(), bytes.Equal(hit.Frame(), cached))
	}
	// A page unit under minBytes: skipped_small, and not worth caching (nothing to reuse).
	p3 := compress.NewPlan()
	small := p3.Unit("p:2", compress.KindPage, []byte(`{"t":"page","elements":[]}`), "pres-1/1\x001\x00full\x009")
	p3.Run(shared, cache, func(*compress.Unit) {})
	waitUnit(t, small)
	if small.Result() != compress.SkippedSmall || small.Frame()[0] != frame.PrefixJSON {
		t.Fatalf("small page: %q", small.Result())
	}
	// A shared unit never touches the cache.
	before := cache.Len()
	p4 := compress.NewPlan()
	sh := p4.Unit("e:1", compress.KindShared, text, "")
	p4.Run(shared, cache, func(*compress.Unit) {})
	waitUnit(t, sh)
	if cache.Len() != before {
		t.Fatalf("a shared unit changed the cache")
	}
	// A page unit without a key (a restricted view) is made and not stored.
	p5 := compress.NewPlan()
	restricted := p5.Unit("p:3", compress.KindPage, text, "")
	p5.Run(shared, cache, func(*compress.Unit) {})
	waitUnit(t, restricted)
	if restricted.Result() != compress.Compressed || cache.Len() != before {
		t.Fatalf("restricted: %q cache %d", restricted.Result(), cache.Len())
	}
}

// done may be called from any goroutine; a slow done of one unit does not hold the others, and the
// writers waiting on Done of another unit are not blocked by it.
func TestPlanDoneRunsPerUnitIndependently(t *testing.T) {
	s := compress.Settings{Mode: compress.Shared, MinBytes: 0, Level: 1, OffThreadBytes: 0}
	p := compress.NewPlan()
	a := p.Unit("e:a", compress.KindShared, elementsJSON(5), "")
	b := p.Unit("e:b", compress.KindShared, elementsJSON(6), "")
	block := make(chan struct{})
	var first atomic.Pointer[compress.Unit]
	p.Run(s, compress.NewFrameCache(0), func(u *compress.Unit) {
		if first.CompareAndSwap(nil, u) {
			<-block
		}
	})
	select {
	case <-a.Done():
	case <-time.After(5 * time.Second):
		t.Fatalf("a never finished")
	}
	select {
	case <-b.Done():
	case <-time.After(5 * time.Second):
		t.Fatalf("b never finished while another unit's done was blocked")
	}
	close(block)
}
