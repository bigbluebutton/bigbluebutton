// Symbols of internal/model this fuzz target relies on: Element, Stored, Change, MergeContext, Outcome,
// MergeChange (see golden_test.go for the signatures).
// Seed corpus: testdata/fuzz/FuzzMerge (stored, change and context of G1-merge.jsonl lines).
package model_test

import (
	"encoding/json"
	"math"
	"regexp"
	"strconv"
	"testing"

	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/testutil"
)

// fuzzStored reads a stored element in the G1 form and makes it one the board could hold: the id is
// the change's id (the board looks the element up by it), version a finite number, a decimal string,
// null, a bool, "x" or absent (the last two NaN), isDeleted a bool, a
// customData.bbb that is not an object removed (the server only ever writes an object there).
// Anything that is not an object with an element is no stored element.
func fuzzStored(data []byte, changeID string) *model.Stored {
	v, err := testutil.Decode(data)
	if err != nil {
		return nil
	}
	m, ok := v.(map[string]any)
	if !ok {
		return nil
	}
	el, ok := m["element"].(map[string]any)
	if !ok {
		return nil
	}
	el["id"] = changeID
	switch v := el["version"].(type) {
	case json.Number:
		// Any finite number (fractions too, as G1 has them); past the float64 range it is no version.
		if f, err := strconv.ParseFloat(string(v), 64); err != nil || math.IsInf(f, 0) {
			el["version"] = json.Number("1")
		}
	case string:
		// A decimal string coerces to its number; any other string is NaN (see storedVersionOf).
		if !simpleDecimal.MatchString(v) {
			el["version"] = "x"
		}
	case nil, bool:
	default:
		// An object or array has no version, as an absent one: NaN.
		delete(el, "version")
	}
	if _, ok := el["isDeleted"].(bool); !ok {
		el["isDeleted"] = false
	}
	if cd, ok := el["customData"].(map[string]any); ok {
		if _, isMap := cd["bbb"].(map[string]any); !isMap {
			delete(cd, "bbb")
		}
	}
	pageID, _ := m["pageId"].(string)
	createdBy, _ := m["createdBy"].(string)
	updatedBy, _ := m["updatedBy"].(string)
	seq := int64(1)
	if n, ok := m["seq"].(json.Number); ok {
		if i, err := n.Int64(); err == nil {
			seq = i
		}
	}
	return &model.Stored{Element: el, PageID: pageID, Seq: seq, CreatedBy: createdBy, UpdatedBy: updatedBy}
}

var simpleDecimal = regexp.MustCompile(`^-?[0-9]{1,15}(\.[0-9]{1,15})?$`)

// storedVersionOf is ToNumber of the version fuzzStored leaves: NaN when absent or not a number.
func storedVersionOf(el model.Element) float64 {
	v, ok := el["version"]
	if !ok {
		return math.NaN()
	}
	switch x := v.(type) {
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case json.Number:
		f, _ := strconv.ParseFloat(string(x), 64)
		return f
	case string:
		if f, err := strconv.ParseFloat(x, 64); err == nil && simpleDecimal.MatchString(x) {
			return f
		}
	}
	return math.NaN()
}

// fuzzChange keeps the change as loose JSON; bytes that are not a JSON object give an empty change.
func fuzzChange(data []byte) model.Change {
	v, err := testutil.Decode(data)
	if err != nil {
		return model.Change{}
	}
	m, _ := v.(map[string]any)
	return model.Change{Raw: m}
}

// storedBBB is the bbb the merge must carry over: the stored element's own object, or the row.
func storedBBB(stored *model.Stored) map[string]any {
	if cd, ok := stored.Element["customData"].(map[string]any); ok {
		if bbb, ok := cd["bbb"].(map[string]any); ok {
			return bbb
		}
	}
	return map[string]any{"createdBy": stored.CreatedBy, "pageId": stored.PageID}
}

