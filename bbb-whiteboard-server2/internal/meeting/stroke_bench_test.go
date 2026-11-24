package meeting_test

import (
	"encoding/json"
	"fmt"
	"math"
	"strconv"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/fracdex"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/meeting"
	"bbb-whiteboard-server2/internal/model"
	"bbb-whiteboard-server2/internal/protocol"
	"bbb-whiteboard-server2/internal/store"
)

// The per-stroke cost of the meeting goroutine: one freedraw element of a few hundred points goes
// through the merge, the ack, an elements frame, the persisted row and the akka message, the paths
// the actor runs for every accepted version (actor.go deliver, write and release, tick.go).

// strokePoints is the size of the benchmark stroke (a few hundred points, as a hand drawn line).
const strokePoints = 300

// strokeBoardSize is how many strokes one board takes before the benchmark starts a fresh one.
const strokeBoardSize = 2048

// parkMiller is the seeded stream of the load generator (whiteboard-load/lib/stroke.mjs makeRng).
func parkMiller(seed int64) func() float64 {
	s := seed
	return func() float64 {
		s = s * 16807 % 2147483647
		return float64(s) / 2147483647
	}
}

// jsNumber is Number::toString for the magnitudes of a stroke (fixed notation, shortest digits).
func jsNumber(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }

// freedrawJSON is a freedraw element as a client commits it: a random walk of points, rounded to
// two decimals as the load generator sends them (twoDecimals), or full doubles as pointer math in
// the browser gives them.
func freedrawJSON(id, index string, points int, twoDecimals bool) string {
	rng := parkMiller(7)
	var b strings.Builder
	px, py := 0.0, 0.0
	b.WriteString(`[`)
	for k := 0; k < points; k++ {
		px += rng()*6 - 3
		py += rng()*6 - 3
		x, y := px, py
		if twoDecimals {
			x, y = math.Round(x*100)/100, math.Round(y*100)/100
		}
		if k > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, "[%s,%s]", jsNumber(x), jsNumber(y))
	}
	b.WriteString(`]`)
	return fmt.Sprintf(`{"id":%q,"type":"freedraw","x":%s,"y":%s,"width":50,"height":50,"angle":0,`+
		`"strokeColor":"#e03131","backgroundColor":"transparent","fillStyle":"solid","strokeWidth":2,`+
		`"strokeStyle":"solid","roughness":1,"opacity":100,"groupIds":[],"frameId":null,"roundness":null,`+
		`"seed":1,"version":1,"versionNonce":1,"isDeleted":false,"boundElements":null,"updated":1700000000000,`+
		`"link":null,"locked":false,"points":%s,"pressures":[],"simulatePressure":true,`+
		`"lastCommittedPoint":null,"index":%q,"customData":{"load":"writer"}}`,
		id, jsNumber(rng()*1300), jsNumber(rng()*700), b.String(), index)
}

// strokeChange is the create of a decoded stroke under another id and index (the points are shared:
// the merge copies the element, it never changes the client's maps).
func strokeChange(proto map[string]any, id, index string) model.Change {
	el := make(map[string]any, len(proto))
	for k, v := range proto {
		el[k] = v
	}
	el["id"], el["index"] = id, index
	return model.Change{Raw: map[string]any{"id": id, "baseVersion": nil, "element": el}}
}

type strokeBench struct {
	proto   map[string]any
	indices []string
	board   *model.Board
	next    int
}

func newStrokeBench(b *testing.B, twoDecimals bool) *strokeBench {
	b.Helper()
	text := `{"t":"commit","txId":"x","pageId":"` + page1 + `","changes":[{"id":"s","baseVersion":null,"element":` +
		freedrawJSON("s", "a0", strokePoints, twoDecimals) + `}]}`
	m, perr := protocol.DecodeClientMessage([]byte(text), protocol.Limits{MaxChangesPerCommit: 500})
	if perr != nil {
		b.Fatalf("stroke does not decode: %v", perr)
	}
	proto, ok := m.Changes[0].Raw["element"].(map[string]any)
	if !ok {
		b.Fatalf("stroke has no element")
	}
	indices, err := fracdex.NKeysBetween("", "", false, false, strokeBoardSize)
	if err != nil {
		b.Fatal(err)
	}
	s := &strokeBench{proto: proto, indices: indices}
	s.reset()
	return s
}

