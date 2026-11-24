// Symbols of internal/model these tests rely on (B0B1-SPEC.md section 2.1; names as in the Node
// model where they map one to one):
//
//	type Element = map[string]any
//	type Stored struct { Element Element; PageID string; Seq int64; CreatedBy, UpdatedBy string }
//	type Change struct { Raw map[string]any }
//	type MergeContext struct { UserID, PageID string; CanWrite bool; CanEdit func(*Stored) bool;
//	                           PageElementCount, MaxElementsPerPage, MaxElementBytes int; Now int64; Nonce func() int64 }
//	type Outcome struct { Status, Reason string; Element Element; Created, Revived bool; JSONBytes int }
//	func MergeChange(stored *Stored, change Change, ctx MergeContext) Outcome
//	type IndexedItem struct { ID string; Index any }
//	func RepairIndices(items []IndexedItem) [][2]string
//	type UserAccess struct { Role string; Presenter, WriteAccess, Locked bool }
//	type UserAccessChange struct { Role *string; Presenter, WriteAccess, Locked *bool }   // Partial<UserAccess>
//	type Permissions struct { CanWrite, CanEditOthers, HideOthers bool }
//	type Access struct { HideViewersAnnotation bool; ... }
//	func NewAccess() *Access
//	func (*Access) UserIDs() []string                      // users known to the access, any order
//	func (*Access) EnsureUser(userID string, isModerator, isPresenter bool)
//	func (*Access) SetPresenter(userID string)
//	func (*Access) Update(userID string, change UserAccessChange)
//	func (*Access) CanWrite(userID string) bool
//	func (*Access) CanEdit(userID string, stored *Stored) bool
//	func (*Access) HidesOthersFor(userID string) bool
//	func (*Access) IsVisibleTo(createdBy, recipient string) bool
//	func (*Access) PermissionsFor(userID string) Permissions
//	type PollAnswer struct { ID int; Key string; NumVotes int; IsCorrectAnswer bool }
//	type PollResult struct { PollID, QuestionText, QuestionType string; Answers []PollAnswer;
//	                         NumRespondents, NumResponders int; X, Y, Width, Height float64 }
//	type Limits struct { MaxElementsPerPage, MaxElementBytes int }
//	type ChangeResult struct { ID, Status, Reason string; Element Element }   // Element nil when absent
//	type CommitAck struct { TxID string; Results []ChangeResult; Seq int64 }
//	type CommitOutcome struct { Ack CommitAck; Written []Stored; Duplicate bool }
//	func NewBoard(meetingID string, access *Access, limits Limits, nonce func() int64, clock func() int64) *Board
//	func (*Board) Commit(userID, clientID, txID, pageID string, changes []Change) CommitOutcome
//	func (*Board) ClearPage(userID, clientID, txID, pageID string) CommitOutcome
//	func (*Board) CommitPoll(userID, pageID string, r PollResult) []Stored
//	func (*Board) PageElements(pageID string) []Stored
//	func (*Board) LastSeq() int64
package model_test

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"sort"
	"strconv"
	"testing"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/testutil"
)

// The two pages of every G2 scenario (test/goldens/board.ts PAGES).
var g2Pages = []string{"pres-1/1", "pres-1/2"}

func asObject(t testing.TB, v any, what string) map[string]any {
	t.Helper()
	m, ok := v.(map[string]any)
	if !ok {
		t.Fatalf("%s: want a JSON object, got %T", what, v)
	}
	return m
}

func asString(t testing.TB, v any, what string) string {
	t.Helper()
	s, ok := v.(string)
	if !ok {
		t.Fatalf("%s: want a string, got %T %v", what, v, v)
	}
	return s
}

func asBool(t testing.TB, v any, what string) bool {
	t.Helper()
	b, ok := v.(bool)
	if !ok {
		t.Fatalf("%s: want a bool, got %T %v", what, v, v)
	}
	return b
}

