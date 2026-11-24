// The board with pages on demand (board.ts fromShell, ensurePage, missing, ensureElements, unloadPage,
// compactPage, pageSince with upTo; M6-SPEC 1.2 and 6; test/residency-board.test.ts and
// test/catchup.test.ts at the board level). The board does no I/O: the rows the actor read are handed
// to AdoptPage and AdoptRows; what it must read is told by NeedsLoad and Missing.
package model_test

import (
	"fmt"
	"reflect"
	"sort"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

const page3 = "pres-1/3"

// residencyAccess is the access of test/helpers.ts: presenter, writer, writer2, a locked viewer, mod.
func residencyAccess() *model.Access {
	access := model.NewAccess()
	access.Update("presenter", fullUser(model.UserAccess{Role: "VIEWER", Presenter: true}))
	access.Update("writer", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true}))
	access.Update("writer2", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true}))
	access.Update("viewer", fullUser(model.UserAccess{Role: "VIEWER", Locked: true}))
	access.Update("mod", fullUser(model.UserAccess{Role: "MODERATOR", WriteAccess: true}))
	return access
}

// env is the clock and the persisted seq the board reads through its options.
type env struct {
	now       int64
	persisted int64
	counter   *nonceCounter
}

func newEnv() *env {
	return &env{now: clock, persisted: 0, counter: &nonceCounter{next: nonceStart}}
}

func (e *env) options() model.BoardOptions {
	return model.BoardOptions{
		Nonce:        e.counter.nonce,
		Clock:        func() int64 { return e.now },
		PersistedSeq: func() int64 { return e.persisted },
	}
}

var residencyLimits = model.Limits{MaxElementsPerPage: 50, MaxElementBytes: 4096}

// row is a committed row as Postgres returns it: owner's element with its bbb data on page, at seq.
func row(id, page string, seq int64, owner string, fields map[string]any) model.Stored {
	extra := map[string]any{
		"index":      "a" + id,
		"updated":    num("1699999999000"),
		"customData": map[string]any{"bbb": map[string]any{"createdBy": owner, "pageId": page}},
	}
	for k, v := range fields {
		extra[k] = v
	}
	return model.Stored{Element: rect(id, extra), PageID: page, Seq: seq, CreatedBy: owner, UpdatedBy: owner}
}

func directory(pairs ...string) map[string]string {
	out := map[string]string{}
	for i := 0; i+1 < len(pairs); i += 2 {
		out[pairs[i]] = pairs[i+1]
	}
	return out
}

func shellBoard(e *env, lastSeq int64, dir map[string]string) (*model.Board, *model.Access) {
	access := residencyAccess()
	return model.NewBoardFromShell("meeting-1", access, residencyLimits, model.Shell{LastSeq: lastSeq, Directory: dir}, e.options()), access
}

func sortedElementIDs(list []model.Stored) string {
	out := ids(list)
	sort.Strings(out)
	return strings.Join(out, ",")
}

func results(outcome model.CommitOutcome) string {
	parts := make([]string, 0, len(outcome.Ack.Results))
	for _, r := range outcome.Ack.Results {
		s := r.ID + ":" + r.Status
		if r.Reason != "" {
			s += "/" + r.Reason
		}
		parts = append(parts, s)
	}
	return strings.Join(parts, " ")
}

func TestShellBoardStartsWithNoResidentPage(t *testing.T) {
	e := newEnv()
	board, _ := shellBoard(e, 5, directory("a1", page1, "a2", page1, "a3", page1, "b1", page2, "b2", page2))
	if !board.Paged() {
		t.Fatalf("a board from a shell is paged")
	}
	if board.LastSeq() != 5 {
		t.Errorf("LastSeq %d, want 5 (from the shell)", board.LastSeq())
	}
	if board.MeetingID() != "meeting-1" {
		t.Errorf("MeetingID %q", board.MeetingID())
	}
	for _, p := range []string{page1, page2} {
		if board.IsResident(p) {
			t.Errorf("%s resident before any load", p)
		}
		if !board.NeedsLoad(p) {
			t.Errorf("%s has rows in the directory: NeedsLoad must be true", p)
		}
		if len(board.PageElements(p)) != 0 {
			t.Errorf("%s has elements in memory", p)
		}
	}
	if len(board.ResidentPages()) != 0 {
		t.Errorf("ResidentPages %v, want none", board.ResidentPages())
	}
	// A page with nothing in Postgres is made resident without a query.
	if board.NeedsLoad(page3) {
		t.Errorf("a page without rows must not need a load")
	}
	if board.IsResident(page3) {
		t.Errorf("a page without rows is not resident until adopted")
	}
	if _, ok := board.Element("a1"); ok {
		t.Errorf("an element body is in memory before its page loaded")
	}
	if board.Tombstones() != 0 {
		t.Errorf("Tombstones %d", board.Tombstones())
	}
	if u := board.Usage(page1); u != (model.PageUsage{}) {
		t.Errorf("Usage of a page not resident %+v, want zero", u)
	}
}

func TestBoardFromRowsHoldsEveryPage(t *testing.T) {
	e := newEnv()
	rows := []model.Stored{
		row("b1", page2, 1, "writer", nil),
		row("a1", page1, 2, "writer", nil),
		row("a2", page1, 3, "writer", map[string]any{"isDeleted": true}),
	}
	board := model.NewBoardFromRows("meeting-1", residencyAccess(), residencyLimits, rows, 7, e.options())
	if board.Paged() {
		t.Fatalf("a board from rows is not paged")
	}
	if board.LastSeq() != 7 {
		t.Errorf("LastSeq %d, want 7 (wb_meeting.last_seq above the rows)", board.LastSeq())
	}
	for _, p := range []string{page1, page2, page3} {
		if !board.IsResident(p) {
			t.Errorf("%s not resident with every page in memory", p)
		}
		if board.NeedsLoad(p) {
			t.Errorf("%s NeedsLoad with every page in memory", p)
		}
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a1,a2" {
		t.Errorf("page 1 %s, want a1,a2", got)
	}
	if got := strings.Join(board.ResidentPages(), ","); got != page2+","+page1 {
		t.Errorf("ResidentPages %s, want the pages in first write order", got)
	}
	if board.LiveCount(page1) != 1 || board.Tombstones() != 1 {
		t.Errorf("live %d tombstones %d", board.LiveCount(page1), board.Tombstones())
	}
	if n := board.UnloadPage(page1); n != 0 {
		t.Errorf("UnloadPage on a board that is not paged returned %d", n)
	}
	if len(board.PageElements(page1)) != 2 {
		t.Errorf("UnloadPage removed elements of a board that is not paged")
	}
	if got := board.Missing([]model.Change{create("zz", "a9")}); len(got) != 0 {
		t.Errorf("Missing on a board that is not paged %v", got)
	}
	// The seq is the larger of last_seq and the rows'.
	low := model.NewBoardFromRows("meeting-1", residencyAccess(), residencyLimits, rows, 2, e.options())
	if low.LastSeq() != 3 {
		t.Errorf("LastSeq %d, want 3 (the rows' max above last_seq)", low.LastSeq())
	}
	// A commit continues from there.
	mustAccept(t, low.Commit("writer", "c", "t1", page1, []model.Change{create("n", "a9")}))
	if low.LastSeq() != 4 {
		t.Errorf("LastSeq after a commit %d, want 4", low.LastSeq())
	}
	// The B1 constructor is a board that is not paged either.
	plain := model.NewBoard("meeting-1", residencyAccess(), residencyLimits, e.counter.nonce, func() int64 { return e.now })
	if plain.Paged() || !plain.IsResident(page1) || plain.NeedsLoad(page1) {
		t.Errorf("NewBoard: paged %v resident %v needsLoad %v", plain.Paged(), plain.IsResident(page1), plain.NeedsLoad(page1))
	}
}

