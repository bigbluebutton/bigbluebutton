package compress_test

// The cache of compressed page answers (M5-SPEC section 1 item 4 and section 2, src/compress/cache.ts,
// test/compress-cache.test.ts): an LRU of at most maxEntries frames keyed by (pageId, seq, class,
// from). A frame deflated once is reused for every socket that asks the same page at the same seq and
// class; the entry untouched longest goes first, a read or a rewrite makes an entry recent again.
// GetOrMake (the Go addition: the writers of the deflate sockets compress the chunks through it)
// makes a key once while concurrent callers wait for it.

import (
	"bytes"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/compress"
)

// key is a key as the ticker would build it: page, seq, visibility class, the sinceSeq of a catch-up
// (0 for a snapshot).
func key(pageID string, seq int, class string, from int) string {
	return fmt.Sprintf("%s\x00%d\x00%s\x00%d", pageID, seq, class, from)
}

func fr(tag string) []byte { return append([]byte{0x01}, tag...) }

func tagOf(f []byte) string {
	if len(f) == 0 {
		return ""
	}
	return string(f[1:])
}

func TestNewCacheIsEmpty(t *testing.T) {
	c := compress.NewFrameCache(64)
	if c.Len() != 0 {
		t.Fatalf("Len %d", c.Len())
	}
	if f, ok := c.Get(key("pres-1/1", 1, "full", 0)); ok || f != nil {
		t.Fatalf("a miss returned %v %v", f, ok)
	}
	if _, ok := c.Get(""); ok {
		t.Fatalf("the empty key hit")
	}
	if c.Len() != 0 {
		t.Fatalf("a miss stores nothing: Len %d", c.Len())
	}
}

func TestSetThenGetReturnsTheSameBytes(t *testing.T) {
	c := compress.NewFrameCache(64)
	k := key("pres-1/1", 5, "full", 0)
	first := fr("first")
	c.Set(k, first)
	if c.Len() != 1 {
		t.Fatalf("Len %d", c.Len())
	}
	got, ok := c.Get(k)
	if !ok || !bytes.Equal(got, first) {
		t.Fatalf("Get: %q %v", got, ok)
	}
	// The same slice back (the frame is written to every socket, never copied).
	if &got[0] != &first[0] {
		t.Fatalf("Get copied the frame")
	}
	if again, _ := c.Get(k); !bytes.Equal(again, first) {
		t.Fatalf("a read consumed the entry")
	}
	second := fr("second")
	c.Set(k, second)
	if c.Len() != 1 {
		t.Fatalf("one key, one entry: Len %d", c.Len())
	}
	if got, _ := c.Get(k); !bytes.Equal(got, second) {
		t.Fatalf("the rewrite wins: %q", got)
	}
}

func TestKeysThatDifferInOneComponentAreSeparate(t *testing.T) {
	c := compress.NewFrameCache(64)
	base := key("pres-1/1", 5, "full", 0)
	variants := []string{key("pres-1/2", 5, "full", 0), key("pres-1/1", 6, "full", 0), key("pres-1/1", 5, "restricted", 0), key("pres-1/1", 5, "full", 3)}
	c.Set(base, fr("base"))
	for i, k := range variants {
		c.Set(k, fr(fmt.Sprintf("v%d", i)))
	}
	if c.Len() != 1+len(variants) {
		t.Fatalf("Len %d", c.Len())
	}
	if got, _ := c.Get(base); tagOf(got) != "base" {
		t.Fatalf("base: %q", got)
	}
	for i, k := range variants {
		if got, _ := c.Get(k); tagOf(got) != fmt.Sprintf("v%d", i) {
			t.Fatalf("variant %d: %q", i, got)
		}
	}
}

func TestPastMaxEntriesTheOldestGoes(t *testing.T) {
	c := compress.NewFrameCache(3)
	keys := []string{key("p", 1, "full", 0), key("p", 2, "full", 0), key("p", 3, "full", 0), key("p", 4, "full", 0)}
	for i := 0; i < 3; i++ {
		c.Set(keys[i], fr(fmt.Sprintf("f%d", i+1)))
	}
	if c.Len() != 3 {
		t.Fatalf("Len %d", c.Len())
	}
	c.Set(keys[3], fr("f4"))
	if c.Len() != 3 {
		t.Fatalf("never above maxEntries: Len %d", c.Len())
	}
	if _, ok := c.Get(keys[0]); ok {
		t.Fatalf("the first one written stayed")
	}
	for i, want := range []string{"", "f2", "f3", "f4"} {
		if i == 0 {
			continue
		}
		if got, _ := c.Get(keys[i]); tagOf(got) != want {
			t.Fatalf("key %d: %q, want %s", i, got, want)
		}
	}
}