func asInt(t testing.TB, v any, what string) int64 {
	t.Helper()
	num, ok := v.(json.Number)
	if !ok {
		t.Fatalf("%s: want a number, got %T %v", what, v, v)
	}
	i, err := strconv.ParseInt(num.String(), 10, 64)
	if err != nil {
		t.Fatalf("%s: want an integer, got %s", what, num)
	}
	return i
}

// decodeStored builds a Stored from the golden form {element, pageId, seq, createdBy, updatedBy};
// nil for JSON null (no element with that id).
func decodeStored(t testing.TB, v any) *model.Stored {
	t.Helper()
	if v == nil {
		return nil
	}
	m := asObject(t, v, "stored")
	return &model.Stored{
		Element:   model.Element(asObject(t, m["element"], "stored.element")),
		PageID:    asString(t, m["pageId"], "stored.pageId"),
		Seq:       asInt(t, m["seq"], "stored.seq"),
		CreatedBy: asString(t, m["createdBy"], "stored.createdBy"),
		UpdatedBy: asString(t, m["updatedBy"], "stored.updatedBy"),
	}
}

// decodeChange keeps the change as the client sent it; a change that is not an object has no fields.
func decodeChange(v any) model.Change {
	m, _ := v.(map[string]any)
	return model.Change{Raw: m}
}

func decodeChanges(v any) []model.Change {
	list, _ := v.([]any)
	out := make([]model.Change, 0, len(list))
	for _, c := range list {
		out = append(out, decodeChange(c))
	}
	return out
}

// nonceCounter is the goldens' nonce: a counter from nonceStart that also counts the calls.
type nonceCounter struct {
	next  int64
	calls int
}

func (n *nonceCounter) nonce() int64 {
	n.calls++
	v := n.next
	n.next++
	return v
}

// storedOut is the `written` row form of G2: {seq, pageId, createdBy, updatedBy, element}.
func storedOut(s model.Stored) map[string]any {
	return map[string]any{
		"seq": s.Seq, "pageId": s.PageID, "createdBy": s.CreatedBy, "updatedBy": s.UpdatedBy, "element": s.Element,
	}
}

func storedListOut(list []model.Stored) []any {
	out := make([]any, 0, len(list))
	for _, s := range list {
		out = append(out, storedOut(s))
	}
	return out
}

// mergeOut is the G1 `out` form of an outcome plus the nonces the merge took.
func mergeOut(o model.Outcome, nonces int) map[string]any {
	if o.Status == "rejected" {
		out := map[string]any{"status": "rejected", "reason": o.Reason, "nonces": nonces}
		if o.Element != nil {
			out["element"] = o.Element
		}
		return out
	}
	return map[string]any{
		"status": o.Status, "element": o.Element, "created": o.Created, "revived": o.Revived,
		"jsonBytes": o.JSONBytes, "nonces": nonces,
	}
}

