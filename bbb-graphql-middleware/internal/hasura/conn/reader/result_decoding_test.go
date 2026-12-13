package reader

import (
	"context"
	"io"
	"strings"
	"testing"

	"bbb-graphql-middleware/internal/common"

	"github.com/sirupsen/logrus"
	logtest "github.com/sirupsen/logrus/hooks/test"
)

type exitRequested struct{ code int }

// newSubscribedConnection returns a Hasura connection whose browser connection has one active
// subscription, q1. Its logger's ExitFunc panics with exitRequested, so a Fatal is observed
// instead of ending the test process.
func newSubscribedConnection(t *testing.T, meetingId string) (*common.HasuraConnection, *logtest.Hook) {
	t.Helper()
	logger := logrus.New()
	logger.SetOutput(io.Discard)
	logger.ExitFunc = func(code int) { panic(exitRequested{code}) }
	hook := logtest.NewLocal(logger)

	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	t.Cleanup(func() { common.RemoveMeetingHasuraMessageCache(meetingId) })

	bc := &common.BrowserConnection{
		MeetingId:                  meetingId,
		ActiveSubscriptions:        map[string]common.GraphQlSubscription{"q1": {Id: "q1", Type: common.Subscription, OperationName: "S"}},
		FromHasuraToBrowserChannel: common.NewSafeChannelByte(10),
		Context:                    ctx,
		Logger:                     logrus.NewEntry(logger),
	}

	return &common.HasuraConnection{Id: "HC1", BrowserConn: bc, Context: ctx, ContextCancelFunc: cancel}, hook
}

func handleWithoutExit(t *testing.T, hc *common.HasuraConnection, message string) {
	t.Helper()
	defer func() {
		if r := recover(); r != nil {
			if e, ok := r.(exitRequested); ok {
				t.Fatalf("a message from Hasura requested a process exit (code %d)", e.code)
			}
			t.Fatalf("handler panicked: %v", r)
		}
	}()
	handleMessageReceivedFromHasura(hc, []byte(message))
}

func forwarded(hc *common.HasuraConnection) []string {
	var frames []string
	for {
		select {
		case frame := <-hc.BrowserConn.FromHasuraToBrowserChannel.ReceiveChannel():
			frames = append(frames, string(frame))
		default:
			return frames
		}
	}
}

// A "next" message that does not decode as a result is dropped with an error log: nothing is
// forwarded to the browser and the subscription keeps its last data, so the next valid result is
// forwarded as usual.
func TestNextMessageThatDoesNotDecodeIsDropped(t *testing.T) {
	for name, message := range map[string]string{
		"payload is a string":        `{"type":"next","id":"q1","payload":"oops"}`,
		"payload data is a list":     `{"type":"next","id":"q1","payload":{"data":[1,2]}}`,
		"payload data is not object": `{"type":"next","id":"q1","payload":{"data":"x"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			hc, hook := newSubscribedConnection(t, "meeting-"+strings.ReplaceAll(name, " ", "-"))
			const valid = `{"type":"next","id":"q1","payload":{"data":{"user":[{"userId":"u1"}]}}}`

			handleWithoutExit(t, hc, valid)
			if frames := forwarded(hc); len(frames) != 1 {
				t.Fatalf("precondition: a valid result must be forwarded, got %d frames", len(frames))
			}
			lastData := hc.BrowserConn.ActiveSubscriptions["q1"].LastReceivedDataChecksum

			handleWithoutExit(t, hc, message)

			if frames := forwarded(hc); len(frames) != 0 {
				t.Errorf("a message that does not decode was forwarded: %v", frames)
			}
			if got := hc.BrowserConn.ActiveSubscriptions["q1"].LastReceivedDataChecksum; got != lastData {
				t.Error("the subscription's last data changed for a message that was dropped")
			}
			errors := 0
			for _, entry := range hook.AllEntries() {
				if entry.Level == logrus.ErrorLevel && strings.HasPrefix(entry.Message, "Dropping a message from Hasura") {
					errors++
				}
			}
			if errors != 1 {
				t.Errorf("expected one error log for the dropped message, got %d", errors)
			}

			const next = `{"type":"next","id":"q1","payload":{"data":{"user":[{"userId":"u2"}]}}}`
			handleWithoutExit(t, hc, next)
			if frames := forwarded(hc); len(frames) != 1 || !strings.Contains(frames[0], "u2") {
				t.Errorf("the next valid result was not forwarded: %v", frames)
			}
		})
	}
}

// The subscription id is chosen by the browser. A well-formed "next" message from Hasura, with any
// field order, never ends the process, whatever that id is. Ids that do not collide with the rest
// of the message are forwarded with the id the browser chose.
func TestNextMessageForAnySubscriptionIdKeepsTheProcess(t *testing.T) {
	for _, c := range []struct {
		name, id, message string
		forwarded         bool
	}{
		{"plain id", "q1", `{"id":"q1","type":"next","payload":{"data":{"user":[{"name":"x"}]}}}`, true},
		{"id equal to a key of the data", "user", `{"type":"next","id":"user","payload":{"data":{"user":[{"name":"x"}]}}}`, true},
		{"colon id first", ":", `{"id":":","type":"next","payload":{"data":{"user":[{"name":"x"}]}}}`, false},
		{"colon id after type", ":", `{"type":"next","id":":","payload":{"data":{"user":[{"name":"x"}]}}}`, false},
		{"colon id last", ":", `{"payload":{"data":{"user":[{"name":"x"}]}},"type":"next","id":":"}`, false},
	} {
		t.Run(c.name, func(t *testing.T) {
			hc, _ := newSubscribedConnection(t, "meeting-id-"+strings.ReplaceAll(c.name, " ", "-"))
			hc.BrowserConn.ActiveSubscriptions = map[string]common.GraphQlSubscription{
				c.id: {Id: c.id, Type: common.Subscription, OperationName: "S"},
			}

			handleWithoutExit(t, hc, c.message)

			frames := forwarded(hc)
			if c.forwarded && (len(frames) != 1 || !strings.Contains(frames[0], `"id":"`+c.id+`"`)) {
				t.Errorf("expected the result forwarded with id %q, got %v", c.id, frames)
			}
		})
	}
}
