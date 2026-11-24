package meeting_test

// One accepted element version is serialized once, in the merge, and that text is what the ack,
// the elements frames (legacy and tick), the persisted row and the akka message carry.

import (
	"bytes"
	"encoding/json"
	"fmt"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/model"
)

// Every test of this package reads kept element texts with the check on (model.VerifyJSON).
func init() { model.VerifyJSON(true) }

// decodeElement reads an element text as the server reads client JSON (numbers as json.Number).
func decodeElement(t testing.TB, text []byte) map[string]any {
	t.Helper()
	d := json.NewDecoder(bytes.NewReader(text))
	d.UseNumber()
	var el map[string]any
	if err := d.Decode(&el); err != nil {
		t.Fatalf("element text %q: %v", text, err)
	}
	return el
}

// wantCarries fails unless out holds text verbatim.
func wantCarries(t testing.TB, who string, out, text []byte) {
	t.Helper()
	if !bytes.Contains(out, text) {
		t.Fatalf("%s does not carry the element text verbatim:\n%s\nwant within it\n%s", who, out, text)
	}
}

func strokeCommit(txID, id, index string) string {
	return commitText(txID, page1, fmt.Sprintf(`{"id":%q,"baseVersion":null,"element":%s}`, id, freedrawJSON(id, index, strokePoints, false)))
}

func TestEncodeAckWritesKeptTexts(t *testing.T) {
	access := model.NewAccess()
	meeting.ApplySnapshot(access, baseSnapshot())
	n := &counter{next: 1000}
	board := model.NewBoard(mID, access, testOptions().Limits, n.nonce, func() int64 { return t0.UnixMilli() })
	out := board.Commit("writer", "client-writer", "tx-1", page1, changesOf(t,
		fmt.Sprintf(`{"id":"s1","baseVersion":null,"element":%s}`, freedrawJSON("s1", "a1", 50, false)), createChange("e2", "a2")))
	if len(out.Written) != 2 {
		t.Fatalf("written %d, want 2", len(out.Written))
	}
	before := model.JSONBuilds()
	ack := meeting.EncodeAck(out.Ack)
	if n := model.JSONBuilds() - before; n != 0 {
		t.Fatalf("EncodeAck built %d element texts, want the kept ones", n)
	}
	want := fmt.Sprintf(`{"t":"ack","txId":"tx-1","results":[{"id":"s1","status":"accepted","element":%s},{"id":"e2","status":"accepted","element":%s}],"seq":2}`,
		model.AppendJSON(nil, map[string]any(out.Written[0].Element)), model.AppendJSON(nil, map[string]any(out.Written[1].Element)))
	wantFrame(t, "ack", ack, []byte(want))
}

// TestStrokeTextBuiltOnce: legacy delivery (no tick).
func TestStrokeTextBuiltOnce(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	r := h.connect("viewer")
	w.subscribed(page1)
	r.subscribed(page1)

	before := model.JSONBuilds()
	w.send(strokeCommit("tx-1", "s1", "a1"))
	writes := h.st.WaitWrites(t, 1)
	h.st.PersistAll()
	ack := w.nextRaw()
	elements := r.nextRaw()
	pubs := h.pub.WaitNamed(t, akka.Committed, 1)
	if n := model.JSONBuilds() - before; n != 1 {
		t.Errorf("one stroke built %d element texts on its way (merge, ack, frame, row, akka), want 1", n)
	}

	text := writes[0].Rows[0].JSON
	if got := model.AppendJSON(nil, decodeElement(t, text)); !bytes.Equal(got, text) {
		t.Fatalf("row text\n%s\nis not what AppendJSON writes\n%s", text, got)
	}
	wantCarries(t, "the ack", ack, text)
	wantCarries(t, "the reader's elements frame", elements, text)
	wantCarries(t, "the akka message", pubs[0].Body, text)
}

