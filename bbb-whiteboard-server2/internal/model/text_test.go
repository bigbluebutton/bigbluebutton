// The JSON text of every stored element version is built once, when the board stores the version,
// and kept with it (Stored.JSON, ChangeResult.JSON): the ack, the elements frames, the page answers,
// the persisted row and the akka message reuse it. These tests walk every path that stores a version
// (commit, merge, tombstone, revival, index repair, clearPage, poll results, rows read back,
// residency) and check that the kept text is there and is what AppendJSON writes for the element
// as it is now, so a kept text can never be stale. VerifyJSON (on in every test of this package,
// json_verify_test.go) also checks each kept text read against the reference writer.
package model_test

import (
	"bytes"
	"encoding/json"
	"math"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

// wantKept fails unless s holds its text (reading it builds nothing) and the text is what
// AppendJSON writes for s.Element.
func wantKept(t testing.TB, who string, s model.Stored) {
	t.Helper()
	before := model.JSONBuilds()
	got := s.JSON()
	if n := model.JSONBuilds() - before; n != 0 {
		t.Errorf("%s: reading the text built it (%d), want it kept since the board stored it", who, n)
	}
	if want := model.AppendJSON(nil, map[string]any(s.Element)); !bytes.Equal(got, want) {
		t.Errorf("%s: kept text\n%s\nwant\n%s", who, got, want)
	}
}

// wantResultKept is wantKept for an ack result carrying an element.
func wantResultKept(t testing.TB, who string, r model.ChangeResult) {
	t.Helper()
	if r.Element == nil {
		t.Fatalf("%s: result %s/%s carries no element", who, r.Status, r.Reason)
	}
	before := model.JSONBuilds()
	got := r.JSON()
	if n := model.JSONBuilds() - before; n != 0 {
		t.Errorf("%s: reading the result's text built it (%d), want the stored version's text", who, n)
	}
	if want := model.AppendJSON(nil, map[string]any(r.Element)); !bytes.Equal(got, want) {
		t.Errorf("%s: result text\n%s\nwant\n%s", who, got, want)
	}
}

// wantOutcomeKept checks every written version and every result element of a commit.
func wantOutcomeKept(t testing.TB, who string, out model.CommitOutcome) {
	t.Helper()
	for _, s := range out.Written {
		wantKept(t, who+" written "+elementID(s.Element), s)
	}
	for _, r := range out.Ack.Results {
		if r.Element != nil {
			wantResultKept(t, who+" result "+r.ID, r)
		}
	}
}

// wantBoardKept checks every element of every resident page, and the page answers at upTo.
func wantBoardKept(t testing.TB, who string, board *model.Board) {
	t.Helper()
	for _, pageID := range board.ResidentPages() {
		for _, s := range board.PageElements(pageID) {
			wantKept(t, who+" "+pageID+" "+elementID(s.Element), s)
		}
		for _, s := range board.PageSinceAt(pageID, 0, "mod", math.MaxInt64) {
			wantKept(t, who+" answer "+pageID+" "+elementID(s.Element), s)
		}
	}
}

func elementID(el model.Element) string {
	id, _ := el["id"].(string)
	return id
}

// builds is how many texts f made the board build.
func builds(f func()) int64 {
	before := model.JSONBuilds()
	f()
	return model.JSONBuilds() - before
}

func TestKeptTextThroughCommits(t *testing.T) {
	board, _ := testBoard(t)
	var out model.CommitOutcome
	if n := builds(func() {
		out = board.Commit("writer", "c1", "t1", page1, []model.Change{create("e1", "a1"), create("e2", "a2")})
	}); n != 2 {
		t.Errorf("a commit of two creates built %d texts, want 2 (one per version, in the merge)", n)
	}
	mustAccept(t, out)
	wantOutcomeKept(t, "create", out)

	// A patch on the latest version (accepted) and one on a stale base (merged).
	out = board.Commit("writer", "c1", "t2", page1, []model.Change{patch("e1", 1, map[string]any{"x": num("10")})})
	mustAccept(t, out)
	wantOutcomeKept(t, "patch", out)
	out = board.Commit("writer", "c1", "t3", page1, []model.Change{patch("e1", 1, map[string]any{"y": num("1.50")})})
	mustAccept(t, out)
	if out.Ack.Results[0].Status != model.StatusMerged {
		t.Fatalf("stale patch %s, want merged", out.Ack.Results[0].Status)
	}
	wantOutcomeKept(t, "merged patch", out)

	// A full write on the latest version.
	full := model.Change{Raw: map[string]any{"id": "e2", "baseVersion": num("1"), "element": rect("e2", map[string]any{"index": "a2", "x": num("7e2")})}}
	out = board.Commit("writer", "c1", "t4", page1, []model.Change{full})
	mustAccept(t, out)
	wantOutcomeKept(t, "full write", out)

	// A tombstone, then its revival.
	out = board.Commit("writer", "c1", "t5", page1, []model.Change{patch("e2", 2, map[string]any{"isDeleted": true})})
	mustAccept(t, out)
	wantOutcomeKept(t, "tombstone", out)
	out = board.Commit("writer", "c1", "t6", page1, []model.Change{patch("e2", 3, map[string]any{"isDeleted": false})})
	mustAccept(t, out)
	wantOutcomeKept(t, "revival", out)

	// The remembered ack of a re-sent commit keeps the texts too.
	dup := board.Commit("writer", "c1", "t6", page1, []model.Change{patch("e2", 3, map[string]any{"isDeleted": false})})
	if !dup.Duplicate {
		t.Fatalf("re-sent commit not answered as a duplicate")
	}
	wantOutcomeKept(t, "duplicate", dup)

	// Rejections that carry the stored copy: exists, stale-base, wrong-page, forbidden.
	rejects := []struct {
		name   string
		user   string
		page   string
		change model.Change
		reason string
	}{
		{"exists", "writer", page1, create("e1", "a9"), model.ReasonExists},
		{"stale base", "writer", page1, patch("e1", 99, map[string]any{"x": num("1")}), model.ReasonStaleBase},
		{"wrong page", "writer", page2, patch("e1", 3, map[string]any{"x": num("1")}), model.ReasonWrongPage},
		{"forbidden", "writer2", page1, patch("e1", 3, map[string]any{"x": num("1")}), model.ReasonForbidden},
	}
	for _, rc := range rejects {
		out := board.Commit(rc.user, "c-"+rc.name, "r", rc.page, []model.Change{rc.change})
		r := out.Ack.Results[0]
		if r.Status != model.StatusRejected || r.Reason != rc.reason {
			t.Fatalf("%s: %s/%s, want rejected/%s", rc.name, r.Status, r.Reason, rc.reason)
		}
		wantResultKept(t, rc.name, r)
	}

	// clearPage tombstones every live element as one commit.
	if n := builds(func() { out = board.ClearPage("mod", "c-mod", "clear", page1) }); n != 2 {
		t.Errorf("clearPage of two elements built %d texts, want 2", n)
	}
	mustAccept(t, out)
	wantOutcomeKept(t, "clearPage", out)
	wantBoardKept(t, "after the commits", board)
}

func TestKeptTextThroughRepair(t *testing.T) {
	e := newEnv()
	board := model.NewBoardFromRows("meeting-1", residencyAccess(), residencyLimits, nil, 0, e.options())
	mustAccept(t, board.Commit("writer", "c1", "t0", page1, []model.Change{create("e1", "a1")}))
	// e2 shares the index a1: the page is repaired, e2 is written again with a new index.
	var out model.CommitOutcome
	if n := builds(func() { out = board.Commit("writer", "c1", "t1", page1, []model.Change{create("e2", "a1")}) }); n != 2 {
		t.Errorf("a create and its repair built %d texts, want 2 (the merged version and the repaired one)", n)
	}
	mustAccept(t, out)
	if len(out.Written) != 1 || out.Written[0].Element["index"] == "a1" {
		t.Fatalf("written %v, want e2 once with a new index", ids(out.Written))
	}
	wantOutcomeKept(t, "repair", out)
	if !bytes.Equal(out.Ack.Results[0].JSON(), out.Written[0].JSON()) {
		t.Errorf("the ack carries\n%s\nwant the repaired copy\n%s", out.Ack.Results[0].JSON(), out.Written[0].JSON())
	}
	// Nothing committed yet: the answer at seq 2 is the version the repair superseded, with its text.
	for _, s := range board.PageSinceAt(page1, 0, "mod", 2) {
		wantKept(t, "superseded "+elementID(s.Element), s)
		if s.Element["index"] != "a1" {
			t.Errorf("answer at seq 2: %s index %v, want a1", elementID(s.Element), s.Element["index"])
		}
	}
	wantBoardKept(t, "after the repair", board)
}

func TestKeptTextThroughPolls(t *testing.T) {
	board, _ := testBoard(t)
	written := board.CommitPoll("presenter", page1, poll("p1", "A", "B", "C"))
	for _, s := range written {
		wantKept(t, "poll "+elementID(s.Element), s)
	}
	// Published again with fewer answers: replaced parts, and tombstones of the parts left out.
	written = board.CommitPoll("presenter", page1, poll("p1", "A"))
	deleted := 0
	for _, s := range written {
		wantKept(t, "republished "+elementID(s.Element), s)
		if s.Element["isDeleted"] == true {
			deleted++
		}
	}
	if deleted == 0 {
		t.Fatalf("the second publication tombstoned nothing")
	}
	// Published on another page: the elements move.
	for _, s := range board.CommitPoll("presenter", page2, poll("p1", "A")) {
		wantKept(t, "moved "+elementID(s.Element), s)
	}
	wantBoardKept(t, "after the polls", board)
}

func TestKeptTextOfRowsReadBack(t *testing.T) {
	// Rows of a board built from every row, as the loader decodes them (no text yet).
	rows := []model.Stored{
		row("a", page1, 1, "writer", nil),
		row("b", page1, 2, "writer", map[string]any{"isDeleted": true}),
		row("c", page2, 3, "writer2", map[string]any{"x": num("12.50")}),
	}
	e := newEnv()
	board := model.NewBoardFromRows("meeting-1", residencyAccess(), residencyLimits, rows, 3, e.options())
	wantBoardKept(t, "from rows", board)

	// Rows the loader encoded off the meeting goroutine (Encoded) are kept as they are.
	e = newEnv()
	e.persisted = 4
	shell, _ := shellBoard(e, 4, directory("a", page1, "b", page1, "t", page1, "p", page2))
	loaded := row("a", page1, 1, "writer", nil).Encoded()
	n := builds(func() {
		shell.AdoptPage(page1, model.PageLoad{Rows: []model.Stored{loaded, row("b", page1, 2, "writer", nil)}})
	})
	if n != 1 {
		t.Errorf("adopting one encoded and one plain row built %d texts, want 1", n)
	}
	wantBoardKept(t, "adopted", shell)

	// A row recalled from a page not in memory: the wrong-page result carries it with its text.
	shell.AdoptRows([]model.Stored{row("p", page2, 4, "writer", nil).Encoded()})
	out := shell.Commit("writer", "c1", "t1", page1, []model.Change{patch("p", 1, map[string]any{"x": num("1")})})
	r := out.Ack.Results[0]
	if r.Reason != model.ReasonWrongPage {
		t.Fatalf("result %s/%s, want rejected/wrong-page", r.Status, r.Reason)
	}
	wantResultKept(t, "stray", r)

	// A tombstone past the page's horizon, recalled on the resident page, then revived.
	shell.AdoptRows([]model.Stored{row("t", page1, 3, "writer", map[string]any{"isDeleted": true}).Encoded()})
	out = shell.Commit("writer", "c1", "t2", page1, []model.Change{patch("t", 1, map[string]any{"isDeleted": false})})
	mustAccept(t, out)
	wantOutcomeKept(t, "revived from a recall", out)
	wantBoardKept(t, "after the recalls", shell)
}

func TestKeptTextThroughResidency(t *testing.T) {
	e := newEnv()
	board, _ := shellBoard(e, 0, directory())
	board.AdoptPage(page1, model.PageLoad{})
	mustAccept(t, board.Commit("writer", "c1", "t1", page1, []model.Change{create("a", "a1"), create("b", "a2"), create("c", "a3")}))
	mustAccept(t, board.Commit("writer", "c1", "t2", page1, []model.Change{patch("b", 1, map[string]any{"isDeleted": true})}))
	e.persisted = board.LastSeq()
	e.now += 3_600_000
	if n := board.CompactTombstones(e.now, 60_000, 0); n != 1 {
		t.Fatalf("compaction dropped %d, want 1", n)
	}
	wantBoardKept(t, "after the compaction", board)
	before := board.PageElements(page1)
	if board.UnloadPage(page1) == 0 {
		t.Fatalf("page 1 did not unload")
	}
	// Back from the rows the store kept (its JSON column, decoded as the loader does).
	var rows []model.Stored
	for _, s := range before {
		rows = append(rows, decodedRow(t, s).Encoded())
	}
	board.AdoptPage(page1, model.PageLoad{Rows: rows})
	wantBoardKept(t, "after the reload", board)
	for i, s := range board.PageElements(page1) {
		if !bytes.Equal(s.JSON(), before[i].JSON()) {
			t.Errorf("%s reloaded as\n%s\nwas\n%s", elementID(s.Element), s.JSON(), before[i].JSON())
		}
	}
}

// decodedRow is s as the store reads it back: its text decoded with numbers as json.Number.
func decodedRow(t testing.TB, s model.Stored) model.Stored {
	t.Helper()
	d := json.NewDecoder(bytes.NewReader(s.JSON()))
	d.UseNumber()
	var el model.Element
	if err := d.Decode(&el); err != nil {
		t.Fatal(err)
	}
	return model.Stored{Element: el, PageID: s.PageID, Seq: s.Seq, CreatedBy: s.CreatedBy, UpdatedBy: s.UpdatedBy}
}

// TestTextFollowsTheElementMap: a kept text belongs to the element map it was built from. A copy of
// a Stored whose Element is replaced writes the new element, never the old text.
func TestTextFollowsTheElementMap(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "c1", "t1", page1, []model.Change{create("e1", "a1")}))
	s, _ := board.Element("e1")
	wantKept(t, "stored", s)

	other := rect("e1", map[string]any{"x": num("42")})
	moved := s
	moved.Element = other
	if got, want := moved.JSON(), model.AppendJSON(nil, map[string]any(other)); !bytes.Equal(got, want) {
		t.Fatalf("a Stored with a replaced element writes\n%s\nwant\n%s", got, want)
	}
	if bytes.Equal(moved.JSON(), s.JSON()) {
		t.Fatalf("the replaced element wrote the old text")
	}
	if got := moved.Encoded(); !bytes.Equal(got.JSON(), model.AppendJSON(nil, map[string]any(other))) {
		t.Fatalf("Encoded kept the old text")
	}
	// Row data that is not in the element does not touch the text.
	repaged := s
	repaged.PageID, repaged.Seq, repaged.UpdatedBy = page2, 99, "mod"
	wantKept(t, "same element, other row data", repaged)

	// Without element: what AppendJSON writes for the nil map, as the encoders always did.
	var zero model.Stored
	if got, want := string(zero.JSON()), string(model.AppendJSON(nil, map[string]any(nil))); got != want {
		t.Fatalf("the zero Stored writes %q, want %q", got, want)
	}
	var none model.ChangeResult
	if got, want := string(none.JSON()), string(model.AppendJSON(nil, map[string]any(nil))); got != want {
		t.Fatalf("a result without element writes %q, want %q", got, want)
	}
}

// TestVerifyJSONCatchesAChangedElement: an element map changed in place after the board stored it
// breaks the contract of residency.go; with VerifyJSON on, the next read of its text panics.
func TestVerifyJSONCatchesAChangedElement(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "c1", "t1", page1, []model.Change{create("e1", "a1")}))
	s, _ := board.Element("e1")
	s.Element["x"] = num("5")
	defer func() {
		r := recover()
		if r == nil {
			t.Fatalf("a stale kept text was read without a panic")
		}
		if !strings.Contains(r.(string), "e1") {
			t.Fatalf("panic %q does not name the element", r)
		}
	}()
	_ = s.JSON()
}
