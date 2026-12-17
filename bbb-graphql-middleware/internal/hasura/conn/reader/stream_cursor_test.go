package reader

import (
	"context"
	"encoding/json"
	"io"
	"reflect"
	"testing"

	"bbb-graphql-middleware/internal/common"

	"github.com/sirupsen/logrus"
)

// A streaming result whose cursor field holds a list or an object becomes the subscription's
// current cursor; the next result compares its cursor with that one.
func TestCompositeCursorFieldInConsecutiveResults(t *testing.T) {
	for name, values := range map[string][2]string{
		"object": {`{"a":1}`, `{"a":2}`},
		"list":   {`[1,2]`, `[1,3]`},
	} {
		t.Run(name, func(t *testing.T) {
			meetingId := "cursor-meeting-" + name
			t.Cleanup(func() { common.RemoveMeetingStreamCursorValueCache(meetingId) })

			logger := logrus.New()
			logger.SetOutput(io.Discard)
			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)
			bc := &common.BrowserConnection{
				MeetingId: meetingId,
				ActiveSubscriptions: map[string]common.GraphQlSubscription{
					"q1": {Id: "q1", Type: common.Streaming, OperationName: "S", StreamCursorField: "createdAt"},
				},
				FromHasuraToBrowserChannel: common.NewSafeChannelByte(16),
				Context:                    ctx,
				Logger:                     logrus.NewEntry(logger),
			}
			hc := &common.HasuraConnection{Id: "HC1", BrowserConn: bc, Context: ctx, ContextCancelFunc: cancel}

			for _, cursor := range values {
				message := `{"type":"next","id":"q1","payload":{"data":{"x_stream":[{"createdAt":` + cursor + `}]}}}`
				func() {
					defer func() {
						if r := recover(); r != nil {
							t.Fatalf("handling a result with cursor %s panicked: %v", cursor, r)
						}
					}()
					handleMessageReceivedFromHasura(hc, []byte(message))
				}()
			}

			var want any
			_ = jsonUnmarshal(values[1], &want)
			if got := bc.ActiveSubscriptions["q1"].StreamCursorCurrValue; !reflect.DeepEqual(got, want) {
				t.Errorf("current cursor: got %#v, want %#v", got, want)
			}
		})
	}
}

func jsonUnmarshal(s string, v any) error { return json.Unmarshal([]byte(s), v) }

// The cursor stored from the client's variable is a list or an object, and the first result from
// Hasura carries a composite cursor too.
func TestCompositeClientCursorThenCompositeFirstResult(t *testing.T) {
	for name, tc := range map[string]struct {
		stored any
		first  string
	}{
		"object": {map[string]any{"a": 0.0}, `{"a":1}`},
		"list":   {[]any{0.0}, `[1]`},
	} {
		t.Run(name, func(t *testing.T) {
			meetingId := "cursor-first-meeting-" + name
			t.Cleanup(func() { common.RemoveMeetingStreamCursorValueCache(meetingId) })

			logger := logrus.New()
			logger.SetOutput(io.Discard)
			ctx, cancel := context.WithCancel(context.Background())
			t.Cleanup(cancel)
			bc := &common.BrowserConnection{
				MeetingId: meetingId,
				ActiveSubscriptions: map[string]common.GraphQlSubscription{
					"q1": {Id: "q1", Type: common.Streaming, OperationName: "S", StreamCursorField: "createdAt", StreamCursorVariableName: "c", StreamCursorCurrValue: tc.stored},
				},
				FromHasuraToBrowserChannel: common.NewSafeChannelByte(16),
				Context:                    ctx,
				Logger:                     logrus.NewEntry(logger),
			}
			hc := &common.HasuraConnection{Id: "HC1", BrowserConn: bc, Context: ctx, ContextCancelFunc: cancel}

			message := `{"type":"next","id":"q1","payload":{"data":{"x_stream":[{"createdAt":` + tc.first + `}]}}}`
			func() {
				defer func() {
					if r := recover(); r != nil {
						t.Fatalf("handling the first result panicked: %v", r)
					}
				}()
				handleMessageReceivedFromHasura(hc, []byte(message))
			}()

			var want any
			_ = jsonUnmarshal(tc.first, &want)
			if got := bc.ActiveSubscriptions["q1"].StreamCursorCurrValue; !reflect.DeepEqual(got, want) {
				t.Errorf("current cursor: got %#v, want %#v", got, want)
			}
		})
	}
}
