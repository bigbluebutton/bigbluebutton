// Symbols of internal/model these tests rely on: Access (NewAccess, Update, UserAccessChange), Board
// (NewBoard, Commit, ClearPage, CommitPoll, PageElements, PageSince, LastSeq), Limits, Change, Stored,
// PollResult, PollAnswer, PollResultElements (see golden_test.go for the signatures).
package model_test

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

// testBoard is the board of the Node tests (test/helpers.ts): presenter, writer, writer2, viewer,
// mod; a counter nonce from 1000 and a fixed clock.
func testBoard(t testing.TB) (*model.Board, *model.Access) {
	t.Helper()
	access := model.NewAccess()
	access.Update("presenter", fullUser(model.UserAccess{Role: "VIEWER", Presenter: true}))
	access.Update("writer", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true}))
	access.Update("writer2", fullUser(model.UserAccess{Role: "VIEWER", WriteAccess: true}))
	access.Update("viewer", fullUser(model.UserAccess{Role: "VIEWER", Locked: true}))
	access.Update("mod", fullUser(model.UserAccess{Role: "MODERATOR", WriteAccess: true}))
	counter := &nonceCounter{next: nonceStart}
	limits := model.Limits{MaxElementsPerPage: 50, MaxElementBytes: 4096}
	return model.NewBoard("meeting-1", access, limits, counter.nonce, func() int64 { return clock }), access
}

func create(id, index string) model.Change {
	return model.Change{Raw: map[string]any{"id": id, "baseVersion": nil, "element": rect(id, map[string]any{"index": index})}}
}

func patch(id string, base int64, fields map[string]any) model.Change {
	return model.Change{Raw: map[string]any{"id": id, "baseVersion": num(fmt.Sprint(base)), "patch": fields}}
}

func ids(list []model.Stored) []string {
	out := make([]string, 0, len(list))
	for _, s := range list {
		id, _ := s.Element["id"].(string)
		out = append(out, id)
	}
	return out
}

func mustAccept(t testing.TB, outcome model.CommitOutcome) {
	t.Helper()
	if outcome.Duplicate {
		t.Fatalf("unexpected duplicate")
	}
	for _, r := range outcome.Ack.Results {
		if r.Status == "rejected" {
			t.Fatalf("change %s rejected: %s", r.ID, r.Reason)
		}
	}
}

// TestPageInsertionOrder: a page lists its elements in the order they were first written (the Node
// Set), whatever the ids and indices; an update keeps the place (spec 2.2, map order).
func TestPageInsertionOrder(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("e3", "a3"), create("e1", "a1"), create("e2", "a2")}))
	mustAccept(t, board.Commit("writer", "writer-c1", "t1", page1, []model.Change{create("b9", "a9"), create("a0", "a0")}))
	want := "e3,e1,e2,b9,a0"
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != want {
		t.Fatalf("page order after creates %s, want %s", got, want)
	}
	// An update of e1 writes a new seq but does not move it.
	mustAccept(t, board.Commit("writer", "writer-c1", "t2", page1, []model.Change{patch("e1", 1, map[string]any{"x": num("5")})}))
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != want {
		t.Fatalf("page order after a patch %s, want %s", got, want)
	}
	// A delete keeps the tombstone listed in place.
	mustAccept(t, board.Commit("writer", "writer-c1", "t3", page1, []model.Change{patch("e2", 1, map[string]any{"isDeleted": true})}))
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != want {
		t.Fatalf("page order after a delete %s, want %s", got, want)
	}
	// PageSince is in seq order: e3(1) b9(4) a0(5) e1(6) e2(7).
	if got := strings.Join(ids(board.PageSince(page1, 0, "writer")), ","); got != "e3,b9,a0,e1,e2" {
		t.Errorf("PageSince order %s, want e3,b9,a0,e1,e2 (by seq)", got)
	}
	if got := strings.Join(ids(board.PageSince(page1, 5, "writer")), ","); got != "e1,e2" {
		t.Errorf("PageSince(5) %s, want e1,e2", got)
	}
	// clearPage tombstones the live elements in page order (e2 is already deleted).
	outcome := board.ClearPage("writer", "writer-c1", "t4", page1)
	var cleared []string
	for _, r := range outcome.Ack.Results {
		cleared = append(cleared, r.ID)
		if r.Status != "accepted" {
			t.Errorf("clearPage result %s: %s/%s", r.ID, r.Status, r.Reason)
		}
	}
	if got := strings.Join(cleared, ","); got != "e3,e1,b9,a0" {
		t.Errorf("clearPage order %s, want e3,e1,b9,a0", got)
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != want {
		t.Errorf("page order after clearPage %s, want %s", got, want)
	}
	if board.LastSeq() != 11 {
		t.Errorf("lastSeq %d, want 11 (5 creates, 2 patches, 4 tombstones)", board.LastSeq())
	}
}

