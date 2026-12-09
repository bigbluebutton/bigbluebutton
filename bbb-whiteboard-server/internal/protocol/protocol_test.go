// Table tests of the client message decoder against src/ws/connection.ts (B0B1-SPEC.md 2.1 and 2.5).
//
// The expected error codes and messages were taken from the Node server itself: a script in
// /tmp/ephemeral/b1-work/protocol/fixtures.mts drove a real Connection (fake ws, V0 lifecycle,
// telemetry and hb granted) with every text below and recorded the frames it answered; the pageId
// table is PAGE_ID_PATTERN.test, the stats table validateStats, the id texts String(c?.id). The
// typed fields of the valid messages follow the reads of connection.ts (onHello, onSubscribe,
// onCommit, onClearPage, onPreview, onStreamPreview, onPreviewResync, onView, onUnsubscribe,
// onClientPing, onStats) and src/client-stats.ts.
//
// Symbols of package protocol this file relies on (the contract):
//
//	type Limits struct{ MaxChangesPerCommit int }
//	type ProtocolError struct{ Code, Message string }   // {t:"error",code,message} of connection.ts
//	func (e *ProtocolError) Error() string
//	var ErrBinaryFrame *ProtocolError   // protocol, "binary frames are not supported" (the ws message handler)
//	var ErrHelloFirst *ProtocolError    // protocol, "hello first" (onMessage before the hello)
//	var ErrInvalidJSON *ProtocolError   // protocol, "invalid JSON" (the one answer before the hello first rule)
//	type ClientMessage struct {
//	    T string
//	    ClientID string; HasFeatures bool; Features []string            // hello (Features: the string entries, in order)
//	    PageID string; HasSinceSeq bool; SinceSeq json.Number           // subscribe; PageID also of commit, clearPage, preview, previewResync, view, unsubscribe
//	    TxID string; Changes []model.Change; TooManyChanges bool        // commit, clearPage (a change that is not a JSON object has Raw nil)
//	    Form string; Element map[string]any; ID string; From int64; Pts []int64; Set map[string]any // preview: Form is "element", "delta", "set" or "end"
//	    S int64                                                         // previewResync
//	    Visible bool                                                    // view
//	    PingID any; TS json.Number                                      // ping (PingID is a string or a json.Number)
//	    Stats *ClientStats                                              // stats
//	    Dropped bool  // well formed JSON that connection.ts ignores without an answer
//	}
//	type ClientStats struct{ Apply, Delivery map[string]HistogramCounts; RTT *HistogramCounts; Longtasks, Reconnects int64; Previews PreviewCounts }
//	type HistogramCounts struct{ Counts []int64; Sum float64 }
//	type PreviewCounts struct{ Applied, Dropped int64 }
//	func DecodeClientMessage(data []byte, limits Limits) (ClientMessage, *ProtocolError)
//	func EncodeClientMessage(m ClientMessage) []byte   // JSON that decodes to the same message
//	func EncodePong(m ClientMessage) []byte            // JSON.stringify({t:'pong',id,ts}) of onClientPing
//	func ValidPageID(pageID string) bool                // the page id check (opaque id, or <presId>/<num>)
//	func ChangeIDText(c model.Change) string            // String(c?.id) of connection.ts, the id of a refusal ack
//
// From internal/model: type Change struct{ Raw map[string]any } (values decoded with UseNumber).
package protocol

import (
	"encoding/json"
	"fmt"
	"reflect"
	"strings"
	"testing"

	"bbb-whiteboard-server/internal/model"
)

// The limits of config/default.yml.
var limits = Limits{MaxChangesPerCommit: 500}

const hello = `{"t":"hello","protocol":1,"clientId":"c1","features":["telemetry","hb"]}`

// A string of n UTF-16 code units made of non-BMP characters (each one is 2 units, 4 UTF-8 bytes).
func emoji(units int) string { return strings.Repeat("\U0001F600", units/2) }

func num(s string) json.Number { return json.Number(s) }

// obj decodes a JSON object the way the decoder must (numbers as json.Number).
func obj(t testing.TB, text string) map[string]any {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var m map[string]any
	if err := dec.Decode(&m); err != nil {
		t.Fatalf("fixture %q: %v", text, err)
	}
	return m
}

func change(t testing.TB, text string) model.Change {
	t.Helper()
	return model.Change{Raw: obj(t, text)}
}

type msgCase struct {
	name string
	text string
	want ClientMessage
}

type errCase struct {
	name, text, code, message string
}