// FuzzMerge: no panic for any change JSON; a written outcome has a version above the stored one and a
// jsonBytes within the limit and equal to its JSON; a rejected one never changes the stored element.
func FuzzMerge(f *testing.F) {
	f.Add([]byte("null"), []byte(`{"id":"e1","baseVersion":null,"element":{"id":"e1","type":"rectangle","x":1,"y":2,"version":1,"versionNonce":1,"isDeleted":false,"index":"a0"}}`), true, true, true, 0, 10, 4096)
	f.Add([]byte(`{"element":{"id":"e1","type":"rectangle","x":1,"y":2,"version":3,"versionNonce":7,"isDeleted":false,"index":"a0","customData":{"bbb":{"createdBy":"writer","pageId":"pres-1/1"}}},"pageId":"pres-1/1","seq":5,"createdBy":"writer","updatedBy":"writer"}`),
		[]byte(`{"id":"e1","baseVersion":3,"patch":{"x":10}}`), true, true, true, 3, 10, 4096)
	f.Add([]byte(`{"element":{"id":"e1","type":"rectangle","version":3,"isDeleted":true},"pageId":"pres-1/2","seq":5,"createdBy":"writer","updatedBy":"writer"}`),
		[]byte(`{"id":"e1","baseVersion":2,"patch":{"isDeleted":false,"customData":"x"}}`), true, true, false, 10, 10, 4096)
	f.Add([]byte("null"), []byte(`{"id":42,"baseVersion":"3","element":[1]}`), true, false, true, 0, 1, 1)
	f.Add([]byte("null"), []byte(`not json`), false, false, true, 0, 0, 0)
	f.Add([]byte("null"), []byte(`{"id":"e1","baseVersion":null,"element":{"id":"e1","type":"text","text":"<&> \u2028 é 😀 \"q\" \\ \n"}}`), true, true, true, 0, 10, 100)
	// Stored versions that are no integer: a fraction, a decimal string, a string that is NaN, none.
	for _, version := range []string{`"version":2.5,`, `"version":"3",`, `"version":"x",`, ``, `"version":null,`, `"version":[4],`} {
		f.Add([]byte(`{"element":{"id":"e1","type":"rectangle",`+version+`"isDeleted":false},"pageId":"pres-1/1","seq":5,"createdBy":"writer","updatedBy":"writer"}`),
			[]byte(`{"id":"e1","baseVersion":2,"patch":{"x":10,"version":1}}`), true, true, true, 3, 10, 4096)
	}
	// Number text JSON.stringify writes otherwise: jsonBytes counts the ECMAScript text.
	f.Add([]byte("null"), []byte(`{"id":"e1","baseVersion":null,"element":{"id":"e1","type":"rectangle","x":1.0,"y":1E2,"z":-0,"w":1e400,"v":100000000000000000000000,"s":9007199254740993,"version":2.5}}`), true, true, true, 0, 10, 4096)
	f.Fuzz(func(t *testing.T, storedJSON, changeJSON []byte, canWrite, canEdit, samePage bool, pageElementCount, maxElementsPerPage, maxElementBytes int) {
		change := fuzzChange(changeJSON)
		changeID, _ := change.Raw["id"].(string)
		stored := fuzzStored(storedJSON, changeID)
		if stored != nil && changeID == "" {
			// The board only finds a stored element through a string id.
			stored = nil
		}
		before := ""
		storedVersion := 0.0
		pageID := "pres-1/1"
		if stored != nil {
			before = testutil.Canonical(stored.Element)
			storedVersion = storedVersionOf(stored.Element)
			if samePage {
				pageID = stored.PageID
			}
		}
		counter := &nonceCounter{next: 1000}
		ctx := model.MergeContext{
			UserID: "writer", PageID: pageID, CanWrite: canWrite,
			CanEdit:          func(*model.Stored) bool { return canEdit },
			PageElementCount: pageElementCount, MaxElementsPerPage: maxElementsPerPage, MaxElementBytes: maxElementBytes,
			Now: 1700000000000, Nonce: counter.nonce,
		}
		out := model.MergeChange(stored, change, ctx)

		if stored != nil && testutil.Canonical(stored.Element) != before {
			t.Fatalf("MergeChange mutated the stored element\n stored %s\n change %s", storedJSON, changeJSON)
		}
		if counter.calls > 1 {
			t.Fatalf("merge took %d nonces, at most 1\n stored %s\n change %s", counter.calls, storedJSON, changeJSON)
		}
		switch out.Status {
		case "rejected":
			if out.Reason == "" {
				t.Fatalf("rejected without reason\n stored %s\n change %s", storedJSON, changeJSON)
			}
			if out.Element != nil {
				if stored == nil {
					t.Fatalf("rejected %s with an element but nothing stored\n change %s", out.Reason, changeJSON)
				}
				if testutil.Canonical(out.Element) != before {
					t.Fatalf("rejected %s returned something other than the stored copy\n stored %s\n change %s", out.Reason, storedJSON, changeJSON)
				}
			}
			if out.Created || out.Revived || out.JSONBytes != 0 {
				t.Fatalf("rejected %s with written flags %+v", out.Reason, out)
			}
		case "accepted", "merged":
			if out.Reason != "" || out.Element == nil {
				t.Fatalf("%s with reason %q or no element\n stored %s\n change %s", out.Status, out.Reason, storedJSON, changeJSON)
			}
			if !canWrite {
				t.Fatalf("written without write access\n stored %s\n change %s", storedJSON, changeJSON)
			}
			if stored != nil && !canEdit {
				t.Fatalf("written an element the user cannot edit\n stored %s\n change %s", storedJSON, changeJSON)
			}
			if stored != nil && stored.PageID != pageID {
				t.Fatalf("written through another page (stored on %s, commit on %s)\n change %s", stored.PageID, pageID, changeJSON)
			}
			if counter.calls != 1 {
				t.Fatalf("written outcome took %d nonces, want 1", counter.calls)
			}
			if id, _ := out.Element["id"].(string); id != changeID || id == "" {
				t.Fatalf("written element id %v, want the change id %q", out.Element["id"], changeID)
			}
			switch {
			case stored == nil:
				// toInt keeps any finite integral number, also past int64 (1e19 is a JavaScript integer).
				version, ok := out.Element["version"].(json.Number)
				f, err := strconv.ParseFloat(string(version), 64)
				if !ok || err != nil || f != math.Trunc(f) || f < 1 {
					t.Fatalf("created version %v, want an integer of at least 1\n change %s", out.Element["version"], changeJSON)
				}
			case math.IsNaN(storedVersion):
				// Math.max(NaN, x) + 1 is NaN, which JSON.stringify writes as null.
				if out.Element["version"] != nil {
					t.Fatalf("written version %v over a stored version that is no number, want null\n stored %s\n change %s", out.Element["version"], storedJSON, changeJSON)
				}
			default:
				version, ok := out.Element["version"].(json.Number)
				f, err := strconv.ParseFloat(string(version), 64)
				if !ok || err != nil || f < storedVersion+1 {
					t.Fatalf("written version %v, stored %v (want at least one above it)\n stored %s\n change %s", out.Element["version"], storedVersion, storedJSON, changeJSON)
				}
			}
			if n := intField(t, out.Element, "versionNonce"); n != 1000 {
				t.Fatalf("versionNonce %d, want the nonce 1000", n)
			}
			if u := intField(t, out.Element, "updated"); u != 1700000000000 {
				t.Fatalf("updated %d, want now", u)
			}
			if out.Created != (stored == nil) {
				t.Fatalf("created %v with stored %v", out.Created, stored != nil)
			}
			deleted, ok := out.Element["isDeleted"].(bool)
			if !ok {
				t.Fatalf("written isDeleted %T %v, want a bool", out.Element["isDeleted"], out.Element["isDeleted"])
			}
			if stored == nil {
				if out.Revived {
					t.Fatalf("a create is never a revival")
				}
				if !deleted && pageElementCount >= maxElementsPerPage {
					t.Fatalf("live create on a full page (%d of %d)\n change %s", pageElementCount, maxElementsPerPage, changeJSON)
				}
			} else {
				wasDeleted, _ := stored.Element["isDeleted"].(bool)
				if out.Revived != (wasDeleted && !deleted) {
					t.Fatalf("revived %v for stored deleted %v and written deleted %v", out.Revived, wasDeleted, deleted)
				}
				if out.Revived && pageElementCount >= maxElementsPerPage {
					t.Fatalf("revival on a full page (%d of %d)\n stored %s\n change %s", pageElementCount, maxElementsPerPage, storedJSON, changeJSON)
				}
			}
			if out.JSONBytes <= 0 || out.JSONBytes > maxElementBytes {
				t.Fatalf("jsonBytes %d, want in (0, %d]\n stored %s\n change %s", out.JSONBytes, maxElementBytes, storedJSON, changeJSON)
			}
			if encoded := testutil.JSONBytes(out.Element); encoded != out.JSONBytes {
				t.Fatalf("jsonBytes %d but the element's JSON has %d bytes\n stored %s\n change %s", out.JSONBytes, encoded, storedJSON, changeJSON)
			}
			customData, ok := out.Element["customData"].(map[string]any)
			if !ok {
				t.Fatalf("written customData %T %v, want an object", out.Element["customData"], out.Element["customData"])
			}
			wantBBB := map[string]any{"createdBy": "writer", "pageId": pageID}
			if stored != nil {
				wantBBB = storedBBB(stored)
			}
			if testutil.Canonical(customData["bbb"]) != testutil.Canonical(wantBBB) {
				t.Fatalf("written customData.bbb %v, want %v\n stored %s\n change %s", customData["bbb"], wantBBB, storedJSON, changeJSON)
			}
			if typ, _ := out.Element["type"].(string); !allowedType(typ) {
				t.Fatalf("written element of type %v", out.Element["type"])
			}
		default:
			t.Fatalf("unknown status %q", out.Status)
		}
	})
}

func allowedType(typ string) bool {
	switch typ {
	case "rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text", "frame":
		return true
	}
	return false
}
