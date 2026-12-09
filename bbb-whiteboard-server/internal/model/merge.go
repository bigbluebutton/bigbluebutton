// Package model is the whiteboard domain of the Go server: the merge rule, index repair, access
// rules, poll result elements and the meeting board. It does no I/O and is single-threaded by
// contract (one actor per meeting). It ports bbb-whiteboard-server/src/model and gives the same
// results (testdata/golden).
package model

import (
	"math"
	"unsafe"
)

// Element is an Excalidraw element as decoded from client JSON (json.Decoder.UseNumber): numbers
// stay json.Number as sent, and are written (AppendJSON) as the ECMAScript text of their
// double; the numbers the server writes are json.Number in ECMAScript text. Strings are Go strings:
// a lone surrogate escape ("\ud83d") is U+FFFD after encoding/json, where JavaScript keeps it, so two
// such ids that differ in JavaScript are one id here; the decoder must refuse them.
type Element = map[string]any

// Stored is an element the board holds, with its row data (types.ts StoredElement), and the JSON
// text of the element, built once (text.go; read it with JSON).
type Stored struct {
	Element   Element
	PageID    string
	Seq       int64
	CreatedBy string
	UpdatedBy string

	// text is the JSON of the element map textOf (text.go); textLS says it holds U+2028 or U+2029.
	text   []byte
	textOf unsafe.Pointer
	textLS bool
}

// Change is one change of a commit as the client sent it: id, baseVersion, element and patch, all of
// any JSON type (a nil Raw is a change with no fields).
type Change struct {
	Raw map[string]any
}

// MergeContext is what the merge needs of the board (merge.ts MergeContext).
type MergeContext struct {
	UserID string
	PageID string
	// CanWrite: presenter or whiteboard write access.
	CanWrite bool
	// CanEdit: owner of the stored element, presenter or moderator; asked only when it exists.
	CanEdit func(*Stored) bool
	// PageElementCount: live (not deleted) elements on the page.
	PageElementCount   int
	MaxElementsPerPage int
	MaxElementBytes    int
	Now                int64
	Nonce              func() int64
}

// Outcome is merge.ts MergeOutcome. Status is accepted, merged or rejected. A rejection of an
// existing element carries the stored copy in Element; a written outcome carries the new copy and
// JSONBytes, the UTF-8 length of its JSON.
type Outcome struct {
	Status    string
	Reason    string
	Element   Element
	Created   bool
	Revived   bool
	JSONBytes int

	// text is the JSON of a written Element, measured for the size check and kept by the board;
	// textLS says it holds U+2028 or U+2029.
	text   []byte
	textLS bool
}

// Statuses and reasons of the merge.
const (
	StatusAccepted = "accepted"
	StatusMerged   = "merged"
	StatusRejected = "rejected"

	ReasonInvalidID      = "invalid-id"
	ReasonForbidden      = "forbidden"
	ReasonUnknownElement = "unknown-element"
	ReasonInvalidElement = "invalid-element"
	ReasonPageFull       = "page-full"
	ReasonWrongPage      = "wrong-page"
	ReasonExists         = "exists"
	ReasonStaleBase      = "stale-base"
	ReasonTypeNotAllowed = "type-not-allowed"
	ReasonTooLarge       = "too-large"
)

// maxIDLength is the id limit in UTF-16 code units (JavaScript length).
const maxIDLength = 64

// AllowedTypes are the element types a client may write; images, embeds and iframes are refused.
var AllowedTypes = map[string]bool{
	"rectangle": true, "diamond": true, "ellipse": true, "arrow": true,
	"line": true, "freedraw": true, "text": true, "frame": true,
}

func rejected(reason string, element Element) Outcome {
	return Outcome{Status: StatusRejected, Reason: reason, Element: element}
}

// clientKeys removes the keys a client may not set: the id, and customData.bbb (the caller puts the
// server's own back).
func clientKeys(source map[string]any) map[string]any {
	out := copyObject(source)
	delete(out, "id")
	if cd, ok := plainObject(out["customData"]); ok {
		customData := copyObject(cd)
		delete(customData, "bbb")
		out["customData"] = customData
	}
	return out
}

// finish builds the new copy (taking the nonce first, as the Node code does) and checks its type
// and size. It returns the element and its JSON (the text the board keeps), or a rejection reason.
func finish(draft map[string]any, ctx MergeContext, version float64, bbb any) (Element, []byte, bool, string) {
	customData, ok := plainObject(draft["customData"])
	if !ok {
		customData = map[string]any{}
	}
	element := copyObject(draft)
	element["version"] = num(version)
	element["versionNonce"] = num(float64(ctx.Nonce()))
	element["updated"] = num(float64(ctx.Now))
	element["isDeleted"] = draft["isDeleted"] == true
	cd := copyObject(customData)
	cd["bbb"] = bbb
	element["customData"] = cd
	if typ, ok := element["type"].(string); !ok || !AllowedTypes[typ] {
		return nil, nil, false, ReasonTypeNotAllowed
	}
	text, lineSep := buildText(element)
	if len(text) > ctx.MaxElementBytes {
		return nil, nil, false, ReasonTooLarge
	}
	return element, text, lineSep, ""
}

