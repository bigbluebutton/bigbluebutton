package common

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"
)

func sendWaitResult(s *SafeChannelByte, ctx context.Context) <-chan bool {
	done := make(chan bool, 1)
	go func() { done <- s.SendWait(ctx, []byte("x")) }()

	return done
}

func expectParked(t *testing.T, done <-chan bool) {
	t.Helper()
	select {
	case ok := <-done:
		t.Fatalf("SendWait returned %v on a frozen channel", ok)
	case <-time.After(100 * time.Millisecond):
	}
}

func expectReturn(t *testing.T, done <-chan bool, want bool, after string) {
	t.Helper()
	select {
	case ok := <-done:
		if ok != want {
			t.Fatalf("SendWait returned %v after %s, want %v", ok, after, want)
		}
	case <-time.After(2 * time.Second):
		t.Fatalf("SendWait still blocked 2s after %s", after)
	}
}

// A SendWait parked on a frozen channel returns once its context is canceled.
func TestSendWaitOnFrozenChannelHonorsContext(t *testing.T) {
	s := NewSafeChannelByte(1)
	s.FreezeChannel()
	ctx, cancel := context.WithCancel(context.Background())
	done := sendWaitResult(s, ctx)
	expectParked(t, done)
	cancel()
	expectReturn(t, done, false, "the context was canceled")
}

// Unfreezing releases the parked senders and their values are delivered.
func TestSendWaitResumesAfterUnfreeze(t *testing.T) {
	s := NewSafeChannelByte(2)
	s.FreezeChannel()
	s.FreezeChannel() // a second freeze is a no-op
	if !s.Frozen() {
		t.Fatal("the channel should be frozen")
	}
	done := sendWaitResult(s, context.Background())
	expectParked(t, done)
	s.UnfreezeChannel()
	expectReturn(t, done, true, "the channel was unfrozen")
	if s.Frozen() {
		t.Fatal("the channel should not be frozen")
	}
	if v, _ := s.Receive(); string(v) != "x" {
		t.Fatalf("unexpected value %q", v)
	}
	s.UnfreezeChannel() // a second unfreeze is a no-op
}

// Closing releases the parked senders without delivering, and a closed channel is not frozen again.
func TestCloseReleasesFrozenSenders(t *testing.T) {
	s := NewSafeChannelByte(1)
	s.FreezeChannel()
	done := sendWaitResult(s, context.Background())
	expectParked(t, done)
	s.Close()
	expectReturn(t, done, false, "the channel was closed")

	s.FreezeChannel()
	expectReturn(t, sendWaitResult(s, context.Background()), false, "freezing a closed channel")
	s.Close() // idempotent
}

// Child processes: freeze racing with unfreeze or close on the same channel, many rounds. A failure
// here is a fatal runtime error, outside any recover, so it runs in a separate process.
func TestChildFreezeUnfreezeRace(t *testing.T) {
	if os.Getenv("SAFECHANNEL_CHILD") != "1" {
		t.Skip("child only")
	}
	for round := 0; round < 300000; round++ {
		s := NewSafeChannelByte(1)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); s.FreezeChannel() }()
		go func() { defer wg.Done(); s.UnfreezeChannel() }()
		wg.Wait()
		s.UnfreezeChannel()
	}
}

func TestChildFreezeCloseRace(t *testing.T) {
	if os.Getenv("SAFECHANNEL_CHILD") != "1" {
		t.Skip("child only")
	}
	for round := 0; round < 300000; round++ {
		s := NewSafeChannelByte(1)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() { defer wg.Done(); s.FreezeChannel() }()
		go func() { defer wg.Done(); s.Close() }()
		wg.Wait()
	}
}

// Concurrent freeze against unfreeze or close never ends the process.
//
// This depends on a race, so against the code before the pause gate was reworked it fails most of
// the time, not always: it failed in 59 of 61 runs on 4.0 and in 59 of 61 on 3.0, on a 16-core
// machine.
func TestConcurrentFreezeNeverKillsProcess(t *testing.T) {
	for _, child := range []string{"TestChildFreezeUnfreezeRace", "TestChildFreezeCloseRace"} {
		cmd := exec.Command(os.Args[0], "-test.run=^"+child+"$", "-test.count=1", "-test.timeout=120s")
		cmd.Env = append(os.Environ(), "SAFECHANNEL_CHILD=1", "GOMAXPROCS=8")
		out, err := cmd.CombinedOutput()
		if err != nil {
			text := string(out)
			if i := strings.Index(text, "\n\ngoroutine"); i > 0 {
				text = text[:i]
			}
			t.Errorf("%s: process died: %v\n%s", child, err, text)
		}
	}
}
