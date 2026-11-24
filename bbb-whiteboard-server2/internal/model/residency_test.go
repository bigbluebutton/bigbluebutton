// The pure residency functions (src/model/residency.ts, test/residency.test.ts) and the shared page
// snapshots (src/model/snapshots.ts, test/snapshots.test.ts): which resident pages leave memory and why,
// which tombstones leave and where the horizon lands, the five answers to a subscribe, and the LRU of
// full answers. No I/O, no timers: the caller passes the clock.
package model_test

import (
	"fmt"
	"reflect"
	"sort"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

const (
	resNow    int64 = 1_700_000_000_000
	idleMs    int64 = 10 * 60_000
	horizonMs int64 = 30 * 60_000
)

// use is a resident page as the board reports it: idle-eligible unless a field says otherwise.
func use(pageID string, fields func(*model.PageUse)) model.PageUse {
	p := model.PageUse{PageID: pageID, Elements: 10, Subscribers: 0, LastUseAt: resNow - idleMs}
	if fields != nil {
		fields(&p)
	}
	return p
}

func unloads(list []model.Unload) string {
	parts := make([]string, 0, len(list))
	for _, u := range list {
		parts = append(parts, u.PageID+":"+u.Reason)
	}
	return strings.Join(parts, " ")
}

func TestPagesToUnload(t *testing.T) {
	old := resNow - 10*idleMs
	cases := []struct {
		name  string
		pages []model.PageUse
		max   int
		want  string
	}{
		{"no pages", nil, 100_000, ""},
		{"in use or recent under the limit", []model.PageUse{
			use("p/1", func(p *model.PageUse) { p.Subscribers = 1 }),
			use("p/2", func(p *model.PageUse) { p.LastUseAt = resNow - 1000 }),
			use("p/3", func(p *model.PageUse) { p.LastUseAt = resNow }),
		}, 100_000, ""},
		{"idle at exactly the idle time leaves, one ms short stays, input order", []model.PageUse{
			use("p/1", func(p *model.PageUse) { p.LastUseAt = resNow - idleMs }),
			use("p/2", func(p *model.PageUse) { p.LastUseAt = resNow - idleMs + 1 }),
			use("p/3", func(p *model.PageUse) { p.LastUseAt = resNow - 2*idleMs }),
		}, 100_000, "p/1:idle p/3:idle"},
		{"never a subscribed, busy or unpersisted page, however idle and over the limit", []model.PageUse{
			use("p/sub", func(p *model.PageUse) { p.Subscribers = 1; p.LastUseAt = old; p.Elements = 50_000 }),
			use("p/busy", func(p *model.PageUse) { p.Busy = true; p.LastUseAt = old; p.Elements = 50_000 }),
			use("p/dirty", func(p *model.PageUse) { p.Unpersisted = true; p.LastUseAt = old; p.Elements = 50_000 }),
		}, 1000, ""},
		{"a free page beside them leaves alone", []model.PageUse{
			use("p/sub", func(p *model.PageUse) { p.Subscribers = 1; p.LastUseAt = old; p.Elements = 50_000 }),
			use("p/busy", func(p *model.PageUse) { p.Busy = true; p.LastUseAt = old; p.Elements = 50_000 }),
			use("p/dirty", func(p *model.PageUse) { p.Unpersisted = true; p.LastUseAt = old; p.Elements = 50_000 }),
			use("p/free", func(p *model.PageUse) { p.LastUseAt = old; p.Elements = 50_000 }),
		}, 1000, "p/free:idle"},
		{"lru: over the limit the eligible pages leave oldest first before their idle time; subscribed stay", []model.PageUse{
			use("p/a", func(p *model.PageUse) { p.Elements = 40; p.LastUseAt = resNow - 5000 }),
			use("p/b", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 9000 }),
			use("p/c", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 1000 }),
			use("p/d", func(p *model.PageUse) { p.Elements = 20; p.LastUseAt = resNow - 7000; p.Subscribers = 2 }),
		}, 70, "p/b:lru p/a:lru"},
		{"lru stops at the limit: a total equal to the limit needs nothing", []model.PageUse{
			use("p/a", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - 3000 }),
			use("p/b", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - 2000 }),
		}, 100, ""},
		{"lru: one element over makes the oldest leave", []model.PageUse{
			use("p/a", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - 3000 }),
			use("p/b", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - 2000 }),
		}, 99, "p/a:lru"},
		{"idle and lru together: the idle page's elements count first", []model.PageUse{
			use("p/idle", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - idleMs }),
			use("p/b", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 100 }),
			use("p/c", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 200 }),
		}, 60, "p/idle:idle"},
		{"idle and lru together: lru takes only what is still needed, oldest first, after the idle ones", []model.PageUse{
			use("p/idle", func(p *model.PageUse) { p.Elements = 50; p.LastUseAt = resNow - idleMs }),
			use("p/b", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 100 }),
			use("p/c", func(p *model.PageUse) { p.Elements = 30; p.LastUseAt = resNow - 200 }),
		}, 50, "p/idle:idle p/c:lru"},
		{"every eligible page gone and still above the limit: the ineligible stay", []model.PageUse{
			use("p/busy", func(p *model.PageUse) { p.Elements = 100; p.Busy = true; p.LastUseAt = resNow - 5000 }),
			use("p/sub", func(p *model.PageUse) { p.Elements = 100; p.Subscribers = 1; p.LastUseAt = resNow - 5000 }),
			use("p/free", func(p *model.PageUse) { p.Elements = 10; p.LastUseAt = resNow - 1000 }),
		}, 50, "p/free:lru"},
		{"lru is stable for equal times", []model.PageUse{
			use("p/x", func(p *model.PageUse) { p.Elements = 10; p.LastUseAt = resNow - 1000 }),
			use("p/y", func(p *model.PageUse) { p.Elements = 10; p.LastUseAt = resNow - 1000 }),
			use("p/z", func(p *model.PageUse) { p.Elements = 10; p.LastUseAt = resNow - 1000 }),
		}, 15, "p/x:lru p/y:lru"},
		{"limit 0 empties memory of every eligible page", []model.PageUse{
			use("p/a", func(p *model.PageUse) { p.Elements = 1; p.LastUseAt = resNow }),
			use("p/b", func(p *model.PageUse) { p.Elements = 1; p.LastUseAt = resNow; p.Subscribers = 1 }),
		}, 0, "p/a:lru"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			copyIn := append([]model.PageUse(nil), tc.pages...)
			got := model.PagesToUnload(tc.pages, resNow, idleMs, tc.max)
			if s := unloads(got); s != tc.want {
				t.Errorf("PagesToUnload = %q, want %q", s, tc.want)
			}
			if !reflect.DeepEqual(copyIn, tc.pages) {
				t.Errorf("the input was changed")
			}
			seen := map[string]bool{}
			for _, u := range got {
				if seen[u.PageID] {
					t.Errorf("%s named twice", u.PageID)
				}
				seen[u.PageID] = true
				if u.Reason != model.UnloadIdle && u.Reason != model.UnloadLRU {
					t.Errorf("reason %q", u.Reason)
				}
			}
		})
	}
	if model.UnloadIdle != "idle" || model.UnloadLRU != "lru" {
		t.Errorf("reasons %q %q, want idle and lru (the metric labels)", model.UnloadIdle, model.UnloadLRU)
	}
}