// TestGoldenG1 checks every line of G1-merge.jsonl (10,000 lines in a full-volume GOLDEN_DIR).
func TestGoldenG1(t *testing.T) {
	path, ok := testutil.GoldenPath("G1-merge.jsonl")
	if !ok {
		t.Fatalf("golden missing: %s", path)
	}
	reasons := map[string]int{}
	n := testutil.ForEachLine(t, path, func(n int, line []byte, v any) {
		entry := asObject(t, v, "G1 line")
		stored := decodeStored(t, entry["stored"])
		change := decodeChange(entry["change"])
		c := asObject(t, entry["ctx"], "ctx")
		canEdit := asBool(t, c["canEdit"], "ctx.canEdit")
		counter := &nonceCounter{next: asInt(t, c["nonceStart"], "ctx.nonceStart")}
		ctx := model.MergeContext{
			UserID:             asString(t, c["userId"], "ctx.userId"),
			PageID:             asString(t, c["pageId"], "ctx.pageId"),
			CanWrite:           asBool(t, c["canWrite"], "ctx.canWrite"),
			CanEdit:            func(s *model.Stored) bool { return canEdit },
			PageElementCount:   int(asInt(t, c["pageElementCount"], "ctx.pageElementCount")),
			MaxElementsPerPage: int(asInt(t, c["maxElementsPerPage"], "ctx.maxElementsPerPage")),
			MaxElementBytes:    int(asInt(t, c["maxElementBytes"], "ctx.maxElementBytes")),
			Now:                asInt(t, c["now"], "ctx.now"),
			Nonce:              counter.nonce,
		}
		before := ""
		if stored != nil {
			before = testutil.Canonical(stored.Element)
		}
		outcome := model.MergeChange(stored, change, ctx)
		if stored != nil && testutil.Canonical(stored.Element) != before {
			t.Errorf("G1 line %d: MergeChange mutated the stored element", n)
		}
		if outcome.Status == "rejected" {
			reasons[outcome.Reason]++
		} else {
			reasons[outcome.Status]++
		}
		testutil.Equal(t, fmt.Sprintf("G1 line %d %s", n, line), entry["out"], mergeOut(outcome, counter.calls))
	})
	t.Logf("G1: %d lines, outcomes %v", n, reasons)
	for _, reason := range []string{"invalid-id", "forbidden", "unknown-element", "invalid-element", "page-full",
		"wrong-page", "exists", "stale-base", "type-not-allowed", "too-large", "accepted", "merged"} {
		if reasons[reason] == 0 {
			t.Errorf("G1 gave no %q outcome; the golden covers it", reason)
		}
	}
}

// TestGoldenGRepair checks every line of G-repair.jsonl: the repairs as an ordered list of [id, key].
func TestGoldenGRepair(t *testing.T) {
	path, ok := testutil.GoldenPath("G-repair.jsonl")
	if !ok {
		t.Fatalf("golden missing: %s", path)
	}
	n := testutil.ForEachLine(t, path, func(n int, line []byte, v any) {
		entry := asObject(t, v, "G-repair line")
		out := asObject(t, entry["out"], "out")
		if _, isErr := out["error"]; isErr {
			t.Fatalf("G-repair line %d records a library error; RepairIndices has no error path (README: no case does)", n)
		}
		items, _ := entry["items"].([]any)
		list := make([]model.IndexedItem, 0, len(items))
		for i, it := range items {
			m := asObject(t, it, fmt.Sprintf("items[%d]", i))
			list = append(list, model.IndexedItem{ID: asString(t, m["id"], "items[].id"), Index: m["index"]})
		}
		repairs := model.RepairIndices(list)
		got := make([]any, 0, len(repairs))
		for _, r := range repairs {
			got = append(got, []any{r[0], r[1]})
		}
		testutil.Equal(t, fmt.Sprintf("G-repair line %d %s", n, line), out["repairs"], got)
		// Every repaired key is one the library accepts, and the repaired page is strictly ordered.
		for _, r := range repairs {
			if !model.IsValidKey(r[1]) {
				t.Errorf("G-repair line %d: repair gave the invalid key %q", n, r[1])
			}
		}
	})
	t.Logf("G-repair: %d lines", n)
}

// pageRows is the G2 page form: [id, seq, version, index|null, isDeleted, createdBy] sorted by id.
func pageRows(elements []model.Stored) []any {
	sorted := append([]model.Stored(nil), elements...)
	sort.SliceStable(sorted, func(i, j int) bool {
		a, _ := sorted[i].Element["id"].(string)
		b, _ := sorted[j].Element["id"].(string)
		return a < b
	})
	rows := make([]any, 0, len(sorted))
	for _, s := range sorted {
		var index any
		if idx, ok := s.Element["index"]; ok {
			index = idx
		}
		rows = append(rows, []any{s.Element["id"], s.Seq, s.Element["version"], index, s.Element["isDeleted"], s.CreatedBy})
	}
	return rows
}

func liveCount(elements []model.Stored) int {
	live := 0
	for _, s := range elements {
		if deleted, _ := s.Element["isDeleted"].(bool); !deleted {
			live++
		}
	}
	return live
}

