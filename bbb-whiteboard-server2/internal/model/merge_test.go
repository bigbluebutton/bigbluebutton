// Symbols of internal/model these tests rely on: Element, Stored, Change, MergeContext, Outcome,
// MergeChange (see golden_test.go for the full list and signatures).
package model_test

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/testutil"
)

const (
	clock      int64 = 1700000000000
	nonceStart int64 = 1000
	page1            = "pres-1/1"
	page2            = "pres-1/2"
)

func num(s string) json.Number { return json.Number(s) }

// rect is a client element as the tests send it; extra overrides or adds fields (a nil value deletes).
func rect(id string, extra map[string]any) map[string]any {
	el := map[string]any{
		"id": id, "type": "rectangle", "x": num("0"), "y": num("0"), "version": num("1"),
		"versionNonce": num("1"), "isDeleted": false, "index": "a0",
	}
	for k, v := range extra {
		if v == nil {
			delete(el, k)
		} else {
			el[k] = v
		}
	}
	return el
}

// storedRect is an element the server holds: version v, created by owner on pageID, with its bbb data.
func storedRect(id, pageID, owner string, version int, deleted bool) *model.Stored {
	el := rect(id, map[string]any{
		"version": num(strconv.Itoa(version)), "versionNonce": num("77"), "isDeleted": deleted,
		"updated":    num("1699999999000"),
		"customData": map[string]any{"bbb": map[string]any{"createdBy": owner, "pageId": pageID}},
	})
	return &model.Stored{Element: el, PageID: pageID, Seq: 10, CreatedBy: owner, UpdatedBy: owner}
}

type ctxOptions struct {
	userID, pageID       string
	canWrite, canEdit    bool
	count, max, maxBytes int
}

func newCtx(o ctxOptions) (model.MergeContext, *nonceCounter) {
	if o.userID == "" {
		o.userID = "writer"
	}
	if o.pageID == "" {
		o.pageID = page1
	}
	if o.max == 0 {
		o.max = 10
	}
	if o.maxBytes == 0 {
		o.maxBytes = 4096
	}
	counter := &nonceCounter{next: nonceStart}
	return model.MergeContext{
		UserID: o.userID, PageID: o.pageID, CanWrite: o.canWrite,
		CanEdit:          func(*model.Stored) bool { return o.canEdit },
		PageElementCount: o.count, MaxElementsPerPage: o.max, MaxElementBytes: o.maxBytes,
		Now: clock, Nonce: counter.nonce,
	}, counter
}

func writerCtx() (model.MergeContext, *nonceCounter) {
	return newCtx(ctxOptions{canWrite: true, canEdit: true})
}

// intField reads an integer field of an element however the implementation stores numbers.
func intField(t testing.TB, el model.Element, key string) int64 {
	t.Helper()
	switch v := el[key].(type) {
	case json.Number:
		i, err := v.Int64()
		if err != nil {
			t.Fatalf("%s = %s is not an integer", key, v)
		}
		return i
	case int:
		return int64(v)
	case int64:
		return v
	case float64:
		return int64(v)
	default:
		t.Fatalf("%s = %T %v is not a number", key, el[key], el[key])
		return 0
	}
}