func sortedSeqs(list []int64) []int64 {
	out := append([]int64(nil), list...)
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

func TestHorizonCut(t *testing.T) {
	twelve := func(updated func(seq int64) int64) []model.Tombstone {
		out := make([]model.Tombstone, 0, 12)
		for i := int64(1); i <= 12; i++ {
			out = append(out, model.Tombstone{Seq: i, Updated: updated(i)})
		}
		return out
	}
	cases := []struct {
		name        string
		tombstones  []model.Tombstone
		max         int
		wantDrop    []int64
		wantHorizon int64
	}{
		{"no tombstones", nil, 600, nil, 0},
		{"all recent and under the count", []model.Tombstone{{Seq: 4, Updated: resNow - 1000}, {Seq: 9, Updated: resNow}}, 600, nil, 0},
		{"by age: exactly the horizon leaves, one ms inside stays, whatever the input order", []model.Tombstone{
			{Seq: 5, Updated: resNow - horizonMs + 1}, {Seq: 1, Updated: resNow - 2*horizonMs}, {Seq: 3, Updated: resNow - horizonMs},
		}, 600, []int64{1, 3}, 3},
		{"by age, reversed input", []model.Tombstone{
			{Seq: 3, Updated: resNow - horizonMs}, {Seq: 1, Updated: resNow - 2*horizonMs}, {Seq: 5, Updated: resNow - horizonMs + 1},
		}, 600, []int64{1, 3}, 3},
		{"by count: past maxTombstones the lowest seqs leave until maxTombstones remain", twelve(func(seq int64) int64 { return resNow - (13-seq)*1000 }), 10, []int64{1, 2}, 2},
		{"at the count nothing leaves", twelve(func(seq int64) int64 { return resNow - (13-seq)*1000 }), 12, nil, 0},
		{"age and count together: the union", twelve(func(seq int64) int64 {
			if seq <= 3 {
				return resNow - 2*horizonMs + seq
			}
			return resNow - (13-seq)*1000
		}), 10, []int64{1, 2, 3}, 3},
		{"count 1 with two old ones", []model.Tombstone{{Seq: 2, Updated: resNow - 2*horizonMs}, {Seq: 1, Updated: resNow - 2*horizonMs}}, 1, []int64{1, 2}, 2},
		{"count 0 drops every recent one, lowest first", []model.Tombstone{{Seq: 7, Updated: resNow}, {Seq: 2, Updated: resNow}}, 0, []int64{2, 7}, 7},
		{"a negative count is 0", []model.Tombstone{{Seq: 7, Updated: resNow}, {Seq: 2, Updated: resNow}}, -3, []int64{2, 7}, 7},
		{"count: the kept ones are the newest seqs, not the newest updated", []model.Tombstone{
			{Seq: 1, Updated: resNow}, {Seq: 2, Updated: resNow - 5000}, {Seq: 3, Updated: resNow - 9000},
		}, 2, []int64{1}, 1},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			copyIn := append([]model.Tombstone(nil), tc.tombstones...)
			drop, horizon := model.HorizonCut(tc.tombstones, resNow, horizonMs, tc.max)
			if got := sortedSeqs(drop); !reflect.DeepEqual(got, sortedSeqs(tc.wantDrop)) {
				t.Errorf("drop %v, want %v", got, tc.wantDrop)
			}
			if horizon != tc.wantHorizon {
				t.Errorf("compactedBelowSeq %d, want %d", horizon, tc.wantHorizon)
			}
			seen := map[int64]bool{}
			for _, s := range drop {
				if seen[s] {
					t.Errorf("seq %d listed twice", s)
				}
				seen[s] = true
			}
			if !reflect.DeepEqual(copyIn, tc.tombstones) {
				t.Errorf("the input was changed")
			}
		})
	}
	// The age rule lists in input order; the count rule appends the lowest seqs after them.
	drop, _ := model.HorizonCut([]model.Tombstone{
		{Seq: 9, Updated: resNow - 2*horizonMs}, {Seq: 4, Updated: resNow - 2*horizonMs}, {Seq: 6, Updated: resNow}, {Seq: 2, Updated: resNow}, {Seq: 8, Updated: resNow},
	}, resNow, horizonMs, 1)
	if !reflect.DeepEqual(drop, []int64{9, 4, 2, 6}) {
		t.Errorf("drop order %v, want [9 4 2 6] (age in input order, then the lowest seqs)", drop)
	}
}