func TestAdoptPage(t *testing.T) {
	e := newEnv()
	board, _ := shellBoard(e, 5, directory("a1", page1, "a2", page1, "a3", page1, "b1", page2, "b2", page2))
	e.now = clock + 1000
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a1", page1, 1, "writer", nil), row("a2", page1, 2, "writer", nil), row("a3", page1, 3, "writer", nil)}, CompactedBelowSeq: 0})
	if !board.IsResident(page1) || board.NeedsLoad(page1) {
		t.Fatalf("page 1 after AdoptPage: resident %v needsLoad %v", board.IsResident(page1), board.NeedsLoad(page1))
	}
	if board.IsResident(page2) {
		t.Errorf("page 2 became resident with page 1")
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a1,a2,a3" {
		t.Errorf("page 1 %s", got)
	}
	if got := strings.Join(board.ResidentPages(), ","); got != page1 {
		t.Errorf("ResidentPages %s", got)
	}
	if board.LastSeq() != 5 {
		t.Errorf("LastSeq %d changed by a load", board.LastSeq())
	}
	u := board.Usage(page1)
	if u.Elements != 3 || u.LastUseAt != clock+1000 || u.Busy || u.MaxSeq != 3 {
		t.Errorf("Usage %+v, want 3 elements, last use now, not busy, max seq 3", u)
	}
	if board.HorizonOf(page1) != 0 {
		t.Errorf("HorizonOf %d, want 0", board.HorizonOf(page1))
	}
	// A second load that lost the race leaves the page as it is.
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("zz", page1, 4, "writer", nil)}, CompactedBelowSeq: 9})
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a1,a2,a3" {
		t.Errorf("a second AdoptPage changed the page: %s", got)
	}
	if board.HorizonOf(page1) != 0 {
		t.Errorf("a second AdoptPage changed the horizon: %d", board.HorizonOf(page1))
	}
	// A page loaded with skipped tombstones has their highest seq as horizon.
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("b2", page2, 5, "writer", nil)}, CompactedBelowSeq: 4})
	if board.HorizonOf(page2) != 4 {
		t.Errorf("HorizonOf page 2 %d, want 4", board.HorizonOf(page2))
	}
	if got := strings.Join(ids(board.PageElements(page2)), ","); got != "b2" {
		t.Errorf("page 2 %s", got)
	}
	if got := strings.Join(board.ResidentPages(), ","); got != page1+","+page2 {
		t.Errorf("ResidentPages %s", got)
	}
	// A page with no rows: resident at once with an empty load, no horizon.
	board.AdoptPage(page3, model.PageLoad{})
	if !board.IsResident(page3) || board.NeedsLoad(page3) || board.HorizonOf(page3) != 0 {
		t.Errorf("empty page: resident %v needsLoad %v horizon %d", board.IsResident(page3), board.NeedsLoad(page3), board.HorizonOf(page3))
	}
	if u := board.Usage(page3); u.Elements != 0 || u.LastUseAt != clock+1000 {
		t.Errorf("Usage of the empty page %+v", u)
	}
	// The rows handed in are the board's: the Stored values it hands back read as given.
	if s, ok := board.Element("b2"); !ok || s.Seq != 5 || s.CreatedBy != "writer" || s.PageID != page2 {
		t.Errorf("Element(b2) = %+v, %v", s, ok)
	}
}

func TestCommitOnAnAdoptedPage(t *testing.T) {
	e := newEnv()
	e.persisted = 5
	board, _ := shellBoard(e, 5, directory("x", page2, "a1", page1))
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("x", page2, 5, "writer", nil)}})
	e.now = clock + 60_000
	// A patch on the loaded element merges against the stored one: accepted, version 2.
	outcome := board.Commit("writer", "writer-c1", "c-1", page2, []model.Change{patch("x", 1, map[string]any{"x": num("5")})})
	mustAccept(t, outcome)
	if len(outcome.Written) != 1 || outcome.Written[0].Seq != 6 || intField(t, outcome.Written[0].Element, "version") != 2 || intField(t, outcome.Written[0].Element, "x") != 5 {
		t.Errorf("written %+v, want x at seq 6, version 2, x 5", outcome.Written)
	}
	if board.LastSeq() != 6 || outcome.Ack.Seq != 6 {
		t.Errorf("seq %d ack %d, want 6 (continuing from the shell's last_seq)", board.LastSeq(), outcome.Ack.Seq)
	}
	// A write is a use of the page: its idle time restarts.
	if u := board.Usage(page2); u.LastUseAt != clock+60_000 || u.MaxSeq != 6 {
		t.Errorf("Usage after a write %+v", u)
	}
	// A create on the page enters the directory: the id is known on page 2 from now on.
	mustAccept(t, board.Commit("writer", "writer-c1", "c-2", page2, []model.Change{create("n", "a9")}))
	board.AdoptPage(page3, model.PageLoad{})
	wrong := board.Commit("writer", "writer-c1", "c-3", page3, []model.Change{create("n", "a9")})
	if got := results(wrong); got != "n:rejected/wrong-page" {
		t.Errorf("a create of n on page 3: %s, want wrong-page from the directory", got)
	}
	if wrong.Ack.Results[0].Element == nil {
		t.Errorf("wrong-page for an id in memory carries the stored element")
	}
	// The same on a page not yet resident: page 1 needs a load first, the actor does that.
	if !board.NeedsLoad(page1) {
		t.Errorf("page 1 still needs its load")
	}
}

