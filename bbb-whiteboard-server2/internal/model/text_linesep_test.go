package model

import (
	"bytes"
	"encoding/json"
	"testing"
)

// hasLS is the answer the kept flag must give: the text holds U+2028 or U+2029 (encoding/json escapes
// them, so the akka message needs to know without reading the text again).
func hasLS(b []byte) bool {
	return bytes.Contains(b, []byte("\u2028")) || bytes.Contains(b, []byte("\u2029"))
}

var lineSepElements = []Element{
	{"id": "plain", "type": "text", "text": "hello é 😀"},
	{"id": "value", "type": "text", "text": "a\u2028b"},
	{"id": "para", "type": "text", "text": "a\u2029b"},
	{"id": "key", "type": "text", "customData": map[string]any{"k\u2028": json.Number("1")}},
	{"id": "nested", "type": "text", "points": []any{[]any{"x\u2029"}}},
	{"id": "truncated", "type": "text", "text": "\xe2\x80"},
	{"id": "near", "type": "text", "text": "\u2027\u202a"},
}

// TestBuiltTextKnowsItsLineSeparators: the flag comes from writing the text, and matches the text.
func TestBuiltTextKnowsItsLineSeparators(t *testing.T) {
	for _, el := range lineSepElements {
		b, ls := buildText(el)
		if ls != hasLS(b) {
			t.Errorf("%s: flag %v, text holds a line separator %v (%s)", el["id"], ls, hasLS(b), b)
		}
		s := Stored{Element: el}.Encoded()
		if text, kept := s.JSONText(); !bytes.Equal(text, b) || kept != ls {
			t.Errorf("%s: Encoded keeps %v, want %v", el["id"], kept, ls)
		}
		if text, flag := (Stored{Element: el}).JSONText(); !bytes.Equal(text, b) || flag != ls {
			t.Errorf("%s: a Stored without a kept text answers %v, want %v", el["id"], flag, ls)
		}
	}
}

// TestMergedTextKeepsItsLineSeparators: the merge builds the text and its flag once; the board keeps
// both, the result carries both.
func TestMergedTextKeepsItsLineSeparators(t *testing.T) {
	ctx := MergeContext{
		UserID: "u", PageID: "p", CanWrite: true, CanEdit: func(*Stored) bool { return true },
		MaxElementsPerPage: 100, MaxElementBytes: 1 << 20, Now: 1, Nonce: func() int64 { return 7 },
	}
	for _, text := range []string{"plain", "a\u2028b", "a\u2029b"} {
		el := map[string]any{"id": "e-" + text, "type": "text", "text": text, "version": json.Number("1")}
		out := MergeChange(nil, Change{Raw: map[string]any{"id": "e-" + text, "element": el}}, ctx)
		if out.Status != StatusAccepted {
			t.Fatalf("%q: %s %s", text, out.Status, out.Reason)
		}
		if out.textLS != hasLS(out.text) {
			t.Fatalf("%q: merge flag %v for %s", text, out.textLS, out.text)
		}
		var s Stored
		s.Element = out.Element
		s.keep(out.Element, out.text, out.textLS)
		if b, ls := s.JSONText(); ls != hasLS(b) {
			t.Fatalf("%q: kept flag %v for %s", text, ls, b)
		}
		var r ChangeResult
		r.carry(s)
		if r.textLS != s.textLS {
			t.Fatalf("%q: the result does not carry the flag", text)
		}
	}
}
