package main

import (
	"strconv"
	"testing"
	"time"
)

// TestShutdownFitsTheStopTimeout: the in-process shutdown (sockets closed with 1012, the Postgres
// queue drained, the publish grace) ends before systemd's TimeoutStopSec, so a slow drain is never
// cut by SIGKILL in its middle.
func TestShutdownFitsTheStopTimeout(t *testing.T) {
	u := parseUnit(t, readFile(t, unitPath))
	sec, err := strconv.Atoi(u.single(t, "Service", "TimeoutStopSec"))
	if err != nil {
		t.Fatalf("TimeoutStopSec: %v", err)
	}
	stop := time.Duration(sec) * time.Second
	// One second for the rest of the stop: the parts' goroutines, the last log lines.
	if budget := socketsDrain + storeDrain + publishGrace + time.Second; budget > stop {
		t.Fatalf("shutdown budget %v over TimeoutStopSec %v", budget, stop)
	}
}

// TestBufferedKb: socketBufferedMaxKb is Math.round(max / 1024) (index.ts).
func TestBufferedKb(t *testing.T) {
	cases := []struct{ bytes, kb int64 }{{0, 0}, {511, 0}, {512, 1}, {1023, 1}, {1024, 1}, {1535, 1}, {1536, 2}, {10 << 20, 10240}}
	for _, c := range cases {
		if got := bufferedKb(c.bytes); got != c.kb {
			t.Errorf("bufferedKb(%d) = %d, want %d", c.bytes, got, c.kb)
		}
	}
}
