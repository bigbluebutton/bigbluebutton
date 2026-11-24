// Package preview is the incremental preview (M3-SPEC sections 1 and 2, M4-SPEC sections 1, 2 and
// 6; src/preview/codec.ts and src/preview/streams.ts): the point codec and the in-progress elements of
// one page as streams, drained once per tick into the items of both forms (the delta form of
// preview-delta readers, the v1 legacy form), with per tier cursors and a sticky K.
//
// Pure: times are passed in, nothing here locks, sends or counts a metric. The meeting's preview hub
// keeps one PagePreviews per page under its mutex; the gateway's reader feeds it (keyframe, delta,
// set, end) and the meeting actor drains it in its tick (see INTERFACES.md).
//
// Texts are byte for byte those of the Node server: JSON.stringify of the element in the writer's key
// order (Element keeps the members as JSON.parse read them), numbers as ECMAScript writes them
// (model.AppendJSON), keyframe items {"s","k","id","by","element","q"}.
package preview

import (
	"time"

	"bbb-whiteboard-server2/internal/config"
)

// Quantum is the delta unit: 1/Quantum px.
const Quantum = 10

// Point is one freedraw point [x, y].
type Point [2]float64

// Settings are the preview section (previewSettings of ticker.ts).
type Settings struct {
	MaxBytesPerStreamPerSecond int
	TimeoutMs                  int
	ResyncMinIntervalMs        int
}

// SettingsFrom reads config.Preview.
func SettingsFrom(c config.Preview) Settings {
	return Settings{
		MaxBytesPerStreamPerSecond: c.MaxBytesPerStreamPerSecond,
		TimeoutMs:                  c.TimeoutMs,
		ResyncMinIntervalMs:        c.ResyncMinIntervalMs,
	}
}

// Member is one member of a JSON object: its key and its value as JSON.stringify writes it.
type Member struct {
	Key   string
	Value []byte
}

// Element is an in-progress element as its writer sent it: its id, its members in JSON.parse order,
// and Text, the whole object as JSON.stringify writes it.
type Element struct {
	ID      string
	Members []Member
	Text    []byte
}

// Options of one page's streams.
type Options struct {
	MaxBytesPerStreamPerSecond int
	Timeout                    time.Duration
	// MaxStreamBytes ends a stream whose element would grow past it (limits.maxElementBytes); 0 for
	// no limit.
	MaxStreamBytes int
}

// DeltaResult is the outcome of Delta; except OK its text is the wb_previews_dropped_total reason.
type DeltaResult string

// The delta outcomes.
const (
	DeltaOK         DeltaResult = "ok"
	DeltaOutOfOrder DeltaResult = "out-of-order"
	DeltaBytesRate  DeltaResult = "bytes-rate"
	DeltaTooLarge   DeltaResult = "too-large"
	DeltaUnknown    DeltaResult = "unknown"
)

// SetResult is the outcome of Set.
type SetResult string

// The set outcomes.
const (
	SetOK       SetResult = "ok"
	SetUnknown  SetResult = "unknown"
	SetRejected SetResult = "rejected"
)

// Kind is the kind of a delta form item; its String is the wb_preview_items_out_total kind.
type Kind uint8

// The item kinds.
const (
	KindKeyframe Kind = iota
	KindDelta
	KindSet
	KindEnd
)

// String is "keyframe", "delta", "set" or "end".
func (k Kind) String() string {
	switch k {
	case KindKeyframe:
		return "keyframe"
	case KindDelta:
		return "delta"
	case KindSet:
		return "set"
	case KindEnd:
		return "end"
	}
	return "unknown"
}

// KeyframeReason is why a keyframe is sent (wb_preview_keyframes_total{reason}).
type KeyframeReason string

// The keyframe reasons.
const (
	ReasonStart     KeyframeReason = "start"
	ReasonSubscribe KeyframeReason = "subscribe"
	ReasonSkipped   KeyframeReason = "skipped"
	ReasonResync    KeyframeReason = "resync"
	ReasonFields    KeyframeReason = "fields"
)

// KHoldDrains is how many drains without input a member of a tier's K keeps its slot (sticky K).
const KHoldDrains = 2

// Item is one item of the delta form ({s,k:1,...}, {s,from,pts}, {s,set}, {s,end:1}), with its author
// (visibility) and the tag its writer gave (the hub passes the writer's peer).
type Item[T comparable] struct {
	S    int
	By   string
	Tag  T
	Kind Kind
	// Reason is set on a keyframe of the shared items: a new stream (start), a whole element again
	// (fields) or, from a tier drain, a stream entering the tier's K (skipped).
	Reason KeyframeReason
	Text   []byte
}

// LegacyItem is one v1 item {"by":B,"element":E} of the legacy form.
type LegacyItem[T comparable] struct {
	S    int
	By   string
	Tag  T
	Text []byte
}

// Tick is the items of one drain in both forms.
type Tick[T comparable] struct {
	Delta  []Item[T]
	Legacy []LegacyItem[T]
}

// TierTick is one tier's drain: the items, the handles that entered its K, the K itself and the
// changed streams the K left out (wb_previews_dropped_total{reason="stream-cap"}).
type TierTick[T comparable] struct {
	Tick[T]
	Entered []int
	InK     []int
	Capped  int
}

// Stream is what Get tells of a live stream.
type Stream[T comparable] struct {
	S   int
	By  string
	Tag T
}