// TestStrokeTextBuiltOnceWithTicks: the same through the tick (elements frames built in onTick).
func TestStrokeTextBuiltOnceWithTicks(t *testing.T) {
	h := m3Harness(t)
	w := h.stConnect("writer", stDeltaCaps())
	r := h.stConnect("viewer", stDeltaCaps())

	before := model.JSONBuilds()
	w.send(strokeCommit("tx-1", "s1", "a1"))
	writes := h.st.WaitWrites(t, 1)
	h.flush()
	var acks, elements []stPart
	deadline := time.Now().Add(meetingtest.Wait)
	for (len(acks) == 0 || len(elements) == 0) && time.Now().Before(deadline) {
		h.advance()
		if tk, ok := w.peer.TryNextTick(20 * time.Millisecond); ok {
			acks = append(acks, stOfType(stPartsOf(t, []stTick{tk}), "ack")...)
		}
		if tk, ok := r.peer.TryNextTick(20 * time.Millisecond); ok {
			elements = append(elements, stOfType(stPartsOf(t, []stTick{tk}), "elements")...)
		}
	}
	if len(acks) == 0 || len(elements) == 0 {
		t.Fatalf("acks %d elements frames %d within %v, want both", len(acks), len(elements), meetingtest.Wait)
	}
	pubs := h.pub.WaitNamed(t, akka.Committed, 1)
	if n := model.JSONBuilds() - before; n != 1 {
		t.Errorf("one stroke built %d element texts on its way (merge, ack, tick frames, row, akka), want 1", n)
	}

	text := writes[0].Rows[0].JSON
	wantCarries(t, "the akka message", pubs[0].Body, text)
	results, _ := acks[0].m["results"].([]any)
	if len(results) != 1 {
		t.Fatalf("ack results %v", acks[0].m)
	}
	ackEl, _ := results[0].(map[string]any)["element"].(map[string]any)
	if got := model.AppendJSON(nil, ackEl); !bytes.Equal(got, text) {
		t.Fatalf("the ack's element writes\n%s\nwant the row text\n%s", got, text)
	}
	list, _ := elements[0].m["elements"].([]any)
	if len(list) != 1 {
		t.Fatalf("elements frame %v", elements[0].m)
	}
	if got := model.AppendJSON(nil, list[0]); !bytes.Equal(got, text) {
		t.Fatalf("the tick frame's element writes\n%s\nwant the row text\n%s", got, text)
	}
}

// TestCommittedBodyCarriesTheKeptFlags: the akka message of a commit hands the publisher, with each
// kept text, whether it holds U+2028 or U+2029, as the merge found it while writing the text: the
// envelope writer then never reads the element bytes again.
func TestCommittedBodyCarriesTheKeptFlags(t *testing.T) {
	h := newHarness(t)
	w := h.connect("writer")
	w.subscribed(page1)
	plain := freedrawJSON("s1", "a1", 20, true)
	separated := `{"text":"line\u2028para\u2029",` + freedrawJSON("s2", "a2", 20, true)[1:]
	w.send(commitText("tx-1", page1, fmt.Sprintf(`{"id":"s1","baseVersion":null,"element":%s},{"id":"s2","baseVersion":null,"element":%s}`, plain, separated)))
	h.st.WaitWrites(t, 1)
	h.st.PersistAll()
	pubs := h.pub.WaitNamed(t, akka.Committed, 1)
	body, ok := pubs[0].Value.(akka.CommittedBody)
	if !ok {
		t.Fatalf("the committed body is %T", pubs[0].Value)
	}
	if len(body.LineSeparators) != len(body.Elements) || len(body.Elements) != 2 {
		t.Fatalf("%d elements, %d flags", len(body.Elements), len(body.LineSeparators))
	}
	for i, el := range body.Elements {
		has := bytes.Contains(el, []byte("\u2028")) || bytes.Contains(el, []byte("\u2029"))
		if body.LineSeparators[i] != has {
			t.Fatalf("element %d: flag %v, text holds a line separator %v", i, body.LineSeparators[i], has)
		}
	}
	if !body.LineSeparators[0] && !body.LineSeparators[1] {
		t.Fatal("no element was flagged")
	}
}
