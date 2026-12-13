package writer

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"bbb-graphql-middleware/config"
	"bbb-graphql-middleware/internal/common"
	"bbb-graphql-middleware/internal/hasura/retransmiter"

	"github.com/coder/websocket"
	"github.com/sirupsen/logrus"
	"golang.org/x/time/rate"
)

// writerLoop runs the real HasuraConnectionWriter against a Hasura stand-in served by an in-process
// httptest server. Messages the writer forwards arrive on forwarded; replies it sends to the browser
// (errors) arrive on the browser connection's FromHasuraToBrowserChannel.
type writerLoop struct {
	bc        *common.BrowserConnection
	hc        *common.HasuraConnection
	forwarded chan string
	wg        sync.WaitGroup
}

func startWriterLoop(t *testing.T) *writerLoop {
	t.Helper()
	l := &writerLoop{forwarded: make(chan string, 16)}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		conn, err := websocket.Accept(w, r, nil)
		if err != nil {
			return
		}
		conn.SetReadLimit(-1)
		defer conn.CloseNow()
		for {
			_, data, err := conn.Read(r.Context())
			if err != nil {
				return
			}
			if !strings.Contains(string(data), `"connection_init"`) {
				l.forwarded <- string(data)
			}
		}
	}))
	t.Cleanup(server.Close)

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	ws, _, err := websocket.Dial(ctx, "ws"+strings.TrimPrefix(server.URL, "http"), nil)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	t.Cleanup(func() { ws.CloseNow() })

	logger := logrus.New()
	logger.SetOutput(io.Discard)
	l.bc = &common.BrowserConnection{
		Id:                             "BC1",
		MeetingId:                      "loop-meeting",
		UserId:                         "u1",
		CurrentlyInMeeting:             true,
		Context:                        ctx,
		ContextCancelFunc:              cancel,
		ActiveSubscriptions:            map[string]common.GraphQlSubscription{},
		ActiveStreamings:               map[string][]string{},
		FromBrowserToHasuraChannel:     common.NewSafeChannel[*common.BrowserMessage](16),
		FromHasuraToBrowserChannel:     common.NewSafeChannelByte(16),
		FromBrowserToHasuraRateLimiter: rate.NewLimiter(rate.Inf, 0),
		Logger:                         logrus.NewEntry(logger),
	}
	hcCtx, hcCancel := context.WithCancel(ctx)
	l.hc = &common.HasuraConnection{Id: "HC1", BrowserConn: l.bc, Websocket: ws, Context: hcCtx, ContextCancelFunc: hcCancel}

	l.wg.Add(1)
	go HasuraConnectionWriter(l.hc, &l.wg, []byte(`{"type":"connection_init","payload":{}}`))
	t.Cleanup(func() { hcCancel(); l.wg.Wait() })

	return l
}

func loopSubscribe(id, query string, variables map[string]any) []byte {
	return loopSubscribeNamed(id, "S", query, variables)
}

func loopSubscribeNamed(id, operationName, query string, variables map[string]any) []byte {
	payload := map[string]any{"operationName": operationName, "query": query}
	if variables != nil {
		payload["variables"] = variables
	}
	b, _ := json.Marshal(map[string]any{"id": id, "type": "subscribe", "payload": payload})

	return b
}

// send hands one browser message to the writer and returns what happened to it: the forwarded
// message, or the error the browser received.
func (l *writerLoop) send(t *testing.T, message []byte) (forwarded string, refusal string) {
	t.Helper()
	l.bc.FromBrowserToHasuraChannel.SendWait(context.Background(), asTheReaderSends(message))
	select {
	case f := <-l.forwarded:
		return f, ""
	case e := <-l.bc.FromHasuraToBrowserChannel.ReceiveChannel():
		return "", string(e)
	case <-time.After(10 * time.Second):
		t.Fatal("the writer neither forwarded the message nor refused it")
	}

	return "", ""
}

func setLimits(t *testing.T, length, depth int) {
	t.Helper()
	server := &config.GetConfig().Server
	previousLength, previousDepth := server.MaxQueryLength, server.MaxQueryDepth
	server.MaxQueryLength, server.MaxQueryDepth = length, depth
	t.Cleanup(func() { server.MaxQueryLength, server.MaxQueryDepth = previousLength, previousDepth })
}

// shallowWithTokens returns a query of selection depth 2 whose '{' and '[' add up to tokens, made of
// one inline filter with many conditions.
func shallowWithTokens(tokens int) string {
	conditions := tokens - 4 // the selection, the filter object, its list and the inner selection
	return "subscription S { a(where: {_or: [" + strings.Repeat("{b: 1},", conditions) + "]}) { c } }"
}

// shallowCompact is like shallowWithTokens, with empty objects, so that many tokens fit in a short
// query.
func shallowCompact(tokens int) string {
	conditions := tokens - 4
	return "subscription S { a(where: {_or: [" + strings.Repeat("{}", conditions) + "]}) { c } }"
}

// With the default limits, a shallow document with more than a thousand braces and brackets that
// fits in the default length is forwarded.
func TestLoopForwardsAShallowDocumentWithTheDefaultLimits(t *testing.T) {
	setLimits(t, 5000, 6)
	l := startWriterLoop(t)

	query := shallowCompact(1004)
	if len(query) > 5000 {
		t.Fatalf("precondition: the query must fit in the default length, it has %d characters", len(query))
	}
	if forwarded, refusal := l.send(t, loopSubscribe("q1", query, nil)); forwarded == "" {
		t.Fatalf("a shallow document within the default limits was refused: %q", refusal)
	}
}

