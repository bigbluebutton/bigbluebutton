package gateway_test

import (
	"bytes"
	"sort"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/lifecycle"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/tick"
)

// The fan-out with the server's own tick over real sockets (M2-SPEC section 1, B4B5-SPEC section 1
// item 2), the M2 block of test/tick-fanout.test.ts: nothing is written before a tick; per socket
// and tick at most one shared and one personal message at level 1 (batch granted), each a batch
// envelope with a numeric ts; at level 0 the v1 frames of the tick, never an envelope; acks after
// the elements they cover, in ascending seq; previews in the shared message of the next tick and
// never back to a legacy author; a page answer in progress holds back the elements of that page for
// that socket; the order guard counts nothing in normal traffic. The cork of Node's level 0 (one
// write per tick) is the writer's writev here and is not observable from the socket.
//
// The group commit is e.st.PersistAll (flush), the tick is the meetings' fake clock moved by tickMs.

func tickEnv(t *testing.T, mmod func(*meeting.Options)) *b4env {
	t.Helper()
	return newB4Env(t, protocolOf([]string{"batch"}, lifecycle.Settings{}, tickOn()), nil, mmod)
}

// violations is wb_order_violations_total over every kind.
func violations() float64 {
	var n float64
	for _, k := range []string{"page", "elements", "ack", "previews", "seq"} {
		n += counterValue(metrics.OrderViolations.WithLabelValues(k))
	}
	return n
}

func sorted(list []string) []string {
	out := append([]string(nil), list...)
	sort.Strings(out)
	return out
}

func idsOfParts(parts []part, of func(part) []string) []string {
	var out []string
	for _, p := range parts {
		out = append(out, of(p)...)
	}
	return out
}

func txIDs(acks []part) []string {
	out := make([]string, len(acks))
	for i, a := range acks {
		out[i], _ = a.m["txId"].(string)
	}
	return out
}

func wantStrings(t *testing.T, what string, got, want []string) {
	t.Helper()
	if strings.Join(got, ",") != strings.Join(want, ",") {
		t.Fatalf("%s: %v, want %v", what, got, want)
	}
}

func TestWelcomeCarriesTickMs(t *testing.T) {
	e := tickEnv(t, nil)
	c := e.dial("writer", "")
	w := c.helloWith(`["batch"]`, "")
	want := welcomeText(meeting.EncodeWelcome("writer", 0, model.Permissions{CanWrite: true}), `,"features":["batch"],"tickMs":50`)
	c.discard()
	if f, _ := w["features"].([]any); len(f) != 1 || f[0] != "batch" {
		t.Fatalf("features %v, want [batch]", w["features"])
	}
	if ms, ok := numberOf(w["tickMs"]); !ok || int(ms) != tickMs {
		t.Fatalf("tickMs %v, want %d (minMs at start)", w["tickMs"], tickMs)
	}
	if e.reg.TickMs() != tickMs {
		t.Fatalf("Registry.TickMs %d, want %d", e.reg.TickMs(), tickMs)
	}
	// The exact text: features, then the tick hint, the key order of onHello.
	d := e.dial("writer", "")
	d.send(`{"t":"hello","protocol":1,"clientId":"exact","features":["batch"]}`)
	d.expect(want)
	// A legacy hello with the tick on: the v1 welcome plus the tick hint (no features).
	l := e.dial("viewer", "")
	l.send(`{"t":"hello","protocol":1,"clientId":"legacy"}`)
	l.expect(welcomeText(meeting.EncodeWelcome("viewer", 0, model.Permissions{}), `,"tickMs":50`))
}

