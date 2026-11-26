// FuzzDecodeClientMessage (B0B1-SPEC.md 2.5): no panic on any bytes; a decoded message re-encodes
// and decodes to the same message; an error carries one of the codes connection.ts sends from the
// decoder. The seed corpus is testdata/fuzz/FuzzDecodeClientMessage (the Go fuzzer reads the
// package's testdata) plus every text of the tables in protocol_test.go.
//
// Symbols relied on: those listed in protocol_test.go.
package protocol

import (
	"testing"
)

// The error codes the decoder may answer with (connection.ts onMessage, dispatch, onHello,
// onSubscribe, onCommit, onClearPage). "internal" and "storage-unavailable" belong to the connection.
var decoderCodes = map[string]bool{"protocol": true, "invalid-page": true, "unknown-message": true}

var knownTypes = map[string]bool{
	"hello": true, "subscribe": true, "commit": true, "clearPage": true, "preview": true, "previewResync": true,
	"view": true, "unsubscribe": true, "hb": true, "ping": true, "stats": true,
}

func FuzzDecodeClientMessage(f *testing.F) {
	for _, c := range errorCases {
		f.Add([]byte(c.text))
	}
	for _, cases := range messageCases {
		for _, c := range cases {
			f.Add([]byte(c.text))
		}
	}
	f.Add([]byte(commitText(501)))
	f.Fuzz(func(t *testing.T, data []byte) {
		msg, err := DecodeClientMessage(data, limits)
		if err != nil {
			if !decoderCodes[err.Code] {
				t.Fatalf("error code %q for %q", err.Code, data)
			}
			if err.Message == "" {
				t.Fatalf("empty error message for %q", data)
			}
			return
		}
		if !knownTypes[msg.T] {
			t.Fatalf("decoded %q with unknown type %q", data, msg.T)
		}
		if msg.Dropped {
			return
		}
		encoded := EncodeClientMessage(msg)
		again, err := DecodeClientMessage(encoded, limits)
		if err != nil {
			t.Fatalf("re-decode of %s (from %q): %s %q", encoded, data, err.Code, err.Message)
		}
		if again.Dropped {
			t.Fatalf("re-decode of %s (from %q) dropped", encoded, data)
		}
		sameMessage(t, again, msg)
	})
}
