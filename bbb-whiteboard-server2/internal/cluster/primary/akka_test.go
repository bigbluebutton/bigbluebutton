package primary

import (
	"bytes"
	"fmt"
	"sync"
	"testing"
	"time"

	dto "github.com/prometheus/client_model/go"

	"bbb-whiteboard-server2/internal/akka"
	"bbb-whiteboard-server2/internal/clock"
	"bbb-whiteboard-server2/internal/cluster"
)

func akkaRaw(name, meetingID string) []byte {
	return []byte(`{"envelope":{"name":"` + name + `","routing":{"sender":"bbb-apps-akka"},"timestamp":1700000000000},` +
		`"core":{"header":{"name":"` + name + `","meetingId":"` + meetingID + `"},"body":{}}}`)
}

type routed struct {
	j   int
	raw []byte
}

func filteredCount(t *testing.T) float64 {
	t.Helper()
	var m dto.Metric
	if err := akkaFiltered.Write(&m); err != nil {
		t.Fatal(err)
	}
	return m.GetCounter().GetValue()
}

func TestRouterByMeeting(t *testing.T) {
	var mu sync.Mutex
	var got []routed
	down := map[int]bool{}
	r := NewRouter(3, func(j int, raw []byte) bool {
		mu.Lock()
		defer mu.Unlock()
		if down[j] {
			return false
		}
		got = append(got, routed{j, raw})
		return true
	}, clock.NewFake(t0), discard())

	// Every handled name goes, unchanged, to processorOf(meetingId).
	for i, name := range akka.Handled {
		mid := fmt.Sprintf("meeting-%d", i)
		raw := akkaRaw(name, mid)
		r.Handle(raw)
		mu.Lock()
		last := got[len(got)-1]
		mu.Unlock()
		if want := cluster.ProcessorOf(mid, 3); last.j != want || !bytes.Equal(last.raw, raw) {
			t.Fatalf("%s of %s went to p%d (%q), want p%d unchanged", name, mid, last.j, last.raw, want)
		}
	}
	n := len(got)

	// Filtered: counted, never sent.
	before := filteredCount(t)
	r.Handle(akkaRaw("SomethingElseEvtMsg", "meeting-1"))
	r.Handle([]byte(`not json`))
	if d := filteredCount(t) - before; d != 2 {
		t.Fatalf("wb_akka_filtered_total +%v, want +2", d)
	}
	// Passes the pre-filter but has no meeting id: dropped, not counted as filtered.
	r.Handle([]byte(`{"core":{"header":{"name":"UserJoinedMeetingEvtMsg"},"body":{}}}`))
	if d := filteredCount(t) - before; d != 2 {
		t.Fatalf("wb_akka_filtered_total +%v after a message without meeting, want +2", d)
	}
	if len(got) != n {
		t.Fatalf("%d messages sent for filtered ones", len(got)-n)
	}

	// The processor is down: dropped and counted.
	mid := "meeting-down"
	mu.Lock()
	down[cluster.ProcessorOf(mid, 3)] = true
	mu.Unlock()
	r.Handle(akkaRaw(akka.UserJoined, mid))
	r.Handle(akkaRaw(akka.UserLeft, mid))
	if r.Dropped() != 2 || len(got) != n {
		t.Fatalf("dropped %d, sent %d", r.Dropped(), len(got)-n)
	}
}

// The drop warning is written at most every 5 s.
func TestRouterDropLogThrottle(t *testing.T) {
	clk := clock.NewFake(t0)
	var buf syncBuf
	r := NewRouter(1, func(int, []byte) bool { return false }, clk, logTo(&buf))
	r.Handle(akkaRaw(akka.UserJoined, "m"))
	r.Handle(akkaRaw(akka.UserJoined, "m"))
	clk.Advance(4 * time.Second)
	r.Handle(akkaRaw(akka.UserJoined, "m"))
	if n := buf.count("akka events dropped"); n != 1 {
		t.Fatalf("%d warnings within 5 s, want 1", n)
	}
	clk.Advance(time.Second)
	r.Handle(akkaRaw(akka.UserJoined, "m"))
	if n := buf.count("akka events dropped"); n != 2 {
		t.Fatalf("%d warnings after 5 s, want 2", n)
	}
}