func TestWrongPageFromTheDirectoryForANonResidentPage(t *testing.T) {
	e := newEnv()
	e.persisted = 1
	board, _ := shellBoard(e, 1, directory("x", page2))
	board.AdoptPage(page1, model.PageLoad{})
	// Without the row read back: wrong-page, no element, page 2 not loaded.
	outcome := board.Commit("writer", "writer-c1", "wp-1", page1, []model.Change{create("x", "a0x")})
	if got := results(outcome); got != "x:rejected/wrong-page" {
		t.Fatalf("results %s, want x:rejected/wrong-page", got)
	}
	if outcome.Ack.Results[0].Element != nil {
		t.Errorf("no row was read back, yet the result carries an element")
	}
	if len(outcome.Written) != 0 || outcome.Ack.Seq != 1 || board.LastSeq() != 1 {
		t.Errorf("a refused commit wrote %d rows, ack seq %d, lastSeq %d", len(outcome.Written), outcome.Ack.Seq, board.LastSeq())
	}
	if board.IsResident(page2) {
		t.Errorf("the directory answered, page 2 must not be loaded")
	}
	// Missing names the id so the actor reads it back (store.loadElements).
	if got := board.Missing([]model.Change{create("x", "a0x")}); !reflect.DeepEqual(got, []string{"x"}) {
		t.Errorf("Missing %v, want [x]", got)
	}
	// With the row read back: wrong-page carries the stored element (version 7), page 2 still cold.
	board.AdoptRows([]model.Stored{row("x", page2, 1, "writer", map[string]any{"version": num("7")})})
	outcome = board.Commit("writer", "writer-c1", "wp-2", page1, []model.Change{create("x", "a0x")})
	if got := results(outcome); got != "x:rejected/wrong-page" {
		t.Fatalf("results %s", got)
	}
	el := outcome.Ack.Results[0].Element
	if el == nil || el["id"] != "x" || intField(t, el, "version") != 7 {
		t.Errorf("wrong-page element %v, want the stored x at version 7", el)
	}
	if board.IsResident(page2) || len(board.PageElements(page2)) != 0 {
		t.Errorf("a stray row made page 2 resident")
	}
	if _, ok := board.Element("x"); ok {
		t.Errorf("a stray row is not an element in memory")
	}
	// The stray is for the next commit only.
	outcome = board.Commit("writer", "writer-c1", "wp-3", page1, []model.Change{create("x", "a0x")})
	if outcome.Ack.Results[0].Element != nil {
		t.Errorf("the stray row survived a commit")
	}
	// Once page 2 is resident the element is in memory and wrong-page carries it as always.
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("x", page2, 1, "writer", map[string]any{"version": num("7")})}})
	outcome = board.Commit("writer", "writer-c1", "wp-4", page1, []model.Change{create("x", "a0x")})
	if got := results(outcome); got != "x:rejected/wrong-page" || outcome.Ack.Results[0].Element == nil {
		t.Errorf("after the load: %s element %v", got, outcome.Ack.Results[0].Element)
	}
}

func TestExistsFromTheDirectoryAndTheRecallOfATombstone(t *testing.T) {
	e := newEnv()
	e.persisted = 3
	board, _ := shellBoard(e, 3, directory("t1", page2, "l1", page2))
	// The page load skipped the old tombstone t1 (horizon 3) and brought the live l1.
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("l1", page2, 2, "writer", nil)}, CompactedBelowSeq: 3})
	if _, ok := board.Element("t1"); ok {
		t.Fatalf("the skipped tombstone is in memory")
	}
	if board.HorizonOf(page2) != 3 {
		t.Errorf("HorizonOf %d, want 3", board.HorizonOf(page2))
	}
	// Not read back: a create of the id is never a new element, the id is taken.
	outcome := board.Commit("writer", "writer-c1", "e-1", page2, []model.Change{create("t1", "a1")})
	if got := results(outcome); got != "t1:rejected/exists" {
		t.Fatalf("results %s, want t1:rejected/exists", got)
	}
	if len(outcome.Written) != 0 {
		t.Errorf("exists wrote rows")
	}
	// Missing names it; AdoptRows puts the committed tombstone back on its resident page.
	if got := board.Missing([]model.Change{patch("t1", 3, map[string]any{"isDeleted": false})}); !reflect.DeepEqual(got, []string{"t1"}) {
		t.Fatalf("Missing %v, want [t1]", got)
	}
	board.AdoptRows([]model.Stored{row("t1", page2, 1, "writer", map[string]any{"version": num("3"), "isDeleted": true})})
	if s, ok := board.Element("t1"); !ok || s.PageID != page2 || s.Seq != 1 {
		t.Fatalf("the recalled tombstone is not on its page: %+v %v", s, ok)
	}
	if got := strings.Join(ids(board.PageElements(page2)), ","); got != "l1,t1" {
		t.Errorf("page 2 %s, want l1,t1", got)
	}
	if board.Tombstones() != 1 || board.LiveCount(page2) != 1 {
		t.Errorf("tombstones %d live %d", board.Tombstones(), board.LiveCount(page2))
	}
	if got := board.Missing([]model.Change{create("t1", "a1")}); len(got) != 0 {
		t.Errorf("Missing after the recall %v, want none", got)
	}
	// Another writer may not take the id over: forbidden, with the stored tombstone.
	taken := board.Commit("writer2", "writer2-c1", "e-2", page2, []model.Change{create("t1", "a1")})
	if got := results(taken); got != "t1:rejected/forbidden" {
		t.Errorf("another user's create: %s, want forbidden", got)
	}
	if el := taken.Ack.Results[0].Element; el == nil || intField(t, el, "version") != 3 {
		t.Errorf("the refusal carries the stored tombstone: %v", el)
	}
	// The owner's undo is accepted above the tombstone version.
	undo := board.Commit("writer", "writer-c1", "e-3", page2, []model.Change{patch("t1", 3, map[string]any{"isDeleted": false})})
	mustAccept(t, undo)
	if el := undo.Ack.Results[0].Element; intField(t, el, "version") != 4 || el["isDeleted"] != false {
		t.Errorf("undo element %v, want version 4, not deleted", el)
	}
	if board.LiveCount(page2) != 2 || board.Tombstones() != 0 {
		t.Errorf("after the undo: live %d tombstones %d", board.LiveCount(page2), board.Tombstones())
	}
}