func TestSubscribeAnswer(t *testing.T) {
	answer := func(full, empty bool, reason string) model.Answer {
		return model.Answer{Full: full, Empty: empty, Reason: reason}
	}
	cases := []struct {
		name     string
		since    float64
		hasSince bool
		seq      int64
		horizon  int64
		want     model.Answer
	}{
		{"no sinceSeq: full, requested", 0, false, 9, 0, answer(true, false, model.AnswerRequested)},
		{"no sinceSeq on an empty page", 0, false, 0, 0, answer(true, false, model.AnswerRequested)},
		{"no sinceSeq ignores the value", 77, false, 9, 0, answer(true, false, model.AnswerRequested)},
		{"horizon <= sinceSeq < seq: a since answer", 4, true, 9, 0, answer(false, false, model.AnswerRequested)},
		{"the horizon itself is inside", 3, true, 9, 3, answer(false, false, model.AnswerRequested)},
		{"just under the seq", 8, true, 9, 3, answer(false, false, model.AnswerRequested)},
		{"sinceSeq == seq: one empty complete page", 9, true, 9, 0, answer(false, true, model.AnswerRequested)},
		{"a fresh page and a client at 0", 0, true, 0, 0, answer(false, true, model.AnswerRequested)},
		{"sinceSeq > seq: full, ahead", 10, true, 9, 0, answer(true, false, model.AnswerAhead)},
		{"ahead of an empty page", 1, true, 0, 0, answer(true, false, model.AnswerAhead)},
		{"sinceSeq < horizon: full, horizon", 2, true, 9, 3, answer(true, false, model.AnswerHorizon)},
		{"0 is below any horizon above 0", 0, true, 9, 3, answer(true, false, model.AnswerHorizon)},
		{"horizon 0 never answers horizon", 0, true, 5, 0, answer(false, false, model.AnswerRequested)},
		{"sinceSeq == seq == horizon: the empty page, not a full one", 5, true, 5, 5, answer(false, true, model.AnswerRequested)},
		{"ahead wins over horizon", 12, true, 9, 10, answer(true, false, model.AnswerAhead)},
		{"a fraction inside the window is a since answer", 4.5, true, 9, 3, answer(false, false, model.AnswerRequested)},
		{"a fraction just above the seq is ahead", 9.5, true, 9, 0, answer(true, false, model.AnswerAhead)},
		{"a fraction just below the horizon is horizon", 2.5, true, 9, 3, answer(true, false, model.AnswerHorizon)},
		{"a negative sinceSeq is below horizon 0 too (sinceSeq < horizon)", -1, true, 9, 0, answer(true, false, model.AnswerHorizon)},
		{"a negative sinceSeq under a horizon is horizon", -1, true, 9, 1, answer(true, false, model.AnswerHorizon)},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := model.SubscribeAnswer(tc.since, tc.hasSince, tc.seq, tc.horizon)
			if got != tc.want {
				t.Errorf("SubscribeAnswer(%v, %v, %d, %d) = %+v, want %+v", tc.since, tc.hasSince, tc.seq, tc.horizon, got, tc.want)
			}
		})
	}
	if model.AnswerRequested != "requested" || model.AnswerAhead != "ahead" || model.AnswerHorizon != "horizon" {
		t.Errorf("reasons %q %q %q (the wb_catchup_total labels)", model.AnswerRequested, model.AnswerAhead, model.AnswerHorizon)
	}
}