func TestNothingBeforeATick(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.level1("writer")
	viewer := e.level1("viewer")
	e.commit(writer, "w-1", "a")
	viewer.quiet("nothing before the flush")
	writer.quiet("no ack before the flush")
	e.flush(writer)
	viewer.quiet("the flush only releases: nothing before the tick")
	writer.quiet("the ack waits for the tick")
	e.tick()
	toViewer := viewer.messages(meetingtest.Wait)
	if n := len(e.envelopes("viewer", toViewer)); n != 1 {
		t.Fatalf("viewer: %d messages, want one shared message: %s", n, joinBytes(toViewer))
	}
	wantStrings(t, "viewer elements", idsOfParts(ofType(flatten(t, toViewer), "elements"), elementIDs), []string{"a"})
	toWriter := writer.messages(meetingtest.Wait)
	acks := ofType(flatten(t, toWriter), "ack")
	if len(acks) != 1 || acks[0].m["txId"] != "w-1" {
		t.Fatalf("writer acks %v", txIDs(acks))
	}
	if n := len(e.envelopes("writer", toWriter)); n > 2 {
		t.Fatalf("the author got %d messages, want at most the shared and the personal one", n)
	}
	e.assertOrdered("writer", toWriter, 0)
	e.assertOrdered("viewer", toViewer, 0)
	// The next tick has nothing: no empty messages.
	e.tick()
	if got := viewer.unread(); len(got) != 0 {
		t.Fatalf("an idle tick wrote to the viewer: %s", joinBytes(got))
	}
	if got := writer.unread(); len(got) != 0 {
		t.Fatalf("an idle tick wrote to the writer: %s", joinBytes(got))
	}
}

func TestLevel1OneSharedOnePersonal(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.level1("writer")
	writer2 := e.level1("writer2")
	viewer := e.level1("viewer")
	viewer2 := e.level1("mod")
	presenter := e.level1("presenter")
	e.commit(writer, "w1-1", "a")
	e.commit(writer, "w1-2", "b")
	writer.quiet("ordered before the poll")
	e.poll()
	e.commit(writer2, "w2-1", "c")
	e.commit(presenter, "p-1", "d")
	for _, c := range []*wsClient{writer, writer2, presenter, viewer, viewer2} {
		c.quiet("nothing before the flush")
	}
	e.st.PersistAll()
	for _, c := range []*wsClient{writer, writer2, presenter, viewer, viewer2} {
		c.quiet("nothing before the tick")
	}
	e.tick()

	all := map[string]*wsClient{"writer": writer, "writer2": writer2, "viewer": viewer, "viewer2": viewer2, "presenter": presenter}
	got := map[string][][]byte{}
	for name, c := range all {
		msgs := c.messages(meetingtest.Wait)
		got[name] = msgs
		list := e.envelopes(name, msgs)
		if len(list) < 1 || len(list) > 2 {
			t.Fatalf("%s: %d messages in one tick (at most one shared and one personal): %s", name, len(list), joinBytes(msgs))
		}
		e.assertOrdered(name, msgs, 0)
		parts := flatten(t, msgs)
		ids := map[string]bool{}
		for _, id := range idsOfParts(ofType(parts, "elements"), elementIDs) {
			ids[id] = true
		}
		for _, a := range ofType(parts, "ack") {
			for _, el := range ackElements(a) {
				id, _ := el["id"].(string)
				ids[id] = true
			}
		}
		for _, id := range []string{"a", "b", "c", "d"} {
			if !ids[id] {
				t.Fatalf("%s lacks %s: %s", name, id, joinBytes(msgs))
			}
		}
		poll := false
		for id := range ids {
			if strings.HasPrefix(id, "poll-") {
				poll = true
			}
		}
		if !poll {
			t.Fatalf("%s lacks the poll: %s", name, joinBytes(msgs))
		}
		if len(list) == 2 {
			// Shared, then personal: the acks are in the second message, the elements in the first.
			for _, p := range ofType(parts, "elements") {
				if p.env != 0 {
					t.Fatalf("%s: elements in message %d, want the shared message", name, p.env)
				}
			}
			for _, p := range ofType(parts, "ack") {
				if p.env != 1 {
					t.Fatalf("%s: an ack in message %d, want the personal message", name, p.env)
				}
			}
		}
	}
	// The readers that wrote nothing got the same bytes.
	if len(got["viewer"]) != 1 {
		t.Fatalf("viewer: %d messages, want 1", len(got["viewer"]))
	}
	if len(got["viewer2"]) != 1 || !bytes.Equal(got["viewer"][0], got["viewer2"][0]) {
		t.Fatalf("the shared message differs between the readers:\n  %s\n  %s", joinBytes(got["viewer"]), joinBytes(got["viewer2"]))
	}
	// Each author got its acks, ascending, after the elements they cover.
	acks := ofType(flatten(t, got["writer"]), "ack")
	wantStrings(t, "writer acks", txIDs(acks), []string{"w1-1", "w1-2"})
	s0, _ := numberOf(acks[0].m["seq"])
	s1, _ := numberOf(acks[1].m["seq"])
	if s0 >= s1 {
		t.Fatalf("writer acks seqs %d, %d, want ascending", s0, s1)
	}
	if n := len(ofType(flatten(t, got["writer2"]), "ack")); n != 1 {
		t.Fatalf("writer2 acks %d, want 1", n)
	}
	if n := len(ofType(flatten(t, got["presenter"]), "ack")); n != 1 {
		t.Fatalf("presenter acks %d, want 1", n)
	}
	if n := len(ofType(flatten(t, got["viewer"]), "ack")); n != 0 {
		t.Fatalf("viewer acks %d, want 0", n)
	}
}

