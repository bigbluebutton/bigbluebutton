package akka_test

// The envelope of WhiteboardElementsCommittedEvtMsg, byte for byte as encoding/json writes it (the
// envelope struct with HTML escaping off): whatever writes it, the bytes on the channel stay these.
// The elements are what the meeting publishes, model.AppendJSON texts.

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/model"
)

// referenceEnvelope is the documented envelope shape marshaled by encoding/json, HTML escaping off.
func referenceEnvelope(t testing.TB, name, meetingID string, body akka.CommittedBody, ts int64) []byte {
	t.Helper()
	type routing struct {
		Sender string `json:"sender"`
	}
	type envelope struct {
		Name      string  `json:"name"`
		Routing   routing `json:"routing"`
		Timestamp int64   `json:"timestamp"`
	}
	type header struct {
		Name      string `json:"name"`
		MeetingID string `json:"meetingId"`
	}
	type core struct {
		Header header `json:"header"`
		Body   any    `json:"body"`
	}
	msg := struct {
		Envelope envelope `json:"envelope"`
		Core     core     `json:"core"`
	}{envelope{name, routing{akka.Sender}, ts}, core{header{name, meetingID}, body}}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(msg); err != nil {
		t.Fatalf("reference envelope: %v", err)
	}
	return bytes.TrimSuffix(buf.Bytes(), []byte{'\n'})
}

// elementText is an element as the meeting publishes it.
func elementText(fields map[string]any) json.RawMessage {
	el := map[string]any{"id": "e1", "type": "freedraw", "x": json.Number("12.5"), "points": []any{[]any{json.Number("0"), json.Number("-1.25")}}}
	for k, v := range fields {
		el[k] = v
	}
	return model.AppendJSON(nil, el)
}

var envelopeStrings = []string{
	"", "plain", "slide-1/1", "w_abc123", `quo"te`, `back\slash`, "tab\tnl\nret\rbs\bff\f", "ctl\x01\x1f\x7f",
	"<b>&amp;</b>", "line\u2028para\u2029", "bad\xffutf8", "\xed\xa0\x80", "Été 😀", strings.Repeat("x", 300),
}

// withFlags is body carrying the line separator flags the meeting keeps with each text.
func withFlags(body akka.CommittedBody) akka.CommittedBody {
	if body.Elements != nil {
		body.LineSeparators = make([]bool, len(body.Elements))
		for i, el := range body.Elements {
			body.LineSeparators[i] = bytes.Contains(el, []byte("\u2028")) || bytes.Contains(el, []byte("\u2029"))
		}
	}
	return body
}

func TestCommittedEnvelopeBytes(t *testing.T) {
	bodies := []akka.CommittedBody{
		{PageID: "slide-1/1", UserID: "w_1", Seq: 7, Elements: []json.RawMessage{elementText(nil)}},
		{PageID: "p", UserID: "u", Seq: 0, Elements: nil},
		{PageID: "p", UserID: "u", Seq: -3, Elements: []json.RawMessage{}},
		{PageID: "p", UserID: "u", Seq: 1 << 62, Elements: []json.RawMessage{nil, elementText(nil)}},
		{PageID: "p", UserID: "u", Seq: 2, Elements: []json.RawMessage{
			elementText(map[string]any{"text": "<b>&</b> \u2028 \u2029 \"q\" \\ \t é 😀"}),
			elementText(map[string]any{"customData": map[string]any{"bbb": map[string]any{"createdBy": "w_1", "pageId": "p"}}}),
		}},
		// Numbers in every form AppendJSON writes: exponents, the edges of the fixed range, extremes.
		{PageID: "p", UserID: "u", Seq: 3, Elements: []json.RawMessage{elementText(map[string]any{"n": []any{
			json.Number("1e21"), json.Number("1e-7"), json.Number("-1.5e-10"), json.Number("5e-324"), json.Number("1.7976931348623157e308"),
			json.Number("123456789012345680000"), json.Number("0.000001"), json.Number("-0"), json.Number("0.30000000000000004"),
			json.Number("1e400"), 1e300, int64(-42),
		}})}},
	}
	for _, s := range envelopeStrings {
		bodies = append(bodies, akka.CommittedBody{PageID: s, UserID: s, Seq: 1, Elements: []json.RawMessage{elementText(map[string]any{"text": s})}})
	}
	for i, body := range bodies {
		for _, meetingID := range []string{"meeting-1", envelopeStrings[i%len(envelopeStrings)]} {
			want := referenceEnvelope(t, akka.Committed, meetingID, body, 1700000000123)
			// Without the flags (the encoding/json path) and with them (the direct writer).
			for _, b := range []akka.CommittedBody{body, withFlags(body)} {
				got := akka.Envelope(akka.Committed, meetingID, b, 1700000000123)
				if !bytes.Equal(got, want) {
					t.Fatalf("body %d meeting %q flags %v:\n got %s\nwant %s", i, meetingID, b.LineSeparators, got, want)
				}
			}
		}
	}
}