func TestMergeReasons(t *testing.T) {
	long := strings.Repeat("x", 5000)
	type want struct {
		status, reason string
		element        bool // the outcome carries the stored copy
		nonces         int
		version        int64 // of a written outcome, 0 to skip
		created        bool
		revived        bool
	}
	cases := []struct {
		name   string
		stored *model.Stored
		change map[string]any
		ctx    ctxOptions
		want   want
	}{
		{"invalid-id: empty", nil, map[string]any{"id": "", "baseVersion": nil, "element": rect("", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-id"}},
		{"invalid-id: number", nil, map[string]any{"id": num("42"), "baseVersion": nil, "element": rect("42", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-id"}},
		{"invalid-id: missing", nil, map[string]any{"baseVersion": nil, "element": rect("e1", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-id"}},
		{"invalid-id: 65 characters", nil, map[string]any{"id": strings.Repeat("L", 65), "baseVersion": nil, "element": rect(strings.Repeat("L", 65), nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-id"}},
		{"invalid-id comes before forbidden", nil, map[string]any{"id": "", "baseVersion": nil},
			ctxOptions{canWrite: false}, want{status: "rejected", reason: "invalid-id"}},
		{"forbidden: create without write access", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", nil)},
			ctxOptions{canWrite: false}, want{status: "rejected", reason: "forbidden"}},
		{"unknown-element: base on a missing element", nil, map[string]any{"id": "e1", "baseVersion": num("1"), "element": rect("e1", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "unknown-element"}},
		{"unknown-element: base 0 counts as a base", nil, map[string]any{"id": "e1", "baseVersion": num("0"), "element": rect("e1", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "unknown-element"}},
		{"invalid-element: create with a patch only", nil, map[string]any{"id": "e1", "baseVersion": nil, "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-element"}},
		{"invalid-element: element id differs", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e2", nil)},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-element"}},
		{"invalid-element: element without id", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"id": nil})},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-element"}},
		{"invalid-element: element is a string", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": "el"},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-element"}},
		{"invalid-element: element is an array", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": []any{num("1")}},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "invalid-element"}},
		{"page-full: create on a full page", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", nil)},
			ctxOptions{canWrite: true, count: 5, max: 5}, want{status: "rejected", reason: "page-full"}},
		{"page-full is not checked for a tombstone create", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"isDeleted": true})},
			ctxOptions{canWrite: true, count: 5, max: 5}, want{status: "accepted", nonces: 1, version: 1, created: true}},
		{"type-not-allowed: image, after the nonce", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"type": "image"})},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "type-not-allowed", nonces: 1}},
		{"type-not-allowed: type missing", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"type": nil})},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "type-not-allowed", nonces: 1}},
		{"type-not-allowed: type is a number", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"type": num("1")})},
			ctxOptions{canWrite: true}, want{status: "rejected", reason: "type-not-allowed", nonces: 1}},
		{"too-large: create, after the nonce", nil, map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"text": long})},
			ctxOptions{canWrite: true, maxBytes: 400}, want{status: "rejected", reason: "too-large", nonces: 1}},
		{"wrong-page: stored on another page", storedRect("e1", page2, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "wrong-page", element: true}},
		{"wrong-page comes before forbidden", storedRect("e1", page2, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: false}, want{status: "rejected", reason: "wrong-page", element: true}},
		{"forbidden: existing, cannot edit", storedRect("e1", page1, "mod", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: false}, want{status: "rejected", reason: "forbidden", element: true}},
		{"forbidden: existing, cannot write", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: false, canEdit: true}, want{status: "rejected", reason: "forbidden", element: true}},
		{"exists: create of a known id", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", nil)},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "exists", element: true}},
		{"exists: base missing", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "element": rect("e1", nil)},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "exists", element: true}},
		{"stale-base: patch above the stored version", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("4"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "stale-base", element: true}},
		{"stale-base: full write on an older base", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("2"), "element": rect("e1", nil)},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "stale-base", element: true}},
		{"patch wins over element when both are sent", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("2"), "element": rect("e1", nil), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "merged", nonces: 1, version: 4}},
		{"invalid-element: existing, neither patch nor element", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3")},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "invalid-element", element: true}},
		{"invalid-element: existing, patch null", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": nil},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "invalid-element", element: true}},
		{"invalid-element: existing, patch is a string", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": "x"},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "invalid-element", element: true}},
		{"page-full: revive on a full page", storedRect("e1", page1, "writer", 3, true),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"isDeleted": false}},
			ctxOptions{canWrite: true, canEdit: true, count: 5, max: 5}, want{status: "rejected", reason: "page-full", element: true}},
		{"a patch of a live element on a full page is fine", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: true, count: 5, max: 5}, want{status: "accepted", nonces: 1, version: 4}},
		{"accepted: patch on the latest version", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("10")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "accepted", nonces: 1, version: 4}},
		{"merged: patch on an older base", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("1"), "patch": map[string]any{"x": num("10")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "merged", nonces: 1, version: 4}},
		{"accepted: full write on the latest version", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "element": rect("e1", map[string]any{"version": num("7")})},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "accepted", nonces: 1, version: 8}},
		{"patch version above the stored one raises the result", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"version": num("9")}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "accepted", nonces: 1, version: 10}},
		{"revived: tombstone patched back", storedRect("e1", page1, "writer", 3, true),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"isDeleted": false}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "accepted", nonces: 1, version: 4, revived: true}},
		{"a patch of a tombstone that keeps it deleted is not a revival", storedRect("e1", page1, "writer", 3, true),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			ctxOptions{canWrite: true, canEdit: true, count: 5, max: 5}, want{status: "accepted", nonces: 1, version: 4}},
		{"delete is accepted with revived false", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"isDeleted": true}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "accepted", nonces: 1, version: 4}},
		{"type-not-allowed: existing, after the nonce", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"type": "image"}},
			ctxOptions{canWrite: true, canEdit: true}, want{status: "rejected", reason: "type-not-allowed", element: true, nonces: 1}},
		{"too-large: existing, after the nonce", storedRect("e1", page1, "writer", 3, false),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"text": long}},
			ctxOptions{canWrite: true, canEdit: true, maxBytes: 400}, want{status: "rejected", reason: "too-large", element: true, nonces: 1}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ctx, counter := newCtx(c.ctx)
			before := ""
			if c.stored != nil {
				before = testutil.Canonical(c.stored.Element)
			}
			out := model.MergeChange(c.stored, model.Change{Raw: c.change}, ctx)
			if out.Status != c.want.status || out.Reason != c.want.reason {
				t.Fatalf("got %s/%s, want %s/%s (%+v)", out.Status, out.Reason, c.want.status, c.want.reason, out)
			}
			if counter.calls != c.want.nonces {
				t.Errorf("took %d nonces, want %d", counter.calls, c.want.nonces)
			}
			if c.stored != nil && testutil.Canonical(c.stored.Element) != before {
				t.Errorf("the stored element was mutated")
			}
			if out.Status == "rejected" {
				if c.want.element {
					if out.Element == nil {
						t.Fatalf("rejection without the stored element")
					}
					testutil.Equal(t, "rejected element is the stored copy", c.stored.Element, out.Element)
				} else if out.Element != nil {
					t.Errorf("rejection carries an element %v, want none", out.Element)
				}
				return
			}
			if out.Element == nil {
				t.Fatalf("written outcome without element")
			}
			if out.Created != c.want.created || out.Revived != c.want.revived {
				t.Errorf("created %v revived %v, want %v %v", out.Created, out.Revived, c.want.created, c.want.revived)
			}
			if v := intField(t, out.Element, "version"); v != c.want.version {
				t.Errorf("version %d, want %d", v, c.want.version)
			}
			if n := intField(t, out.Element, "versionNonce"); n != nonceStart {
				t.Errorf("versionNonce %d, want the first nonce %d", n, nonceStart)
			}
			if u := intField(t, out.Element, "updated"); u != clock {
				t.Errorf("updated %d, want now %d", u, clock)
			}
			if _, ok := out.Element["isDeleted"].(bool); !ok {
				t.Errorf("isDeleted %T %v, want a bool", out.Element["isDeleted"], out.Element["isDeleted"])
			}
			if id, _ := out.Element["id"].(string); id != "e1" {
				t.Errorf("id %v, want e1", out.Element["id"])
			}
			if out.JSONBytes <= 0 || out.JSONBytes > ctx.MaxElementBytes {
				t.Errorf("jsonBytes %d out of (0, %d]", out.JSONBytes, ctx.MaxElementBytes)
			}
		})
	}
}