func TestMissing(t *testing.T) {
	e := newEnv()
	board, _ := shellBoard(e, 4, directory("a", page1, "b", page2, "c", page1, "d", page3))
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a", page1, 1, "writer", nil)}, CompactedBelowSeq: 3})
	changes := []model.Change{
		patch("a", 1, nil),
		create("b", "a0"),
		patch("c", 1, nil),
		create("b", "a0"),
		create("zz", "a0"),
		{Raw: map[string]any{"id": num("7"), "baseVersion": nil}},
		{Raw: nil},
		patch("d", 1, nil),
	}
	got := board.Missing(changes)
	if !reflect.DeepEqual(got, []string{"b", "c", "d"}) {
		t.Errorf("Missing %v, want [b c d] (change order, no repeats, only ids the directory knows)", got)
	}
	if got := board.Missing(nil); len(got) != 0 {
		t.Errorf("Missing of nothing %v", got)
	}
	// Once b's page is resident, b is in memory.
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("b", page2, 2, "writer", nil)}})
	if got := board.Missing(changes); !reflect.DeepEqual(got, []string{"c", "d"}) {
		t.Errorf("Missing after loading page 2 %v, want [c d]", got)
	}
}

func TestAdoptRowsSkipsWhatMemoryHoldsAndReplacesEarlierStrays(t *testing.T) {
	e := newEnv()
	e.persisted = 3
	board, _ := shellBoard(e, 3, directory("a", page1, "x", page2, "y", page2))
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a", page1, 1, "writer", map[string]any{"version": num("5")})}})
	// a is in memory at version 5: an older row read back meanwhile is skipped.
	board.AdoptRows([]model.Stored{row("a", page1, 1, "writer", map[string]any{"version": num("1")}), row("x", page2, 2, "writer", map[string]any{"version": num("2")})})
	if s, _ := board.Element("a"); intField(t, s.Element, "version") != 5 {
		t.Errorf("AdoptRows replaced an element memory holds: version %d", intField(t, s.Element, "version"))
	}
	// The second AdoptRows replaces the strays of the first: x is gone, y is there.
	board.AdoptRows([]model.Stored{row("y", page2, 3, "writer", map[string]any{"version": num("3")})})
	outcome := board.Commit("writer", "writer-c1", "s-1", page1, []model.Change{create("x", "a0"), create("y", "a0")})
	if got := results(outcome); got != "x:rejected/wrong-page y:rejected/wrong-page" {
		t.Fatalf("results %s", got)
	}
	if outcome.Ack.Results[0].Element != nil {
		t.Errorf("x's stray survived the second AdoptRows")
	}
	if el := outcome.Ack.Results[1].Element; el == nil || intField(t, el, "version") != 3 {
		t.Errorf("y's stray is missing: %v", el)
	}
	// AdoptRows of nothing clears the strays.
	board.AdoptRows([]model.Stored{row("y", page2, 3, "writer", nil)})
	board.AdoptRows(nil)
	outcome = board.Commit("writer", "writer-c1", "s-2", page1, []model.Change{create("y", "a0")})
	if outcome.Ack.Results[0].Element != nil {
		t.Errorf("AdoptRows(nil) kept an earlier stray")
	}
}

func TestUnloadPageKeepsTheDirectoryAndTheSeq(t *testing.T) {
	e := newEnv()
	e.persisted = 4
	board, _ := shellBoard(e, 4, directory("a1", page1, "a2", page1, "a3", page1, "b1", page2))
	load := model.PageLoad{Rows: []model.Stored{
		row("a1", page1, 1, "writer", nil), row("a2", page1, 2, "writer", map[string]any{"isDeleted": true}), row("a3", page1, 3, "writer", nil),
	}, CompactedBelowSeq: 0}
	board.AdoptPage(page1, load)
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("b1", page2, 4, "writer", nil)}})
	if n := board.UnloadPage(page1); n != 3 {
		t.Fatalf("UnloadPage returned %d, want 3 (tombstones included)", n)
	}
	if board.IsResident(page1) {
		t.Errorf("page 1 still resident")
	}
	if len(board.PageElements(page1)) != 0 || board.LiveCount(page1) != 0 || board.Tombstones() != 0 {
		t.Errorf("elements of page 1 stayed: %d, live %d, tombstones %d", len(board.PageElements(page1)), board.LiveCount(page1), board.Tombstones())
	}
	if _, ok := board.Element("a1"); ok {
		t.Errorf("a1 still in memory")
	}
	if board.LastSeq() != 4 {
		t.Errorf("LastSeq %d changed by an unload", board.LastSeq())
	}
	if !board.NeedsLoad(page1) {
		t.Errorf("the directory forgot page 1: NeedsLoad false")
	}
	if got := board.Missing([]model.Change{patch("a1", 1, nil)}); !reflect.DeepEqual(got, []string{"a1"}) {
		t.Errorf("Missing after the unload %v, want [a1]", got)
	}
	if got := strings.Join(board.ResidentPages(), ","); got != page2 {
		t.Errorf("ResidentPages %s, want page 2 only", got)
	}
	if board.IsResident(page2) != true || len(board.PageElements(page2)) != 1 {
		t.Errorf("page 2 was touched by the unload of page 1")
	}
	if n := board.UnloadPage(page1); n != 0 {
		t.Errorf("a second UnloadPage returned %d", n)
	}
	if n := board.UnloadPage(page3); n != 0 {
		t.Errorf("UnloadPage of a page never resident returned %d", n)
	}
	// wrong-page still comes from the directory for an id of the unloaded page.
	wrong := board.Commit("writer", "writer-c1", "u-1", page2, []model.Change{create("a1", "a0")})
	if got := results(wrong); got != "a1:rejected/wrong-page" {
		t.Errorf("after the unload: %s", got)
	}
	// Reloaded, the page answers the same elements (conformance case 69).
	board.AdoptPage(page1, load)
	if !board.IsResident(page1) {
		t.Fatalf("page 1 not resident after its reload")
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a1,a2,a3" {
		t.Errorf("page 1 after the reload %s", got)
	}
	if got := strings.Join(board.ResidentPages(), ","); got != page2+","+page1 {
		t.Errorf("ResidentPages after the reload %s (a page made resident again goes last)", got)
	}
	if got := sortedElementIDs(board.PageSinceAt(page1, 0, "viewer", 4)); got != "a1,a2,a3" {
		t.Errorf("PageSinceAt after the reload %s", got)
	}
}