func TestLevel0V1Frames(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.legacy("writer")
	writer2 := e.level1("writer2")
	viewer := e.legacy("viewer")
	e.commit(writer, "w1-1", "a")
	writer.quiet("ordered before b")
	e.commit(writer2, "w2-1", "b")
	writer2.quiet("ordered before the preview")
	e.preview(writer2, "pv", 1)
	for _, c := range []*wsClient{writer, writer2, viewer} {
		c.quiet("nothing before the flush")
	}
	e.st.PersistAll()
	for _, c := range []*wsClient{writer, writer2, viewer} {
		c.quiet("nothing before the tick")
	}
	e.tick()

	got := map[string][][]byte{}
	for name, c := range map[string]*wsClient{"writer": writer, "viewer": viewer} {
		msgs := c.messages(meetingtest.Wait)
		got[name] = msgs
		if len(msgs) < 1 {
			t.Fatalf("%s got no frames in the tick", name)
		}
		for _, raw := range msgs {
			f := decode(t, raw)
			switch f["t"] {
			case "elements", "ack", "previews", "page":
			default:
				t.Fatalf("%s: a v1 type is expected, got %s", name, raw)
			}
			if _, has := f["ts"]; has {
				t.Fatalf("%s: v1 frames carry no ts: %s", name, raw)
			}
		}
		e.assertOrdered(name, msgs, 0)
	}
	// The viewer: elements (a and b, ascending seq) then the previews, as separate v1 frames.
	viewerParts := flatten(t, got["viewer"])
	wantStrings(t, "viewer types", typesOf(viewerParts), []string{"elements", "previews"})
	wantStrings(t, "viewer elements", idsOfParts(ofType(viewerParts, "elements"), elementIDs), []string{"a", "b"})
	wantStrings(t, "viewer previews", idsOfParts(ofType(viewerParts, "previews"), previewIDs), []string{"pv"})
	// The legacy author: its ack after the elements of the tick.
	writerTypes := typesOf(flatten(t, got["writer"]))
	lastElements, firstAck, acks := -1, -1, 0
	for i, ty := range writerTypes {
		if ty == "elements" {
			lastElements = i
		}
		if ty == "ack" {
			acks++
			if firstAck < 0 {
				firstAck = i
			}
		}
	}
	if acks != 1 || firstAck < lastElements {
		t.Fatalf("writer: %v, want one ack after the elements", writerTypes)
	}
	// Meanwhile the level 1 socket of the same page got envelopes.
	e.envelopes("writer2", writer2.messages(meetingtest.Wait))
}