func FuzzCommittedEnvelope(f *testing.F) {
	for _, s := range envelopeStrings {
		f.Add(s, s, s, int64(1), s, int64(1700000000000))
	}
	f.Fuzz(func(t *testing.T, meetingID, pageID, userID string, seq int64, text string, ts int64) {
		body := withFlags(akka.CommittedBody{PageID: pageID, UserID: userID, Seq: seq, Elements: []json.RawMessage{
			elementText(map[string]any{"text": text, text: json.Number("1.50")}), elementText(nil)}})
		got := akka.Envelope(akka.Committed, meetingID, body, ts)
		want := referenceEnvelope(t, akka.Committed, meetingID, body, ts)
		if !bytes.Equal(got, want) {
			t.Fatalf("got %s\nwant %s", got, want)
		}
	})
}

// TestCommittedEnvelopeTrustsTheKeptFlags: the direct writer reads the flags kept with the texts and
// never the texts themselves: an element whose flag says no line separator is copied as it is (here,
// against the truth, so the raw U+2028 shows that nothing scanned it); a flag that says one, missing
// flags or a count that does not match take the encoding/json path.
func TestCommittedEnvelopeTrustsTheKeptFlags(t *testing.T) {
	el := elementText(map[string]any{"text": "a\u2028b"})
	body := akka.CommittedBody{PageID: "p", UserID: "u", Seq: 1, Elements: []json.RawMessage{el}}
	want := referenceEnvelope(t, akka.Committed, "m", body, 1)
	lied := body
	lied.LineSeparators = []bool{false}
	if got := akka.Envelope(akka.Committed, "m", lied, 1); bytes.Equal(got, want) || !bytes.Contains(got, []byte("\u2028")) {
		t.Fatalf("the writer did not copy the element as its flag says: %s", got)
	}
	for _, flags := range [][]bool{{true}, nil, {false, false}} {
		b := body
		b.LineSeparators = flags
		if got := akka.Envelope(akka.Committed, "m", b, 1); !bytes.Equal(got, want) {
			t.Fatalf("flags %v:\n got %s\nwant %s", flags, got, want)
		}
	}
}

// BenchmarkCommittedEnvelope is the akka message of one 300 point stroke (about 6 KB of element).
func BenchmarkCommittedEnvelope(b *testing.B) {
	points := make([]any, 300)
	for i := range points {
		points[i] = []any{json.Number("12.34"), json.Number("-56.78")}
	}
	body := withFlags(akka.CommittedBody{PageID: "slide-1/1", UserID: "w_1", Seq: 42, Elements: []json.RawMessage{elementText(map[string]any{"points": points})}})
	b.ReportAllocs()
	n := 0
	for i := 0; i < b.N; i++ {
		n += len(akka.Envelope(akka.Committed, "meeting-1", body, 1700000000000))
	}
	_ = n
}
