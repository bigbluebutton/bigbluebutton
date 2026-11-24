package model

import (
	"bytes"
	"fmt"
	"reflect"
	"sync/atomic"
	"unsafe"
)

// Kept texts. The JSON of an element version (AppendJSON) is built once, when the board stores the
// version (the merge has built it already for the size check), and kept with it: the ack, the
// elements frames, the page answers, the persisted row and the akka message copy those bytes instead
// of writing the element again. Rows read from Postgres get theirs on the loading goroutine
// (Stored.Encoded).
//
// A kept text belongs to the element map it was built from, not to the Stored that carries it: it is
// used only while Element is still that map (same identity), so a copy of a Stored whose Element is
// replaced (an index repair, a poll result, a tombstone: every write stores a new map) writes its new
// element, never the old text. What makes the identity enough is the contract of residency.go: an
// element map, and every value inside it, is never changed after the board stored it. VerifyJSON
// checks that contract in tests.
//
// A kept text is shared, read-only, by every goroutine that sends or stores the version; it is
// stored in an array of exactly its length, so an append to it copies instead of writing into it.

var (
	verifyText atomic.Bool
	textBuilds atomic.Int64
)

// VerifyJSON turns the check of kept texts on or off and returns the previous setting. With it on,
// every read of a kept text writes the element again with the reference writer (no number fast path)
// and panics on any difference: an element changed after it was stored, or a fast path that writes
// other bytes. Tests turn it on; it costs a full encoding per read.
func VerifyJSON(on bool) bool { return verifyText.Swap(on) }

// JSONBuilds is how many element texts were built since the process started: in the merge, when the
// board stores a version without one, by Encoded, by every read of a text that was not kept, and by
// every AppendJSON of a whole object. Tests and benchmarks read it to see that a version is written
// once.
func JSONBuilds() int64 { return textBuilds.Load() }

// mapKey is the identity of an element map (nil for a nil map). Holding it as a pointer keeps the map
// alive, so the address cannot be reused by another map while a text refers to it.
func mapKey(el Element) unsafe.Pointer { return reflect.ValueOf(el).UnsafePointer() }

// buildText is the element's JSON, trimmed, and whether it holds U+2028 or U+2029 (noted while
// writing it, so nothing reads the text again to know).
func buildText(el Element) ([]byte, bool) {
	textBuilds.Add(1)
	var lineSep bool
	b := appendJSONTo(nil, map[string]any(el), true, &lineSep)
	return trimmed(b), lineSep
}

// trimmed is b in an array of exactly its length. A text is kept as long as its version and the
// writer grows its buffer by doubling: hiding the spare capacity would not free it, so any larger
// array is copied into one of the text's own size.
func trimmed(b []byte) []byte {
	if b == nil || cap(b) == len(b) {
		return b
	}
	return append(make([]byte, 0, len(b)), b...)
}

// keptText is the kept text of el, or nil when text was not built from el.
func keptText(el Element, text []byte, of unsafe.Pointer) []byte {
	if text == nil || of != mapKey(el) {
		return nil
	}
	if verifyText.Load() {
		if want := appendJSONRef(nil, map[string]any(el)); !bytes.Equal(text, want) {
			id, _ := el["id"].(string)
			panic(fmt.Sprintf("model: the kept text of element %q is not its JSON (was the element changed after it was stored?)\nkept %s\nwant %s", id, text, want))
		}
	}
	return text
}

// JSON is the element as AppendJSON writes it: the text the board kept with the version, or, for a
// Stored that has none (built by hand, or whose Element was replaced), one written now and not kept.
// The bytes are shared and read-only.
func (s Stored) JSON() []byte {
	b, _ := s.JSONText()
	return b
}

// JSONText is JSON and whether that text holds U+2028 or U+2029: the flag kept with the text, or,
// for a Stored that has none, the one of the text written now.
func (s Stored) JSONText() ([]byte, bool) {
	if t := keptText(s.Element, s.text, s.textOf); t != nil {
		return t, s.textLS
	}
	return buildText(s.Element)
}

// Encoded is s holding the text of its element: kept as it is when s already holds it, built now
// otherwise. The loaders call it on their own goroutine, so the meeting's goroutine does not.
func (s Stored) Encoded() Stored {
	if keptText(s.Element, s.text, s.textOf) == nil {
		s.text, s.textLS = buildText(s.Element)
		s.textOf = mapKey(s.Element)
	}
	return s
}

// keep makes s hold text, the JSON of el, as its element's text, and lineSep, whether it holds
// U+2028 or U+2029.
func (s *Stored) keep(el Element, text []byte, lineSep bool) {
	if text != nil {
		s.text, s.textOf, s.textLS = trimmed(text), mapKey(el), lineSep
	}
}

// JSON is the result's element as AppendJSON writes it: the text of the version it carries, kept by
// the board.
func (r ChangeResult) JSON() []byte {
	if t := keptText(r.Element, r.text, r.textOf); t != nil {
		return t
	}
	b, _ := buildText(r.Element)
	return b
}

// carry makes r carry the element of s with its kept text.
func (r *ChangeResult) carry(s Stored) {
	r.Element, r.text, r.textOf, r.textLS = s.Element, s.text, s.textOf, s.textLS
}