// pageOut is the G2 `page` step field: live elements, rows listed, sha256 prefix of the rows.
func pageOut(board *model.Board, pageID string) map[string]any {
	elements := board.PageElements(pageID)
	rows := pageRows(elements)
	sum := sha256.Sum256([]byte(testutil.Canonical(rows)))
	return map[string]any{"live": liveCount(elements), "rows": len(rows), "hash": hex.EncodeToString(sum[:])[:16]}
}

// resultOut reduces an ack result's element to {version, versionNonce, index|null, isDeleted}.
func resultOut(r model.ChangeResult) map[string]any {
	out := map[string]any{"id": r.ID, "status": r.Status}
	if r.Reason != "" {
		out["reason"] = r.Reason
	}
	if r.Element != nil {
		var index any
		if idx, ok := r.Element["index"]; ok {
			index = idx
		}
		out["element"] = map[string]any{
			"version": r.Element["version"], "versionNonce": r.Element["versionNonce"],
			"index": index, "isDeleted": r.Element["isDeleted"],
		}
	}
	return out
}

func commitOut(board *model.Board, pageID string, outcome model.CommitOutcome) map[string]any {
	results := make([]any, 0, len(outcome.Ack.Results))
	for _, r := range outcome.Ack.Results {
		results = append(results, resultOut(r))
	}
	return map[string]any{
		"ack":       map[string]any{"txId": outcome.Ack.TxID, "seq": outcome.Ack.Seq, "results": results},
		"duplicate": outcome.Duplicate,
		"written":   storedListOut(outcome.Written),
		"page":      pageOut(board, pageID),
		"lastSeq":   board.LastSeq(),
	}
}

func permissionsOut(access *model.Access) map[string]any {
	out := map[string]any{}
	for _, id := range access.UserIDs() {
		p := access.PermissionsFor(id)
		out[id] = map[string]any{"canWrite": p.CanWrite, "canEditOthers": p.CanEditOthers, "hideOthers": p.HideOthers}
	}
	return map[string]any{"permissions": out}
}

// decodeUserChange reads a Partial<UserAccess> (G2 updateUser.change).
func decodeUserChange(t testing.TB, v any) model.UserAccessChange {
	t.Helper()
	m := asObject(t, v, "updateUser.change")
	var change model.UserAccessChange
	if role, ok := m["role"]; ok {
		s := asString(t, role, "change.role")
		change.Role = &s
	}
	for key, dst := range map[string]**bool{"presenter": &change.Presenter, "writeAccess": &change.WriteAccess, "locked": &change.Locked} {
		if val, ok := m[key]; ok {
			b := asBool(t, val, "change."+key)
			*dst = &b
		}
	}
	return change
}

// fullUser is a complete access record as a change: Update on a fresh id gives exactly this record.
func fullUser(u model.UserAccess) model.UserAccessChange {
	role := u.Role
	presenter, writeAccess, locked := u.Presenter, u.WriteAccess, u.Locked
	return model.UserAccessChange{Role: &role, Presenter: &presenter, WriteAccess: &writeAccess, Locked: &locked}
}

func decodeUserAccess(t testing.TB, v any) model.UserAccess {
	t.Helper()
	m := asObject(t, v, "user access")
	return model.UserAccess{
		Role:        asString(t, m["role"], "role"),
		Presenter:   asBool(t, m["presenter"], "presenter"),
		WriteAccess: asBool(t, m["writeAccess"], "writeAccess"),
		Locked:      asBool(t, m["locked"], "locked"),
	}
}

// decodePollResult reads a G2 commitPoll.result (the JSON names are the Node PollResult fields).
func decodePollResult(t testing.TB, v any) model.PollResult {
	t.Helper()
	raw, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("poll result: %v", err)
	}
	var r model.PollResult
	if err := json.Unmarshal(raw, &r); err != nil {
		t.Fatalf("poll result %s: %v", raw, err)
	}
	if r.PollID == "" || len(r.Answers) == 0 {
		t.Fatalf("poll result %s decoded without pollId or answers (field names must match the JSON case-insensitively)", raw)
	}
	return r
}