func TestTouchAnswerBusyAndUsage(t *testing.T) {
	e := newEnv()
	board, _ := shellBoard(e, 2, directory("a1", page1, "a2", page1))
	e.now = clock
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a1", page1, 1, "writer", nil), row("a2", page1, 2, "writer", nil)}})
	e.now = clock + 5000
	if u := board.Usage(page1); u.LastUseAt != clock {
		t.Errorf("LastUseAt %d moved without a use", u.LastUseAt)
	}
	board.Touch(page1)
	if u := board.Usage(page1); u.LastUseAt != clock+5000 {
		t.Errorf("LastUseAt %d after Touch, want %d", u.LastUseAt, clock+5000)
	}
	e.now = clock + 9000
	board.AnswerStarted(page1)
	if u := board.Usage(page1); !u.Busy || u.LastUseAt != clock+9000 {
		t.Errorf("after AnswerStarted %+v", u)
	}
	board.AnswerStarted(page1)
	e.now = clock + 12_000
	board.AnswerEnded(page1)
	if u := board.Usage(page1); !u.Busy {
		t.Errorf("one of two answers ended: still busy")
	}
	board.AnswerEnded(page1)
	if u := board.Usage(page1); u.Busy || u.LastUseAt != clock+12_000 {
		t.Errorf("after both answers ended %+v", u)
	}
	// An extra end never goes negative.
	board.AnswerEnded(page1)
	board.AnswerStarted(page1)
	if u := board.Usage(page1); !u.Busy {
		t.Errorf("busy count went negative")
	}
	board.AnswerEnded(page1)
	// A page the board does not know gets no state from Touch or AnswerEnded.
	board.Touch(page3)
	board.AnswerEnded(page3)
	if u := board.Usage(page3); u != (model.PageUsage{}) {
		t.Errorf("Usage of an unknown page after Touch %+v", u)
	}
	// Elements counts tombstones; MaxSeq follows the writes.
	e.persisted = 2
	mustAccept(t, board.Commit("writer", "writer-c1", "t-1", page1, []model.Change{patch("a1", 1, map[string]any{"isDeleted": true})}))
	if u := board.Usage(page1); u.Elements != 2 || u.MaxSeq != 3 {
		t.Errorf("Usage after a delete %+v, want 2 elements (the tombstone counts), max seq 3", u)
	}
	// What the sweep builds from it: unpersisted while persisted < MaxSeq.
	u := board.Usage(page1)
	unpersisted := u.MaxSeq > e.persisted
	if !unpersisted {
		t.Errorf("the write at seq 3 is not committed (persisted 2): the page is unpersisted")
	}
	e.persisted = 3
	if board.Usage(page1).MaxSeq > e.persisted {
		t.Errorf("committed: the page is persisted")
	}
}

func TestCompactPageDropsOnlyCommittedTombstonesByAgeAndCount(t *testing.T) {
	e := newEnv()
	e.persisted = 3
	board, _ := shellBoard(e, 4, directory("a", page1, "b", page1, "c", page1, "d", page1, "p", page2, "q", page2))
	old := num("1699996400000") // resNow - 1 h
	recent := num("1699999940000")
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{
		row("a", page1, 1, "writer", map[string]any{"updated": old}),
		row("b", page1, 2, "writer", map[string]any{"isDeleted": true, "updated": old}),
		row("c", page1, 3, "writer", map[string]any{"isDeleted": true, "updated": recent}),
		row("d", page1, 4, "writer", map[string]any{"isDeleted": true, "updated": old}),
	}})
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{
		row("p", page2, 5, "writer", map[string]any{"isDeleted": true, "updated": old}),
		row("q", page2, 6, "writer", map[string]any{"isDeleted": true, "updated": recent}),
	}})
	if board.Tombstones() != 5 {
		t.Fatalf("Tombstones %d, want 5", board.Tombstones())
	}
	now := int64(1700000000000)
	// b is old and committed: leaves. c is recent: stays. d is old but not committed (seq 4 > 3): stays.
	if n := board.CompactPage(page1, now, 30*60_000, 600); n != 1 {
		t.Errorf("CompactPage dropped %d, want 1 (b)", n)
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a,c,d" {
		t.Errorf("page 1 after the compaction %s, want a,c,d", got)
	}
	if board.HorizonOf(page1) != 2 {
		t.Errorf("HorizonOf %d, want 2 (the highest seq that left)", board.HorizonOf(page1))
	}
	if board.Tombstones() != 4 || board.LiveCount(page1) != 1 {
		t.Errorf("tombstones %d live %d", board.Tombstones(), board.LiveCount(page1))
	}
	if _, ok := board.Element("b"); ok {
		t.Errorf("b still in memory")
	}
	// The directory still knows b: a commit naming it needs its row back.
	if got := board.Missing([]model.Change{patch("b", 1, nil)}); !reflect.DeepEqual(got, []string{"b"}) {
		t.Errorf("Missing after the compaction %v, want [b]", got)
	}
	// Once committed, d leaves too and the horizon rises.
	e.persisted = 4
	if n := board.CompactPage(page1, now, 30*60_000, 600); n != 1 {
		t.Errorf("CompactPage after the commit dropped %d, want 1 (d)", n)
	}
	if board.HorizonOf(page1) != 4 {
		t.Errorf("HorizonOf %d, want 4", board.HorizonOf(page1))
	}
	// Nothing more by age; by count (0 tombstones allowed) the recent c leaves; the horizon stays 4.
	if n := board.CompactPage(page1, now, 30*60_000, 600); n != 0 {
		t.Errorf("a second compaction dropped %d", n)
	}
	if n := board.CompactPage(page1, now, 30*60_000, 0); n != 1 {
		t.Errorf("CompactPage with maxTombstones 0 dropped %d, want 1 (c)", n)
	}
	if board.HorizonOf(page1) != 4 {
		t.Errorf("HorizonOf %d after dropping c (seq 3), want 4 (never lowered)", board.HorizonOf(page1))
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "a" {
		t.Errorf("page 1 %s, want a", got)
	}
	// CompactTombstones runs every resident page: p (old, seq 5 > persisted 4) stays until committed.
	if n := board.CompactTombstones(now, 30*60_000, 600); n != 0 {
		t.Errorf("CompactTombstones dropped %d with page 2 uncommitted", n)
	}
	e.persisted = 6
	if n := board.CompactTombstones(now, 30*60_000, 600); n != 1 {
		t.Errorf("CompactTombstones dropped %d, want 1 (p)", n)
	}
	if board.HorizonOf(page2) != 5 || board.Tombstones() != 1 {
		t.Errorf("page 2 horizon %d tombstones %d", board.HorizonOf(page2), board.Tombstones())
	}
	if got := strings.Join(ids(board.PageElements(page2)), ","); got != "q" {
		t.Errorf("page 2 %s, want q", got)
	}
	// A page not resident is not compacted.
	if n := board.CompactPage(page3, now, 0, 0); n != 0 {
		t.Errorf("CompactPage of a page not resident dropped %d", n)
	}
	// A tombstone without a numeric updated counts as updated 0: it leaves by age at once.
	board.AdoptPage(page3, model.PageLoad{Rows: []model.Stored{row("z", page3, 7, "writer", map[string]any{"isDeleted": true, "updated": nil})}})
	e.persisted = 7
	if n := board.CompactPage(page3, now, 30*60_000, 600); n != 1 {
		t.Errorf("a tombstone without updated dropped %d, want 1", n)
	}
}

