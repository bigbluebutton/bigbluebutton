package meeting_test

// Fixes of the streams review: shared compression for a peer that is not a TickPeer, and the page
// compression counted per unit as ticker.ts does.

import (
	"bytes"
	"context"
	"fmt"
	"sync/atomic"
	"testing"

	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/meeting/meetingtest"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/preview"
)

// A peer granted deflate that only has the plain lane (no SendTick) still gets the shared elements
// of a tick: the unit's text, never nothing.
func TestM5UnitToAPeerWithoutSendTickGoesOutAsText(t *testing.T) {
	h := m5Harness(t)
	plain := h.join("viewer")
	plain.post(meeting.Inbound{Msg: plain.decode(fmt.Sprintf(`{"t":"hello","protocol":1,"clientId":%q}`, plain.clientID)), Caps: stDeflateCaps()})
	if f := plain.next(); f["t"] != "welcome" {
		t.Fatalf("expected welcome, got %v", f)
	}
	plain.subscribe(page1)
	h.advance()
	if f := plain.next(); f["t"] != "batch" {
		t.Fatalf("expected the page answer in a batch, got %v", f)
	}
	writer := h.stConnect("writer", stDeflateCaps())
	writer.canPreview(page1)
	writer.commitMany("big-1", stBig...)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	for {
		raw, ok := plain.peer.TryNext(meetingtest.Wait)
		if !ok {
			t.Fatalf("the shared elements of the tick never reached the peer")
		}
		if bytes.Contains(raw, []byte(`"t":"elements"`)) {
			if !bytes.Contains(raw, []byte(`"b10"`)) {
				t.Fatalf("elements without the commit: %s", raw)
			}
			return
		}
	}
}

// pagePeer is a tick peer whose writer, like the gateway's, writes the page answers of a deflate
// socket as their binary frames (BinaryFrames counts the page compression).
type pagePeer struct {
	*stPeer
	binary atomic.Int32
}

func (p *pagePeer) SendTick(msgs []meeting.TickMessage) bool {
	for _, m := range msgs {
		if m.Page != nil && m.Page.Deflate() {
			for range m.Page.BinaryFrames() {
				p.binary.Add(1)
			}
		}
	}
	return p.stPeer.SendTick(msgs)
}

func (h *harness) pageJoin(user string) (*stClient, *pagePeer) {
	h.t.Helper()
	peer := &pagePeer{stPeer: newStPeer(h.t, user)}
	ctx, cancel := context.WithTimeout(h.ctx, meetingtest.Wait)
	defer cancel()
	sess, err := h.reg.Join(ctx, identity(user), peer)
	if err != nil {
		h.t.Fatalf("Join(%s): %v", user, err)
	}
	c := &stClient{t: h.t, h: h, user: user, peer: peer.stPeer, sess: sess, caps: stDeflateCaps()}
	c.hello()
	return c, peer
}

// The chunks of one page answer that several deflate sockets get in the same tick are one unit
// each (ticker.ts compressUnits): wb_shared_frame_receivers{kind="page"} observes the receivers once
// per chunk, and a chunk under minBytes is one skipped_small, whatever the number of sockets.
func TestM5PageChunksAreCountedOncePerUnit(t *testing.T) {
	h := m5Harness(t)
	stWithViewers(h, "viewer2", "viewer3", "viewer4")
	small := stOutcome("page", "skipped_small")
	both := func(a, b string) (*pagePeer, *pagePeer) {
		ca, pa := h.pageJoin(a)
		cb, pb := h.pageJoin(b)
		ca.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
		cb.send(fmt.Sprintf(`{"t":"subscribe","pageId":%q}`, page1))
		h.settle()
		h.advance()
		ca.nextTick()
		cb.nextTick()
		return pa, pb
	}
	// The empty page: one small chunk for two sockets.
	pa, pb := both("viewer", "viewer2")
	if pa.binary.Load() != 1 || pb.binary.Load() != 1 {
		t.Fatalf("one chunk each: %d %d", pa.binary.Load(), pb.binary.Load())
	}
	if got := stOutcome("page", "skipped_small") - small; got != 1 {
		t.Fatalf("skipped_small %v for one unit of two receivers, want 1", got)
	}
	// A large page: compressed once, cache_hit for the other, one receivers sample of 2 per chunk.
	writer := h.stConnect("writer", stDeflateCaps())
	writer.canPreview(page1)
	writer.commitMany("big-1", stBig...)
	h.st.WaitWrites(t, 1)
	h.flush()
	h.advance()
	count, sum := stHist(t, metrics.SharedFrameReceivers, "page")
	pc, pd := both("viewer3", "viewer4")
	chunks := pc.binary.Load()
	if chunks < 1 || pd.binary.Load() != chunks {
		t.Fatalf("chunks %d %d", chunks, pd.binary.Load())
	}
	c2, s2 := stHist(t, metrics.SharedFrameReceivers, "page")
	if c2-count != uint64(chunks) || s2-sum != float64(2*chunks) {
		t.Fatalf("receivers: %d samples summing %v for %d chunks of two sockets, want %d samples of 2", c2-count, s2-sum, chunks, chunks)
	}
}