// TestToInt pins the number rules of the merge (spec 2.2, G1 README): the fields the server reads go
// through toInt (floor of a finite number, anything else the fallback); isDeleted is true only for true.
func TestToInt(t *testing.T) {
	t.Run("baseVersion", func(t *testing.T) {
		cases := []struct {
			name    string
			base    any
			status  string // "" for a rejection
			reason  string
			version int64
		}{
			{"integer equal to the stored version", num("5"), "accepted", "", 6},
			{"string is not a number: fallback -1, merged", "5", "merged", "", 6},
			{"string 3 is -1 too", "3", "merged", "", 6},
			{"fraction is floored", num("2.5"), "merged", "", 6},
			{"fraction floored to the current version is accepted", num("5.9"), "accepted", "", 6},
			{"exponent text is a number", num("5e0"), "accepted", "", 6},
			{"above the stored version is stale", num("6"), "", "stale-base", 0},
			{"fraction above is floored before the check", num("6.5"), "", "stale-base", 0},
			{"bool is not a number", true, "merged", "", 6},
			{"object is not a number", map[string]any{}, "merged", "", 6},
			{"negative base merges", num("-7"), "merged", "", 6},
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				ctx, _ := writerCtx()
				stored := storedRect("e1", page1, "writer", 5, false)
				out := model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": c.base, "patch": map[string]any{"x": num("1")}}}, ctx)
				if c.status == "" {
					if out.Status != "rejected" || out.Reason != c.reason {
						t.Fatalf("got %s/%s, want rejected/%s", out.Status, out.Reason, c.reason)
					}
					return
				}
				if out.Status != c.status {
					t.Fatalf("got %s/%s, want %s", out.Status, out.Reason, c.status)
				}
				if v := intField(t, out.Element, "version"); v != c.version {
					t.Errorf("version %d, want %d", v, c.version)
				}
			})
		}
	})

	t.Run("patch version", func(t *testing.T) {
		cases := []struct {
			name    string
			version any
			want    int64
		}{
			{"string falls back to the base: max(5, 5) + 1", "9", 6},
			{"integer above raises", num("9"), 10},
			{"fraction is floored", num("7.9"), 8},
			{"integer text with a fraction part", num("5.0"), 6},
			{"below the stored version is ignored", num("2"), 6},
			{"null falls back to the base", nil, 6},
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				ctx, _ := writerCtx()
				stored := storedRect("e1", page1, "writer", 5, false)
				out := model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("5"), "patch": map[string]any{"version": c.version}}}, ctx)
				if out.Status != "accepted" {
					t.Fatalf("got %s/%s, want accepted", out.Status, out.Reason)
				}
				if v := intField(t, out.Element, "version"); v != c.want {
					t.Errorf("version %d, want %d", v, c.want)
				}
			})
		}
	})

	t.Run("element version on a full write", func(t *testing.T) {
		ctx, _ := writerCtx()
		stored := storedRect("e1", page1, "writer", 5, false)
		out := model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("5"), "element": rect("e1", map[string]any{"version": "9"})}}, ctx)
		if out.Status != "accepted" {
			t.Fatalf("got %s/%s, want accepted", out.Status, out.Reason)
		}
		if v := intField(t, out.Element, "version"); v != 6 {
			t.Errorf("version %d, want 6 (string version falls back to the base 5)", v)
		}
	})

	t.Run("create version", func(t *testing.T) {
		cases := []struct {
			name    string
			version any // nil: field absent
			want    int64
		}{
			{"string is 1", "4", 1},
			{"zero is raised to 1", num("0"), 1},
			{"negative is raised to 1", num("-3"), 1},
			{"fraction is floored", num("2.7"), 2},
			{"integer kept", num("3"), 3},
			{"exponent text", num("1e2"), 100},
			{"absent is 1", nil, 1},
			{"bool is 1", true, 1},
		}
		for _, c := range cases {
			t.Run(c.name, func(t *testing.T) {
				ctx, _ := writerCtx()
				el := rect("e1", map[string]any{"version": c.version})
				out := model.MergeChange(nil, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": el}}, ctx)
				if out.Status != "accepted" {
					t.Fatalf("got %s/%s, want accepted", out.Status, out.Reason)
				}
				if v := intField(t, out.Element, "version"); v != c.want {
					t.Errorf("version %d, want %d", v, c.want)
				}
			})
		}
	})

	t.Run("isDeleted", func(t *testing.T) {
		cases := []struct {
			value any
			want  bool
		}{
			{true, true}, {false, false}, {"yes", false}, {"true", false}, {num("1"), false}, {nil, false},
		}
		for _, c := range cases {
			ctx, _ := writerCtx()
			out := model.MergeChange(nil, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"isDeleted": c.value})}}, ctx)
			if out.Status != "accepted" {
				t.Fatalf("isDeleted %v: got %s/%s, want accepted", c.value, out.Status, out.Reason)
			}
			if got, ok := out.Element["isDeleted"].(bool); !ok || got != c.want {
				t.Errorf("isDeleted %v: stored as %T %v, want %v", c.value, out.Element["isDeleted"], out.Element["isDeleted"], c.want)
			}
		}
	})
}