func TestGetMakesAnEntryRecent(t *testing.T) {
	c := compress.NewFrameCache(2)
	a, b, cc, d := key("p", 1, "full", 0), key("p", 2, "full", 0), key("p", 3, "full", 0), key("p", 4, "full", 0)
	c.Set(a, fr("a"))
	c.Set(b, fr("b"))
	if _, ok := c.Get(a); !ok {
		t.Fatalf("a is read: it is the most recent now")
	}
	c.Set(cc, fr("c"))
	if _, ok := c.Get(b); ok {
		t.Fatalf("b, untouched since its write, stayed")
	}
	if got, _ := c.Get(a); tagOf(got) != "a" {
		t.Fatalf("a went")
	}
	if got, _ := c.Get(cc); tagOf(got) != "c" {
		t.Fatalf("c went")
	}
	// Order now (oldest first): a, c. Reading a again, then writing d: c goes.
	c.Get(a)
	c.Set(d, fr("d"))
	if _, ok := c.Get(cc); ok {
		t.Fatalf("c, the one not read, stayed")
	}
	if got, _ := c.Get(a); tagOf(got) != "a" {
		t.Fatalf("a went")
	}
	if got, _ := c.Get(d); tagOf(got) != "d" {
		t.Fatalf("d went")
	}
	if c.Len() != 2 {
		t.Fatalf("Len %d", c.Len())
	}
}

func TestSetOfAnExistingKeyMakesItRecent(t *testing.T) {
	c := compress.NewFrameCache(2)
	a, b, cc := key("p", 1, "full", 0), key("p", 2, "full", 0), key("p", 3, "full", 0)
	c.Set(a, fr("a1"))
	c.Set(b, fr("b"))
	c.Set(a, fr("a2"))
	c.Set(cc, fr("c"))
	if _, ok := c.Get(b); ok {
		t.Fatalf("b was the one untouched longest")
	}
	if got, _ := c.Get(a); tagOf(got) != "a2" {
		t.Fatalf("a: %q, want a2", got)
	}
	if got, _ := c.Get(cc); tagOf(got) != "c" {
		t.Fatalf("c went")
	}
	if c.Len() != 2 {
		t.Fatalf("Len %d", c.Len())
	}
}

func TestOnlyTheLastMaxEntriesStay(t *testing.T) {
	const max, total = 64, 1000
	c := compress.NewFrameCache(max)
	for seq := 0; seq < total; seq++ {
		c.Set(key("p", seq, "full", 0), fr(fmt.Sprintf("f%d", seq)))
		if c.Len() > max {
			t.Fatalf("Len %d after %d writes", c.Len(), seq+1)
		}
	}
	if c.Len() != max {
		t.Fatalf("Len %d, want %d", c.Len(), max)
	}
	for seq := 0; seq < total-max; seq++ {
		if _, ok := c.Get(key("p", seq, "full", 0)); ok {
			t.Fatalf("seq %d stayed", seq)
		}
	}
	for seq := total - max; seq < total; seq++ {
		if got, _ := c.Get(key("p", seq, "full", 0)); tagOf(got) != fmt.Sprintf("f%d", seq) {
			t.Fatalf("seq %d went", seq)
		}
	}
}

func TestMaxEntriesOneAndZero(t *testing.T) {
	one := compress.NewFrameCache(1)
	one.Set("a", fr("a"))
	one.Set("b", fr("b"))
	if one.Len() != 1 {
		t.Fatalf("Len %d", one.Len())
	}
	if _, ok := one.Get("a"); ok {
		t.Fatalf("a stayed")
	}
	if got, _ := one.Get("b"); tagOf(got) != "b" {
		t.Fatalf("b went")
	}
	// cacheEntries 0 turns the cache off: every page answer is compressed again.
	none := compress.NewFrameCache(0)
	none.Set("a", fr("a"))
	if none.Len() != 0 {
		t.Fatalf("Len %d", none.Len())
	}
	if _, ok := none.Get("a"); ok {
		t.Fatalf("a cache of zero entries kept a frame")
	}
}