func TestAcksOnlyInTheTick(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.level1("writer")
	viewer := e.level1("viewer")
	e.commit(writer, "w-1", "a")
	e.commit(writer, "w-2", "b")
	// The same txId again, before its flush: answered from memory once persisted.
	e.commit(writer, "w-1", "a")
	e.flush(writer)
	writer.quiet("no ack (first or duplicate) before the tick")
	e.tick()
	toWriter := writer.messages(meetingtest.Wait)
	got := flatten(t, toWriter)
	acks := ofType(got, "ack")
	// Three acks: w-1, its duplicate (the same seq) and w-2, in ascending seq.
	wantStrings(t, "acks", sorted(txIDs(acks)), []string{"w-1", "w-1", "w-2"})
	for i := 1; i < len(acks); i++ {
		prev, _ := numberOf(acks[i-1].m["seq"])
		cur, _ := numberOf(acks[i].m["seq"])
		if cur < prev {
			t.Fatalf("acks do not ascend: %d after %d", cur, prev)
		}
	}
	if acks[2].m["txId"] != "w-2" {
		t.Fatalf("the duplicate of w-1 (seq of w-1) is after w-2: %v", txIDs(acks))
	}
	firstAck, lastElements := -1, -1
	for i, p := range got {
		if p.t() == "ack" && firstAck < 0 {
			firstAck = i
		}
		if p.t() == "elements" {
			lastElements = i
		}
	}
	if lastElements >= 0 && firstAck < lastElements {
		t.Fatalf("acks before the elements of the tick: %v", typesOf(got))
	}
	e.assertOrdered("writer", toWriter, 0)
	e.assertOrdered("viewer", viewer.messages(meetingtest.Wait), 0)
	if n := len(e.envelopes("writer", toWriter)); n > 2 {
		t.Fatalf("writer: %d messages, want at most 2", n)
	}

	// A duplicate re-sent after everything was delivered: still only in a tick.
	e.commit(writer, "w-2", "b")
	e.flush(writer)
	writer.quiet("the duplicate ack waits for the tick")
	e.tick()
	late := ofType(flatten(t, writer.messages(meetingtest.Wait)), "ack")
	if len(late) != 1 || late[0].m["txId"] != "w-2" {
		t.Fatalf("late acks %v, want w-2 alone", txIDs(late))
	}
	if seq, _ := numberOf(late[0].m["seq"]); seq > e.highestSeq() {
		t.Fatalf("the late ack announces seq %d above what was written (%d)", seq, e.highestSeq())
	}
}

func TestPreviewsInTheSharedMessage(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.level1("writer")
	presenter := e.level1("presenter")
	viewer := e.level1("viewer")
	e.commit(writer, "w-1", "a")
	e.preview(writer, "p1", 1)
	e.preview(writer, "p1", 2)
	e.preview(presenter, "q1", 1)
	e.flush(writer)
	presenter.quiet("previews wait for the tick")
	viewer.quiet("previews and elements wait for the tick")
	e.tick()

	// The viewer: one shared message holding the elements and then the previews.
	toViewer := viewer.messages(meetingtest.Wait)
	if n := len(e.envelopes("viewer", toViewer)); n != 1 {
		t.Fatalf("viewer: %d messages, want elements and previews in one: %s", n, joinBytes(toViewer))
	}
	viewerParts := flatten(t, toViewer)
	wantStrings(t, "viewer types", typesOf(viewerParts), []string{"elements", "previews"})
	byID := map[string]map[string]any{}
	for _, pv := range elementList(ofType(viewerParts, "previews")[0].m["previews"]) {
		el, _ := pv["element"].(map[string]any)
		id, _ := el["id"].(string)
		byID[id] = pv
	}
	if len(byID) != 2 || byID["p1"] == nil || byID["q1"] == nil {
		t.Fatalf("previews %v, want p1 and q1", byID)
	}
	p1, _ := byID["p1"]["element"].(map[string]any)
	if v, _ := numberOf(p1["version"]); v != 2 {
		t.Fatalf("p1 version %d, want the latest state 2", v)
	}
	if byID["p1"]["by"] != "writer" || byID["q1"]["by"] != "presenter" {
		t.Fatalf("by of p1 %v, q1 %v", byID["p1"]["by"], byID["q1"]["by"])
	}
	// Spec 5.4: the shared message is identical for every socket of the page, the author's own
	// items included (a batch client ignores its own previews), so it is built once per tick.
	sharedText := func(msgs [][]byte) []byte {
		for _, m := range msgs {
			if bytes.Contains(m, []byte(`"previews"`)) {
				return m
			}
		}
		return nil
	}
	toWriter := writer.messages(meetingtest.Wait)
	toPresenter := presenter.messages(meetingtest.Wait)
	if !bytes.Equal(sharedText(toWriter), sharedText(toViewer)) {
		t.Fatalf("the writer's shared text differs from the viewer's:\n  %s\n  %s", sharedText(toWriter), sharedText(toViewer))
	}
	if !bytes.Equal(sharedText(toPresenter), sharedText(toViewer)) {
		t.Fatalf("the presenter's shared text differs from the viewer's:\n  %s\n  %s", sharedText(toPresenter), sharedText(toViewer))
	}
	for name, msgs := range map[string][][]byte{"writer": toWriter, "presenter": toPresenter} {
		if n := len(e.envelopes(name, msgs)); n > 2 {
			t.Fatalf("%s: %d messages, want at most two", name, n)
		}
		e.assertOrdered(name, msgs, 0)
	}

	// Previews alone: one shared message in the next tick, nothing before it.
	e.preview(writer, "p2", 1)
	// A barrier on the writer's socket: the preview reached the server before the tick.
	writer.quiet("the preview is handled")
	viewer.quiet("a preview waits for the next tick")
	e.tick()
	next := flatten(t, viewer.messages(meetingtest.Wait))
	wantStrings(t, "next tick types", typesOf(next), []string{"previews"})
	wantStrings(t, "next tick previews", previewIDs(next[0]), []string{"p2"})
	if got := viewer.unread(); len(got) != 0 {
		t.Fatalf("more than one message for the previews: %s", joinBytes(got))
	}
	writerNext := idsOfParts(ofType(flatten(t, writer.messages(meetingtest.Wait)), "previews"), previewIDs)
	wantStrings(t, "a batch author gets the shared message", writerNext, []string{"p2"})
}

