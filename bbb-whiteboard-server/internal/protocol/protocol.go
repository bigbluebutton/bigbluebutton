// Package protocol decodes and validates the client messages of the whiteboard protocol v1 and its
// capability messages, with the checks, their order and the error answers of
// bbb-whiteboard-server/src/ws/connection.ts. Connection state (the hello first rule, granted
// capabilities, subscriptions, rate limits) is not decided here.
package protocol

import (
	"bytes"
	"encoding/json"
	"math"

	"bbb-whiteboard-server/internal/model"
)

// Limits are the configured bounds the decoder applies (config limits of the Node server).
type Limits struct {
	MaxChangesPerCommit int
}

// ProtocolError is the {t:"error",code,message} frame connection.ts answers with.
type ProtocolError struct {
	Code, Message string
}

func (e *ProtocolError) Error() string { return e.Code + ": " + e.Message }

var (
	// ErrBinaryFrame answers a binary frame (the ws message handler).
	ErrBinaryFrame = &ProtocolError{Code: "protocol", Message: "binary frames are not supported"}
	// ErrHelloFirst answers anything but a hello before the hello.
	ErrHelloFirst = &ProtocolError{Code: "protocol", Message: "hello first"}
	// ErrInvalidJSON answers a text that is not JSON; it is the only answer that comes before the
	// hello first rule.
	ErrInvalidJSON = &ProtocolError{Code: "protocol", Message: "invalid JSON"}

	errProtocolVersion = &ProtocolError{Code: "protocol", Message: "protocol 1 required"}
	errClientID        = &ProtocolError{Code: "protocol", Message: "clientId required"}
	errTxID            = &ProtocolError{Code: "protocol", Message: "txId required"}
	errChanges         = &ProtocolError{Code: "protocol", Message: "changes required"}
	errInvalidPage     = &ProtocolError{Code: "invalid-page", Message: "invalid pageId"}
)

// ClientMessage is one decoded client message; only the fields of its type T are set. With a
// decoding error only T is set (see DecodeClientMessage).
type ClientMessage struct {
	T string

	// hello. Features are the string entries of features, in order; HasFeatures tells that features
	// was an array (not a legacy client).
	ClientID    string
	HasFeatures bool
	Features    []string

	// subscribe (PageID also of commit, clearPage, preview, previewResync, view, unsubscribe).
	// SinceSeq is set only for a number at or above 0, as sent.
	PageID      string
	HasSinceSeq bool
	SinceSeq    json.Number

	// commit and clearPage. A change that is not a JSON object has Raw nil. TooManyChanges: more
	// changes than Limits.MaxChangesPerCommit, answered with a refusal ack.
	TxID           string
	Changes        []model.Change
	TooManyChanges bool

	// preview: Form is "element", "delta", "set" or "end".
	Form    string
	Element map[string]any
	ID      string
	From    int64
	Pts     []int64
	Set     map[string]any

	// previewResync
	S int64

	// view
	Visible bool

	// ping: PingID is a string or a json.Number, both as sent. The pong is written by EncodePong, which
	// writes the numbers as JSON.stringify does (1e400 is null, -0 is 0, 1.0 is 1).
	PingID any
	TS     json.Number

	// stats
	Stats *ClientStats

	// Dropped: well formed JSON that connection.ts ignores without an answer.
	Dropped bool
}

// ClientStats is a telemetry report that passed validateStats of src/client-stats.ts.
type ClientStats struct {
	Apply, Delivery       map[string]HistogramCounts
	RTT                   *HistogramCounts
	Longtasks, Reconnects int64
	Previews              PreviewCounts
}

// HistogramCounts are the counts per bucket (plus overflow) and the sum in seconds.
type HistogramCounts struct {
	Counts []int64
	Sum    float64
}

// PreviewCounts are the previews counters of a report.
type PreviewCounts struct {
	Applied, Dropped int64
}

const (
	protocolVersion = 1
	maxIDLength     = 64
	// CLIENT_BUCKETS of src/metrics.ts has 11 bounds, plus the overflow bucket.
	histogramBuckets = 12
	maxPerBucket     = 10000
	maxPerCounter    = maxPerBucket * histogramBuckets
)