// With max_query_length above the nesting bound, the bound is the effective limit.
func TestLoopNestingBoundAppliesWithALongerMaxLength(t *testing.T) {
	setLimits(t, 30000, 6)
	l := startWriterLoop(t)

	query := shallowCompact(5001)
	if len(query) > 30000 {
		t.Fatalf("precondition: the query must fit in the configured length, it has %d characters", len(query))
	}
	forwarded, refusal := l.send(t, loopSubscribe("q1", query, nil))
	if forwarded != "" || !strings.Contains(refusal, "5001 braces and brackets and the max allowed is 5000") {
		t.Fatalf("expected a refusal naming the nesting limit, got forwarded=%t refusal=%q", forwarded != "", refusal)
	}
}

// The length is checked before anything parses the query. The query below is far over the default
// length and nested deep enough to be over the default depth, but shallow enough to parse safely,
// so the test depends on the order of the checks and not on any stack bound.
func TestLoopChecksLengthBeforeDepth(t *testing.T) {
	setLimits(t, 5000, 6)
	l := startWriterLoop(t)

	query := "subscription S " + strings.Repeat("{a", 2500) + strings.Repeat("}", 2500)
	_, refusal := l.send(t, loopSubscribe("q1", query, nil))
	if !strings.Contains(refusal, "is not valid with length") {
		t.Fatalf("expected the length refusal, got %q", refusal)
	}
}

// Just above the nesting bound, a shallow document is refused with a message naming that limit,
// whatever max_query_depth is.
func TestLoopRefusesJustAboveTheNestingBound(t *testing.T) {
	for _, depth := range []int{6, 0, 100_000} {
		t.Run(fmt.Sprintf("max_query_depth=%d", depth), func(t *testing.T) {
			setLimits(t, 0, depth)
			l := startWriterLoop(t)

			forwarded, refusal := l.send(t, loopSubscribe("q1", shallowWithTokens(5001), nil))
			if forwarded != "" || !strings.Contains(refusal, "5001 braces and brackets and the max allowed is 5000") {
				t.Fatalf("expected a refusal naming the nesting limit, got forwarded=%t refusal=%q", forwarded != "", refusal)
			}
		})
	}
}

// At the bound, the same shallow document is forwarded.
func TestLoopForwardsAtTheNestingBound(t *testing.T) {
	setLimits(t, 0, 6)
	l := startWriterLoop(t)

	forwarded, refusal := l.send(t, loopSubscribe("q1", shallowWithTokens(5000), nil))
	if forwarded == "" {
		t.Fatalf("a document at the bound was refused: %q", refusal)
	}
}

// A streaming subscription whose cursor is a variable holding a list or an object is forwarded and
// stored with that value as its current cursor. The next Hasura connection retransmits it, which
// compares the variable with the stored cursor.
func TestCompositeCursorVariableIsRetransmitted(t *testing.T) {
	for name, value := range map[string]any{
		"list":       []any{1, 2},
		"empty list": []any{},
		"object":     map[string]any{"a": 1},
	} {
		t.Run(name, func(t *testing.T) {
			setLimits(t, 5000, 6)
			l := startWriterLoop(t)

			query := "subscription S($c: jsonb) { x_stream(cursor: {initial_value: {createdAt: $c}}, batch_size: 1) { createdAt } }"
			if forwarded, refusal := l.send(t, loopSubscribe("q1", query, map[string]any{"c": value})); forwarded == "" {
				t.Fatalf("precondition: the subscription must be forwarded, got %q", refusal)
			}
			if l.bc.ActiveSubscriptions["q1"].Type != common.Streaming {
				t.Fatal("precondition: the subscription must be stored as streaming")
			}

			// The Hasura connection ends; the next one retransmits the active subscriptions.
			l.hc.ContextCancelFunc()
			l.wg.Wait()
			next := &common.HasuraConnection{Id: "HC2", BrowserConn: l.bc, Context: context.Background()}

			func() {
				defer func() {
					if r := recover(); r != nil {
						t.Fatalf("retransmitting the subscription panicked: %v", r)
					}
				}()
				retransmiter.RetransmitSubscriptionStartMessages(next)
			}()

			select {
			case m := <-l.bc.FromBrowserToHasuraChannel.ReceiveChannel():
				if !strings.Contains(string(m.Raw), `"id":"q1"`) {
					t.Fatalf("unexpected retransmitted message: %s", m.Raw)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("the subscription was not retransmitted")
			}
		})
	}
}

// A connection that is not in the meeting reaches the same retransmission when the operation name,
// which the client chooses, is one of those allowed for connections not in the meeting.
func TestCompositeCursorVariableNotInMeeting(t *testing.T) {
	setLimits(t, 5000, 6)
	l := startWriterLoop(t)
	l.bc.Lock()
	l.bc.CurrentlyInMeeting = false
	l.bc.Unlock()

	operationName := config.AllowedSubscriptionsForNotInMeetingUsers[0]
	query := "subscription " + operationName + "($c: jsonb) { x_stream(cursor: {initial_value: {createdAt: $c}}, batch_size: 1) { createdAt } }"
	if forwarded, refusal := l.send(t, loopSubscribeNamed("q1", operationName, query, map[string]any{"c": []any{1, 2}})); forwarded == "" {
		t.Fatalf("precondition: the subscription must be forwarded, got %q", refusal)
	}

	l.hc.ContextCancelFunc()
	l.wg.Wait()
	next := &common.HasuraConnection{Id: "HC2", BrowserConn: l.bc, Context: context.Background()}
	func() {
		defer func() {
			if r := recover(); r != nil {
				t.Fatalf("retransmitting the subscription panicked: %v", r)
			}
		}()
		retransmiter.RetransmitSubscriptionStartMessages(next)
	}()

	select {
	case <-l.bc.FromBrowserToHasuraChannel.ReceiveChannel():
	case <-time.After(5 * time.Second):
		t.Fatal("the subscription was not retransmitted")
	}
}