func TestLegacyAuthorNeverGetsItsOwnPreviews(t *testing.T) {
	e := tickEnv(t, nil)
	writer := e.legacy("writer")
	presenter := e.level1("presenter")
	viewer := e.legacy("viewer")
	e.preview(writer, "p1", 1)
	e.preview(presenter, "q1", 1)
	writer.quiet("previews wait for the tick")
	presenter.quiet("previews wait for the tick")
	e.tick()
	wantStrings(t, "the legacy writer gets only the others",
		idsOfParts(ofType(flatten(t, writer.messages(meetingtest.Wait)), "previews"), previewIDs), []string{"q1"})
	wantStrings(t, "the legacy viewer gets both",
		sorted(idsOfParts(ofType(flatten(t, viewer.messages(meetingtest.Wait)), "previews"), previewIDs)), []string{"p1", "q1"})
	wantStrings(t, "the batch author gets the shared message",
		sorted(idsOfParts(ofType(flatten(t, presenter.messages(meetingtest.Wait)), "previews"), previewIDs)), []string{"p1", "q1"})
}

func TestPageAnswerHoldsBackElements(t *testing.T) {
	e := tickEnv(t, func(o *meeting.Options) { o.PageChunkSize = 1 })
	writer := e.level1("writer")
	for _, id := range []string{"e1", "e2", "e3", "e4", "e5"} {
		e.commit(writer, "w-"+id, id)
	}
	e.flush(writer)
	e.tick()
	reader := e.connect("viewer", `["batch"]`, false)
	writer.discard()
	// z is released by the flush but not yet sent when the reader subscribes: its page answer has it.
	e.commit(writer, "w-z", "z")
	e.flush(writer)
	reader.discard()
	reader.send(`{"t":"subscribe","pageId":"` + page1 + `"}`)
	reader.quiet("the answer waits for the tick")
	// y arrives after the answer was read and is released while the answer is still queued.
	e.commit(writer, "w-y", "y")
	e.flush(writer)
	for i := 0; i < 5; i++ {
		e.tick()
	}
	toWriter := writer.messages(meetingtest.Wait)
	if n := len(ofType(flatten(t, toWriter), "ack")); n != 2 {
		t.Fatalf("the author got %d acks, want 2 (z and y)", n)
	}

	toReader := reader.messages(meetingtest.Wait)
	got := flatten(t, toReader)
	pageParts := ofType(got, "page")
	if len(pageParts) < 3 {
		t.Fatalf("six chunks of one expected, got %v", typesOf(got))
	}
	if pageParts[len(pageParts)-1].m["complete"] != true {
		t.Fatalf("the last chunk is not complete")
	}
	lastChunk := -1
	for i, p := range got {
		if p.t() == "page" {
			lastChunk = i
		}
	}
	// The page's complete snapshot as it was when the answer started.
	wantStrings(t, "in the page", sorted(idsOfParts(pageParts, elementIDs)), []string{"e1", "e2", "e3", "e4", "e5", "z"})
	elements := ofType(got, "elements")
	hasY := false
	pageSeq, _ := numberOf(pageParts[0].m["seq"])
	for i, p := range got {
		if p.t() != "elements" {
			continue
		}
		ids := elementIDs(p)
		for _, id := range ids {
			if id == "y" {
				hasY = true
			}
			if id == "z" {
				t.Fatalf("z came in the page answer, not again as elements")
			}
		}
		if i < lastChunk {
			t.Fatalf("elements (%v) before the last chunk", ids)
		}
		if seq, _ := numberOf(p.m["seq"]); seq <= pageSeq {
			t.Fatalf("elements seq %d not above the answer's %d", seq, pageSeq)
		}
	}
	if !hasY || len(elements) == 0 {
		t.Fatalf("the element released during the page answer did not reach the reader: %v", typesOf(got))
	}
	e.assertOrdered("reader", toReader, 0)
	if got := writer.unread(); len(ofType(flatten(t, got), "ack")) != 0 {
		t.Fatalf("a second ack later: %s", joinBytes(got))
	}
}