var clientParts = map[string]bool{"page": true, "elements": true, "previews": true, "ack": true}

// parse is JSON.parse: one JSON value, whitespace around it, numbers kept as their text.
func parse(data []byte) (any, bool) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, false
	}
	for _, c := range data[dec.InputOffset():] {
		if c != ' ' && c != '\t' && c != '\n' && c != '\r' {
			return nil, false
		}
	}
	return v, true
}

// DecodeClientMessage decodes one text frame of a client. The error is the answer connection.ts
// sends for it; a message it ignores silently comes back with Dropped set. With an error other than
// ErrInvalidJSON the message still carries T (the t of the JSON when it is a string, else empty):
// connection.ts answers "hello first" to anything but a hello before the hello, a malformed message
// included, and only then validates by type.
func DecodeClientMessage(data []byte, limits Limits) (ClientMessage, *ProtocolError) {
	v, ok := parse(data)
	if !ok {
		return ClientMessage{}, ErrInvalidJSON
	}
	// JSON that is not an object has no t (msg.t is undefined). A non-object value has no t; answered
	// here the same as every other non-object.
	msg, _ := v.(map[string]any)
	t, present := msg["t"]
	typ, _ := t.(string)
	switch typ {
	case "hello":
		return decodeHello(msg)
	case "subscribe":
		return decodeSubscribe(msg)
	case "commit":
		return decodeCommit(msg, limits)
	case "clearPage":
		return decodeClearPage(msg)
	case "preview":
		return decodePreview(msg), nil
	case "previewResync":
		return decodePreviewResync(msg), nil
	case "view":
		return decodeView(msg), nil
	case "unsubscribe":
		return decodeUnsubscribe(msg), nil
	case "hb":
		return ClientMessage{T: "hb"}, nil
	case "ping":
		return decodePing(msg), nil
	case "stats":
		return decodeStats(msg), nil
	}
	text := "undefined"
	if present {
		text = jsString(t)
	}
	return ClientMessage{T: typ}, &ProtocolError{Code: "unknown-message", Message: "unknown message type " + text}
}

// validID is the txId and clientId check: a string of 1 to 64 UTF-16 code units.
func validID(v any) (string, bool) {
	s, ok := v.(string)
	if !ok || s == "" {
		return "", false
	}
	return s, utf16Len(s) <= maxIDLength
}

// pageIDOf is the pageId of a message that must pass ValidPageID.
func pageIDOf(msg map[string]any) (string, bool) {
	s, ok := msg["pageId"].(string)
	if !ok || !ValidPageID(s) {
		return "", false
	}
	return s, true
}

func decodeHello(msg map[string]any) (ClientMessage, *ProtocolError) {
	// msg.protocol !== 1: only a number equal to 1 (1.0 and 1e0 are 1).
	n, ok := msg["protocol"].(json.Number)
	if !ok || toFloat(n) != protocolVersion {
		return ClientMessage{T: "hello"}, errProtocolVersion
	}
	clientID, ok := validID(msg["clientId"])
	if !ok {
		return ClientMessage{T: "hello"}, errClientID
	}
	m := ClientMessage{T: "hello", ClientID: clientID}
	if list, ok := msg["features"].([]any); ok {
		m.HasFeatures = true
		m.Features = make([]string, 0, len(list))
		for _, f := range list {
			if s, ok := f.(string); ok {
				m.Features = append(m.Features, s)
			}
		}
	}
	return m, nil
}

func decodeSubscribe(msg map[string]any) (ClientMessage, *ProtocolError) {
	pageID, ok := pageIDOf(msg)
	if !ok {
		return ClientMessage{T: "subscribe"}, errInvalidPage
	}
	m := ClientMessage{T: "subscribe", PageID: pageID}
	// typeof sinceSeq === 'number' && sinceSeq >= 0; anything else is a full page.
	if n, ok := msg["sinceSeq"].(json.Number); ok && toFloat(n) >= 0 {
		m.HasSinceSeq = true
		m.SinceSeq = n
	}
	return m, nil
}