// runScenario replays one G2 scenario and returns the steps in the golden form.
func runScenario(t *testing.T, entry map[string]any) []any {
	t.Helper()
	access := model.NewAccess()
	users := asObject(t, entry["users"], "users")
	ids := make([]string, 0, len(users))
	for id := range users {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		access.Update(id, fullUser(decodeUserAccess(t, users[id])))
	}
	lim := asObject(t, entry["limits"], "limits")
	limits := model.Limits{
		MaxElementsPerPage: int(asInt(t, lim["maxElementsPerPage"], "limits.maxElementsPerPage")),
		MaxElementBytes:    int(asInt(t, lim["maxElementBytes"], "limits.maxElementBytes")),
	}
	counter := &nonceCounter{next: asInt(t, entry["nonceStart"], "nonceStart")}
	now := asInt(t, entry["now"], "now")
	board := model.NewBoard(asString(t, entry["meetingId"], "meetingId"), access, limits, counter.nonce, func() int64 { return now })

	ops, _ := entry["ops"].([]any)
	steps := make([]any, 0, len(ops))
	for i, raw := range ops {
		op := asObject(t, raw, fmt.Sprintf("ops[%d]", i))
		kind := asString(t, op["op"], "op")
		var step map[string]any
		switch kind {
		case "commit":
			pageID := asString(t, op["pageId"], "pageId")
			outcome := board.Commit(asString(t, op["userId"], "userId"), asString(t, op["clientId"], "clientId"),
				asString(t, op["txId"], "txId"), pageID, decodeChanges(op["changes"]))
			step = commitOut(board, pageID, outcome)
		case "clearPage":
			pageID := asString(t, op["pageId"], "pageId")
			outcome := board.ClearPage(asString(t, op["userId"], "userId"), asString(t, op["clientId"], "clientId"),
				asString(t, op["txId"], "txId"), pageID)
			step = commitOut(board, pageID, outcome)
		case "commitPoll":
			pageID := asString(t, op["pageId"], "pageId")
			written := board.CommitPoll(asString(t, op["userId"], "userId"), pageID, decodePollResult(t, op["result"]))
			step = map[string]any{"written": storedListOut(written), "page": pageOut(board, pageID), "lastSeq": board.LastSeq()}
		case "setPresenter":
			access.SetPresenter(asString(t, op["userId"], "userId"))
			step = permissionsOut(access)
		case "updateUser":
			access.Update(asString(t, op["userId"], "userId"), decodeUserChange(t, op["change"]))
			step = permissionsOut(access)
		case "ensureUser":
			access.EnsureUser(asString(t, op["userId"], "userId"), asBool(t, op["isModerator"], "isModerator"),
				asBool(t, op["isPresenter"], "isPresenter"))
			step = permissionsOut(access)
		case "hideViewersAnnotation":
			access.HideViewersAnnotation = asBool(t, op["value"], "value")
			step = permissionsOut(access)
		default:
			t.Fatalf("ops[%d]: unknown op %q", i, kind)
		}
		steps = append(steps, step)
	}
	if len(steps) > 0 {
		pages := map[string]any{}
		for _, pageID := range g2Pages {
			pages[pageID] = pageRows(board.PageElements(pageID))
		}
		last := steps[len(steps)-1].(map[string]any)
		last["pages"] = pages
	}
	return steps
}