func TestCompactionOnABoardBuiltByHandCountsEverythingAsCommitted(t *testing.T) {
	// PersistedSeq nil: everything in memory is committed (a board built by hand).
	e := newEnv()
	opts := e.options()
	opts.PersistedSeq = nil
	board := model.NewBoardFromShell("meeting-1", residencyAccess(), residencyLimits, model.Shell{LastSeq: 0, Directory: map[string]string{}}, opts)
	board.AdoptPage(page1, model.PageLoad{})
	mustAccept(t, board.Commit("writer", "writer-c1", "h-1", page1, []model.Change{create("a", "a1"), create("b", "a2")}))
	mustAccept(t, board.Commit("writer", "writer-c1", "h-2", page1, []model.Change{patch("a", 1, map[string]any{"isDeleted": true})}))
	if board.Tombstones() != 1 {
		t.Fatalf("Tombstones %d", board.Tombstones())
	}
	if n := board.CompactTombstones(clock+31*60_000, 30*60_000, 600); n != 1 {
		t.Errorf("CompactTombstones dropped %d, want 1 (no persisted bound: committed)", n)
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "b" {
		t.Errorf("page 1 %s", got)
	}
	if board.HorizonOf(page1) != 3 {
		t.Errorf("HorizonOf %d, want 3", board.HorizonOf(page1))
	}
}

func TestPageSinceAtAnswersTheCommittedStateAtUpTo(t *testing.T) {
	e := newEnv()
	e.persisted = 1
	board := model.NewBoardFromRows("meeting-1", residencyAccess(), residencyLimits, []model.Stored{row("x", page1, 1, "writer", nil)}, 1, e.options())
	// The patch and the new element merge in memory and wait for the group commit.
	mustAccept(t, board.Commit("writer", "writer-c1", "p-1", page1, []model.Change{patch("x", 1, map[string]any{"x": num("99")})}))
	mustAccept(t, board.Commit("writer", "writer-c1", "p-2", page1, []model.Change{create("n", "a9")}))
	if board.LastSeq() != 3 {
		t.Fatalf("LastSeq %d", board.LastSeq())
	}
	if s, _ := board.Element("x"); intField(t, s.Element, "version") != 2 {
		t.Fatalf("the patch did not merge in memory")
	}
	versions := func(list []model.Stored) string {
		parts := make([]string, 0, len(list))
		for _, s := range list {
			parts = append(parts, fmt.Sprintf("%s@%d", s.Element["id"], intField(t, s.Element, "version")))
		}
		return strings.Join(parts, ",")
	}
	// A full answer at the persisted seq 1: x at its committed version, n absent.
	full := board.PageSinceAt(page1, 0, "viewer", 1)
	if got := versions(full); got != "x@1" {
		t.Errorf("PageSinceAt(0, upTo 1) = %s, want x@1", got)
	}
	if len(full) == 1 && (intField(t, full[0].Element, "x") != 0 || full[0].Seq != 1) {
		t.Errorf("the committed x, not the patched one: x=%d seq=%d", intField(t, full[0].Element, "x"), full[0].Seq)
	}
	// A client at the persisted seq has everything committed.
	if got := board.PageSinceAt(page1, 1, "viewer", 1); len(got) != 0 {
		t.Errorf("PageSinceAt(1, upTo 1) = %s, want nothing", versions(got))
	}
	// At upTo 2: the patch is in, n is not.
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 2)); got != "x@2" {
		t.Errorf("PageSinceAt(0, upTo 2) = %s, want x@2", got)
	}
	// At upTo 3 (everything committed): both, in seq order.
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 3)); got != "x@2,n@1" {
		t.Errorf("PageSinceAt(0, upTo 3) = %s, want x@2,n@1", got)
	}
	if got := versions(board.PageSinceAt(page1, 1, "viewer", 3)); got != "x@2,n@1" {
		t.Errorf("PageSinceAt(1, upTo 3) = %s, want x@2,n@1 (both above 1)", got)
	}
	if got := versions(board.PageSinceAt(page1, 2, "viewer", 3)); got != "n@1" {
		t.Errorf("PageSinceAt(2, upTo 3) = %s, want n@1", got)
	}
	// A fractional sinceSeq compares as JavaScript does.
	if got := versions(board.PageSinceAt(page1, 1.5, "viewer", 3)); got != "x@2,n@1" {
		t.Errorf("PageSinceAt(1.5, upTo 3) = %s", got)
	}
	if got := versions(board.PageSinceAt(page1, 2.5, "viewer", 3)); got != "n@1" {
		t.Errorf("PageSinceAt(2.5, upTo 3) = %s", got)
	}
	// PageSince (B1) is PageSinceAt without a bound.
	if got := versions(board.PageSince(page1, 0, "viewer")); got != "x@2,n@1" {
		t.Errorf("PageSince = %s", got)
	}
	// Two superseding writes while nothing is committed: the shadow at each seq.
	mustAccept(t, board.Commit("writer", "writer-c1", "p-3", page1, []model.Change{patch("x", 2, map[string]any{"x": num("7")})}))
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 1)); got != "x@1" {
		t.Errorf("upTo 1 after two patches = %s, want x@1", got)
	}
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 2)); got != "x@2" {
		t.Errorf("upTo 2 after two patches = %s, want x@2", got)
	}
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 4)); got != "n@1,x@3" {
		t.Errorf("upTo 4 = %s, want n@1,x@3 (seq order)", got)
	}
	// The flush catches up: a later write prunes the shadows the commit no longer needs, and the
	// answers at or above the persisted seq are unchanged.
	e.persisted = 4
	mustAccept(t, board.Commit("writer", "writer-c1", "p-4", page1, []model.Change{create("m", "a99")}))
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 4)); got != "n@1,x@3" {
		t.Errorf("upTo 4 after the flush = %s", got)
	}
	if got := versions(board.PageSinceAt(page1, 0, "viewer", 5)); got != "n@1,x@3,m@1" {
		t.Errorf("upTo 5 = %s", got)
	}
	// A page never written answers nothing.
	if got := board.PageSinceAt(page2, 0, "viewer", 5); len(got) != 0 {
		t.Errorf("an unknown page answered %d elements", len(got))
	}
}