// MergeChange is the server merge rule (merge.ts mergeChange, DESIGN.md 6.4). It never mutates
// stored; the caller assigns the sequence number and stores the result.
func MergeChange(stored *Stored, change Change, ctx MergeContext) Outcome {
	raw := change.Raw
	id, ok := raw["id"].(string)
	if !ok || id == "" || utf16Len(id) > maxIDLength {
		return rejected(ReasonInvalidID, nil)
	}

	if stored == nil {
		if !ctx.CanWrite {
			return rejected(ReasonForbidden, nil)
		}
		if base, ok := raw["baseVersion"]; ok && base != nil {
			return rejected(ReasonUnknownElement, nil)
		}
		el, ok := plainObject(raw["element"])
		if !ok {
			return rejected(ReasonInvalidElement, nil)
		}
		if elID, ok := el["id"].(string); !ok || elID != id {
			return rejected(ReasonInvalidElement, nil)
		}
		deleted := el["isDeleted"] == true
		if !deleted && ctx.PageElementCount >= ctx.MaxElementsPerPage {
			return rejected(ReasonPageFull, nil)
		}
		version := math.Max(1, toInt(el["version"], 1))
		draft := clientKeys(el)
		draft["id"] = id
		bbb := map[string]any{"createdBy": ctx.UserID, "pageId": ctx.PageID}
		element, text, lineSep, reason := finish(draft, ctx, version, bbb)
		if reason != "" {
			return rejected(reason, nil)
		}
		return Outcome{Status: StatusAccepted, Element: element, Created: true, JSONBytes: len(text), text: text, textLS: lineSep}
	}

	current := stored.Element
	if stored.PageID != ctx.PageID {
		return rejected(ReasonWrongPage, current)
	}
	if !ctx.CanWrite || ctx.CanEdit == nil || !ctx.CanEdit(stored) {
		return rejected(ReasonForbidden, current)
	}
	baseRaw, hasBase := raw["baseVersion"]
	if !hasBase || baseRaw == nil {
		// A create for an id that already exists (an id clash, or a create re-sent after its ack was
		// lost and the de-duplication window passed): the client re-bases on the stored copy.
		return rejected(ReasonExists, current)
	}

	currentVersionRaw, hasVersion := current["version"]
	currentVersion := toNumber(currentVersionRaw, hasVersion)
	_, versionIsNumber := number(currentVersionRaw)
	// base === current.version (strict: only a number equals a number).
	base := toInt(baseRaw, -1)
	sameBase := versionIsNumber && base == currentVersion
	if base > currentVersion {
		return rejected(ReasonStaleBase, current)
	}

	var draft map[string]any
	var status string
	var senderVersion float64
	if patchRaw, ok := plainObject(raw["patch"]); ok {
		// Property-level merge: only the keys the sender changed overwrite the stored element.
		patch := clientKeys(patchRaw)
		draft = copyObject(current)
		for k, v := range patch {
			draft[k] = v
		}
		setID(draft, current)
		if patchCD, ok := plainObject(patch["customData"]); ok {
			// customData merges key by key too, so one client's key does not wipe another's.
			merged := map[string]any{}
			if cd, ok := current["customData"]; ok && cd != nil {
				spreadInto(merged, cd)
			}
			for k, v := range patchCD {
				merged[k] = v
			}
			draft["customData"] = merged
		}
		status = StatusMerged
		if sameBase {
			status = StatusAccepted
		}
		senderVersion = toInt(patchRaw["version"], base)
	} else if el, ok := plainObject(raw["element"]); ok {
		// A full write is only safe on the latest copy; on a stale base the client must send a patch.
		if !sameBase {
			return rejected(ReasonStaleBase, current)
		}
		draft = clientKeys(el)
		setID(draft, current)
		status = StatusAccepted
		senderVersion = toInt(el["version"], base)
	} else {
		return rejected(ReasonInvalidElement, current)
	}

	deletedRaw, hasDeleted := current["isDeleted"]
	revived := truthy(deletedRaw, hasDeleted) && draft["isDeleted"] != true
	if revived && ctx.PageElementCount >= ctx.MaxElementsPerPage {
		return rejected(ReasonPageFull, current)
	}

	// current.customData?.bbb ?? the row: only an object's bbb that is neither null nor absent counts.
	var bbb any = map[string]any{"createdBy": stored.CreatedBy, "pageId": stored.PageID}
	if cd, ok := plainObject(current["customData"]); ok {
		if v, ok := cd["bbb"]; ok && v != nil {
			bbb = v
		}
	}
	element, text, lineSep, reason := finish(draft, ctx, math.Max(currentVersion, senderVersion)+1, bbb)
	if reason != "" {
		return rejected(reason, current)
	}
	return Outcome{Status: status, Element: element, Revived: revived, JSONBytes: len(text), text: text, textLS: lineSep}
}

// setID is `id: current.id` at the end of an object literal: an absent id is undefined, which
// JSON.stringify leaves out.
func setID(draft map[string]any, current Element) {
	if v, ok := current["id"]; ok {
		draft["id"] = v
	} else {
		delete(draft, "id")
	}
}