// TestClearPageSkipsOthers: clearPage only tombstones what the user may edit, in page order.
func TestClearPageSkipsOthers(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer2", "writer2-c1", "t0", page1, []model.Change{create("w2a", "a1")}))
	mustAccept(t, board.Commit("writer", "writer-c1", "t1", page1, []model.Change{create("w1a", "a2")}))
	mustAccept(t, board.Commit("writer2", "writer2-c1", "t2", page1, []model.Change{create("w2b", "a3")}))
	outcome := board.ClearPage("writer", "writer-c1", "t3", page1)
	if len(outcome.Ack.Results) != 1 || outcome.Ack.Results[0].ID != "w1a" {
		t.Fatalf("writer clears %v, want only w1a", outcome.Ack.Results)
	}
	outcome = board.ClearPage("presenter", "presenter-c1", "t4", page1)
	var cleared []string
	for _, r := range outcome.Ack.Results {
		cleared = append(cleared, r.ID)
	}
	if got := strings.Join(cleared, ","); got != "w2a,w2b" {
		t.Errorf("presenter clears %s, want w2a,w2b (w1a is already a tombstone)", got)
	}
	if outcome := board.ClearPage("viewer", "viewer-c1", "t5", page1); len(outcome.Ack.Results) != 0 {
		t.Errorf("viewer clears %v, want nothing", outcome.Ack.Results)
	}
}

func poll(pollID string, answers ...string) model.PollResult {
	r := model.PollResult{PollID: pollID, QuestionText: "Which one?", QuestionType: "CUSTOM", X: 400, Y: 50, Width: 300, Height: 100}
	for i, key := range answers {
		r.Answers = append(r.Answers, model.PollAnswer{ID: i, Key: key, NumVotes: i + 1, IsCorrectAnswer: i == 0})
	}
	r.NumRespondents = len(answers)
	r.NumResponders = len(answers)
	return r
}

func bbbOf(t testing.TB, el model.Element) map[string]any {
	t.Helper()
	cd, _ := el["customData"].(map[string]any)
	bbb, ok := cd["bbb"].(map[string]any)
	if !ok {
		t.Fatalf("element %v has no customData.bbb", el["id"])
	}
	return bbb
}