// Errors the decoder itself answers (connection.ts onMessage, dispatch, onHello, onSubscribe,
// onCommit, onClearPage). The "hello first" and the capability gated "unknown message type" answers
// are connection state, not decoding: see TestErrorValues.
var errorCases = []errCase{
	{"invalid json", "{\"t\":\"hello\",", "protocol", "invalid JSON"},
	{"empty text", "", "protocol", "invalid JSON"},
	{"trailing garbage", "{\"t\":\"hb\"} x", "protocol", "invalid JSON"},
	{"single quotes", "{'t':'hb'}", "protocol", "invalid JSON"},
	{"byte order mark", "\uFEFF{\"t\":\"hb\"}", "protocol", "invalid JSON"},
	// encoding/json refuses nesting deeper than 10000; JSON.parse takes it (an hb in Node). Kept as
	// the safer answer and reported as a spec deviation.
	{"nesting over 10000", `{"t":"hb","x":` + strings.Repeat("[", 10001) + strings.Repeat("]", 10001) + `}`, "protocol", "invalid JSON"},
	// JSON that is not an object: msg.t is undefined in JavaScript.
	{"json number", "5", "unknown-message", "unknown message type undefined"},
	{"json string", "\"hello\"", "unknown-message", "unknown message type undefined"},
	{"json true", "true", "unknown-message", "unknown message type undefined"},
	{"json array", "[{\"t\":\"hello\"}]", "unknown-message", "unknown message type undefined"},
	// A top-level JSON null is not an object, so it has no t; answered the same as every other
	// non-object. Reported as a spec deviation.
	{"json null", "null", "unknown-message", "unknown message type undefined"},
	// String(msg.t) of connection.ts dispatch.
	{"no t", "{\"x\":1}", "unknown-message", "unknown message type undefined"},
	{"t null", "{\"t\":null}", "unknown-message", "unknown message type null"},
	{"t number", "{\"t\":7}", "unknown-message", "unknown message type 7"},
	{"t number fraction", "{\"t\":1.5}", "unknown-message", "unknown message type 1.5"},
	{"t bool", "{\"t\":true}", "unknown-message", "unknown message type true"},
	{"t array", "{\"t\":[\"a\",\"b\"]}", "unknown-message", "unknown message type a,b"},
	{"t object", "{\"t\":{\"a\":1}}", "unknown-message", "unknown message type [object Object]"},
	{"t empty string", "{\"t\":\"\"}", "unknown-message", "unknown message type "},
	{"t unknown", "{\"t\":\"welcome\"}", "unknown-message", "unknown message type welcome"},
	{"t Hello case", "{\"t\":\"Hello\",\"protocol\":1,\"clientId\":\"c\"}", "unknown-message", "unknown message type Hello"},
	// hello: protocol before clientId.
	{"hello protocol string", "{\"t\":\"hello\",\"protocol\":\"1\",\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol 2", "{\"t\":\"hello\",\"protocol\":2,\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol missing", "{\"t\":\"hello\",\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol null", "{\"t\":\"hello\",\"protocol\":null,\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol true", "{\"t\":\"hello\",\"protocol\":true,\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol 1.5", "{\"t\":\"hello\",\"protocol\":1.5,\"clientId\":\"c1\"}", "protocol", "protocol 1 required"},
	{"hello protocol bad and clientId bad", "{\"t\":\"hello\",\"protocol\":2}", "protocol", "protocol 1 required"},
	{"hello clientId missing", "{\"t\":\"hello\",\"protocol\":1}", "protocol", "clientId required"},
	{"hello clientId empty", "{\"t\":\"hello\",\"protocol\":1,\"clientId\":\"\"}", "protocol", "clientId required"},
	{"hello clientId number", "{\"t\":\"hello\",\"protocol\":1,\"clientId\":5}", "protocol", "clientId required"},
	{"hello clientId null", "{\"t\":\"hello\",\"protocol\":1,\"clientId\":null}", "protocol", "clientId required"},
	{"hello clientId 65", "{\"t\":\"hello\",\"protocol\":1,\"clientId\":\"" + strings.Repeat("a", 65) + "\"}", "protocol", "clientId required"},
	{"hello clientId 33 emoji (66 units)", "{\"t\":\"hello\",\"protocol\":1,\"clientId\":\"" + emoji(66) + "\"}", "protocol", "clientId required"},
	// subscribe
	{"subscribe pageId missing", "{\"t\":\"subscribe\"}", "invalid-page", "invalid pageId"},
	{"subscribe pageId number", "{\"t\":\"subscribe\",\"pageId\":5}", "invalid-page", "invalid pageId"},
	{"subscribe pageId null", "{\"t\":\"subscribe\",\"pageId\":null}", "invalid-page", "invalid pageId"},
	{"subscribe pageId bad pattern", "{\"t\":\"subscribe\",\"pageId\":\"pres-1/\"}", "invalid-page", "invalid pageId"},
	{"subscribe pageId 6 digits", "{\"t\":\"subscribe\",\"pageId\":\"p/123456\"}", "invalid-page", "invalid pageId"},
	{"subscribe pageId trailing newline", "{\"t\":\"subscribe\",\"pageId\":\"p/1\\n\"}", "invalid-page", "invalid pageId"},
	// commit: txId, then pageId, then changes.
	{"commit txId missing", "{\"t\":\"commit\",\"pageId\":\"pres-1/1\",\"changes\":[{\"id\":\"e1\"}]}", "protocol", "txId required"},
	{"commit txId empty", "{\"t\":\"commit\",\"txId\":\"\",\"pageId\":\"pres-1/1\",\"changes\":[{\"id\":\"e1\"}]}", "protocol", "txId required"},
	{"commit txId 65", "{\"t\":\"commit\",\"txId\":\"" + strings.Repeat("t", 65) + "\",\"pageId\":\"pres-1/1\",\"changes\":[{\"id\":\"e1\"}]}", "protocol", "txId required"},
	{"commit txId 33 emoji (66 units)", "{\"t\":\"commit\",\"txId\":\"" + emoji(66) + "\",\"pageId\":\"pres-1/1\",\"changes\":[{\"id\":\"e1\"}]}", "protocol", "txId required"},
	{"commit txId number", "{\"t\":\"commit\",\"txId\":7,\"pageId\":\"pres-1/1\",\"changes\":[{\"id\":\"e1\"}]}", "protocol", "txId required"},
	{"commit txId bad and pageId bad", "{\"t\":\"commit\",\"txId\":\"\",\"pageId\":\"x/\",\"changes\":[]}", "protocol", "txId required"},
	{"commit pageId bad", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/\",\"changes\":[{\"id\":\"e1\"}]}", "invalid-page", "invalid pageId"},
	{"commit pageId missing", "{\"t\":\"commit\",\"txId\":\"tx1\",\"changes\":[{\"id\":\"e1\"}]}", "invalid-page", "invalid pageId"},
	{"commit pageId bad and changes bad", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"x/\",\"changes\":5}", "invalid-page", "invalid pageId"},
	{"commit changes missing", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/1\"}", "protocol", "changes required"},
	{"commit changes empty", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/1\",\"changes\":[]}", "protocol", "changes required"},
	{"commit changes null", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/1\",\"changes\":null}", "protocol", "changes required"},
	{"commit changes object", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/1\",\"changes\":{\"id\":\"e1\"}}", "protocol", "changes required"},
	{"commit changes string", "{\"t\":\"commit\",\"txId\":\"tx1\",\"pageId\":\"pres-1/1\",\"changes\":\"e1\"}", "protocol", "changes required"},
	// clearPage: txId, then pageId.
	{"clearPage txId missing", "{\"t\":\"clearPage\",\"pageId\":\"pres-1/1\"}", "protocol", "txId required"},
	{"clearPage txId empty", "{\"t\":\"clearPage\",\"txId\":\"\",\"pageId\":\"pres-1/1\"}", "protocol", "txId required"},
	{"clearPage txId 65", "{\"t\":\"clearPage\",\"txId\":\"" + strings.Repeat("t", 65) + "\",\"pageId\":\"pres-1/1\"}", "protocol", "txId required"},
	{"clearPage pageId bad", "{\"t\":\"clearPage\",\"txId\":\"tx1\",\"pageId\":\"pres-1/\"}", "invalid-page", "invalid pageId"},
	{"clearPage pageId missing", "{\"t\":\"clearPage\",\"txId\":\"tx1\"}", "invalid-page", "invalid pageId"},
	{"clearPage both bad", "{\"t\":\"clearPage\",\"txId\":5,\"pageId\":5}", "protocol", "txId required"},
}