func TestOlderElementsDoNotFollowAPageAnswer(t *testing.T) {
	e := tickEnv(t, nil)
	before := violations()
	writer := e.level1("writer")
	e.commit(writer, "c1", "x")
	e.flush(writer)
	e.tick()
	reader := e.connect("viewer", `["batch"]`, false)
	reader.discard()
	writer.discard()
	// One version of x is released and waits for the tick; a newer one is in memory, not flushed yet.
	// The server assigns the stored version: each update is based on the row the store holds.
	v0 := e.storedVersion("x")
	e.update(writer, "u1", "x", v0, v0+1, 5)
	e.flush(writer)
	v1 := e.storedVersion("x")
	if v1 <= v0 {
		t.Fatalf("u1 did not move x past v%d (v%d)", v0, v1)
	}
	e.update(writer, "u2", "x", v1, v1+1, 9)
	writer.quiet("u2 handled")
	reader.send(`{"t":"subscribe","pageId":"` + page1 + `"}`)
	reader.quiet("the answer waits for the tick")
	e.tick()
	e.st.PersistAll()
	e.tick()
	e.tick()
	toReader := reader.messages(meetingtest.Wait)
	got := flatten(t, toReader)
	page := ofType(got, "page")
	if len(page) != 1 {
		t.Fatalf("%d page parts, want 1: %v", len(page), typesOf(got))
	}
	var inPage int64 = -1
	for _, el := range elementList(page[0].m["elements"]) {
		if el["id"] == "x" {
			inPage, _ = numberOf(el["version"])
		}
	}
	if inPage < 2 {
		t.Fatalf("the answer carries x v%d, want at least the released v2", inPage)
	}
	lastSeq, _ := numberOf(page[0].m["seq"])
	pageAt := -1
	for i, p := range got {
		if p.t() == "page" {
			pageAt = i
		}
	}
	for _, p := range got[pageAt+1:] {
		for _, el := range elementList(p.m["elements"]) {
			if v, _ := numberOf(el["version"]); el["id"] == "x" && v < inPage {
				t.Fatalf("%s carries x v%d after the answer's v%d", p.t(), v, inPage)
			}
		}
		if seq, ok := numberOf(p.m["seq"]); ok {
			if seq < lastSeq {
				t.Fatalf("%s announces seq %d after %d", p.t(), seq, lastSeq)
			}
			lastSeq = seq
		}
	}
	e.assertOrdered("reader", toReader, 0)
	wantDelta(t, "order violations", before, violations(), 0)
}

func TestOrderGuardCountsNothingInNormalTraffic(t *testing.T) {
	e := tickEnv(t, nil)
	before := violations()
	writer := e.level1("writer")
	writer2 := e.legacy("writer2")
	viewer := e.level1("viewer")
	presenter := e.legacy("presenter")
	// Every socket's frames over the whole case, in order (the barriers of the flushes keep them).
	logs := map[string][][]byte{}
	e.commit(writer, "w-1", "a")
	e.commit(writer2, "x-1", "b")
	writer2.quiet("ordered before the poll")
	e.poll()
	e.commit(writer, "w-1", "a")
	e.preview(presenter, "pv", 1)
	presenter.quiet("the preview is handled before the flush")
	e.flush(writer)
	e.tick()
	e.commit(presenter, "p-1", "c")
	logs["presenter"] = append(logs["presenter"], e.flushKeep(presenter)...)
	e.tick()
	// A reader that reconnects and catches up from a seq, then gets more elements.
	late := e.connect("mod", `["batch"]`, false)
	late.discard()
	late.send(`{"t":"subscribe","pageId":"` + page1 + `","sinceSeq":1}`)
	late.quiet("the catch-up waits for the tick")
	e.tick()
	e.commit(writer, "w-2", "d")
	logs["writer"] = append(logs["writer"], e.flushKeep(writer)...)
	e.tick()
	e.tick()
	for name, c := range map[string]*wsClient{"writer": writer, "writer2": writer2, "viewer": viewer, "presenter": presenter} {
		logs[name] = append(logs[name], c.messages(meetingtest.Wait)...)
		e.assertOrdered(name, logs[name], 0)
	}
	toLate := late.messages(meetingtest.Wait)
	e.assertOrdered("late", toLate, 1)
	ids := idsOfParts(ofType(flatten(t, toLate), "elements"), elementIDs)
	hasD := false
	for _, id := range ids {
		if id == "d" {
			hasD = true
		}
	}
	if !hasD {
		t.Fatalf("the late reader lacks d: %v", ids)
	}
	wantDelta(t, "wb_order_violations_total stays at its value", before, violations(), 0)
	if violations() != 0 {
		t.Fatalf("wb_order_violations_total is %v in this process, want 0", violations())
	}
}