// TestInvalidIDLength: the id limit of 64 is JavaScript `length`, UTF-16 code units (spec 2.2).
func TestInvalidIDLength(t *testing.T) {
	cases := []struct {
		name string
		id   string
		ok   bool
	}{
		{"64 ASCII", strings.Repeat("a", 64), true},
		{"65 ASCII", strings.Repeat("a", 65), false},
		{"64 BMP characters of 3 UTF-8 bytes (192 bytes)", strings.Repeat("中", 64), true},
		{"65 BMP characters", strings.Repeat("中", 65), false},
		{"32 non-BMP characters (64 code units, 128 bytes)", strings.Repeat("\U0001F600", 32), true},
		{"33 non-BMP characters (66 code units)", strings.Repeat("\U0001F600", 33), false},
		{"one character", "x", true},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ctx, _ := writerCtx()
			out := model.MergeChange(nil, model.Change{Raw: map[string]any{"id": c.id, "baseVersion": nil, "element": rect(c.id, nil)}}, ctx)
			if c.ok && out.Status != "accepted" {
				t.Fatalf("id of %d bytes: got %s/%s, want accepted", len(c.id), out.Status, out.Reason)
			}
			if !c.ok && (out.Status != "rejected" || out.Reason != "invalid-id") {
				t.Fatalf("id of %d bytes: got %s/%s, want rejected/invalid-id", len(c.id), out.Status, out.Reason)
			}
		})
	}
}