func TestPageSinceAtVisibility(t *testing.T) {
	e := newEnv()
	e.persisted = 0
	board, access := shellBoard(e, 0, map[string]string{})
	board.AdoptPage(page1, model.PageLoad{})
	mustAccept(t, board.Commit("writer", "writer-c1", "v-1", page1, []model.Change{create("w1", "a1")}))
	mustAccept(t, board.Commit("presenter", "presenter-c1", "v-2", page1, []model.Change{create("p1", "a2")}))
	mustAccept(t, board.Commit("mod", "mod-c1", "v-3", page1, []model.Change{create("m1", "a3")}))
	e.persisted = 3
	access.HideViewersAnnotation = true
	// The locked viewer sees the presenter's and the moderator's, not the writer's.
	if got := strings.Join(ids(board.PageSinceAt(page1, 0, "viewer", 3)), ","); got != "p1,m1" {
		t.Errorf("the locked viewer's view %s, want p1,m1", got)
	}
	if got := strings.Join(ids(board.PageSinceAt(page1, 0, "writer", 3)), ","); got != "w1,p1,m1" {
		t.Errorf("the writer's view %s", got)
	}
	access.HideViewersAnnotation = false
	if got := strings.Join(ids(board.PageSinceAt(page1, 0, "viewer", 3)), ","); got != "w1,p1,m1" {
		t.Errorf("without hideViewersAnnotation %s", got)
	}
	// A shadow is filtered by its creator too.
	e.persisted = 3
	mustAccept(t, board.Commit("presenter", "presenter-c1", "v-4", page1, []model.Change{patch("w1", 1, map[string]any{"x": num("5")})}))
	access.HideViewersAnnotation = true
	if got := strings.Join(ids(board.PageSinceAt(page1, 0, "viewer", 3)), ","); got != "p1,m1" {
		t.Errorf("the shadow of the writer's element shown to the locked viewer: %s", got)
	}
}

func TestSubscribeOnAShellBoardAnnouncesTheCommittedSeq(t *testing.T) {
	e := newEnv()
	e.persisted = 5
	board, _ := shellBoard(e, 5, directory("a1", page1, "a2", page1, "a3", page1, "b1", page2, "b2", page2))
	// The actor: NeedsLoad, then the rows from Postgres, then the answer at min(lastSeq, persisted).
	if !board.NeedsLoad(page1) {
		t.Fatalf("NeedsLoad false")
	}
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a1", page1, 1, "writer", nil), row("a2", page1, 2, "writer", nil), row("a3", page1, 3, "writer", nil)}})
	seq := min(board.LastSeq(), e.persisted)
	answer := model.SubscribeAnswer(0, false, seq, board.HorizonOf(page1))
	if !answer.Full || answer.Empty || answer.Reason != model.AnswerRequested {
		t.Errorf("answer %+v", answer)
	}
	board.AnswerStarted(page1)
	full := board.PageSinceAt(page1, 0, "viewer", seq)
	board.AnswerEnded(page1)
	if got := strings.Join(ids(full), ","); got != "a1,a2,a3" {
		t.Errorf("full answer %s", got)
	}
	for _, s := range full {
		if s.Seq > seq {
			t.Errorf("%s at seq %d above the announced %d", s.Element["id"], s.Seq, seq)
		}
	}
	// A commit not yet flushed is neither in the answer nor announced (M6-SPEC 1.1).
	mustAccept(t, board.Commit("writer", "writer-c1", "s-1", page1, []model.Change{create("n", "a9")}))
	if board.LastSeq() != 6 {
		t.Fatalf("LastSeq %d", board.LastSeq())
	}
	seq = min(board.LastSeq(), e.persisted)
	if seq != 5 {
		t.Errorf("announced seq %d, want 5", seq)
	}
	if got := strings.Join(ids(board.PageSinceAt(page1, 0, "viewer", seq)), ","); got != "a1,a2,a3" {
		t.Errorf("the unflushed element is in the answer: %s", got)
	}
	// A client at 5 gets the empty page; one at 2 a since answer with a3 only.
	if a := model.SubscribeAnswer(5, true, seq, board.HorizonOf(page1)); !a.Empty || a.Full {
		t.Errorf("at the seq: %+v", a)
	}
	if got := strings.Join(ids(board.PageSinceAt(page1, 2, "viewer", seq)), ","); got != "a3" {
		t.Errorf("since 2: %s", got)
	}
	// After the flush, n is announced.
	e.persisted = 6
	seq = min(board.LastSeq(), e.persisted)
	if got := strings.Join(ids(board.PageSinceAt(page1, 5, "viewer", seq)), ","); got != "n" {
		t.Errorf("since 5 after the flush: %s", got)
	}
	// Page 2 loaded with a horizon: a client below it answers full, reason horizon.
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{row("b2", page2, 5, "writer", nil)}, CompactedBelowSeq: 4})
	if a := model.SubscribeAnswer(3, true, seq, board.HorizonOf(page2)); !a.Full || a.Reason != model.AnswerHorizon {
		t.Errorf("below the horizon: %+v", a)
	}
	if a := model.SubscribeAnswer(4, true, seq, board.HorizonOf(page2)); a.Full || a.Empty {
		t.Errorf("at the horizon: %+v", a)
	}
	if got := strings.Join(ids(board.PageSinceAt(page2, 4, "viewer", seq)), ","); got != "b2" {
		t.Errorf("since the horizon: %s", got)
	}
}

func TestPollOnAShellBoardEntersTheDirectory(t *testing.T) {
	e := newEnv()
	e.persisted = 0
	board, _ := shellBoard(e, 0, map[string]string{})
	board.AdoptPage(page1, model.PageLoad{})
	written := board.CommitPoll("presenter", page1, poll("poll-1", "Yes", "No"))
	if len(written) < 2 {
		t.Fatalf("the poll wrote %d elements", len(written))
	}
	pollIDs := ids(written)
	if u := board.Usage(page1); u.MaxSeq != board.LastSeq() || u.Elements != len(written) {
		t.Errorf("Usage after the poll %+v", u)
	}
	e.persisted = board.LastSeq()
	if n := board.UnloadPage(page1); n != len(written) {
		t.Errorf("UnloadPage returned %d, want %d", n, len(written))
	}
	changes := make([]model.Change, 0, len(pollIDs))
	for _, id := range pollIDs {
		changes = append(changes, patch(id, 1, map[string]any{"isDeleted": true}))
	}
	if got := board.Missing(changes); !reflect.DeepEqual(got, pollIDs) {
		t.Errorf("Missing of the poll ids after the unload %v, want %v", got, pollIDs)
	}
	if !board.NeedsLoad(page1) {
		t.Errorf("the page has rows now: NeedsLoad must be true")
	}
	// Published again after the reload, the poll continues the versions (the parts are in memory).
	board.AdoptPage(page1, model.PageLoad{Rows: written})
	again := board.CommitPoll("presenter", page1, poll("poll-1", "Yes", "No"))
	for _, s := range again {
		if intField(t, s.Element, "version") != 2 {
			t.Errorf("%s version %d after a second publication, want 2", s.Element["id"], intField(t, s.Element, "version"))
		}
	}
}