func (s *strokeBench) reset() {
	access := model.NewAccess()
	meeting.ApplySnapshot(access, baseSnapshot())
	n := &counter{next: 1000}
	limits := model.Limits{MaxElementsPerPage: 1 << 30, MaxElementBytes: 1 << 30}
	s.board = model.NewBoard(mID, access, limits, n.nonce, func() int64 { return t0.UnixMilli() })
	s.next = 0
}

// commit is one accepted stroke; the board is replaced, off the clock, when it is full.
func (s *strokeBench) commit(b *testing.B) model.CommitOutcome {
	if s.next == len(s.indices) {
		b.StopTimer()
		s.reset()
		b.StartTimer()
	}
	i := s.next
	s.next++
	id := "s" + strconv.Itoa(i)
	out := s.board.Commit("writer", "client-writer", "tx"+strconv.Itoa(i), page1, []model.Change{strokeChange(s.proto, id, s.indices[i])})
	if len(out.Written) != 1 {
		b.Fatalf("stroke %s not written: %+v", id, out.Ack.Results)
	}
	return out
}

func strokeFrame(out model.CommitOutcome) []byte {
	last := out.Written[len(out.Written)-1]
	return frame.EncodeElements("elements", map[string]any{"pageId": page1, "seq": last.Seq, "by": last.UpdatedBy}, out.Written)
}

func strokeRows(out model.CommitOutcome) []store.Row {
	rows := make([]store.Row, len(out.Written))
	for i, w := range out.Written {
		rows[i] = store.RowOf(w)
	}
	return rows
}

// strokeAkka is the message release publishes for the commit.
func strokeAkka(out model.CommitOutcome) []byte {
	elements := make([]json.RawMessage, len(out.Written))
	lineSeps := make([]bool, len(out.Written))
	for i, w := range out.Written {
		elements[i], lineSeps[i] = w.JSONText()
	}
	body := akka.CommittedBody{PageID: page1, UserID: "writer", Seq: out.Ack.Seq, Elements: elements, LineSeparators: lineSeps}
	return akka.Envelope(akka.Committed, mID, body, t0.UnixMilli())
}

var strokeSink int

// BenchmarkStroke is the meeting goroutine's cost per accepted freedraw stroke, per path and in
// total (stroke: merge, ack, one elements frame, row and akka message).
func BenchmarkStroke(b *testing.B) {
	for _, v := range []struct {
		name        string
		twoDecimals bool
	}{{"points2dp", true}, {"pointsFull", false}} {
		b.Run(v.name, func(b *testing.B) {
			b.Run("merge", func(b *testing.B) {
				strokeBenchSetup(b)
				s := newStrokeBench(b, v.twoDecimals)
				b.ReportAllocs()
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					strokeSink += len(s.commit(b).Written)
				}
			})
			paths := []struct {
				name string
				run  func(model.CommitOutcome) int
			}{
				{"ack", func(out model.CommitOutcome) int { return len(meeting.EncodeAck(out.Ack)) }},
				{"frame", func(out model.CommitOutcome) int { return len(strokeFrame(out)) }},
				{"row", func(out model.CommitOutcome) int { return len(strokeRows(out)[0].JSON) }},
				{"akka", func(out model.CommitOutcome) int { return len(strokeAkka(out)) }},
			}
			for _, p := range paths {
				b.Run(p.name, func(b *testing.B) {
					strokeBenchSetup(b)
					s := newStrokeBench(b, v.twoDecimals)
					out := s.commit(b)
					b.ReportAllocs()
					b.ResetTimer()
					for i := 0; i < b.N; i++ {
						strokeSink += p.run(out)
					}
				})
			}
			b.Run("stroke", func(b *testing.B) {
				strokeBenchSetup(b)
				s := newStrokeBench(b, v.twoDecimals)
				b.ReportAllocs()
				b.ResetTimer()
				for i := 0; i < b.N; i++ {
					out := s.commit(b)
					for _, p := range paths {
						strokeSink += p.run(out)
					}
				}
			})
		})
	}
}