// A delta reader skipped as a slow recipient gets its keyframes later with the reason skipped,
// whatever mark it had (ticker.ts streamPreviewsFor sets {reason: 'skipped', handles: null}).
func TestM3SlowRecipientMarkIsSkipped(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	h.advance()
	h.settle()
	reader := h.stJoin("viewer", stDeltaCaps())
	reader.hello()
	reader.peer.SetSkips(true)
	skipped, subscribe := stCounterWith(metrics.PreviewKeyframes, "skipped"), stCounterWith(metrics.PreviewKeyframes, "subscribe")
	slow := stCounterWith(metrics.PreviewsDropped, "slow-recipient")
	reader.send(`{"t":"subscribe","pageId":"slide-1/1"}`)
	// The answer, then ticks with deltas the slow reader skips while its subscribe mark waits.
	from := len(stBase)
	pts := stManyPoints(from + 5)
	for i := 0; i < 3; i++ {
		h.settle()
		if r := writer.deltas("f1", from, stEnc(pts[:from+1], from)); r != preview.DeltaOK {
			t.Fatalf("delta: %s", r)
		}
		from++
		h.advance()
	}
	h.settle()
	if stCounterWith(metrics.PreviewsDropped, "slow-recipient") == slow {
		t.Fatalf("the reader never skipped a preview")
	}
	reader.peer.SetSkips(false)
	// The next delta makes the reader a target again: its keyframe goes out.
	if r := writer.deltas("f1", from, stEnc(pts[:from+1], from)); r != preview.DeltaOK {
		t.Fatalf("delta: %s", r)
	}
	h.advance()
	h.settle()
	if kfs := stPreviewItems(stPartsOf(t, reader.peer.TicksSince(0))); len(kfs) != 1 || !stIsKF(kfs[0]) {
		t.Fatalf("one keyframe for the reader: %s", stShape(kfs))
	}
	if got := stCounterWith(metrics.PreviewKeyframes, "subscribe") - subscribe; got != 0 {
		t.Fatalf("keyframes counted as subscribe after a skip: %v", got)
	}
	if got := stCounterWith(metrics.PreviewKeyframes, "skipped") - skipped; got != 1 {
		t.Fatalf("wb_preview_keyframes_total{reason=skipped} moved by %v, want 1", got)
	}
}

// The keyframes of a resync come in the order the handles were asked (the Set of ticker.ts), not
// in handle order.
func TestM3ResyncKeyframesInAskedOrder(t *testing.T) {
	h := m3Harness(t)
	writer := h.stConnect("writer", stDeltaCaps())
	reader := h.stConnect("viewer", stDeltaCaps())
	writer.canPreview(page1)
	writer.keyframe("f1", stBase)
	writer.keyframe("f2", stBase)
	h.advance()
	handles := map[string]int{}
	for _, i := range reader.items() {
		handles[i["id"].(string)] = stHandle(i)
	}
	if handles["f1"] >= handles["f2"] {
		t.Fatalf("handles %v", handles)
	}
	if !reader.sess.PreviewResync(page1, handles["f2"]) || !reader.sess.PreviewResync(page1, handles["f1"]) {
		t.Fatalf("PreviewResync refused")
	}
	h.settle()
	h.advance()
	items := reader.items()
	if len(items) != 2 || stHandle(items[0]) != handles["f2"] || stHandle(items[1]) != handles["f1"] {
		t.Fatalf("keyframes f2 then f1: %s", stShape(items))
	}
}