func TestNeedsLoadFollowsTheDirectory(t *testing.T) {
	e := newEnv()
	e.persisted = 0
	board, _ := shellBoard(e, 0, map[string]string{})
	if board.NeedsLoad(page1) {
		t.Fatalf("an empty meeting needs no load")
	}
	board.AdoptPage(page1, model.PageLoad{})
	mustAccept(t, board.Commit("writer", "writer-c1", "n-1", page1, []model.Change{create("a", "a1")}))
	e.persisted = 1
	if n := board.UnloadPage(page1); n != 1 {
		t.Fatalf("UnloadPage %d", n)
	}
	if !board.NeedsLoad(page1) {
		t.Errorf("a page written then unloaded has a row in Postgres: NeedsLoad must be true")
	}
	if board.NeedsLoad(page2) {
		t.Errorf("page 2 has no rows")
	}
	// clearPage on an adopted empty page writes nothing and needs nothing.
	board.AdoptPage(page2, model.PageLoad{})
	cleared := board.ClearPage("writer", "writer-c1", "n-2", page2)
	if len(cleared.Written) != 0 || len(cleared.Ack.Results) != 0 {
		t.Errorf("clearPage of an empty page wrote %d", len(cleared.Written))
	}
}

func TestAccessClone(t *testing.T) {
	access := residencyAccess()
	access.HideViewersAnnotation = true
	access.MultiUserWhiteboardEnabled = true
	clone := access.Clone()
	if clone == access {
		t.Fatalf("Clone returned the same pointer")
	}
	if !clone.HideViewersAnnotation || !clone.MultiUserWhiteboardEnabled {
		t.Errorf("flags not copied")
	}
	if got, want := sortedStrings(clone.UserIDs()), sortedStrings(access.UserIDs()); got != want {
		t.Errorf("users %s, want %s", got, want)
	}
	for _, id := range access.UserIDs() {
		a, _ := access.User(id)
		c, ok := clone.User(id)
		if !ok || a != c {
			t.Errorf("%s: %+v vs %+v", id, a, c)
		}
		if access.PermissionsFor(id) != clone.PermissionsFor(id) {
			t.Errorf("%s: permissions differ", id)
		}
	}
	// Changes to the clone do not reach the original, and the other way round.
	clone.Update("writer", model.UserAccessChange{WriteAccess: ptr(false)})
	clone.SetPresenter("mod")
	clone.HideViewersAnnotation = false
	clone.EnsureUser("newcomer", false, false)
	if !access.CanWrite("writer") {
		t.Errorf("the original lost writer's access through the clone")
	}
	if u, _ := access.User("presenter"); !u.Presenter {
		t.Errorf("the original lost its presenter through the clone")
	}
	if !access.HideViewersAnnotation {
		t.Errorf("the original's flag changed through the clone")
	}
	if _, ok := access.User("newcomer"); ok {
		t.Errorf("a user added to the clone reached the original")
	}
	access.Update("viewer", model.UserAccessChange{Locked: ptr(false)})
	if u, _ := clone.User("viewer"); !u.Locked {
		t.Errorf("a change to the original reached the clone")
	}
	// The stored element visibility of the clone is the one it was cloned with.
	if clone.CanWrite("writer") {
		t.Errorf("the clone kept writer's access after its own Update")
	}
}

func sortedStrings(list []string) string {
	out := append([]string(nil), list...)
	sort.Strings(out)
	return strings.Join(out, ",")
}

// TestStoredElementMapsAreNeverChanged: the contract that lets other goroutines read the Stored values
// the board hands out: every write stores a new map, the old one is left as it was.
func TestStoredElementMapsAreNeverChanged(t *testing.T) {
	e := newEnv()
	e.persisted = 0
	board, _ := shellBoard(e, 0, map[string]string{})
	board.AdoptPage(page1, model.PageLoad{})
	mustAccept(t, board.Commit("writer", "writer-c1", "i-1", page1, []model.Change{create("a", "a1"), create("b", "a2")}))
	before, _ := board.Element("a")
	beforeJSON := string(model.AppendJSON(nil, before.Element))
	pageBefore := board.PageElements(page1)
	// A patch, a delete and a poll on the page.
	mustAccept(t, board.Commit("writer", "writer-c1", "i-2", page1, []model.Change{patch("a", 1, map[string]any{"x": num("9")})}))
	mustAccept(t, board.Commit("writer", "writer-c1", "i-3", page1, []model.Change{patch("a", 2, map[string]any{"isDeleted": true})}))
	board.CommitPoll("presenter", page1, poll("poll-1", "Yes"))
	if got := string(model.AppendJSON(nil, before.Element)); got != beforeJSON {
		t.Errorf("the element handed out before the writes changed:\n before %s\n after  %s", beforeJSON, got)
	}
	for _, s := range pageBefore {
		if s.Element["isDeleted"] != false {
			t.Errorf("%s handed out before the delete is now deleted", s.Element["id"])
		}
	}
	// A loaded row's map is not changed by a merge on it either.
	loaded := row("l", page2, 1, "writer", nil)
	loadedJSON := string(model.AppendJSON(nil, loaded.Element))
	board.AdoptPage(page2, model.PageLoad{Rows: []model.Stored{loaded}})
	mustAccept(t, board.Commit("writer", "writer-c1", "i-4", page2, []model.Change{patch("l", 1, map[string]any{"x": num("3")})}))
	if got := string(model.AppendJSON(nil, loaded.Element)); got != loadedJSON {
		t.Errorf("the loaded row's element changed by a patch on it")
	}
	if s, _ := board.Element("l"); intField(t, s.Element, "x") != 3 {
		t.Errorf("the patch did not apply")
	}
}

// A load must never put Postgres rows over what memory holds: the board is the only writer of the
// meeting, so a body in memory is never older than its row. If a commit ever reaches a page before
// its load (the actor loads first today), the load still keeps the newer, maybe unpersisted, body.
func TestAdoptPageKeepsWhatMemoryHolds(t *testing.T) {
	e := newEnv()
	e.persisted = 1
	board, _ := shellBoard(e, 1, directory("a1", page1))
	mustAccept(t, board.Commit("writer", "writer-c1", "k-1", page1, []model.Change{create("n", "a9")}))
	mustAccept(t, board.Commit("writer", "writer-c1", "k-2", page1, []model.Change{patch("n", 1, map[string]any{"x": num("7")})}))
	e.persisted = 2
	// The load read n as committed at seq 2, before its patch at seq 3 reached Postgres.
	board.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{row("a1", page1, 1, "writer", nil), row("n", page1, 2, "writer", nil)}})
	n, ok := board.Element("n")
	if !ok || n.Seq != 3 || intField(t, n.Element, "version") != 2 || intField(t, n.Element, "x") != 7 {
		t.Errorf("n after the load: %+v, want the patched body at seq 3, version 2, x 7", n)
	}
	if got := sortedElementIDs(board.PageElements(page1)); got != "a1,n" {
		t.Errorf("page 1 %s, want a1,n", got)
	}
}
