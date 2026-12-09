package websrv

// Test for the idle sweep. It uses the harness of preinit_test.go.

import (
	"os"
	"os/exec"
	"testing"
	"time"

	"bbb-graphql-middleware/config"
)

// Child process: four idle peers that never answer the close handshake, and the real idle sweep.
// The routine never returns and the timeout it reads is changed, so it runs in its own process.
func TestChildIdleSweep(t *testing.T) {
	if os.Getenv("IDLE_SWEEP_CHILD") != "1" {
		t.Skip("child only")
	}
	config.GetConfig().Server.WebsocketIdleTimeoutSeconds = 0 // every connection is idle on the first sweep
	h := newPreauthHarness(t)

	const peers = 4
	for i := 0; i < peers; i++ {
		c, _ := h.dial(t) // never read: does not answer the close handshake
		defer c.CloseNow()
	}

	go InvalidateIdleBrowserConnectionsRoutine() // first sweep after 15s
	sweep := time.Now().Add(15 * time.Second)
	if !waitFor(15*time.Second+time.Duration(peers)*6*time.Second, func() bool { return h.returned.Load() == peers }) {
		t.Fatalf("only %d of %d idle peers were released", h.returned.Load(), peers)
	}
	if took := time.Since(sweep); took > 7*time.Second {
		t.Fatalf("the last of %d silent peers was released %v after the sweep started, want at most one close timeout", peers, took.Round(100*time.Millisecond))
	}
}

// One silent peer does not delay the closing of the other idle connections.
func TestIdleSweepIsNotSerializedBySilentPeers(t *testing.T) {
	cmd := exec.Command(os.Args[0], "-test.run=^TestChildIdleSweep$", "-test.count=1", "-test.v")
	cmd.Env = append(os.Environ(), "IDLE_SWEEP_CHILD=1")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v\n%s", err, out)
	}
}
