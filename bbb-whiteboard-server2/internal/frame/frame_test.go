// Table tests of the server frames (B0B1-SPEC.md 2.1 and 2.5): decoding of v1 text frames, batch
// envelopes (src/tick/packet.ts batchEnvelope) and the prefixed binary frames of M5
// (src/compress/frames.ts: 0x00 JSON as UTF-8, 0x01 deflate raw, 0x02 to 0xff reserved), and
// EncodeElements against elementsFrame of src/frames.ts.
//
// The expected texts and the binary frames were produced by the Node functions themselves through
// /tmp/ephemeral/b1-work/protocol/fixtures.mts (elementsFrame, previewsFrame, batchEnvelope, jsonFrame,
// deflateFrameSync at zlib level 1) and pasted here. elementsFrame inserts each element's cached
// JSON (JSON.stringify(element), keys in insertion order) verbatim; Go encodes a map with sorted
// keys, so the byte for byte cases use elements whose keys are already sorted (the stored JSON is
// then the same text) and a head written in the order of src/ws/connection.ts: t, then pageId, seq,
// full, complete, by. Every case is also compared as JSON values.
//
// Symbols of package frame this file relies on (the contract):
//
//	func DecodeServerFrame(data []byte, binary bool) ([]map[string]any, error)
//	    // a v1 text: one item; a batch envelope: its items in order; binary: the 0x00 or 0x01 payload
//	    // decoded the same way; an error for anything else (numbers decoded as json.Number)
//	func EncodeElements(kind string, meta map[string]any, elements []model.Stored) []byte
//	    // {"t":kind,...meta,"elements":[...]} with SetEscapeHTML(false)
//
// From internal/model: type Element = map[string]any; type Stored struct{ Element Element; PageID string; Seq int64; CreatedBy, UpdatedBy string }.
package frame

import (
	"bytes"
	"compress/flate"
	"encoding/hex"
	"encoding/json"
	"math"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

// Elements as the Node generator stored them: e1 and e2 with sorted keys, e3 in Excalidraw order.
const (
	e1JSON = `{"customData":{"bbb":{"createdBy":"writer","pageId":"pres-1/1"}},"id":"e1","index":"a0","isDeleted":false,"type":"rectangle","version":1,"versionNonce":1000,"x":0.5,"y":-3}`
	e2JSON = `{"customData":{"bbb":{"createdBy":"writer","pageId":"pres-1/1"}},"id":"e2","index":null,"isDeleted":false,"opacity":100,"points":[[0,0],[1.25,2]],"text":"café \"q\" \\ \n <b>&amp;</b> 😀 \u0001","type":"rectangle","version":1,"versionNonce":1000,"x":0.5,"y":-3}`
	e3JSON = `{"id":"e3","type":"text","version":2,"versionNonce":42,"isDeleted":true,"index":"a1","customData":{"bbb":{"pageId":"pres-1/1","createdBy":"writer"}}}`
)

// decodeJSON reads a JSON value the way the frames do (numbers as json.Number).
func decodeJSON(t testing.TB, text string) any {
	t.Helper()
	dec := json.NewDecoder(strings.NewReader(text))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		t.Fatalf("fixture %q: %v", text, err)
	}
	return v
}

func element(t testing.TB, text string) model.Element {
	t.Helper()
	m, ok := decodeJSON(t, text).(map[string]any)
	if !ok {
		t.Fatalf("fixture %q is not an object", text)
	}
	return m
}

func stored(t testing.TB, text string, seq int64) model.Stored {
	t.Helper()
	e := element(t, text)
	return model.Stored{Element: e, PageID: "pres-1/1", Seq: seq, CreatedBy: "writer", UpdatedBy: "writer"}
}

// plain turns json.Number into float64 so values decoded by different readers compare equal. A
// number past float64 is Infinity in JavaScript, which JSON.stringify writes as null (as the model's
// writer does); text that is not a number at all is kept as text.
func plain(v any) any {
	switch x := v.(type) {
	case json.Number:
		f, err := strconv.ParseFloat(string(x), 64)
		if math.IsInf(f, 0) {
			return nil
		}
		if err != nil || math.IsNaN(f) {
			return "number:" + string(x)
		}
		if f == 0 {
			return 0.0 // JSON.stringify writes -0 as 0
		}
		return f
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = plain(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = plain(val)
		}
		return out
	default:
		return v
	}
}