// TestGoldenG2 replays every scenario of G2-board.jsonl step by step (1,000 scenarios in a
// full-volume GOLDEN_DIR). Each step is compared on its own so a divergence names the operation.
func TestGoldenG2(t *testing.T) {
	path, ok := testutil.GoldenPath("G2-board.jsonl")
	if !ok {
		t.Fatalf("golden missing: %s", path)
	}
	operations := 0
	n := testutil.ForEachLine(t, path, func(n int, line []byte, v any) {
		entry := asObject(t, v, "G2 line")
		want, _ := entry["out"].([]any)
		ops, _ := entry["ops"].([]any)
		if len(want) != len(ops) || len(ops) == 0 {
			t.Fatalf("G2 line %d: %d ops but %d steps", n, len(ops), len(want))
		}
		got := runScenario(t, entry)
		if len(got) != len(want) {
			t.Fatalf("G2 line %d: replay gave %d steps, want %d", n, len(got), len(want))
		}
		for i := range want {
			operations++
			opJSON, _ := json.Marshal(ops[i])
			if !testutil.Equal(t, fmt.Sprintf("G2 scenario %d op %d %s", n, i, opJSON), want[i], got[i]) {
				// The later steps of a diverged scenario only repeat the divergence.
				return
			}
		}
	})
	t.Logf("G2: %d scenarios, %d operations", n, operations)
}

// accessState rebuilds a G-access user state: known false means the user is not in the access.
func accessState(t testing.TB, access *model.Access, id string, v any) {
	t.Helper()
	m := asObject(t, v, "access state")
	if !asBool(t, m["known"], "known") {
		return
	}
	access.Update(id, fullUser(decodeUserAccess(t, v)))
}

// storedBy is the element canEdit reads of a G-access line: only createdBy matters.
func storedBy(createdBy string) *model.Stored {
	return &model.Stored{
		Element:   model.Element{"id": "e0", "type": "rectangle", "version": json.Number("1"), "versionNonce": json.Number("1"), "isDeleted": false, "index": "a0"},
		PageID:    "pres-1/1",
		Seq:       1,
		CreatedBy: createdBy,
		UpdatedBy: createdBy,
	}
}

func permissionsMap(p model.Permissions) map[string]any {
	return map[string]any{"canWrite": p.CanWrite, "canEditOthers": p.CanEditOthers, "hideOthers": p.HideOthers}
}

// TestGoldenGAccess checks the whole access truth table (test/goldens/access.ts): 64 user lines and
// 2,048 pair lines. A missing file fails, as for the other goldens (the B1 gate needs every line).
func TestGoldenGAccess(t *testing.T) {
	path, ok := testutil.GoldenPath("G-access.jsonl")
	if !ok {
		t.Fatalf("golden missing: %s (generated by test/goldens/access.ts)", path)
	}
	counts := map[string]int{}
	n := testutil.ForEachLine(t, path, func(n int, line []byte, v any) {
		entry := asObject(t, v, "G-access line")
		hide := asBool(t, entry["hide"], "hide")
		op := asString(t, entry["op"], "op")
		counts[op]++
		access := model.NewAccess()
		access.HideViewersAnnotation = hide
		var got map[string]any
		switch op {
		case "user":
			accessState(t, access, "user", entry["user"])
			got = map[string]any{
				"canWrite":      access.CanWrite("user"),
				"hidesOthers":   access.HidesOthersFor("user"),
				"permissions":   permissionsMap(access.PermissionsFor("user")),
				"canEditOwn":    access.CanEdit("user", storedBy("user")),
				"visibleToSelf": access.IsVisibleTo("user", "user"),
			}
		case "pair":
			accessState(t, access, "author", entry["author"])
			accessState(t, access, "recipient", entry["recipient"])
			got = map[string]any{
				"visible": access.IsVisibleTo("author", "recipient"),
				"canEdit": access.CanEdit("recipient", storedBy("author")),
			}
		default:
			t.Fatalf("G-access line %d: unknown op %q", n, op)
		}
		testutil.Equal(t, fmt.Sprintf("G-access line %d %s", n, line), entry["out"], got)
	})
	t.Logf("G-access: %d lines (%d user, %d pair)", n, counts["user"], counts["pair"])
	if counts["user"] != 64 || counts["pair"] != 2048 {
		t.Errorf("G-access must hold 64 user and 2048 pair lines, got %v", counts)
	}
}