// TestPollRepublishedOnAnotherPage: spec 2.3. The Node board keeps a moved element listed on its old
// page too; the Go board moves it (what Postgres holds after the upsert), so the id leaves the old page.
func TestPollRepublishedOnAnotherPage(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("e1", "a1")}))
	first := board.CommitPoll("presenter", page1, poll("poll-7", "Yes", "No"))
	if len(first) == 0 {
		t.Fatalf("commitPoll wrote nothing")
	}
	pollIDs := map[string]bool{}
	for _, s := range first {
		id, _ := s.Element["id"].(string)
		pollIDs[id] = true
		if s.PageID != page1 || bbbOf(t, s.Element)["pageId"] != page1 {
			t.Errorf("first publication of %s on %s/%v, want %s", id, s.PageID, bbbOf(t, s.Element)["pageId"], page1)
		}
	}
	if len(board.PageElements(page1)) != 1+len(first) {
		t.Fatalf("page 1 lists %d elements, want %d", len(board.PageElements(page1)), 1+len(first))
	}
	seqBefore := board.LastSeq()

	second := board.CommitPoll("presenter", page2, poll("poll-7", "Yes", "No"))
	if len(second) != len(first) {
		t.Fatalf("re-publication wrote %d elements, want %d (same parts, no tombstones)", len(second), len(first))
	}
	for _, s := range second {
		id, _ := s.Element["id"].(string)
		if !pollIDs[id] {
			t.Errorf("re-publication wrote %s, not an id of the first publication (ids are stable per poll)", id)
		}
		if s.PageID != page2 || bbbOf(t, s.Element)["pageId"] != page2 {
			t.Errorf("moved %s is on %s/%v, want %s", id, s.PageID, bbbOf(t, s.Element)["pageId"], page2)
		}
		if v := intField(t, s.Element, "version"); v != 2 {
			t.Errorf("moved %s has version %d, want 2", id, v)
		}
		if s.Seq <= seqBefore {
			t.Errorf("moved %s has seq %d, want above %d", id, s.Seq, seqBefore)
		}
		if s.CreatedBy != "presenter" || s.UpdatedBy != "presenter" {
			t.Errorf("moved %s by %s/%s, want presenter", id, s.CreatedBy, s.UpdatedBy)
		}
	}
	// The old page keeps only its own element; the ids left with the poll.
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "e1" {
		t.Errorf("page 1 after the move lists %s, want only e1", got)
	}
	if got := strings.Join(ids(board.PageSince(page1, 0, "presenter")), ","); got != "e1" {
		t.Errorf("PageSince(page 1) after the move lists %s, want only e1", got)
	}
	onPage2 := map[string]bool{}
	for _, id := range ids(board.PageElements(page2)) {
		onPage2[id] = true
	}
	for id := range pollIDs {
		if !onPage2[id] {
			t.Errorf("page 2 does not list %s", id)
		}
	}
	if len(onPage2) != len(pollIDs) {
		t.Errorf("page 2 lists %d elements, want %d", len(onPage2), len(pollIDs))
	}
	for _, s := range board.PageElements(page2) {
		if s.PageID != page2 {
			t.Errorf("page 2 holds %v with PageID %s", s.Element["id"], s.PageID)
		}
	}

	// Publishing with fewer answers on the new page tombstones the extra parts there, not on page 1.
	third := board.CommitPoll("presenter", page2, poll("poll-7", "Yes"))
	tombstones := 0
	for _, s := range third {
		if deleted, _ := s.Element["isDeleted"].(bool); deleted {
			tombstones++
			if s.PageID != page2 {
				t.Errorf("tombstone %v on %s, want %s", s.Element["id"], s.PageID, page2)
			}
		}
	}
	if tombstones != 3 {
		t.Errorf("%d tombstones, want 3 (the key, bar and count of the second answer)", tombstones)
	}
	if got := strings.Join(ids(board.PageElements(page1)), ","); got != "e1" {
		t.Errorf("page 1 after the third publication lists %s, want only e1", got)
	}
}