func TestPermissionChangeInThePersonalMessage(t *testing.T) {
	e := tickEnv(t, nil)
	snap := baseSnapshot()
	snap.Users = append(snap.Users, akka.SnapshotUser{UserID: "viewer2", Role: model.Viewer, Locked: true})
	e.snaps.Set(mID, snap)
	writer := e.level1("writer2")
	e.commit(writer, "w-1", "k")
	e.flush(writer)
	e.tick()
	viewer := e.level1("viewer")
	old := e.legacy("viewer2")
	e.route(akka.LockSettings, map[string]any{"hideViewersAnnotation": true})
	viewer.quiet("nothing leaves before the tick")
	old.quiet("nothing leaves before the tick (level 0)")
	e.tick()
	e.tick()
	toViewer := viewer.messages(meetingtest.Wait)
	if n := len(e.envelopes("viewer", toViewer)); n > 2 {
		t.Fatalf("viewer: %d messages over two ticks, want at most 2", n)
	}
	got := flatten(t, toViewer)
	perm, page := -1, -1
	for i, p := range got {
		if p.t() == "permissions" && perm < 0 {
			perm = i
		}
		if p.t() == "page" && page < 0 {
			page = i
		}
	}
	if perm < 0 {
		t.Fatalf("no permissions in an envelope: %v", typesOf(got))
	}
	if !got[perm].batch {
		t.Fatalf("the permissions frame is not inside an envelope")
	}
	if page < 0 || page < perm {
		t.Fatalf("the page answer of the new visibility rule is not after the permissions: %v", typesOf(got))
	}
	legacyTypes := typesOf(flatten(t, old.messages(meetingtest.Wait)))
	hasPerm, hasBatch := false, false
	for _, ty := range legacyTypes {
		hasPerm = hasPerm || ty == "permissions"
		hasBatch = hasBatch || ty == "batch"
	}
	if !hasPerm || hasBatch {
		t.Fatalf("level 0 gets the v1 frame: %v", legacyTypes)
	}
}

// TestTickOffKeepsB3: with the tick off and batch offered, batch is not granted (it needs the tick)
// and the flush sends at once, as B3 does.
func TestTickOffKeepsB3(t *testing.T) {
	e := newB4Env(t, protocolOf([]string{"batch"}, lifecycle.Settings{}, tick.Settings{}), nil, nil)
	writer := e.dial("writer", "")
	writer.send(`{"t":"hello","protocol":1,"clientId":"c","features":["batch"]}`)
	// Nothing the server can grant without the tick, and the life off: no negotiation, the v1
	// welcome (onHello: negotiates only when the filtered offer is not empty or the life is on).
	writer.expect(string(meeting.EncodeWelcome("writer", 0, model.Permissions{CanWrite: true})))
	writer.subscribe(page1)
	viewer := e.dial("viewer", "")
	viewer.helloWith("", "")
	viewer.subscribe(page1)
	e.commit(writer, "w-1", "a")
	writer.quiet("the ack waits for the flush")
	e.st.PersistAll()
	if f := viewer.next(); f["t"] != "elements" {
		t.Fatalf("viewer got %v, want the elements frame right after the flush", f)
	}
	if f := writer.next(); f["t"] != "ack" {
		t.Fatalf("writer got %v, want the ack right after the flush", f)
	}
}