// jsStringBytes is the UTF-8 length of JSON.stringify(s): quotes, the short escapes, \u00XX for the
// other control characters, every other character (U+2028 and U+2029 included) as itself.
func jsStringBytes(s string) int {
	n := 2
	for _, r := range s {
		switch {
		case r == '"' || r == '\\' || r == '\b' || r == '\f' || r == '\n' || r == '\r' || r == '\t':
			n += 2
		case r < 0x20:
			n += 6
		default:
			n += utf8.RuneLen(r)
		}
	}
	return n
}

// TestJSONBytes: jsonBytes and the too-large check count the UTF-8 bytes of the element's JSON as
// JSON.stringify writes it: no HTML escaping, U+2028 literal, multi-byte characters by their bytes.
func TestJSONBytes(t *testing.T) {
	// The copy the server builds for a create of {id, type: text, text}; the key order does not
	// change the length. Its text is replaced per case.
	shape := map[string]any{
		"id": "e1", "type": "text", "text": "", "version": num("1"), "versionNonce": num("1000"),
		"updated": num("1700000000000"), "isDeleted": false,
		"customData": map[string]any{"bbb": map[string]any{"createdBy": "writer", "pageId": page1}},
	}
	base := len(testutil.Canonical(shape)) - jsStringBytes("")
	texts := []struct {
		name, text string
	}{
		{"ascii", "hello"},
		{"html characters stay literal", "<b>&amp;</b> \"quoted\" back\\slash"},
		{"three-byte characters", "中文字"},
		{"four-byte character", "\U0001F600"},
		{"control characters", "a\nb\tc\u0001d"},
		{"line separators U+2028 and U+2029 are not escaped by JSON.stringify", "a\u2028b\u2029c"},
		{"empty", ""},
	}
	for _, c := range texts {
		t.Run(c.name, func(t *testing.T) {
			want := base + jsStringBytes(c.text)
			change := func() model.Change {
				return model.Change{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": map[string]any{"id": "e1", "type": "text", "text": c.text}}}
			}
			ctx, _ := newCtx(ctxOptions{canWrite: true, maxBytes: 100000})
			out := model.MergeChange(nil, change(), ctx)
			if out.Status != "accepted" {
				t.Fatalf("got %s/%s, want accepted", out.Status, out.Reason)
			}
			if out.JSONBytes != want {
				t.Errorf("jsonBytes %d, want %d (UTF-8 bytes of JSON.stringify)", out.JSONBytes, want)
			}
			ctx, counter := newCtx(ctxOptions{canWrite: true, maxBytes: want})
			if out := model.MergeChange(nil, change(), ctx); out.Status != "accepted" {
				t.Errorf("maxElementBytes = jsonBytes (%d): got %s/%s, want accepted", want, out.Status, out.Reason)
			}
			ctx, counter = newCtx(ctxOptions{canWrite: true, maxBytes: want - 1})
			if out := model.MergeChange(nil, change(), ctx); out.Status != "rejected" || out.Reason != "too-large" {
				t.Errorf("maxElementBytes = jsonBytes - 1 (%d): got %s/%s, want too-large", want-1, out.Status, out.Reason)
			} else if counter.calls != 1 {
				t.Errorf("too-large took %d nonces, want 1 (the nonce comes before the size check)", counter.calls)
			}
		})
	}
}

// TestNumbersKeptAsSent: fields the server does not read keep the client's number text (json.Number).
func TestNumbersKeptAsSent(t *testing.T) {
	ctx, _ := writerCtx()
	el := rect("e1", map[string]any{"x": num("0.1"), "y": num("-0.5"), "seed": num("9007199254740993"), "opacity": num("100")})
	out := model.MergeChange(nil, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": el}}, ctx)
	if out.Status != "accepted" {
		t.Fatalf("got %s/%s, want accepted", out.Status, out.Reason)
	}
	for key, want := range map[string]string{"x": "0.1", "y": "-0.5", "seed": "9007199254740993", "opacity": "100"} {
		got, ok := out.Element[key].(json.Number)
		if !ok {
			t.Errorf("%s is %T %v, want json.Number %s", key, out.Element[key], out.Element[key], want)
			continue
		}
		if got.String() != want {
			t.Errorf("%s = %s, want the text as sent %s", key, got, want)
		}
	}

	// A patch keeps the untouched numbers of the stored copy as they are.
	stored := storedRect("e1", page1, "writer", 3, false)
	stored.Element["x"] = num("1.5")
	ctx, _ = writerCtx()
	out = model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"y": num("2.25")}}}, ctx)
	if out.Status != "accepted" {
		t.Fatalf("patch: got %s/%s, want accepted", out.Status, out.Reason)
	}
	if x, _ := out.Element["x"].(json.Number); x.String() != "1.5" {
		t.Errorf("x after patch = %T %v, want json.Number 1.5", out.Element["x"], out.Element["x"])
	}
	if y, _ := out.Element["y"].(json.Number); y.String() != "2.25" {
		t.Errorf("y after patch = %T %v, want json.Number 2.25", out.Element["y"], out.Element["y"])
	}
}

