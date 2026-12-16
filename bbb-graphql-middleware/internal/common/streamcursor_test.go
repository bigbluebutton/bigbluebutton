package common

import (
	"bytes"
	"encoding/json"
	"reflect"
	"testing"
)

// A streaming subscription whose cursor is a variable ($since) but that was sent without
// "variables" (or with "variables": null) is stored with a nil Variables map. When the Hasura
// connection is re-established, the retransmitter patches the current cursor value into that map.
func TestPatchCursorWithoutVariables(t *testing.T) {
	for name, message := range map[string]string{
		"variables absent": `{"id":"q1","type":"subscribe","payload":{"operationName":"S","query":"subscription S($since: timestamptz = \"2020-01-01\") { chat_message_stream(cursor: {initial_value: {createdAt: $since}}, batch_size: 10) { createdAt } }"}}`,
		"variables null":   `{"id":"q1","type":"subscribe","payload":{"operationName":"S","variables":null,"query":"subscription S($since: timestamptz = \"2020-01-01\") { chat_message_stream(cursor: {initial_value: {createdAt: $since}}, batch_size: 10) { createdAt } }"}}`,
	} {
		t.Run(name, func(t *testing.T) {
			var browserMessage BrowserSubscribeMessage
			if err := json.Unmarshal([]byte(message), &browserMessage); err != nil {
				t.Fatal(err)
			}
			field, variableName, _ := GetStreamCursorPropsFromBrowserMessage(browserMessage)
			if variableName != "since" {
				t.Fatalf("precondition: expected the cursor variable to be detected, got %q", variableName)
			}

			subscription := GraphQlSubscription{
				Message:                  []byte(message),
				Type:                     Streaming,
				StreamCursorField:        field,
				StreamCursorVariableName: variableName,
				StreamCursorCurrValue:    "2026-11-19T00:00:00Z",
			}

			var patched []byte
			func() {
				defer func() {
					if r := recover(); r != nil {
						t.Fatalf("PatchQuerySettingLastCursorValue panicked: %v", r)
					}
				}()
				patched = PatchQuerySettingLastCursorValue(subscription)
			}()

			var out BrowserSubscribeMessage
			if err := json.Unmarshal(patched, &out); err != nil {
				t.Fatalf("patched message is not JSON: %v", err)
			}
			if out.Payload.Variables["since"] != "2026-11-19T00:00:00Z" {
				t.Fatalf("cursor value not carried into the retransmitted message: %s", patched)
			}
		})
	}
}

// When the cursor value has not changed, the retransmitted message is the stored one, byte for byte.
// When it has changed, the new value goes into the message's variables.
func TestPatchCursorKeepsTheStoredMessageWhenUnchanged(t *testing.T) {
	const query = "subscription S($c: jsonb) { x_stream(cursor: {initial_value: {createdAt: $c}}, batch_size: 1) { createdAt } }"
	subscriptionFor := func(variable string, current any) GraphQlSubscription {
		message := []byte(`{"id":"q1","type":"subscribe","payload":{"operationName":"S","variables":{"c":` + variable + `},"query":"` + query + `"}}`)
		return GraphQlSubscription{Message: message, Type: Streaming, StreamCursorField: "createdAt", StreamCursorVariableName: "c", StreamCursorCurrValue: current}
	}
	decode := func(t *testing.T, s string) any {
		t.Helper()
		var v any
		if err := json.Unmarshal([]byte(s), &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	call := func(t *testing.T, s GraphQlSubscription) (out []byte) {
		t.Helper()
		defer func() {
			if r := recover(); r != nil {
				t.Fatalf("PatchQuerySettingLastCursorValue panicked: %v", r)
			}
		}()
		return PatchQuerySettingLastCursorValue(s)
	}

	for name, value := range map[string]string{
		"unchanged string": `"2020-01-01"`,
		"unchanged number": `5`,
		"unchanged list":   `[1,2]`,
		"unchanged object": `{"a":1}`,
	} {
		t.Run(name, func(t *testing.T) {
			s := subscriptionFor(value, decode(t, value))
			if out := call(t, s); !bytes.Equal(out, s.Message) {
				t.Errorf("the stored message was not reused:\nstored %s\nsent   %s", s.Message, out)
			}
		})
	}

	for name, tc := range map[string][2]string{
		"changed list":   {`[1,2]`, `[1,3]`},
		"changed object": {`{"a":1}`, `{"a":2}`},
	} {
		t.Run(name, func(t *testing.T) {
			s := subscriptionFor(tc[0], decode(t, tc[1]))
			var sent BrowserSubscribeMessage
			if err := json.Unmarshal(call(t, s), &sent); err != nil {
				t.Fatal(err)
			}
			if got := sent.Payload.Variables["c"]; !reflect.DeepEqual(got, decode(t, tc[1])) {
				t.Errorf("cursor variable sent: got %#v, want %s", got, tc[1])
			}
		})
	}
}