var helloCases = []msgCase{
	{"features", hello, ClientMessage{T: "hello", ClientID: "c1", HasFeatures: true, Features: []string{"telemetry", "hb"}}},
	{"no features (legacy)", `{"t":"hello","protocol":1,"clientId":"c1"}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"features not an array", `{"t":"hello","protocol":1,"clientId":"c1","features":"hb"}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"features null", `{"t":"hello","protocol":1,"clientId":"c1","features":null}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"empty features", `{"t":"hello","protocol":1,"clientId":"c1","features":[]}`, ClientMessage{T: "hello", ClientID: "c1", HasFeatures: true, Features: []string{}}},
	{"non string features skipped", `{"t":"hello","protocol":1,"clientId":"c1","features":[1,"hb",null,"telemetry",{}]}`, ClientMessage{T: "hello", ClientID: "c1", HasFeatures: true, Features: []string{"hb", "telemetry"}}},
	{"unknown features kept for the grant", `{"t":"hello","protocol":1,"clientId":"c1","features":["bin","batch"]}`, ClientMessage{T: "hello", ClientID: "c1", HasFeatures: true, Features: []string{"bin", "batch"}}},
	{"protocol 1.0", `{"t":"hello","protocol":1.0,"clientId":"c1"}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"protocol 1e0", `{"t":"hello","protocol":1e0,"clientId":"c1"}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"clientId 64", `{"t":"hello","protocol":1,"clientId":"` + strings.Repeat("a", 64) + `"}`, ClientMessage{T: "hello", ClientID: strings.Repeat("a", 64)}},
	{"clientId 32 emoji (64 units, 128 bytes)", `{"t":"hello","protocol":1,"clientId":"` + emoji(64) + `"}`, ClientMessage{T: "hello", ClientID: emoji(64)}},
	{"clientId 64 two byte characters", `{"t":"hello","protocol":1,"clientId":"` + strings.Repeat("é", 64) + `"}`, ClientMessage{T: "hello", ClientID: strings.Repeat("é", 64)}},
	{"clientId with escapes", `{"t":"hello","protocol":1,"clientId":"a\"b\\cA"}`, ClientMessage{T: "hello", ClientID: "a\"b\\cA"}},
	{"extra fields ignored", `{"t":"hello","protocol":1,"clientId":"c1","pageId":5,"x":[1]}`, ClientMessage{T: "hello", ClientID: "c1"}},
	{"leading whitespace", ` {"t":"hello","protocol":1,"clientId":"c1"} `, ClientMessage{T: "hello", ClientID: "c1"}},
}

var subscribeCases = []msgCase{
	{"no sinceSeq", `{"t":"subscribe","pageId":"pres-1/1"}`, ClientMessage{T: "subscribe", PageID: "pres-1/1"}},
	{"sinceSeq 0", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":0}`, ClientMessage{T: "subscribe", PageID: "pres-1/1", HasSinceSeq: true, SinceSeq: num("0")}},
	{"sinceSeq 4812", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":4812}`, ClientMessage{T: "subscribe", PageID: "pres-1/1", HasSinceSeq: true, SinceSeq: num("4812")}},
	// The number text is kept as sent; the board reads it with toInt (B0B1-SPEC 2.2).
	{"sinceSeq fraction", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":1.5}`, ClientMessage{T: "subscribe", PageID: "pres-1/1", HasSinceSeq: true, SinceSeq: num("1.5")}},
	{"sinceSeq exponent", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":1e2}`, ClientMessage{T: "subscribe", PageID: "pres-1/1", HasSinceSeq: true, SinceSeq: num("1e2")}},
	// Not a number at or above 0: a full page (since = null).
	{"sinceSeq negative", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":-1}`, ClientMessage{T: "subscribe", PageID: "pres-1/1"}},
	{"sinceSeq string", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":"3"}`, ClientMessage{T: "subscribe", PageID: "pres-1/1"}},
	{"sinceSeq null", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":null}`, ClientMessage{T: "subscribe", PageID: "pres-1/1"}},
	{"sinceSeq bool", `{"t":"subscribe","pageId":"pres-1/1","sinceSeq":true}`, ClientMessage{T: "subscribe", PageID: "pres-1/1"}},
	{"pageId at the limits", `{"t":"subscribe","pageId":"` + strings.Repeat("a", 100) + `/99999"}`, ClientMessage{T: "subscribe", PageID: strings.Repeat("a", 100) + "/99999"}},
	{"duplicate key, last wins", `{"t":"subscribe","t":"hb"}`, ClientMessage{T: "hb"}},
}

var commitCases = []msgCase{
	{"two changes", `{"t":"commit","txId":"tx1","pageId":"pres-1/1","changes":[{"id":"e1","baseVersion":null,"element":{"id":"e1","type":"rectangle","version":1,"x":0.5}},{"id":"e2","baseVersion":2,"patch":{"isDeleted":true}}]}`,
		ClientMessage{T: "commit", TxID: "tx1", PageID: "pres-1/1", Changes: []model.Change{
			{Raw: map[string]any{"id": "e1", "baseVersion": nil, "element": map[string]any{"id": "e1", "type": "rectangle", "version": num("1"), "x": num("0.5")}}},
			{Raw: map[string]any{"id": "e2", "baseVersion": num("2"), "patch": map[string]any{"isDeleted": true}}},
		}}},
	// Loose changes travel as they are: the merge decides (G1 goldens). A change that is not a JSON
	// object has no fields (Raw nil), as `change?.id` is undefined for it in Node.
	{"loose changes", `{"t":"commit","txId":"tx1","pageId":"pres-1/1","changes":[{},{"id":5,"baseVersion":"1"},null,7,"x",[1],{"id":"e1","element":null,"patch":"p"}]}`,
		ClientMessage{T: "commit", TxID: "tx1", PageID: "pres-1/1", Changes: []model.Change{
			{Raw: map[string]any{}},
			{Raw: map[string]any{"id": num("5"), "baseVersion": "1"}},
			{Raw: nil}, {Raw: nil}, {Raw: nil}, {Raw: nil},
			{Raw: map[string]any{"id": "e1", "element": nil, "patch": "p"}},
		}}},
	{"txId 64", `{"t":"commit","txId":"` + strings.Repeat("t", 64) + `","pageId":"pres-1/1","changes":[{"id":"e1"}]}`,
		ClientMessage{T: "commit", TxID: strings.Repeat("t", 64), PageID: "pres-1/1", Changes: []model.Change{{Raw: map[string]any{"id": "e1"}}}}},
	{"txId 32 emoji (64 units)", `{"t":"commit","txId":"` + emoji(64) + `","pageId":"pres-1/1","changes":[{"id":"e1"}]}`,
		ClientMessage{T: "commit", TxID: emoji(64), PageID: "pres-1/1", Changes: []model.Change{{Raw: map[string]any{"id": "e1"}}}}},
	{"element keeps nested numbers as text", `{"t":"commit","txId":"t","pageId":"p/1","changes":[{"id":"e","baseVersion":null,"element":{"id":"e","points":[[0,0],[1.25,-2e3]],"version":1.0}}]}`,
		ClientMessage{T: "commit", TxID: "t", PageID: "p/1", Changes: []model.Change{{Raw: map[string]any{"id": "e", "baseVersion": nil, "element": map[string]any{"id": "e", "points": []any{[]any{num("0"), num("0")}, []any{num("1.25"), num("-2e3")}}, "version": num("1.0")}}}}}},
}

var clearPageCases = []msgCase{
	{"ok", `{"t":"clearPage","txId":"tx1","pageId":"pres-1/1"}`, ClientMessage{T: "clearPage", TxID: "tx1", PageID: "pres-1/1"}},
	{"txId 64", `{"t":"clearPage","txId":"` + strings.Repeat("t", 64) + `","pageId":"a/0"}`, ClientMessage{T: "clearPage", TxID: strings.Repeat("t", 64), PageID: "a/0"}},
	{"changes ignored", `{"t":"clearPage","txId":"tx1","pageId":"pres-1/1","changes":5}`, ClientMessage{T: "clearPage", TxID: "tx1", PageID: "pres-1/1"}},
}

var previewCases = []msgCase{
	// The v1 form: a whole element with a string id (onPreview and the keyframe of onStreamPreview).
	{"element", `{"t":"preview","pageId":"pres-1/1","element":{"id":"s1","type":"freedraw","points":[[0,0],[1.5,2]],"version":3}}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "element", Element: map[string]any{"id": "s1", "type": "freedraw", "points": []any{[]any{num("0"), num("0")}, []any{num("1.5"), num("2")}}, "version": num("3")}}},
	{"element wins over the delta fields", `{"t":"preview","pageId":"pres-1/1","element":{"id":"s1"},"id":"s1","from":0,"pts":[1,2]}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "element", Element: map[string]any{"id": "s1"}}},
	{"element without id", `{"t":"preview","pageId":"pres-1/1","element":{"type":"freedraw"}}`, ClientMessage{T: "preview", Dropped: true}},
	{"element id number", `{"t":"preview","pageId":"pres-1/1","element":{"id":7}}`, ClientMessage{T: "preview", Dropped: true}},
	{"element null", `{"t":"preview","pageId":"pres-1/1","element":null}`, ClientMessage{T: "preview", Dropped: true}},
	{"element array", `{"t":"preview","pageId":"pres-1/1","element":[1]}`, ClientMessage{T: "preview", Dropped: true}},
	{"element string", `{"t":"preview","pageId":"pres-1/1","element":"s1"}`, ClientMessage{T: "preview", Dropped: true}},
	{"pageId missing", `{"t":"preview","element":{"id":"s1"}}`, ClientMessage{T: "preview", Dropped: true}},
	{"pageId number", `{"t":"preview","pageId":1,"element":{"id":"s1"}}`, ClientMessage{T: "preview", Dropped: true}},
	// The stream forms of M3 (preview-delta): points as deltas, a field patch, the end.
	{"delta", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":57,"pts":[12,-3,9,4]}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "delta", ID: "s1", From: 57, Pts: []int64{12, -3, 9, 4}}},
	{"delta empty pts", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":[]}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "delta", ID: "s1", From: 0, Pts: []int64{}}},
	{"delta integral floats", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":1.0,"pts":[2.0,-3e0]}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "delta", ID: "s1", From: 1, Pts: []int64{2, -3}}},
	{"delta from at the safe integer limit", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":9007199254740991,"pts":[9007199254740991,-9007199254740991]}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "delta", ID: "s1", From: 9007199254740991, Pts: []int64{9007199254740991, -9007199254740991}}},
	{"delta from fraction", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":1.5,"pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta from negative", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":-1,"pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta from missing", `{"t":"preview","pageId":"pres-1/1","id":"s1","pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta from string", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":"1","pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta from above the safe integers", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":9007199254740992,"pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta odd pts", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":[1,2,3]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta pts not an array", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":"1,2"}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta pts with a fraction", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":[1,2.5]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta pts with a string", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":[1,"2"]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta pts above the safe integers", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":[1,9007199254740992]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta pts null", `{"t":"preview","pageId":"pres-1/1","id":"s1","from":0,"pts":null}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta id missing", `{"t":"preview","pageId":"pres-1/1","from":0,"pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"delta id number", `{"t":"preview","pageId":"pres-1/1","id":1,"from":0,"pts":[1,2]}`, ClientMessage{T: "preview", Dropped: true}},
	{"set", `{"t":"preview","pageId":"pres-1/1","id":"s1","set":{"text":"Olá","x":120.5}}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "set", ID: "s1", Set: map[string]any{"text": "Olá", "x": num("120.5")}}},
	{"set empty", `{"t":"preview","pageId":"pres-1/1","id":"s1","set":{}}`,
		ClientMessage{T: "preview", PageID: "pres-1/1", Form: "set", ID: "s1", Set: map[string]any{}}},
	{"set array", `{"t":"preview","pageId":"pres-1/1","id":"s1","set":[1]}`, ClientMessage{T: "preview", Dropped: true}},
	{"set null", `{"t":"preview","pageId":"pres-1/1","id":"s1","set":null}`, ClientMessage{T: "preview", Dropped: true}},
	{"set string", `{"t":"preview","pageId":"pres-1/1","id":"s1","set":"x"}`, ClientMessage{T: "preview", Dropped: true}},
	{"end", `{"t":"preview","pageId":"pres-1/1","id":"s1","end":true}`, ClientMessage{T: "preview", PageID: "pres-1/1", Form: "end", ID: "s1"}},
	{"end wins over pts and set", `{"t":"preview","pageId":"pres-1/1","id":"s1","end":true,"from":0,"pts":[1],"set":{}}`, ClientMessage{T: "preview", PageID: "pres-1/1", Form: "end", ID: "s1"}},
	{"end false alone", `{"t":"preview","pageId":"pres-1/1","id":"s1","end":false}`, ClientMessage{T: "preview", Dropped: true}},
	{"end string", `{"t":"preview","pageId":"pres-1/1","id":"s1","end":"true"}`, ClientMessage{T: "preview", Dropped: true}},
	{"end 1", `{"t":"preview","pageId":"pres-1/1","id":"s1","end":1}`, ClientMessage{T: "preview", Dropped: true}},
	{"id alone", `{"t":"preview","pageId":"pres-1/1","id":"s1"}`, ClientMessage{T: "preview", Dropped: true}},
	{"nothing", `{"t":"preview","pageId":"pres-1/1"}`, ClientMessage{T: "preview", Dropped: true}},
}

var previewResyncCases = []msgCase{
	{"ok", `{"t":"previewResync","pageId":"pres-1/1","s":7}`, ClientMessage{T: "previewResync", PageID: "pres-1/1", S: 7}},
	{"s 0", `{"t":"previewResync","pageId":"pres-1/1","s":0}`, ClientMessage{T: "previewResync", PageID: "pres-1/1", S: 0}},
	{"s negative is a safe integer", `{"t":"previewResync","pageId":"pres-1/1","s":-1}`, ClientMessage{T: "previewResync", PageID: "pres-1/1", S: -1}},
	{"s integral float", `{"t":"previewResync","pageId":"pres-1/1","s":7.0}`, ClientMessage{T: "previewResync", PageID: "pres-1/1", S: 7}},
	{"s fraction", `{"t":"previewResync","pageId":"pres-1/1","s":7.5}`, ClientMessage{T: "previewResync", Dropped: true}},
	{"s above the safe integers", `{"t":"previewResync","pageId":"pres-1/1","s":9007199254740992}`, ClientMessage{T: "previewResync", Dropped: true}},
	{"s string", `{"t":"previewResync","pageId":"pres-1/1","s":"7"}`, ClientMessage{T: "previewResync", Dropped: true}},
	{"s missing", `{"t":"previewResync","pageId":"pres-1/1"}`, ClientMessage{T: "previewResync", Dropped: true}},
	{"pageId missing", `{"t":"previewResync","s":7}`, ClientMessage{T: "previewResync", Dropped: true}},
	{"pageId number", `{"t":"previewResync","pageId":1,"s":7}`, ClientMessage{T: "previewResync", Dropped: true}},
}

var viewCases = []msgCase{
	{"hidden", `{"t":"view","pageId":"pres-1/1","visible":false}`, ClientMessage{T: "view", PageID: "pres-1/1", Visible: false}},
	{"shown with rect", `{"t":"view","pageId":"pres-1/1","visible":true,"rect":[0,0,100,50]}`, ClientMessage{T: "view", PageID: "pres-1/1", Visible: true}},
	{"visible string", `{"t":"view","pageId":"pres-1/1","visible":"false"}`, ClientMessage{T: "view", Dropped: true}},
	{"visible number", `{"t":"view","pageId":"pres-1/1","visible":0}`, ClientMessage{T: "view", Dropped: true}},
	{"visible missing", `{"t":"view","pageId":"pres-1/1"}`, ClientMessage{T: "view", Dropped: true}},
	{"pageId missing", `{"t":"view","visible":true}`, ClientMessage{T: "view", Dropped: true}},
	{"pageId number", `{"t":"view","pageId":7,"visible":true}`, ClientMessage{T: "view", Dropped: true}},
}

var unsubscribeCases = []msgCase{
	{"ok", `{"t":"unsubscribe","pageId":"pres-1/1"}`, ClientMessage{T: "unsubscribe", PageID: "pres-1/1"}},
	{"pageId missing", `{"t":"unsubscribe"}`, ClientMessage{T: "unsubscribe", Dropped: true}},
	{"pageId number", `{"t":"unsubscribe","pageId":1}`, ClientMessage{T: "unsubscribe", Dropped: true}},
	{"pageId null", `{"t":"unsubscribe","pageId":null}`, ClientMessage{T: "unsubscribe", Dropped: true}},
}

var hbCases = []msgCase{
	{"bare", `{"t":"hb"}`, ClientMessage{T: "hb"}},
	{"extra fields", `{"t":"hb","x":1,"pageId":5}`, ClientMessage{T: "hb"}},
}

var pingCases = []msgCase{
	{"string id", `{"t":"ping","id":"p1","ts":1700000000000}`, ClientMessage{T: "ping", PingID: "p1", TS: num("1700000000000")}},
	{"number id", `{"t":"ping","id":7,"ts":1700000000000.5}`, ClientMessage{T: "ping", PingID: num("7"), TS: num("1700000000000.5")}},
	{"fraction id", `{"t":"ping","id":-1.5,"ts":0}`, ClientMessage{T: "ping", PingID: num("-1.5"), TS: num("0")}},
	{"empty id", `{"t":"ping","id":"","ts":0}`, ClientMessage{T: "ping", PingID: "", TS: num("0")}},
	{"id 64", `{"t":"ping","id":"` + strings.Repeat("p", 64) + `","ts":1}`, ClientMessage{T: "ping", PingID: strings.Repeat("p", 64), TS: num("1")}},
	{"id 32 emoji (64 units)", `{"t":"ping","id":"` + emoji(64) + `","ts":1}`, ClientMessage{T: "ping", PingID: emoji(64), TS: num("1")}},
	{"id 65", `{"t":"ping","id":"` + strings.Repeat("p", 65) + `","ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"id 33 emoji (66 units)", `{"t":"ping","id":"` + emoji(66) + `","ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"id missing", `{"t":"ping","ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"id null", `{"t":"ping","id":null,"ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"id bool", `{"t":"ping","id":true,"ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"id object", `{"t":"ping","id":{},"ts":1}`, ClientMessage{T: "ping", Dropped: true}},
	{"ts missing", `{"t":"ping","id":"p1"}`, ClientMessage{T: "ping", Dropped: true}},
	{"ts string", `{"t":"ping","id":"p1","ts":"1"}`, ClientMessage{T: "ping", Dropped: true}},
	{"ts null", `{"t":"ping","id":"p1","ts":null}`, ClientMessage{T: "ping", Dropped: true}},
}

func hist(sum float64) HistogramCounts {
	return HistogramCounts{Counts: []int64{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, Sum: sum}
}

var statsCases = []msgCase{
	{"minimal", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`,
		ClientMessage{T: "stats", Stats: &ClientStats{Apply: map[string]HistogramCounts{}}}},
	{"full", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5},"elements":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5},"previews":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5},"ack":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5}},"delivery":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":3}},"rtt":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0},"longtasks":3,"reconnects":1,"previews":{"applied":120000,"dropped":1}}`,
		ClientMessage{T: "stats", Stats: &ClientStats{
			Apply:     map[string]HistogramCounts{"page": hist(0.5), "elements": hist(0.5), "previews": hist(0.5), "ack": hist(0.5)},
			Delivery:  map[string]HistogramCounts{"page": hist(3)},
			RTT:       &HistogramCounts{Counts: []int64{0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11}, Sum: 0},
			Longtasks: 3, Reconnects: 1, Previews: PreviewCounts{Applied: 120000, Dropped: 1},
		}}},
	{"count 10000", `{"t":"stats","apply":{"page":{"counts":[10000,0,0,0,0,0,0,0,0,0,0,0],"sum":0}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`,
		ClientMessage{T: "stats", Stats: &ClientStats{Apply: map[string]HistogramCounts{"page": {Counts: []int64{10000, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, Sum: 0}}}}},
	{"integral float counts and sum", `{"t":"stats","apply":{"page":{"counts":[1.0,0,0,0,0,0,0,0,0,0,0,0],"sum":2.5e0}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`,
		ClientMessage{T: "stats", Stats: &ClientStats{Apply: map[string]HistogramCounts{"page": {Counts: []int64{1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0}, Sum: 2.5}}}}},
	{"longtasks max", `{"t":"stats","apply":{},"longtasks":120000,"reconnects":0,"previews":{"applied":0,"dropped":0}}`,
		ClientMessage{T: "stats", Stats: &ClientStats{Apply: map[string]HistogramCounts{}, Longtasks: 120000}}},
	{"extra top level key ignored", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0},"extra":1}`,
		ClientMessage{T: "stats", Stats: &ClientStats{Apply: map[string]HistogramCounts{}}}},
	// validateStats refusals (the reason is only a metric label in Node): dropped.
	{"apply missing", `{"t":"stats","longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"apply array", `{"t":"stats","apply":[],"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"apply unknown part", `{"t":"stats","apply":{"foo":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"counts short", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10],"sum":0.5}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"counts long", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11,12],"sum":0.5}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"count fraction", `{"t":"stats","apply":{"page":{"counts":[1.5,0,0,0,0,0,0,0,0,0,0,0],"sum":0}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"count negative", `{"t":"stats","apply":{"page":{"counts":[-1,0,0,0,0,0,0,0,0,0,0,0],"sum":0}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"count 10001", `{"t":"stats","apply":{"page":{"counts":[10001,0,0,0,0,0,0,0,0,0,0,0],"sum":0}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"sum negative", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":-1}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"sum string", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":"1"}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"sum not finite", `{"t":"stats","apply":{"page":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":1e400}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"rtt bad", `{"t":"stats","apply":{},"rtt":5,"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"delivery bad part", `{"t":"stats","apply":{},"delivery":{"x":{"counts":[0,1,2,3,4,5,6,7,8,9,10,11],"sum":0.5}},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"longtasks missing", `{"t":"stats","apply":{},"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"longtasks over", `{"t":"stats","apply":{},"longtasks":120001,"reconnects":0,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"reconnects fraction", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0.5,"previews":{"applied":0,"dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
	{"previews missing", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0}`, ClientMessage{T: "stats", Dropped: true}},
	{"previews dropped over", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0,"previews":{"applied":0,"dropped":120001}}`, ClientMessage{T: "stats", Dropped: true}},
	{"previews applied string", `{"t":"stats","apply":{},"longtasks":0,"reconnects":0,"previews":{"applied":"0","dropped":0}}`, ClientMessage{T: "stats", Dropped: true}},
}

var messageCases = map[string][]msgCase{
	"hello": helloCases, "subscribe": subscribeCases, "commit": commitCases, "clearPage": clearPageCases,
	"preview": previewCases, "previewResync": previewResyncCases, "view": viewCases, "unsubscribe": unsubscribeCases,
	"hb": hbCases, "ping": pingCases, "stats": statsCases,
}

// normalize makes nil and empty collections equal, so the tables need not guess which one the
// decoder builds; Change.Raw is left alone (nil there means "not an object").
func normalize(m ClientMessage) ClientMessage {
	if m.Features == nil {
		m.Features = []string{}
	}
	if m.Changes == nil {
		m.Changes = []model.Change{}
	}
	if m.Pts == nil {
		m.Pts = []int64{}
	}
	if m.Element == nil {
		m.Element = map[string]any{}
	}
	if m.Set == nil {
		m.Set = map[string]any{}
	}
	if m.Stats != nil {
		s := *m.Stats
		if s.Apply == nil {
			s.Apply = map[string]HistogramCounts{}
		}
		if s.Delivery == nil {
			s.Delivery = map[string]HistogramCounts{}
		}
		m.Stats = &s
	}
	return m
}

func sameMessage(t *testing.T, got, want ClientMessage) {
	t.Helper()
	g, w := normalize(got), normalize(want)
	if !reflect.DeepEqual(g, w) {
		t.Errorf("message\n got: %#v\nwant: %#v", g, w)
	}
}

func TestDecodeErrors(t *testing.T) {
	for _, c := range errorCases {
		t.Run(c.name, func(t *testing.T) {
			_, err := DecodeClientMessage([]byte(c.text), limits)
			if err == nil {
				t.Fatalf("decoded %q without error, want %s %q", c.text, c.code, c.message)
			}
			if err.Code != c.code || err.Message != c.message {
				t.Errorf("error %q %q, want %q %q", err.Code, err.Message, c.code, c.message)
			}
			if err.Error() == "" {
				t.Error("Error() is empty")
			}
		})
	}
}

func TestDecodeMessages(t *testing.T) {
	for typ, cases := range messageCases {
		for _, c := range cases {
			t.Run(typ+"/"+c.name, func(t *testing.T) {
				got, err := DecodeClientMessage([]byte(c.text), limits)
				if err != nil {
					t.Fatalf("decode %q: %s %q", c.text, err.Code, err.Message)
				}
				if c.want.Dropped {
					if !got.Dropped {
						t.Fatalf("decoded %q as %#v, want it dropped", c.text, got)
					}
					if got.T != c.want.T {
						t.Errorf("T %q, want %q", got.T, c.want.T)
					}
					return
				}
				if got.Dropped {
					t.Fatalf("%q dropped, want %#v", c.text, c.want)
				}
				sameMessage(t, got, c.want)
			})
		}
	}
}

// The two answers connection.ts gives before any decoding: a binary frame, and anything but a hello
// before the hello.
func TestErrorValues(t *testing.T) {
	if ErrBinaryFrame == nil || ErrBinaryFrame.Code != "protocol" || ErrBinaryFrame.Message != "binary frames are not supported" {
		t.Errorf("ErrBinaryFrame = %#v", ErrBinaryFrame)
	}
	if ErrHelloFirst == nil || ErrHelloFirst.Code != "protocol" || ErrHelloFirst.Message != "hello first" {
		t.Errorf("ErrHelloFirst = %#v", ErrHelloFirst)
	}
}

// commitText builds a commit of n changes: ids e0..e(n-5), then {id:5}, {}, null and {id:null}.
func commitText(n int) string {
	var b strings.Builder
	b.WriteString(`{"t":"commit","txId":"tx1","pageId":"pres-1/1","changes":[`)
	for i := 0; i < n-4; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"id":"e%d","baseVersion":null}`, i)
	}
	b.WriteString(`,{"id":5},{},null,{"id":null}]}`)
	return b.String()
}

// Above limits.maxChangesPerCommit the commit is answered with an ack that rejects every change with
// reason too-many-changes and id String(c?.id) (connection.ts onCommit): the message is kept whole
// and flagged, after the txId, pageId and changes checks.
func TestTooManyChanges(t *testing.T) {
	at, err := DecodeClientMessage([]byte(commitText(500)), limits)
	if err != nil {
		t.Fatalf("500 changes: %s %q", err.Code, err.Message)
	}
	if at.TooManyChanges || len(at.Changes) != 500 {
		t.Errorf("500 changes: TooManyChanges=%v len=%d", at.TooManyChanges, len(at.Changes))
	}
	over, err := DecodeClientMessage([]byte(commitText(501)), limits)
	if err != nil {
		t.Fatalf("501 changes: %s %q", err.Code, err.Message)
	}
	if !over.TooManyChanges || over.Dropped || len(over.Changes) != 501 || over.TxID != "tx1" || over.PageID != "pres-1/1" {
		t.Fatalf("501 changes: TooManyChanges=%v Dropped=%v len=%d txId=%q pageId=%q", over.TooManyChanges, over.Dropped, len(over.Changes), over.TxID, over.PageID)
	}
	ids := make([]string, 0, 5)
	for _, c := range over.Changes[496:] {
		ids = append(ids, ChangeIDText(c))
	}
	if want := []string{"e496", "5", "undefined", "undefined", "null"}; !reflect.DeepEqual(ids, want) {
		t.Errorf("ids of the refusal ack %q, want %q", ids, want)
	}
	small, err := DecodeClientMessage([]byte(`{"t":"commit","txId":"t","pageId":"p/1","changes":[{"id":"a"},{"id":"b"}]}`), Limits{MaxChangesPerCommit: 1})
	if err != nil || !small.TooManyChanges {
		t.Errorf("limit 1 with 2 changes: err=%v TooManyChanges=%v", err, small.TooManyChanges)
	}
	// The earlier checks come first.
	if _, err := DecodeClientMessage([]byte(`{"t":"commit","txId":"","pageId":"p/1","changes":[{"id":"a"},{"id":"b"}]}`), Limits{MaxChangesPerCommit: 1}); err == nil || err.Message != "txId required" {
		t.Errorf("txId before the limit: %v", err)
	}
}

// String(c?.id) of connection.ts; numbers as ECMAScript number text.
func TestChangeIDText(t *testing.T) {
	cases := []struct {
		raw  string
		want string
	}{
		{`{"id":"a"}`, "a"},
		{`{"id":""}`, ""},
		{`{"id":5}`, "5"},
		{`{"id":1.5}`, "1.5"},
		{`{"id":1.0}`, "1"},
		{`{"id":1e21}`, "1e+21"},
		{`{"id":null}`, "null"},
		{`{"id":true}`, "true"},
		{`{"id":false}`, "false"},
		{`{}`, "undefined"},
		{`{"ID":"a"}`, "undefined"},
	}
	for _, c := range cases {
		if got := ChangeIDText(change(t, c.raw)); got != c.want {
			t.Errorf("ChangeIDText(%s) = %q, want %q", c.raw, got, c.want)
		}
	}
	if got := ChangeIDText(model.Change{}); got != "undefined" {
		t.Errorf("ChangeIDText of a non-object change = %q, want undefined", got)
	}
}

// /^[A-Za-z0-9._-]{1,100}(\/\d{1,5})?$/ (ASCII digits only, no newline before the end).
func TestValidPageID(t *testing.T) {
	cases := []struct {
		id string
		ok bool
	}{
		{"pres-1/1", true},
		{"a/0", true},
		{"a/12345", true},
		{"a/123456", false},
		{"a/", false},
		{"/1", false},
		{"a b/1", false},
		{"a/1 ", false},
		{" a/1", false},
		{strings.Repeat("a", 100) + "/1", true},
		{strings.Repeat("a", 101) + "/1", false},
		{"A.b_c-D/99999", true},
		{"a/1\n", false},
		{"a/١", false},
		{"abé/1", false},
		{"a//1", false},
		{"a/1/2", false},
		{"a/-1", false},
		{"a/+1", false},
		{"a/1.0", false},
		{"", false},
		{"a", true},
		{"1", true},
		{"3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e", true},
		{strings.Repeat("a", 100), true},
		{strings.Repeat("a", 101), false},
		{"a b", false},
		{"a\n", false},
		{"a/1\x00", false},
	}
	for _, c := range cases {
		if got := ValidPageID(c.id); got != c.ok {
			t.Errorf("ValidPageID(%q) = %v, want %v", c.id, got, c.ok)
		}
	}
}

// Every accepted message survives EncodeClientMessage and a second decode unchanged.
func TestEncodeRoundtrip(t *testing.T) {
	for typ, cases := range messageCases {
		for _, c := range cases {
			if c.want.Dropped {
				continue
			}
			t.Run(typ+"/"+c.name, func(t *testing.T) {
				first, err := DecodeClientMessage([]byte(c.text), limits)
				if err != nil {
					t.Fatalf("decode: %s %q", err.Code, err.Message)
				}
				data := EncodeClientMessage(first)
				second, err := DecodeClientMessage(data, limits)
				if err != nil {
					t.Fatalf("decode of %s: %s %q", data, err.Code, err.Message)
				}
				sameMessage(t, second, first)
			})
		}
	}
	over, _ := DecodeClientMessage([]byte(commitText(501)), limits)
	again, err := DecodeClientMessage(EncodeClientMessage(over), limits)
	if err != nil || !again.TooManyChanges || len(again.Changes) != 501 {
		t.Errorf("501 changes after a roundtrip: err=%v TooManyChanges=%v len=%d", err, again.TooManyChanges, len(again.Changes))
	}
}

// connection.ts answers "invalid JSON" first, then "hello first" to anything but a hello before the
// hello (malformed messages and JSON that is not an object included), and validates by type only
// after that: an error keeps the t of the message so the connection can apply the rule.
func TestErrorKeepsType(t *testing.T) {
	cases := []struct{ text, wantT string }{
		{`{"t":"hello","protocol":2,"clientId":"c1"}`, "hello"},
		{`{"t":"hello","protocol":1}`, "hello"},
		{`{"t":"subscribe","pageId":"x/"}`, "subscribe"},
		{`{"t":"commit","txId":"","pageId":"pres-1/1","changes":[{}]}`, "commit"},
		{`{"t":"commit","txId":"tx1","pageId":"x/","changes":[{}]}`, "commit"},
		{`{"t":"commit","txId":"tx1","pageId":"pres-1/1","changes":[]}`, "commit"},
		{`{"t":"clearPage","txId":"tx1"}`, "clearPage"},
		{`{"t":"clearPage","pageId":"pres-1/1"}`, "clearPage"},
		{`{"t":"welcome"}`, "welcome"},
		{`{"t":"Hello"}`, "Hello"},
		{`{"t":7}`, ""},
		{`{"x":1}`, ""},
		{`5`, ""},
		{`null`, ""},
		{`[{"t":"hello"}]`, ""},
	}
	for _, c := range cases {
		m, err := DecodeClientMessage([]byte(c.text), limits)
		if err == nil {
			t.Errorf("%s: no error", c.text)
			continue
		}
		if err == ErrInvalidJSON {
			t.Errorf("%s: invalid JSON", c.text)
		}
		if !reflect.DeepEqual(m, ClientMessage{T: c.wantT}) {
			t.Errorf("%s: message %#v, want only T %q", c.text, m, c.wantT)
		}
	}
	m, err := DecodeClientMessage([]byte(`{"t":"hello",`), limits)
	if err != ErrInvalidJSON || !reflect.DeepEqual(m, ClientMessage{}) {
		t.Errorf("invalid JSON: %#v, %v; want ErrInvalidJSON", m, err)
	}
	if ErrInvalidJSON.Code != "protocol" || ErrInvalidJSON.Message != "invalid JSON" {
		t.Errorf("ErrInvalidJSON = %#v", ErrInvalidJSON)
	}
}

// The pong of onClientPing is JSON.stringify({t:'pong',id,ts}) of the parsed ping; the expected
// texts were written by Node 20 from the same ping texts.
func TestEncodePong(t *testing.T) {
	cases := []struct{ ping, pong string }{
		{`{"t":"ping","id":7,"ts":1e400}`, `{"t":"pong","id":7,"ts":null}`},
		{`{"t":"ping","id":-0,"ts":-0}`, `{"t":"pong","id":0,"ts":0}`},
		{`{"t":"ping","id":1.0,"ts":1700000000000.50}`, `{"t":"pong","id":1,"ts":1700000000000.5}`},
		{`{"t":"ping","id":1e2,"ts":-1e400}`, `{"t":"pong","id":100,"ts":null}`},
		{`{"t":"ping","id":"p<1>& \"\\\u0001","ts":1e21}`, `{"t":"pong","id":"p<1>& \"\\\u0001","ts":1e+21}`},
		{`{"t":"ping","id":"","ts":0.0000001}`, `{"t":"pong","id":"","ts":1e-7}`},
		{`{"t":"ping","id":"😀","ts":123456789012345678901234}`, `{"t":"pong","id":"😀","ts":1.2345678901234569e+23}`},
	}
	for _, c := range cases {
		m, err := DecodeClientMessage([]byte(c.ping), limits)
		if err != nil || m.Dropped {
			t.Fatalf("%s: %v, dropped %v", c.ping, err, m.Dropped)
		}
		if got := string(EncodePong(m)); got != c.pong {
			t.Errorf("%s\n got: %s\nwant: %s", c.ping, got, c.pong)
		}
	}
}