// snapKey is a key as the page answer builds it: meeting, page, announced seq, visibility class.
func snapKey(page string, seq int64, class string) string {
	return "meeting-1\x00" + page + "\x00" + fmt.Sprint(seq) + "\x00" + class
}

func snapStored(id string, seq int64) model.Stored {
	return model.Stored{Element: rect(id, nil), PageID: page1, Seq: seq, CreatedBy: "writer", UpdatedBy: "writer"}
}

func sameSlice(a, b []model.Stored) bool {
	if len(a) != len(b) {
		return false
	}
	if len(a) == 0 {
		return true
	}
	return &a[0] == &b[0]
}

func TestSnapshotCacheEmptyAndMiss(t *testing.T) {
	c := model.NewSnapshotCache(256)
	if c.Len() != 0 {
		t.Fatalf("Len %d, want 0", c.Len())
	}
	if _, ok := c.Get(snapKey(page1, 1, "all")); ok {
		t.Fatalf("a miss returned ok")
	}
	if _, ok := c.Get(""); ok {
		t.Fatalf("the empty key returned ok")
	}
	if c.Len() != 0 {
		t.Fatalf("a miss stored something")
	}
}

func TestSnapshotCacheSetGetSameListAndRewrite(t *testing.T) {
	c := model.NewSnapshotCache(256)
	k := snapKey(page1, 5, "all")
	first := []model.Stored{snapStored("a", 1), snapStored("b", 5)}
	c.Set(k, first)
	if c.Len() != 1 {
		t.Fatalf("Len %d, want 1", c.Len())
	}
	got, ok := c.Get(k)
	if !ok || !sameSlice(got, first) {
		t.Fatalf("Get did not return the very same list (it is sliced into chunks for every socket, never copied)")
	}
	got, ok = c.Get(k)
	if !ok || !sameSlice(got, first) {
		t.Fatalf("a read consumed the entry")
	}
	second := []model.Stored{snapStored("a", 1)}
	c.Set(k, second)
	if c.Len() != 1 {
		t.Fatalf("one key, one entry: Len %d", c.Len())
	}
	if got, _ := c.Get(k); !sameSlice(got, second) {
		t.Fatalf("the rewrite did not win")
	}
	// An empty list is a snapshot too (an empty page at a seq).
	empty := []model.Stored{}
	c.Set(snapKey(page1, 0, "all"), empty)
	if got, ok := c.Get(snapKey(page1, 0, "all")); !ok || len(got) != 0 {
		t.Fatalf("an empty list: (%v, %v)", got, ok)
	}
	if c.Len() != 2 {
		t.Fatalf("Len %d, want 2", c.Len())
	}
}

