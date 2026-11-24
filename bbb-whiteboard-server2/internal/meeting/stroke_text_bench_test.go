package meeting_test

import (
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

// strokeText is the element text release publishes: the one the board keeps with the version.
func strokeText(s model.Stored) []byte { return s.JSON() }

// strokeBenchSetup turns the check of kept texts off for the benchmark (it re-encodes every read).
func strokeBenchSetup(b *testing.B) {
	prev := model.VerifyJSON(false)
	b.Cleanup(func() { model.VerifyJSON(prev) })
}