// GetOrMake: a miss calls make once and stores the frame (hit false); the next call is a hit with
// the same bytes; with maxEntries 0 nothing is kept, so every call makes.
func TestGetOrMake(t *testing.T) {
	c := compress.NewFrameCache(4)
	calls := 0
	k := key("p", 1, "full", 0)
	f, hit := c.GetOrMake(k, func() []byte { calls++; return fr("made") })
	if hit || tagOf(f) != "made" || calls != 1 {
		t.Fatalf("first: hit %v frame %q calls %d", hit, f, calls)
	}
	if c.Len() != 1 {
		t.Fatalf("stored: Len %d", c.Len())
	}
	g, hit := c.GetOrMake(k, func() []byte { calls++; return fr("again") })
	if !hit || tagOf(g) != "made" || calls != 1 {
		t.Fatalf("second: hit %v frame %q calls %d", hit, g, calls)
	}
	if &g[0] != &f[0] {
		t.Fatalf("the hit is not the same slice")
	}
	if got, ok := c.Get(k); !ok || !bytes.Equal(got, f) {
		t.Fatalf("Get after GetOrMake: %q %v", got, ok)
	}
	// Another key makes again; the LRU still applies.
	for i := 2; i <= 5; i++ {
		c.GetOrMake(key("p", i, "full", 0), func() []byte { calls++; return fr("x") })
	}
	if calls != 5 {
		t.Fatalf("calls %d", calls)
	}
	if c.Len() != 4 {
		t.Fatalf("Len %d, want 4", c.Len())
	}
	if _, ok := c.Get(k); ok {
		t.Fatalf("the oldest entry stayed past maxEntries")
	}
	none := compress.NewFrameCache(0)
	n := 0
	none.GetOrMake("a", func() []byte { n++; return fr("a") })
	if _, hit := none.GetOrMake("a", func() []byte { n++; return fr("a") }); hit || n != 2 {
		t.Fatalf("maxEntries 0: hit %v makes %d", hit, n)
	}
}

// Concurrent callers of one key share one make: the others wait for it and get a hit with the same
// bytes; different keys are made in parallel and never block each other.
func TestGetOrMakeMakesOnceForConcurrentCallers(t *testing.T) {
	for _, entries := range []int{64, 0} {
		c := compress.NewFrameCache(entries)
		var makes atomic.Int32
		var hits atomic.Int32
		release := make(chan struct{})
		const callers = 16
		results := make([][]byte, callers)
		var wg sync.WaitGroup
		for i := 0; i < callers; i++ {
			wg.Add(1)
			go func(i int) {
				defer wg.Done()
				f, hit := c.GetOrMake("shared", func() []byte {
					makes.Add(1)
					<-release
					return fr("one")
				})
				if hit {
					hits.Add(1)
				}
				results[i] = f
			}(i)
		}
		// Another key while the first make is blocked: it must not wait for it.
		other := make(chan struct{})
		go func() {
			defer close(other)
			c.GetOrMake("other", func() []byte { return fr("other") })
		}()
		select {
		case <-other:
		case <-time.After(2 * time.Second):
			t.Fatalf("entries %d: a make of another key waited behind the blocked one", entries)
		}
		time.Sleep(20 * time.Millisecond)
		close(release)
		wg.Wait()
		if makes.Load() != 1 {
			t.Fatalf("entries %d: %d makes for %d concurrent callers, want 1", entries, makes.Load(), callers)
		}
		if hits.Load() != callers-1 {
			t.Fatalf("entries %d: %d hits, want %d (every waiter)", entries, hits.Load(), callers-1)
		}
		for i, f := range results {
			if tagOf(f) != "one" {
				t.Fatalf("entries %d: caller %d got %q", entries, i, f)
			}
		}
		if entries == 0 && c.Len() != 0 {
			t.Fatalf("maxEntries 0 kept %d entries", c.Len())
		}
	}
}