func TestSnapshotCacheKeysDifferByAnyComponent(t *testing.T) {
	c := model.NewSnapshotCache(256)
	base := snapKey(page1, 5, "all")
	variants := []string{snapKey(page2, 5, "all"), snapKey(page1, 6, "all"), snapKey(page1, 5, "user:viewer"), "meeting-2\x00" + page1 + "\x005\x00all"}
	c.Set(base, []model.Stored{snapStored("base", 5)})
	for i, k := range variants {
		c.Set(k, []model.Stored{snapStored(fmt.Sprintf("v%d", i), 5)})
	}
	if c.Len() != 1+len(variants) {
		t.Fatalf("Len %d, want %d", c.Len(), 1+len(variants))
	}
	if got, _ := c.Get(base); len(got) != 1 || got[0].Element["id"] != "base" {
		t.Errorf("base entry lost")
	}
	for i, k := range variants {
		if got, _ := c.Get(k); len(got) != 1 || got[0].Element["id"] != fmt.Sprintf("v%d", i) {
			t.Errorf("variant %d lost its own list", i)
		}
	}
}

func TestSnapshotCacheEvictsTheEntryUntouchedLongest(t *testing.T) {
	c := model.NewSnapshotCache(3)
	keys := []string{snapKey("p", 1, "all"), snapKey("p", 2, "all"), snapKey("p", 3, "all"), snapKey("p", 4, "all")}
	for i := 0; i < 3; i++ {
		c.Set(keys[i], []model.Stored{snapStored(fmt.Sprintf("e%d", i+1), int64(i+1))})
	}
	if c.Len() != 3 {
		t.Fatalf("Len %d", c.Len())
	}
	c.Set(keys[3], []model.Stored{snapStored("e4", 4)})
	if c.Len() != 3 {
		t.Fatalf("Len %d past the limit, want 3", c.Len())
	}
	if _, ok := c.Get(keys[0]); ok {
		t.Errorf("the first entry, untouched longest, stayed")
	}
	for _, k := range keys[1:] {
		if _, ok := c.Get(k); !ok {
			t.Errorf("%q left", k)
		}
	}
}

func TestSnapshotCacheGetAndRewriteMakeAnEntryRecent(t *testing.T) {
	k := func(seq int64) string { return snapKey("p", seq, "all") }
	c := model.NewSnapshotCache(3)
	c.Set(k(1), []model.Stored{snapStored("e1", 1)})
	c.Set(k(2), []model.Stored{snapStored("e2", 2)})
	c.Set(k(3), []model.Stored{snapStored("e3", 3)})
	if _, ok := c.Get(k(1)); !ok {
		t.Fatalf("k1 missing")
	}
	c.Set(k(4), []model.Stored{snapStored("e4", 4)})
	if c.Len() != 3 {
		t.Fatalf("Len %d", c.Len())
	}
	if _, ok := c.Get(k(2)); ok {
		t.Errorf("k2, untouched longest after the read of k1, stayed")
	}
	for _, seq := range []int64{1, 3, 4} {
		if _, ok := c.Get(k(seq)); !ok {
			t.Errorf("k%d left", seq)
		}
	}
	// A rewrite too.
	c = model.NewSnapshotCache(3)
	c.Set(k(1), []model.Stored{snapStored("e1", 1)})
	c.Set(k(2), []model.Stored{snapStored("e2", 2)})
	c.Set(k(3), []model.Stored{snapStored("e3", 3)})
	c.Set(k(1), []model.Stored{snapStored("e1b", 1)})
	c.Set(k(4), []model.Stored{snapStored("e4", 4)})
	if _, ok := c.Get(k(2)); ok {
		t.Errorf("k2 stayed after the rewrite of k1")
	}
	if got, _ := c.Get(k(1)); len(got) != 1 || got[0].Element["id"] != "e1b" {
		t.Errorf("k1 is not the rewrite")
	}
	if c.Len() != 3 {
		t.Errorf("Len %d", c.Len())
	}
}