// canon is the canonical JSON of a value (sorted keys, numbers as float64 text).
func canon(t testing.TB, v any) string {
	t.Helper()
	b, err := json.Marshal(plain(v))
	if err != nil {
		t.Fatalf("canon: %v", err)
	}
	return string(b)
}

func sameJSON(t *testing.T, what string, got, want any) {
	t.Helper()
	if g, w := canon(t, got), canon(t, want); g != w {
		t.Errorf("%s\n got: %s\nwant: %s", what, g, w)
	}
}

func deflateRaw(t testing.TB, data []byte) []byte {
	t.Helper()
	var buf bytes.Buffer
	w, err := flate.NewWriter(&buf, 1)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write(data); err != nil {
		t.Fatal(err)
	}
	if err := w.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func fromHex(t testing.TB, s string) []byte {
	t.Helper()
	b, err := hex.DecodeString(s)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

// The v1 server messages (spec-protocolo-saida.md 5.2 to 5.8), one object each.
var textFrames = []struct{ name, text string }{
	{"welcome", `{"t":"welcome","userId":"writer","seq":0,"permissions":{"canWrite":true,"canEditOthers":false,"hideOthers":false},"features":["telemetry","hb"],"telemetry":{"sampled":true,"intervalS":30}}`},
	{"page", `{"t":"page","pageId":"pres-1/1","seq":7,"full":true,"complete":false,"elements":[` + e1JSON + `,` + e2JSON + `]}`},
	{"page empty", `{"t":"page","pageId":"pres-1/1","seq":0,"full":true,"complete":true,"elements":[]}`},
	{"elements", `{"t":"elements","pageId":"pres-1/2","seq":9,"by":"writer","elements":[` + e1JSON + `]}`},
	{"ack", `{"t":"ack","txId":"u9-41","seq":4820,"results":[{"id":"e1","status":"accepted","version":3},{"id":"e2","status":"rejected","reason":"stale-base","element":{"id":"e2","version":4}}]}`},
	{"ack refusal", `{"t":"ack","txId":"tx1","seq":0,"results":[{"id":"undefined","status":"rejected","reason":"too-many-changes"}]}`},
	{"previews", `{"t":"previews","pageId":"pres-1/1","previews":[{"by":"writer","element":` + e1JSON + `},{"by":"u2","element":{"id":"s2"}}]}`},
	{"previews stream items", `{"t":"previews","pageId":"p7","previews":[{"s":7,"k":1,"id":"s1","by":"u1","element":{"id":"s1"},"q":10},{"s":7,"from":57,"pts":[12,-3,9,4]},{"s":9,"set":{"x":120.5}},{"s":3,"end":1}]}`},
	{"preview v0", `{"t":"preview","pageId":"pres-1/1","element":{"id":"s1"},"by":"writer"}`},
	{"permissions", `{"t":"permissions","canWrite":false,"canEditOthers":false,"hideOthers":true}`},
	{"error", `{"t":"error","code":"protocol","message":"invalid JSON"}`},
	{"pong", `{"t":"pong","id":7,"ts":1700000000000.5}`},
	{"bye", `{"t":"bye","code":1012,"reason":"restart","retryAfterMs":2500}`},
	{"layer", `{"t":"layer","layer":"viewer","tickMs":120,"previewIntervalMs":250,"previewStreams":8,"reason":"no-write-access"}`},
	{"seq", `{"t":"seq","pageId":"p7","seq":4833}`},
	{"no t", `{"x":1}`},
	{"empty object", `{}`},
	{"whitespace around", " \n{\"t\":\"seq\",\"pageId\":\"p7\",\"seq\":1}\n"},
}

func TestDecodeTextFrames(t *testing.T) {
	for _, c := range textFrames {
		t.Run(c.name, func(t *testing.T) {
			items, err := DecodeServerFrame([]byte(c.text), false)
			if err != nil {
				t.Fatalf("decode: %v", err)
			}
			if len(items) != 1 {
				t.Fatalf("%d items, want 1", len(items))
			}
			sameJSON(t, "item", items[0], decodeJSON(t, c.text))
		})
	}
}

// batchEnvelope(items, ts) of src/tick/packet.ts for four v1 texts, and for none.
var batchItems = []string{
	`{"t":"page","pageId":"p7","seq":4819,"full":true,"complete":false,"elements":[]}`,
	`{"t":"elements","pageId":"p7","seq":4820,"by":"u9","elements":[` + e1JSON + `]}`,
	`{"t":"ack","txId":"u9-41","seq":4820,"results":[{"id":"e1","status":"accepted","version":3}]}`,
	`{"t":"seq","pageId":"p7","seq":4820}`,
}

const (
	batchText      = `{"t":"batch","ts":1700000000123,"items":[{"t":"page","pageId":"p7","seq":4819,"full":true,"complete":false,"elements":[]},{"t":"elements","pageId":"p7","seq":4820,"by":"u9","elements":[` + e1JSON + `]},{"t":"ack","txId":"u9-41","seq":4820,"results":[{"id":"e1","status":"accepted","version":3}]},{"t":"seq","pageId":"p7","seq":4820}]}`
	batchEmptyText = `{"t":"batch","ts":7,"items":[]}`
)

func TestDecodeBatch(t *testing.T) {
	items, err := DecodeServerFrame([]byte(batchText), false)
	if err != nil {
		t.Fatalf("decode: %v", err)
	}
	if len(items) != len(batchItems) {
		t.Fatalf("%d items, want %d", len(items), len(batchItems))
	}
	for i, text := range batchItems {
		sameJSON(t, "item "+strconv.Itoa(i), items[i], decodeJSON(t, text))
	}
	empty, err := DecodeServerFrame([]byte(batchEmptyText), false)
	if err != nil || len(empty) != 0 {
		t.Errorf("empty envelope: %d items, err %v", len(empty), err)
	}
	// One item is itself an envelope: it is returned as it is, not flattened.
	nested, err := DecodeServerFrame([]byte(`{"t":"batch","ts":1,"items":[`+batchEmptyText+`]}`), false)
	if err != nil || len(nested) != 1 || nested[0]["t"] != "batch" {
		t.Errorf("nested envelope: %v, err %v", nested, err)
	}
}

// jsonFrame and deflateFrameSync of src/compress/frames.ts for four texts: the deflated form is
// chosen only when it is smaller, so the two short texts come back as 0x00 frames.
var binaryFrames = []struct {
	text          string
	jsonHex       string
	deflateHex    string
	deflatePrefix byte
}{
	{
		text:          `{"t":"ack","txId":"w-1","seq":7,"results":[]}`,
		jsonHex:       "007b2274223a2261636b222c2274784964223a22772d31222c22736571223a372c22726573756c7473223a5b5d7d",
		deflateHex:    "007b2274223a2261636b222c2274784964223a22772d31222c22736571223a372c22726573756c7473223a5b5d7d",
		deflatePrefix: 0,
	},
	{
		text:          `{"t":"elements","pageId":"pres-1/1","seq":9,"by":"writer","elements":[` + e1JSON + `,` + e2JSON + `,` + e1JSON + `,` + e2JSON + `]}`,
		jsonHex:       "007b2274223a22656c656d656e7473222c22706167654964223a22707265732d312f31222c22736571223a392c226279223a22777269746572222c22656c656d656e7473223a5b7b22637573746f6d44617461223a7b22626262223a7b22637265617465644279223a22777269746572222c22706167654964223a22707265732d312f31227d7d2c226964223a226531222c22696e646578223a226130222c22697344656c65746564223a66616c73652c2274797065223a2272656374616e676c65222c2276657273696f6e223a312c2276657273696f6e4e6f6e6365223a313030302c2278223a302e352c2279223a2d337d2c7b22637573746f6d44617461223a7b22626262223a7b22637265617465644279223a22777269746572222c22706167654964223a22707265732d312f31227d7d2c226964223a226532222c22696e646578223a6e756c6c2c22697344656c65746564223a66616c73652c226f706163697479223a3130302c22706f696e7473223a5b5b302c305d2c5b312e32352c325d5d2c2274657874223a22636166c3a9205c22715c22205c5c205c6e203c623e26616d703b3c2f623e20f09f9880205c7530303031222c2274797065223a2272656374616e676c65222c2276657273696f6e223a312c2276657273696f6e4e6f6e6365223a313030302c2278223a302e352c2279223a2d337d2c7b22637573746f6d44617461223a7b22626262223a7b22637265617465644279223a22777269746572222c22706167654964223a22707265732d312f31227d7d2c226964223a226531222c22696e646578223a226130222c22697344656c65746564223a66616c73652c2274797065223a2272656374616e676c65222c2276657273696f6e223a312c2276657273696f6e4e6f6e6365223a313030302c2278223a302e352c2279223a2d337d2c7b22637573746f6d44617461223a7b22626262223a7b22637265617465644279223a22777269746572222c22706167654964223a22707265732d312f31227d7d2c226964223a226532222c22696e646578223a6e756c6c2c22697344656c65746564223a66616c73652c226f706163697479223a3130302c22706f696e7473223a5b5b302c305d2c5b312e32352c325d5d2c2274657874223a22636166c3a9205c22715c22205c5c205c6e203c623e26616d703b3c2f623e20f09f9880205c7530303031222c2274797065223a2272656374616e676c65222c2276657273696f6e223a312c2276657273696f6e4e6f6e6365223a313030302c2278223a302e352c2279223a2d337d5d7d",
		deflateHex:    "01ed91314ec3401444af624d41f593ac8d52f08952a034345cc076b1b67f224bf6daf1aec196658963d051730e2ec411d052102128514441f5e717a3799a99e0c0904a6a31ce82d0ea83dc1660b49dd845b80a41b072045f11b2118c87ae74d2814e268e27e4bd754dbdd34e83276459e64fde897652dc7cb17d0f986742e923c58795a690010cadfc637752899302bcd79515821b5b01a393dc6973a804847be96cd91870f8a9ef1a930b38544a1106b05aae0923787139d36fc1462758d357d54fb04dabf3d28d1f2084b6297dc71cc78a544a71b88cd614a529c1c9e067c8f5fef52548704c102449909860936d2f74dd5e6f56d936787b7e7a0c925e29e57bfa3b45fcaf76c6d5d2f91d",
		deflatePrefix: 1,
	},
	{
		text:          `{"t":"previews","pageId":"prés/1","previews":[{"by":"Zoë 😀","element":` + e2JSON + `}]}`,
		jsonHex:       "007b2274223a227072657669657773222c22706167654964223a227072c3a9732f31222c227072657669657773223a5b7b226279223a225a6fc3ab20f09f9880222c22656c656d656e74223a7b22637573746f6d44617461223a7b22626262223a7b22637265617465644279223a22777269746572222c22706167654964223a22707265732d312f31227d7d2c226964223a226532222c22696e646578223a6e756c6c2c22697344656c65746564223a66616c73652c226f706163697479223a3130302c22706f696e7473223a5b5b302c305d2c5b312e32352c325d5d2c2274657874223a22636166c3a9205c22715c22205c5c205c6e203c623e26616d703b3c2f623e20f09f9880205c7530303031222c2274797065223a2272656374616e676c65222c2276657273696f6e223a312c2276657273696f6e4e6f6e6365223a313030302c2278223a302e352c2279223a2d337d7d5d7d",
		deflateHex:    "01558f316e83401045af827e916a6c1622371bcb85e5264d0e10a058606cadb42c845d6c1042ca31d2a5b6720c2e942344202552ba99371a3dbd111e124dcb57cd370742a32efc5cae6cbebb305ad0ef552623f20112aff5fc157c7f7ebc83c0862bb61e7244d1395f5727e5d5b2e579bec29695e7f2b8fcdd5aedb9fd6f61b789c208d344d08b976310b42db987b49d3104ed4e6cd873097956c631a16e54a1fd00190941686a6dbd834c124122a324dac63b8ab38ce0b95ff20a759eef418ab714419a06a90df6f9e14155cdd33ecc0f6b4890764288a5d60f0d43a2e5c22b7b310cc2955ba76b0b19fdcd2fb52d78f50b420f29b63bc200b9799ca66cfa01",
		deflatePrefix: 1,
	},
	{
		text:          `{}`,
		jsonHex:       "007b7d",
		deflateHex:    "007b7d",
		deflatePrefix: 0,
	},
}

func TestDecodeBinaryFrames(t *testing.T) {
	for i, c := range binaryFrames {
		t.Run(strconv.Itoa(i), func(t *testing.T) {
			want := decodeJSON(t, c.text)
			jsonFrame := fromHex(t, c.jsonHex)
			if jsonFrame[0] != 0x00 || string(jsonFrame[1:]) != c.text {
				t.Fatalf("fixture: the 0x00 frame is not the text")
			}
			items, err := DecodeServerFrame(jsonFrame, true)
			if err != nil || len(items) != 1 {
				t.Fatalf("0x00 frame: %d items, err %v", len(items), err)
			}
			sameJSON(t, "0x00 frame", items[0], want)
			deflated := fromHex(t, c.deflateHex)
			if deflated[0] != c.deflatePrefix {
				t.Fatalf("fixture: prefix %#x, want %#x", deflated[0], c.deflatePrefix)
			}
			items, err = DecodeServerFrame(deflated, true)
			if err != nil || len(items) != 1 {
				t.Fatalf("Node deflate frame: %d items, err %v", len(items), err)
			}
			sameJSON(t, "Node deflate frame", items[0], want)
			// A deflate stream written by Go decodes the same way (any RFC 1951 stream is a frame).
			own := append([]byte{0x01}, deflateRaw(t, []byte(c.text))...)
			items, err = DecodeServerFrame(own, true)
			if err != nil || len(items) != 1 {
				t.Fatalf("Go deflate frame: %d items, err %v", len(items), err)
			}
			sameJSON(t, "Go deflate frame", items[0], want)
		})
	}
	// A deflated batch envelope gives its items.
	items, err := DecodeServerFrame(append([]byte{0x01}, deflateRaw(t, []byte(batchText))...), true)
	if err != nil || len(items) != len(batchItems) {
		t.Errorf("deflated envelope: %d items, err %v", len(items), err)
	}
}

func TestDecodeErrors(t *testing.T) {
	cases := []struct {
		name   string
		data   []byte
		binary bool
	}{
		{"empty text", []byte(""), false},
		{"text array", []byte("[]"), false},
		{"text array of objects", []byte(`[{"t":"seq"}]`), false},
		{"text number", []byte("5"), false},
		{"text string", []byte(`"x"`), false},
		{"text null", []byte("null"), false},
		{"text truncated", []byte(`{"t":`), false},
		{"text trailing garbage", []byte(`{"t":"seq"} x`), false},
		{"text two objects", []byte(`{"t":"seq"}{"t":"seq"}`), false},
		{"text with a prefix byte", []byte("\x00{}"), false},
		{"batch without items", []byte(`{"t":"batch","ts":1}`), false},
		{"batch items null", []byte(`{"t":"batch","ts":1,"items":null}`), false},
		{"batch items object", []byte(`{"t":"batch","ts":1,"items":{}}`), false},
		{"batch item number", []byte(`{"t":"batch","ts":1,"items":[1]}`), false},
		{"batch item null", []byte(`{"t":"batch","ts":1,"items":[{"t":"seq"},null]}`), false},
		{"batch item array", []byte(`{"t":"batch","ts":1,"items":[[]]}`), false},
		{"binary empty", []byte{}, true},
		{"binary reserved 0x02", []byte{0x02}, true},
		{"binary reserved 0x02 with JSON", []byte("\x02{}"), true},
		{"binary reserved 0x0f", []byte("\x0f{}"), true},
		{"binary reserved 0xff", []byte{0xff}, true},
		{"binary text without prefix", []byte("{}"), true},
		{"binary 0x00 invalid JSON", []byte("\x00{\"t\":"), true},
		{"binary 0x00 empty", []byte{0x00}, true},
		{"binary 0x00 array", []byte("\x00[]"), true},
		{"binary 0x01 only the prefix", []byte{0x01}, true},
		{"binary 0x01 truncated stream", []byte{0x01, 0x00, 0x01, 0x02}, true},
		{"binary 0x01 not a stream", []byte("\x01{}"), true},
		{"binary 0x01 valid stream of an array", append([]byte{0x01}, deflateRaw(t, []byte("[]"))...), true},
		{"binary 0x01 valid stream of nothing", append([]byte{0x01}, deflateRaw(t, nil)...), true},
		// encoding/json refuses nesting deeper than 10000 (JSON.parse takes it): a declared deviation.
		{"text nesting over 10000", []byte(`{"t":"seq","x":` + strings.Repeat("[", 10001) + strings.Repeat("]", 10001) + `}`), false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			items, err := DecodeServerFrame(c.data, c.binary)
			if err == nil {
				t.Errorf("decoded %q (binary %v) as %v, want an error", c.data, c.binary, items)
			}
		})
	}
}

type encodeCase struct {
	name      string
	kind      string
	meta      map[string]any
	elements  []string
	want      string
	byteExact bool
}

var encodeCases = []encodeCase{
	{"page two elements", "page", map[string]any{"pageId": "pres-1/1", "seq": int64(7), "full": true, "complete": false}, []string{e1JSON, e2JSON},
		`{"t":"page","pageId":"pres-1/1","seq":7,"full":true,"complete":false,"elements":[` + e1JSON + `,` + e2JSON + `]}`, true},
	{"page empty", "page", map[string]any{"pageId": "pres-1/1", "seq": int64(0), "full": true, "complete": true}, nil,
		`{"t":"page","pageId":"pres-1/1","seq":0,"full":true,"complete":true,"elements":[]}`, true},
	// e3's keys are in Excalidraw order, so only the JSON value is compared.
	{"page catch-up with a tombstone", "page", map[string]any{"pageId": "pres-1/1", "seq": int64(12), "full": false, "complete": true}, []string{e3JSON},
		`{"t":"page","pageId":"pres-1/1","seq":12,"full":false,"complete":true,"elements":[` + e3JSON + `]}`, false},
	{"elements one", "elements", map[string]any{"pageId": "pres-1/2", "seq": int64(9), "by": "writer"}, []string{e1JSON},
		`{"t":"elements","pageId":"pres-1/2","seq":9,"by":"writer","elements":[` + e1JSON + `]}`, true},
	{"elements three with escapes in the head", "elements", map[string]any{"pageId": `prés "1"/2`, "seq": int64(1), "by": "u<&>"}, []string{e1JSON, e3JSON, e2JSON},
		`{"t":"elements","pageId":"prés \"1\"/2","seq":1,"by":"u<&>","elements":[` + e1JSON + `,` + e3JSON + `,` + e2JSON + `]}`, false},
	{"elements empty", "elements", map[string]any{"pageId": "pres-1/1", "seq": int64(2), "by": "writer"}, nil,
		`{"t":"elements","pageId":"pres-1/1","seq":2,"by":"writer","elements":[]}`, true},
	// Quotes, < > & in the head stay as JSON.stringify writes them (no HTML escaping).
	{"elements two with escapes in the head", "elements", map[string]any{"pageId": `prés "1"/2`, "seq": int64(1), "by": "u<&>"}, []string{e1JSON, e2JSON},
		`{"t":"elements","pageId":"prés \"1\"/2","seq":1,"by":"u<&>","elements":[` + e1JSON + `,` + e2JSON + `]}`, true},
	// JSON.stringify writes U+2028 literally and Go escapes it: the same JSON value, not the same bytes.
	{"page with a line separator in the head", "page", map[string]any{"pageId": "p /1", "seq": int64(3), "full": false, "complete": true}, []string{e2JSON},
		"{\"t\":\"page\",\"pageId\":\"p /1\",\"seq\":3,\"full\":false,\"complete\":true,\"elements\":[" + e2JSON + "]}", false},
	{"elements with a large seq and a non ASCII author", "elements", map[string]any{"pageId": "pres-1/1", "seq": int64(9007199254740992), "by": "Zoë 😀"}, []string{e1JSON},
		`{"t":"elements","pageId":"pres-1/1","seq":9007199254740992,"by":"Zoë 😀","elements":[` + e1JSON + `]}`, true},
	{"other kind and head", "poll", map[string]any{"pageId": "pres-1/1", "pollId": "poll-1", "n": int64(3)}, []string{e3JSON, e1JSON},
		`{"t":"poll","pageId":"pres-1/1","pollId":"poll-1","n":3,"elements":[` + e3JSON + `,` + e1JSON + `]}`, false},
}

func storedList(t testing.TB, texts []string) []model.Stored {
	t.Helper()
	out := make([]model.Stored, 0, len(texts))
	for i, text := range texts {
		out = append(out, stored(t, text, int64(i+1)))
	}
	return out
}

func TestEncodeElements(t *testing.T) {
	for _, c := range encodeCases {
		t.Run(c.name, func(t *testing.T) {
			got := EncodeElements(c.kind, c.meta, storedList(t, c.elements))
			if !json.Valid(got) {
				t.Fatalf("not JSON: %s", got)
			}
			sameJSON(t, "frame", decodeJSON(t, string(got)), decodeJSON(t, c.want))
			if c.byteExact && string(got) != c.want {
				t.Errorf("bytes\n got: %s\nwant: %s", got, c.want)
			}
			if !bytes.HasPrefix(got, []byte(`{"t":`+strconv.Quote(c.kind)+`,`)) {
				t.Errorf("the head does not start with t: %s", got)
			}
			if bytes.Contains(got, []byte(`\u003c`)) || bytes.Contains(got, []byte(`\u0026`)) {
				t.Errorf("HTML escaping is on: %s", got)
			}
		})
	}
}

// An element list survives EncodeElements and DecodeServerFrame, as a text and as both binary forms.
func TestEncodeDecodeRoundtrip(t *testing.T) {
	for _, c := range encodeCases {
		t.Run(c.name, func(t *testing.T) {
			list := storedList(t, c.elements)
			frame := EncodeElements(c.kind, c.meta, list)
			wantElements := make([]any, 0, len(list))
			for _, s := range list {
				wantElements = append(wantElements, s.Element)
			}
			check := func(form string, items []map[string]any, err error) {
				t.Helper()
				if err != nil || len(items) != 1 {
					t.Fatalf("%s: %d items, err %v", form, len(items), err)
				}
				item := items[0]
				if item["t"] != c.kind {
					t.Errorf("%s: t = %v, want %q", form, item["t"], c.kind)
				}
				sameJSON(t, form+" elements", item["elements"], wantElements)
				for k, v := range c.meta {
					sameJSON(t, form+" head "+k, item[k], v)
				}
				if len(item) != len(c.meta)+2 {
					t.Errorf("%s: %d keys, want %d", form, len(item), len(c.meta)+2)
				}
			}
			items, err := DecodeServerFrame(frame, false)
			check("text", items, err)
			items, err = DecodeServerFrame(append([]byte{0x00}, frame...), true)
			check("0x00", items, err)
			items, err = DecodeServerFrame(append([]byte{0x01}, deflateRaw(t, frame)...), true)
			check("0x01", items, err)
		})
	}
}

// The encoder never reads the stored metadata or reorders the list; every element goes out once,
// in list order, with duplicates kept.
func TestEncodeElementsOrder(t *testing.T) {
	a := stored(t, `{"id":"a"}`, 5)
	b := stored(t, `{"id":"b"}`, 3)
	b.PageID, b.CreatedBy, b.UpdatedBy = "other/1", "x", "y"
	got := EncodeElements("elements", map[string]any{"pageId": "p/1", "seq": int64(5), "by": "u"}, []model.Stored{b, a, b})
	want := `{"t":"elements","pageId":"p/1","seq":5,"by":"u","elements":[{"id":"b"},{"id":"a"},{"id":"b"}]}`
	if string(got) != want {
		t.Errorf("\n got: %s\nwant: %s", got, want)
	}
	items, err := DecodeServerFrame(got, false)
	if err != nil || len(items) != 1 {
		t.Fatalf("decode: %v %v", items, err)
	}
	list, ok := items[0]["elements"].([]any)
	if !ok {
		t.Fatalf("elements is %T", items[0]["elements"])
	}
	ids := []string{}
	for _, e := range list {
		m, _ := e.(map[string]any)
		id, _ := m["id"].(string)
		ids = append(ids, id)
	}
	if !reflect.DeepEqual(ids, []string{"b", "a", "b"}) {
		t.Errorf("ids %v", ids)
	}
}

func TestJSONFrame(t *testing.T) {
	for i, c := range binaryFrames {
		if got := hex.EncodeToString(JSONFrame([]byte(c.text))); got != c.jsonHex {
			t.Errorf("%d: JSONFrame\n got: %s\nwant: %s", i, got, c.jsonHex)
		}
	}
}

// DeflateFrame keeps Node's pick (0x01 only when smaller) and its frames inflate to the text; the
// deflated bytes themselves are those of compress/flate, not zlib.
func TestDeflateFrame(t *testing.T) {
	check := func(name, text string, wantPrefix byte) {
		t.Helper()
		frame, err := DeflateFrame([]byte(text), DefaultDeflateLevel)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if frame[0] != wantPrefix {
			t.Errorf("%s: prefix %#x, want %#x", name, frame[0], wantPrefix)
		}
		switch frame[0] {
		case PrefixJSON:
			if string(frame[1:]) != text {
				t.Errorf("%s: the 0x00 frame is not the text", name)
			}
		case PrefixDeflate:
			if len(frame)-1 >= len(text) {
				t.Errorf("%s: 0x01 frame of %d bytes for a text of %d", name, len(frame)-1, len(text))
			}
			inflated, err := inflate(frame[1:], MaxInflatedBytes)
			if err != nil || string(inflated) != text {
				t.Errorf("%s: inflates to %q, err %v", name, inflated, err)
			}
		}
	}
	// The prefixes Node chose for the same texts (binaryFrames).
	for i, c := range binaryFrames {
		check("binaryFrames "+strconv.Itoa(i), c.text, c.deflatePrefix)
	}
	check("long repetitive", strings.Repeat(`{"t":"seq","pageId":"p7","seq":4833}`, 60), PrefixDeflate)
	check("empty", "", PrefixJSON)
	// Declared divergence: Node sends this 36 byte text as 0x01 (35 bytes of zlib level 1,
	// ab562a51b2522a4e2d54d2512a484c4ff54c51b2522a3057d2018b599958181bd70200); compress/flate
	// only Huffman codes inputs under 128 bytes, which is not smaller, so it goes out as 0x00.
	check("short text Node deflates", `{"t":"seq","pageId":"p7","seq":4833}`, PrefixJSON)
	if _, err := DeflateFrame([]byte("{}"), 42); err == nil {
		t.Error("level 42: no error")
	}
}

func TestBatchEnvelope(t *testing.T) {
	items := make([][]byte, len(batchItems))
	for i, s := range batchItems {
		items[i] = []byte(s)
	}
	if got := string(BatchEnvelope(items, 1700000000123)); got != batchText {
		t.Errorf("BatchEnvelope\n got: %s\nwant: %s", got, batchText)
	}
	if got := string(BatchEnvelope(nil, 7)); got != batchEmptyText {
		t.Errorf("empty BatchEnvelope: %s, want %s", got, batchEmptyText)
	}
}

// A 0x01 frame inflates to at most MaxInflatedBytes: a stream of a longer text is refused before
// its JSON is read.
func TestInflateLimit(t *testing.T) {
	const n = 1 << 20
	payload := deflateRaw(t, make([]byte, n))
	if text, err := inflate(payload, n); err != nil || len(text) != n {
		t.Errorf("at the limit: %d bytes, err %v", len(text), err)
	}
	if _, err := inflate(payload, n-1); err == nil {
		t.Error("over the limit: no error")
	}
	if MaxInflatedBytes < 75<<20 {
		t.Errorf("MaxInflatedBytes %d is below the largest page answer of the default limits", MaxInflatedBytes)
	}
}