// TestPollResultElements pins the shape commitPoll builds on (src/model/poll.ts): the card first,
// stable ids per poll, one group, the question and per answer a label, a bar and a count.
func TestPollResultElements(t *testing.T) {
	elements := model.PollResultElements(poll("poll-0", "Maybe later"))
	if len(elements) != 5 {
		t.Fatalf("%d elements, want 5 (card, question, key, bar, count)", len(elements))
	}
	// pollElementId: sha1(pollId) base64url, first 16 characters; "poll-0" gives V1vD6I6YM04BzNHO (G2).
	prefix := "poll-V1vD6I6YM04BzNHO-"
	wantIDs := []string{"card", "question", "key-0", "bar-0", "count-0"}
	for i, el := range elements {
		if el["id"] != prefix+wantIDs[i] {
			t.Errorf("element %d id %v, want %s", i, el["id"], prefix+wantIDs[i])
		}
		group, _ := el["groupIds"].([]any)
		if len(group) != 1 || group[0] != prefix+"group" {
			groups, _ := el["groupIds"].([]string)
			if len(groups) != 1 || groups[0] != prefix+"group" {
				t.Errorf("element %d groupIds %v, want [%sgroup]", i, el["groupIds"], prefix)
			}
		}
	}
	if elements[0]["type"] != "rectangle" || elements[0]["pollRole"] != "card" || elements[0]["backgroundColor"] != "#ffffff" {
		t.Errorf("card = %v", elements[0])
	}
	if elements[1]["type"] != "text" || elements[1]["text"] != "Which one?" || elements[1]["pollRole"] != "part" {
		t.Errorf("question = %v", elements[1])
	}
	if elements[4]["text"] != "1 (100%)" || elements[4]["textAlign"] != "right" {
		t.Errorf("count = %v", elements[4])
	}
	// An empty question has no question element.
	r := poll("poll-0", "A", "B")
	r.QuestionText = "  "
	if n := len(model.PollResultElements(r)); n != 1+3*2 {
		t.Errorf("%d elements without a question, want 7", n)
	}
}

// TestDuplicateCommit: a re-sent (clientId, txId) gets the remembered ack; its changes are not read.
func TestDuplicateCommit(t *testing.T) {
	board, _ := testBoard(t)
	first := board.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("e1", "a1")})
	mustAccept(t, first)
	again := board.Commit("writer", "writer-c1", "t0", page1, []model.Change{patch("e1", 1, map[string]any{"isDeleted": true})})
	if !again.Duplicate || len(again.Written) != 0 || again.Ack.Seq != first.Ack.Seq || len(again.Ack.Results) != 1 || again.Ack.Results[0].ID != "e1" {
		t.Errorf("re-send: %+v, want the first ack unchanged and nothing written", again)
	}
	if board.LastSeq() != 1 {
		t.Errorf("lastSeq %d after a duplicate, want 1", board.LastSeq())
	}
	other := board.Commit("writer", "writer-c2", "t0", page1, []model.Change{create("e2", "a2")})
	if other.Duplicate {
		t.Errorf("the same txId from another client is not a duplicate")
	}
}

// TestRepairWrittenOnce: an element written by a commit and then re-indexed appears once in
// `written`, last, in its repaired state, and its ack result carries the repaired copy.
func TestRepairWrittenOnce(t *testing.T) {
	board, _ := testBoard(t)
	mustAccept(t, board.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("e1", "a1")}))
	// e2 shares the index a1: the page is repaired; sorted by (key, id) e1 keeps a1 and e2 moves.
	outcome := board.Commit("writer", "writer-c1", "t1", page1, []model.Change{create("e2", "a1")})
	mustAccept(t, outcome)
	if got := strings.Join(ids(outcome.Written), ","); got != "e2" {
		t.Fatalf("written %s, want e2 once", got)
	}
	repaired := outcome.Written[0]
	index, _ := repaired.Element["index"].(string)
	if index == "a1" || !model.IsValidKey(index) || !(index > "a1") {
		t.Errorf("repaired index %q, want a valid key above a1", index)
	}
	if v := intField(t, repaired.Element, "version"); v != 2 {
		t.Errorf("repaired version %d, want 2 (create 1, repair +1)", v)
	}
	if repaired.Seq != 3 || board.LastSeq() != 3 || outcome.Ack.Seq != 3 {
		t.Errorf("seq %d lastSeq %d ack.seq %d, want 3 (create 2, repair 3)", repaired.Seq, board.LastSeq(), outcome.Ack.Seq)
	}
	if r := outcome.Ack.Results[0]; r.Element == nil || r.Element["index"] != index {
		t.Errorf("ack result element %v, want the repaired copy with index %q", r.Element, index)
	}
	if n := intField(t, repaired.Element, "versionNonce"); n != nonceStart+2 {
		t.Errorf("repaired versionNonce %d, want %d (create took %d)", n, nonceStart+2, nonceStart+1)
	}
	var seqs []int64
	for _, s := range board.PageElements(page1) {
		seqs = append(seqs, s.Seq)
	}
	if fmt.Sprint(seqs) != "[1 3]" {
		t.Errorf("page seqs %v, want [1 3]", seqs)
	}
}