func TestSnapshotCacheBounds(t *testing.T) {
	// 0 keeps nothing (snapshotEntries 0: sharing off); so does a negative bound.
	for _, n := range []int{0, -1} {
		c := model.NewSnapshotCache(n)
		c.Set(snapKey("p", 1, "all"), []model.Stored{snapStored("e1", 1)})
		if c.Len() != 0 {
			t.Errorf("NewSnapshotCache(%d) kept %d", n, c.Len())
		}
		if _, ok := c.Get(snapKey("p", 1, "all")); ok {
			t.Errorf("NewSnapshotCache(%d) answered a Get", n)
		}
	}
	// 1 keeps exactly the last entry set or read.
	c := model.NewSnapshotCache(1)
	c.Set(snapKey("p", 1, "all"), []model.Stored{snapStored("e1", 1)})
	c.Set(snapKey("p", 2, "all"), []model.Stored{snapStored("e2", 2)})
	if c.Len() != 1 {
		t.Errorf("Len %d", c.Len())
	}
	if _, ok := c.Get(snapKey("p", 1, "all")); ok {
		t.Errorf("the first entry stayed with a bound of 1")
	}
	if got, ok := c.Get(snapKey("p", 2, "all")); !ok || got[0].Element["id"] != "e2" {
		t.Errorf("the last entry is not there")
	}
}

func TestSnapshotCacheDropPrefix(t *testing.T) {
	c := model.NewSnapshotCache(256)
	c.Set(snapKey(page1, 3, "all"), []model.Stored{snapStored("a", 3)})
	c.Set(snapKey(page1, 5, "all"), []model.Stored{snapStored("b", 5)})
	c.Set(snapKey(page1, 5, "user:viewer"), []model.Stored{})
	c.Set(snapKey(page2, 5, "all"), []model.Stored{snapStored("c", 5)})
	c.Set("meeting-2\x00"+page1+"\x005\x00all", []model.Stored{snapStored("d", 5)})
	if c.Len() != 5 {
		t.Fatalf("Len %d", c.Len())
	}
	// A page that left memory keeps none of its elements alive.
	c.DropPrefix("meeting-1\x00" + page1 + "\x00")
	if c.Len() != 2 {
		t.Errorf("Len %d after DropPrefix of the page, want 2", c.Len())
	}
	if _, ok := c.Get(snapKey(page1, 5, "all")); ok {
		t.Errorf("an entry of the page stayed")
	}
	if _, ok := c.Get(snapKey(page2, 5, "all")); !ok {
		t.Errorf("another page's entry left")
	}
	if _, ok := c.Get("meeting-2\x00" + page1 + "\x005\x00all"); !ok {
		t.Errorf("another meeting's entry left")
	}
	// A meeting that ended drops everything of it.
	c.DropPrefix("meeting-1\x00")
	if c.Len() != 1 {
		t.Errorf("Len %d after DropPrefix of the meeting, want 1", c.Len())
	}
	// A prefix that matches nothing, and the empty prefix that matches all.
	c.DropPrefix("nothing\x00")
	if c.Len() != 1 {
		t.Errorf("Len %d after a prefix matching nothing", c.Len())
	}
	c.DropPrefix("")
	if c.Len() != 0 {
		t.Errorf("Len %d after the empty prefix, want 0", c.Len())
	}
}
