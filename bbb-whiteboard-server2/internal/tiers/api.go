// Package tiers is the receiver tiers (M4-SPEC sections 1 and 2; src/tick/tiers.ts): what one
// socket gets for one page. An editor (write access) gets previews every tick, a viewer every
// viewerPreviewEvery ticks, a passive socket (its page hidden with view) only a seq item when the
// page changes. Pure: the meeting actor owns the state.
package tiers

import (
	"cmp"
	"slices"
	"strconv"
	"time"

	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/model"
)

// Tier is a receiver tier; its text is the label value of every family with a tier label.
type Tier string

// The tiers.
const (
	Editor  Tier = "editor"
	Viewer  Tier = "viewer"
	Passive Tier = "passive"
)

// All is the tiers in label order.
var All = []Tier{Editor, Viewer, Passive}

// LayerReason is the reason of a layer frame.
type LayerReason string

// The layer reasons.
const (
	WriteAccess   LayerReason = "write-access"
	NoWriteAccess LayerReason = "no-write-access"
	Hidden        LayerReason = "hidden"
)

// ReasonOf is the reason a socket is in tier t (connection.ts tierChanged): Hidden for passive,
// WriteAccess for editor, NoWriteAccess for viewer.
func ReasonOf(t Tier) LayerReason {
	switch t {
	case Passive:
		return Hidden
	case Editor:
		return WriteAccess
	}
	return NoWriteAccess
}

// Hints are the numbers of a layer frame.
type Hints struct {
	TickMs            int
	PreviewIntervalMs int
	PreviewStreams    int
}

// Settings are the tiers section, clamped as tierSettings of ticker.ts (KEditor and KViewer at least
// 0, ViewerPreviewEvery at least 1).
type Settings struct {
	Enabled            bool
	KEditor            int
	KViewer            int
	ViewerPreviewEvery int
	WriterCapacity     int
}

// SettingsFrom reads config.Tiers.
func SettingsFrom(c config.Tiers) Settings {
	return Settings{
		Enabled:            c.Enabled,
		KEditor:            max(0, c.KEditor),
		KViewer:            max(0, c.KViewer),
		ViewerPreviewEvery: max(1, c.ViewerPreviewEvery),
		WriterCapacity:     c.WriterCapacity,
	}
}

// PreviewIntervalMs is the preview cadence hint (welcome.previewIntervalMs): max(50, tickMs).
func PreviewIntervalMs(tickMs int) int { return max(50, tickMs) }

// HintsFor is layerHints of ticker.ts: a viewer gets previewIntervalMs * ViewerPreviewEvery and
// KViewer streams, an editor previewIntervalMs and KEditor, a passive socket previewIntervalMs and 0.
func HintsFor(t Tier, tickMs int, s Settings) Hints {
	base := PreviewIntervalMs(tickMs)
	switch t {
	case Viewer:
		return Hints{TickMs: tickMs, PreviewIntervalMs: base * s.ViewerPreviewEvery, PreviewStreams: s.KViewer}
	case Editor:
		return Hints{TickMs: tickMs, PreviewIntervalMs: base, PreviewStreams: s.KEditor}
	}
	return Hints{TickMs: tickMs, PreviewIntervalMs: base}
}

// Of is tierOf: a hidden page is passive whatever the permission.
func Of(canWrite, visible bool) Tier {
	if !visible {
		return Passive
	}
	if canWrite {
		return Editor
	}
	return Viewer
}

// PreviewsDue says whether tier t gets previews in tick tickNo: an editor always, a passive socket
// never, a viewer when viewerEvery <= 1 or tickNo % viewerEvery == 0.
func PreviewsDue(t Tier, tickNo uint64, viewerEvery int) bool {
	switch t {
	case Editor:
		return true
	case Passive:
		return false
	}
	return viewerEvery <= 1 || tickNo%uint64(viewerEvery) == 0
}

// Candidate is a stream as TopK ranks it: its handle and its last accepted input.
type Candidate struct {
	S           int
	LastInputAt time.Time
}

// TopK is the handles of the k most recent candidates, most recent first, ties by the smaller
// handle; empty for k <= 0.
func TopK(streams []Candidate, k int) []int {
	if k <= 0 || len(streams) == 0 {
		return nil
	}
	sorted := slices.Clone(streams)
	slices.SortFunc(sorted, func(a, b Candidate) int {
		if c := b.LastInputAt.Compare(a.LastInputAt); c != 0 {
			return c
		}
		return cmp.Compare(a.S, b.S)
	})
	out := make([]int, 0, min(k, len(sorted)))
	for i := 0; i < len(sorted) && len(out) < k; i++ {
		out = append(out, sorted[i].S)
	}
	return out
}

// LayerFrame is {"t":"layer","layer":T,"tickMs":N,"previewIntervalMs":N,"previewStreams":N,
// "reason":R}.
func LayerFrame(t Tier, h Hints, reason LayerReason) []byte {
	b := make([]byte, 0, 128)
	b = append(b, `{"t":"layer","layer":`...)
	b = model.AppendJSON(b, string(t))
	b = append(b, `,"tickMs":`...)
	b = strconv.AppendInt(b, int64(h.TickMs), 10)
	b = append(b, `,"previewIntervalMs":`...)
	b = strconv.AppendInt(b, int64(h.PreviewIntervalMs), 10)
	b = append(b, `,"previewStreams":`...)
	b = strconv.AppendInt(b, int64(h.PreviewStreams), 10)
	b = append(b, `,"reason":`...)
	b = model.AppendJSON(b, string(reason))
	return append(b, '}')
}

// SeqFrame is {"t":"seq","pageId":P,"seq":N}.
func SeqFrame(pageID string, seq int64) []byte {
	b := make([]byte, 0, 32+len(pageID))
	b = append(b, `{"t":"seq","pageId":`...)
	b = model.AppendJSON(b, pageID)
	b = append(b, `,"seq":`...)
	b = strconv.AppendInt(b, seq, 10)
	return append(b, '}')
}