func decodeCommit(msg map[string]any, limits Limits) (ClientMessage, *ProtocolError) {
	txID, ok := validID(msg["txId"])
	if !ok {
		return ClientMessage{T: "commit"}, errTxID
	}
	pageID, ok := pageIDOf(msg)
	if !ok {
		return ClientMessage{T: "commit"}, errInvalidPage
	}
	list, ok := msg["changes"].([]any)
	if !ok || len(list) == 0 {
		return ClientMessage{T: "commit"}, errChanges
	}
	changes := make([]model.Change, len(list))
	for i, c := range list {
		raw, _ := c.(map[string]any)
		changes[i] = model.Change{Raw: raw}
	}
	return ClientMessage{T: "commit", TxID: txID, PageID: pageID, Changes: changes, TooManyChanges: len(list) > limits.MaxChangesPerCommit}, nil
}

func decodeClearPage(msg map[string]any) (ClientMessage, *ProtocolError) {
	txID, ok := validID(msg["txId"])
	if !ok {
		return ClientMessage{T: "clearPage"}, errTxID
	}
	pageID, ok := pageIDOf(msg)
	if !ok {
		return ClientMessage{T: "clearPage"}, errInvalidPage
	}
	return ClientMessage{T: "clearPage", TxID: txID, PageID: pageID}, nil
}

// decodePreview follows onPreview and onStreamPreview: a present element decides alone, then the
// stream forms by id: end, pts (with from), set.
func decodePreview(msg map[string]any) ClientMessage {
	dropped := ClientMessage{T: "preview", Dropped: true}
	pageID, ok := msg["pageId"].(string)
	if !ok {
		return dropped
	}
	if element, present := msg["element"]; present {
		e, ok := element.(map[string]any)
		if !ok {
			return dropped
		}
		if _, ok := e["id"].(string); !ok {
			return dropped
		}
		return ClientMessage{T: "preview", PageID: pageID, Form: "element", Element: e}
	}
	id, ok := msg["id"].(string)
	if !ok {
		return dropped
	}
	if end, _ := msg["end"].(bool); end {
		return ClientMessage{T: "preview", PageID: pageID, Form: "end", ID: id}
	}
	if pts, present := msg["pts"]; present {
		from, ok := isSafeInteger(msg["from"])
		list, isList := pts.([]any)
		if !ok || from < 0 || !isList || len(list)%2 != 0 {
			return dropped
		}
		deltas := make([]int64, len(list))
		for i, d := range list {
			if deltas[i], ok = isSafeInteger(d); !ok {
				return dropped
			}
		}
		return ClientMessage{T: "preview", PageID: pageID, Form: "delta", ID: id, From: from, Pts: deltas}
	}
	if set, ok := msg["set"].(map[string]any); ok {
		return ClientMessage{T: "preview", PageID: pageID, Form: "set", ID: id, Set: set}
	}
	return dropped
}

func decodePreviewResync(msg map[string]any) ClientMessage {
	pageID, ok := msg["pageId"].(string)
	s, isSafe := isSafeInteger(msg["s"])
	if !ok || !isSafe {
		return ClientMessage{T: "previewResync", Dropped: true}
	}
	return ClientMessage{T: "previewResync", PageID: pageID, S: s}
}

func decodeView(msg map[string]any) ClientMessage {
	pageID, ok := msg["pageId"].(string)
	visible, isBool := msg["visible"].(bool)
	if !ok || !isBool {
		return ClientMessage{T: "view", Dropped: true}
	}
	return ClientMessage{T: "view", PageID: pageID, Visible: visible}
}

func decodeUnsubscribe(msg map[string]any) ClientMessage {
	pageID, ok := msg["pageId"].(string)
	if !ok {
		return ClientMessage{T: "unsubscribe", Dropped: true}
	}
	return ClientMessage{T: "unsubscribe", PageID: pageID}
}

func decodePing(msg map[string]any) ClientMessage {
	dropped := ClientMessage{T: "ping", Dropped: true}
	var id any
	switch x := msg["id"].(type) {
	case string:
		if utf16Len(x) > maxIDLength {
			return dropped
		}
		id = x
	case json.Number:
		id = x
	default:
		return dropped
	}
	ts, ok := msg["ts"].(json.Number)
	if !ok {
		return dropped
	}
	return ClientMessage{T: "ping", PingID: id, TS: ts}
}