// TestCommitRejectsOnTheBoard: the board hands the merge its access answers and the live count.
func TestCommitRejectsOnTheBoard(t *testing.T) {
	board, access := testBoard(t)
	outcome := board.Commit("viewer", "viewer-c1", "t0", page1, []model.Change{create("e1", "a1")})
	if r := outcome.Ack.Results[0]; r.Status != "rejected" || r.Reason != "forbidden" {
		t.Errorf("viewer create: %s/%s, want rejected/forbidden", r.Status, r.Reason)
	}
	mustAccept(t, board.Commit("writer", "writer-c1", "t1", page1, []model.Change{create("e1", "a1")}))
	outcome = board.Commit("writer2", "writer2-c1", "t2", page1, []model.Change{patch("e1", 1, map[string]any{"x": num("1")})})
	if r := outcome.Ack.Results[0]; r.Status != "rejected" || r.Reason != "forbidden" || r.Element == nil {
		t.Errorf("writer2 edits writer's element: %s/%s element %v, want rejected/forbidden with the stored copy", r.Status, r.Reason, r.Element)
	}
	access.Update("writer2", model.UserAccessChange{Presenter: ptr(true)})
	mustAccept(t, board.Commit("writer2", "writer2-c1", "t3", page1, []model.Change{patch("e1", 1, map[string]any{"x": num("1")})}))
	outcome = board.Commit("writer", "writer-c1", "t4", page2, []model.Change{patch("e1", 2, map[string]any{"x": num("2")})})
	if r := outcome.Ack.Results[0]; r.Status != "rejected" || r.Reason != "wrong-page" {
		t.Errorf("edit through another page: %s/%s, want rejected/wrong-page", r.Status, r.Reason)
	}
	// The live count is the page's, updated change by change within one commit.
	small := model.NewBoard("meeting-2", access, model.Limits{MaxElementsPerPage: 2, MaxElementBytes: 4096}, (&nonceCounter{next: nonceStart}).nonce, func() int64 { return clock })
	outcome = small.Commit("writer", "writer-c1", "t0", page1, []model.Change{create("a", "a1"), create("b", "a2"), create("c", "a3")})
	statuses := []string{}
	for _, r := range outcome.Ack.Results {
		statuses = append(statuses, r.Status+"/"+r.Reason)
	}
	if got := strings.Join(statuses, ","); got != "accepted/,accepted/,rejected/page-full" {
		t.Errorf("results on a page of 2: %s, want accepted,accepted,page-full", got)
	}
	if written := len(outcome.Written); written != 2 {
		t.Errorf("written %d, want 2", written)
	}
	// A result id for a change whose id is not a string is its String() form.
	outcome = board.Commit("writer", "writer-c1", "t5", page1, []model.Change{{Raw: map[string]any{"id": json.Number("42"), "baseVersion": nil}}})
	if r := outcome.Ack.Results[0]; r.Status != "rejected" || r.Reason != "invalid-id" || r.ID != "42" {
		t.Errorf("numeric id: %+v, want rejected/invalid-id with id \"42\"", r)
	}
}

func ptr[T any](v T) *T { return &v }