// TestCustomDataBBB: the server owns customData.bbb; a client copy is dropped, the server's comes from
// the stored element or the row, and a customData that is not an object becomes {} before bbb is added.
func TestCustomDataBBB(t *testing.T) {
	forged := map[string]any{"createdBy": "forged", "pageId": "x/1"}
	own := map[string]any{"createdBy": "writer", "pageId": page1}
	cases := []struct {
		name   string
		stored *model.Stored
		change map[string]any
		want   map[string]any
	}{
		{"create drops the forged bbb and keeps the other keys", nil,
			map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"customData": map[string]any{"note": "n1", "bbb": forged}})},
			map[string]any{"note": "n1", "bbb": own}},
		{"create with a string customData", nil,
			map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"customData": "text"})},
			map[string]any{"bbb": own}},
		{"create with an array customData", nil,
			map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", map[string]any{"customData": []any{num("1")}})},
			map[string]any{"bbb": own}},
		{"create without customData", nil,
			map[string]any{"id": "e1", "baseVersion": nil, "element": rect("e1", nil)},
			map[string]any{"bbb": own}},
		{"patch merges customData key by key and drops the forged bbb",
			func() *model.Stored {
				s := storedRect("e1", page1, "mod", 3, false)
				s.Element["customData"] = map[string]any{"bbb": map[string]any{"createdBy": "mod", "pageId": page1}, "note": "kept"}
				return s
			}(),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"customData": map[string]any{"k": num("1"), "bbb": forged}}},
			map[string]any{"note": "kept", "k": num("1"), "bbb": map[string]any{"createdBy": "mod", "pageId": page1}}},
		{"patch with a string customData wipes the client keys, bbb stays",
			func() *model.Stored {
				s := storedRect("e1", page1, "mod", 3, false)
				s.Element["customData"] = map[string]any{"bbb": map[string]any{"createdBy": "mod", "pageId": page1}, "note": "kept"}
				return s
			}(),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"customData": "not-an-object"}},
			map[string]any{"bbb": map[string]any{"createdBy": "mod", "pageId": page1}}},
		{"stored element without bbb: the row gives createdBy and pageId",
			func() *model.Stored {
				s := storedRect("e1", page1, "mod", 3, false)
				delete(s.Element, "customData")
				return s
			}(),
			map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("1")}},
			map[string]any{"bbb": map[string]any{"createdBy": "mod", "pageId": page1}}},
		{"full write replaces the client keys and keeps the stored bbb",
			func() *model.Stored {
				s := storedRect("e1", page1, "mod", 3, false)
				s.Element["customData"] = map[string]any{"bbb": map[string]any{"createdBy": "mod", "pageId": page1}, "note": "old"}
				return s
			}(),
			map[string]any{"id": "e1", "baseVersion": num("3"), "element": rect("e1", map[string]any{"customData": map[string]any{"note": "new", "bbb": forged}})},
			map[string]any{"note": "new", "bbb": map[string]any{"createdBy": "mod", "pageId": page1}}},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ctx, _ := writerCtx()
			out := model.MergeChange(c.stored, model.Change{Raw: c.change}, ctx)
			if out.Status == "rejected" {
				t.Fatalf("rejected %s", out.Reason)
			}
			testutil.Equal(t, "customData", c.want, out.Element["customData"])
		})
	}

	t.Run("the id in a patch or element never changes the stored id", func(t *testing.T) {
		ctx, _ := writerCtx()
		stored := storedRect("e1", page1, "writer", 3, false)
		out := model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"id": "other", "x": num("1")}}}, ctx)
		if out.Status != "accepted" || out.Element["id"] != "e1" {
			t.Errorf("patch with id: %s/%s id %v, want accepted with id e1", out.Status, out.Reason, out.Element["id"])
		}
		ctx, _ = writerCtx()
		out = model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("3"), "element": rect("other", nil)}}, ctx)
		if out.Status != "accepted" || out.Element["id"] != "e1" {
			t.Errorf("element with another id: %s/%s id %v, want accepted with id e1", out.Status, out.Reason, out.Element["id"])
		}
	})

	t.Run("a patch overwrites only the keys it names", func(t *testing.T) {
		ctx, _ := writerCtx()
		stored := storedRect("e1", page1, "writer", 3, false)
		stored.Element["strokeColor"] = "#e03131"
		out := model.MergeChange(stored, model.Change{Raw: map[string]any{"id": "e1", "baseVersion": num("3"), "patch": map[string]any{"x": num("42")}}}, ctx)
		if out.Status != "accepted" {
			t.Fatalf("got %s/%s", out.Status, out.Reason)
		}
		want := map[string]any{
			"id": "e1", "type": "rectangle", "x": num("42"), "y": num("0"), "version": num("4"), "versionNonce": num("1000"),
			"isDeleted": false, "index": "a0", "updated": num(fmt.Sprint(clock)), "strokeColor": "#e03131",
			"customData": map[string]any{"bbb": own},
		}
		testutil.Equal(t, "patched element", want, out.Element)
	})
}
