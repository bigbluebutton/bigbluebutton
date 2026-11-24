// Shared fakes of the akka tests: a Router that records what it was given, a Publisher that records
// the snapshot requests, a PublishFunc that records payloads, and the small waits a test needs when
// the code under test runs on another goroutine.
package akka_test

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"sync"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/akka"
)

// waitTimeout bounds every wait on another goroutine; the tests do not sleep for time to pass, they
// poll until a condition holds.
const waitTimeout = 5 * time.Second

// settleTime is how long a test waits before it says something did not happen.
const settleTime = 50 * time.Millisecond

func discardLog() *slog.Logger { return slog.New(slog.NewTextHandler(io.Discard, nil)) }

// waitFor polls cond until it holds or the test fails with what.
func waitFor(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(waitTimeout)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
		time.Sleep(time.Millisecond)
	}
}

// fakeRouter records the messages routed to it.
type fakeRouter struct {
	mu   sync.Mutex
	msgs []akka.Message
}

func (r *fakeRouter) Route(m akka.Message) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.msgs = append(r.msgs, m)
}

func (r *fakeRouter) routed() []akka.Message {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]akka.Message(nil), r.msgs...)
}

// published is one call of Publisher.Publish as the fakes record it.
type published struct {
	name, meetingID string
	body            []byte
}

// bodyField reads one string field of the published body (requestId of a snapshot request).
func (p published) bodyField(t *testing.T, key string) string {
	t.Helper()
	var m map[string]any
	if err := json.Unmarshal(p.body, &m); err != nil {
		t.Fatalf("published body %q is not JSON: %v", p.body, err)
	}
	s, _ := m[key].(string)
	return s
}

// fakePublisher is the Publisher the Snapshotter publishes its requests through.
type fakePublisher struct {
	mu   sync.Mutex
	pubs []published
}

func (p *fakePublisher) Publish(name, meetingID string, body any) {
	raw, err := json.Marshal(body)
	if err != nil {
		panic(fmt.Sprintf("fakePublisher: body does not marshal: %v", err))
	}
	p.mu.Lock()
	defer p.mu.Unlock()
	p.pubs = append(p.pubs, published{name: name, meetingID: meetingID, body: raw})
}

func (p *fakePublisher) all() []published {
	p.mu.Lock()
	defer p.mu.Unlock()
	return append([]published(nil), p.pubs...)
}

func (p *fakePublisher) count() int { return len(p.all()) }

// waitCount waits until exactly n requests were published and returns them.
func (p *fakePublisher) waitCount(t *testing.T, n int) []published {
	t.Helper()
	waitFor(t, fmt.Sprintf("%d published requests", n), func() bool { return p.count() >= n })
	pubs := p.all()
	if len(pubs) != n {
		t.Fatalf("%d requests published, want %d: %+v", len(pubs), n, pubs)
	}
	return pubs
}

// recorder is a PublishFunc that keeps every payload (and may fail chosen calls).
type recorder struct {
	mu       sync.Mutex
	channels []string
	payloads [][]byte
	fail     func(call int, payload []byte) error
}

func (r *recorder) publish(_ context.Context, channel string, payload []byte) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.channels = append(r.channels, channel)
	r.payloads = append(r.payloads, append([]byte(nil), payload...))
	if r.fail != nil {
		return r.fail(len(r.payloads), payload)
	}
	return nil
}

func (r *recorder) count() int {
	r.mu.Lock()
	defer r.mu.Unlock()
	return len(r.payloads)
}

func (r *recorder) all() [][]byte {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([][]byte(nil), r.payloads...)
}

func (r *recorder) channelsSeen() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.channels...)
}

// envelope is the published JSON as the tests read it back.
type envelope struct {
	Envelope struct {
		Name    string `json:"name"`
		Routing struct {
			Sender string `json:"sender"`
		} `json:"routing"`
		Timestamp int64 `json:"timestamp"`
	} `json:"envelope"`
	Core struct {
		Header struct {
			Name      string `json:"name"`
			MeetingID string `json:"meetingId"`
		} `json:"header"`
		Body json.RawMessage `json:"body"`
	} `json:"core"`
}

func decodeEnvelope(t *testing.T, raw []byte) envelope {
	t.Helper()
	var e envelope
	if err := json.Unmarshal(raw, &e); err != nil {
		t.Fatalf("payload %q is not an envelope: %v", raw, err)
	}
	return e
}

// committedSeq reads body.seq of a published commit.
func committedSeq(t *testing.T, raw []byte) (meetingID string, seq int64) {
	t.Helper()
	e := decodeEnvelope(t, raw)
	var body akka.CommittedBody
	if err := json.Unmarshal(e.Core.Body, &body); err != nil {
		t.Fatalf("body %q is not a CommittedBody: %v", e.Core.Body, err)
	}
	return e.Core.Header.MeetingID, body.Seq
}

// akkaRaw builds a message in the shape akka-apps publishes: the name in envelope and header, the
// meeting id in the header, the body in core.
func akkaRaw(name, meetingID string, body string) []byte {
	return []byte(`{"envelope":{"name":"` + name + `","routing":{"sender":"bbb-apps-akka"},"timestamp":1700000000000},` +
		`"core":{"header":{"name":"` + name + `","meetingId":"` + meetingID + `"},"body":` + body + `}}`)
}