// decodeStats is validateStats of src/client-stats.ts (the reason of a refusal is only a metric label).
func decodeStats(msg map[string]any) ClientMessage {
	dropped := ClientMessage{T: "stats", Dropped: true}
	apply, ok := byPart(msg["apply"])
	if !ok {
		return dropped
	}
	stats := &ClientStats{Apply: apply}
	if v, present := msg["delivery"]; present {
		if stats.Delivery, ok = byPart(v); !ok {
			return dropped
		}
	}
	if v, present := msg["rtt"]; present {
		h, ok := histogram(v)
		if !ok {
			return dropped
		}
		stats.RTT = &h
	}
	if stats.Longtasks, ok = isCount(msg["longtasks"], maxPerCounter); !ok {
		return dropped
	}
	if stats.Reconnects, ok = isCount(msg["reconnects"], maxPerCounter); !ok {
		return dropped
	}
	previews, ok := msg["previews"].(map[string]any)
	if !ok {
		return dropped
	}
	if stats.Previews.Applied, ok = isCount(previews["applied"], maxPerCounter); !ok {
		return dropped
	}
	if stats.Previews.Dropped, ok = isCount(previews["dropped"], maxPerCounter); !ok {
		return dropped
	}
	return ClientMessage{T: "stats", Stats: stats}
}

func byPart(v any) (map[string]HistogramCounts, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return nil, false
	}
	out := make(map[string]HistogramCounts, len(m))
	for part, h := range m {
		if !clientParts[part] {
			return nil, false
		}
		parsed, ok := histogram(h)
		if !ok {
			return nil, false
		}
		out[part] = parsed
	}
	return out, true
}

func histogram(v any) (HistogramCounts, bool) {
	m, ok := v.(map[string]any)
	if !ok {
		return HistogramCounts{}, false
	}
	list, ok := m["counts"].([]any)
	if !ok || len(list) != histogramBuckets {
		return HistogramCounts{}, false
	}
	counts := make([]int64, len(list))
	for i, c := range list {
		if counts[i], ok = isCount(c, maxPerBucket); !ok {
			return HistogramCounts{}, false
		}
	}
	n, ok := m["sum"].(json.Number)
	if !ok {
		return HistogramCounts{}, false
	}
	sum := toFloat(n)
	// typeof sum === 'number' && Number.isFinite(sum) && sum >= 0 (NaN fails the comparison).
	if !(sum >= 0) || math.IsInf(sum, 1) {
		return HistogramCounts{}, false
	}
	return HistogramCounts{Counts: counts, Sum: sum}, true
}

// ValidPageID is the check of a page id: 1 to 100 of [A-Za-z0-9._-], the opaque page id of
// BigBlueButton (a UUID), optionally followed by /<1 to 5 digits>, the <presentationId>/<num> form
// that page ids had before they became opaque: /^[A-Za-z0-9._-]{1,100}(\/\d{1,5})?$/.
func ValidPageID(pageID string) bool {
	slash := -1
	for i := 0; i < len(pageID); i++ {
		c := pageID[i]
		if c == '/' {
			slash = i
			break
		}
		if !(c >= 'A' && c <= 'Z' || c >= 'a' && c <= 'z' || c >= '0' && c <= '9' || c == '.' || c == '_' || c == '-') {
			return false
		}
	}
	if slash < 0 {
		return len(pageID) >= 1 && len(pageID) <= 100
	}
	if slash < 1 || slash > 100 {
		return false
	}
	digits := pageID[slash+1:]
	if len(digits) < 1 || len(digits) > 5 {
		return false
	}
	for i := 0; i < len(digits); i++ {
		if digits[i] < '0' || digits[i] > '9' {
			return false
		}
	}
	return true
}

// ChangeIDText is String(c?.id) of connection.ts: the id of a change in a refusal ack.
func ChangeIDText(c model.Change) string {
	if c.Raw == nil {
		return "undefined"
	}
	id, ok := c.Raw["id"]
	if !ok {
		return "undefined"
	}
	return jsString(id)
}
