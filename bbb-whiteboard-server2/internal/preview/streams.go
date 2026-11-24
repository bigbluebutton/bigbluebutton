package preview

import (
	"slices"
	"strconv"
	"time"

	"bbb-whiteboard-server2/internal/tiers"
)

// setFields are the fields a set may change; stringFields must be strings, the others finite
// numbers (a set reaches every reader and the legacy element as it is).
var setFields = map[string]bool{
	"x": false, "y": false, "width": false, "height": false, "angle": false, "opacity": false,
	"text": true, "strokeColor": true,
}

// The drained tiers, as indexes of a stream's cursors.
const (
	tierEditor = 0
	tierViewer = 1
)

func tierIndex(t tiers.Tier) (int, bool) {
	switch t {
	case tiers.Editor:
		return tierEditor, true
	case tiers.Viewer:
		return tierViewer, true
	}
	return 0, false
}

// cursor is where one tier is in one stream (M4).
type cursor struct {
	// known: the tier got a keyframe of the stream at some point (an end is worth sending).
	known bool
	// inK: in the tier's K at its last drain.
	inK bool
	// quiet: drains of the tier in a row without input to the stream.
	quiet int
	// from: the point count the tier's readers have.
	from     int
	keyframe KeyframeReason // "" (none), ReasonStart or ReasonFields
	set      []Member       // nil: nothing set
	changed  bool
	// json: the element as the tier's last drain left it.
	json []byte
}

func newCursor() cursor { return cursor{keyframe: ReasonStart, changed: true} }

type stream[T comparable] struct {
	s   int
	id  string
	by  string
	tag T
	// base: the element as last sent whole, with the accepted sets applied (its own points ignored).
	base    []Member
	points  []Point
	numeric bool
	// last: the last input (the timeout); accepted: the last input taken (the K ranks by it).
	last, accepted time.Time
	// opened: when it was opened or restarted (a commit received before that does not end it).
	opened time.Time
	// size: about the bytes of the element with every point so far.
	size        int
	windowAt    time.Time
	windowBytes int
	// The M3 tick cursor: a keyframe to share (and why), the deltas since from, the fields set.
	keyframe     KeyframeReason
	keyframeJSON []byte
	from         int
	pts          []int64
	set          []Member
	changed      bool
	// json: the legacy element text while it is valid; nil once deltas or sets came.
	json []byte
	// tickJSON: the element as the readers have it after the last M3 tick.
	tickJSON []byte
	// M4: every delta since the keyframe, from point logBase on, and each tier's cursor.
	log     []int64
	logBase int
	cur     *[2]cursor
}

type endedStream[T comparable] struct {
	st   *stream[T]
	keep bool
}

type tierState[T comparable] struct {
	ended []endedStream[T]
	dirty bool
}

// PagePreviews is the streams of one page. Handles start at 1 and are never reused while it lives.
// Not safe for concurrent use (the preview hub locks it). live keeps the streams in handle order,
// which is the insertion order of the Node Map (a restart keeps its place, a new stream gets the
// next handle and goes last).
type PagePreviews[T comparable] struct {
	opts     Options
	byID     map[string]*stream[T]
	byHandle map[int]*stream[T]
	live     []*stream[T]
	ended    []endedStream[T]
	next     int
	tiers    *[2]tierState[T]
}

// NewPagePreviews has no stream.
func NewPagePreviews[T comparable](o Options) *PagePreviews[T] {
	return &PagePreviews[T]{opts: o, byID: map[string]*stream[T]{}, byHandle: map[int]*stream[T]{}, next: 1}
}

// Size is the number of live streams.
func (p *PagePreviews[T]) Size() int { return len(p.live) }

// Get is the live stream of an element id.
func (p *PagePreviews[T]) Get(id string) (Stream[T], bool) {
	st, ok := p.byID[id]
	if !ok {
		return Stream[T]{}, false
	}
	return Stream[T]{S: st.s, By: st.by, Tag: st.tag}, true
}

// Keyframe opens the stream of el.ID, or restarts it (same handle; restarted true): the element and
// its points replace the stream's, a stream whose start was not drained yet stays a start, otherwise
// the next drain sends a keyframe with reason fields. Points are numeric only when every entry of
// "points" is an array of at least two finite numbers. The size starts at the UTF-16 length of
// el.Text.
func (p *PagePreviews[T]) Keyframe(el Element, by string, now time.Time, tag T) (s int, restarted bool) {
	points, numeric := parsePoints(el.Members)
	if !numeric {
		points = nil
	}
	text := el.Text
	size := utf16Len(text)
	if known, ok := p.byID[el.ID]; ok {
		known.by = by
		known.tag = tag
		known.base = el.Members
		known.points = points
		known.numeric = numeric
		known.last = now
		known.accepted = now
		known.opened = now
		known.size = size
		// A keyframe of a stream the readers have not got yet is still its start.
		if known.keyframe != ReasonStart {
			known.keyframe = ReasonFields
		}
		known.keyframeJSON = text
		known.from = len(points)
		known.pts = nil
		known.set = nil
		known.changed = true
		known.json = text
		known.log = nil
		known.logBase = len(points)
		if known.cur != nil {
			for i := range known.cur {
				c := &known.cur[i]
				if c.keyframe != ReasonStart {
					if c.known {
						c.keyframe = ReasonFields
					} else {
						c.keyframe = ReasonStart
					}
				}
				c.set = nil
				c.changed = true
			}
			p.dirty()
		}
		return known.s, true
	}
	s = p.next
	p.next++
	st := &stream[T]{
		s: s, id: el.ID, by: by, tag: tag, base: el.Members, points: points, numeric: numeric,
		last: now, accepted: now, opened: now, size: size, windowAt: now,
		keyframe: ReasonStart, keyframeJSON: text, from: len(points), changed: true, json: text,
		logBase: len(points),
	}
	if p.tiers != nil {
		st.cur = &[2]cursor{newCursor(), newCursor()}
		p.dirty()
	}
	p.byID[el.ID] = st
	p.byHandle[s] = st
	p.live = append(p.live, st)
	return s, false
}

// Delta is delta(id, from, pts, bytes, now): bytes count against the stream's budget per second
// (over it the stream ends, keeping what it got: DeltaBytesRate); a non numeric stream or a from
// that is not the point count is DeltaOutOfOrder; growing the element past MaxStreamBytes ends the
// stream (DeltaTooLarge); otherwise the points are decoded from the last point and appended.
func (p *PagePreviews[T]) Delta(id string, from int, pts []int64, bytes int, now time.Time) DeltaResult {
	st, ok := p.byID[id]
	if !ok {
		return DeltaUnknown
	}
	st.last = now
	if now.Sub(st.windowAt) >= time.Second {
		st.windowAt = now
		st.windowBytes = 0
	}
	st.windowBytes += bytes
	if st.windowBytes > p.opts.MaxBytesPerStreamPerSecond {
		p.close(st, false)
		return DeltaBytesRate
	}
	if !st.numeric || from != len(st.points) {
		return DeltaOutOfOrder
	}
	// Decoded from the last point only: the stroke is not copied on every delta.
	var lastBase []Point
	if n := len(st.points); n > 0 {
		lastBase = st.points[n-1:]
	}
	added := DecodeDeltas(lastBase, pts)[len(lastBase):]
	grown := 0
	var num []byte
	for _, pt := range added {
		num = appendNumber(num[:0], pt[0])
		grown += len(num)
		num = appendNumber(num[:0], pt[1])
		grown += len(num) + 4
	}
	if limit := p.opts.MaxStreamBytes; limit > 0 && st.size+grown > limit {
		// What the readers got so far stays valid; the stream ends after it.
		p.close(st, true)
		return DeltaTooLarge
	}
	st.size += grown
	st.accepted = now
	st.points = append(st.points, added...)
	if st.cur != nil {
		st.log = append(st.log, pts...)
		st.cur[tierEditor].changed = true
		st.cur[tierViewer].changed = true
		p.dirty()
	} else {
		st.pts = append(st.pts, pts...)
	}
	st.changed = true
	st.json = nil
	return DeltaOK
}

// Set merges fields into the element ({...base, ...fields}: a known key keeps its place, a new one is
// appended): all or nothing, only x, y, width, height, angle, opacity (numbers) and text,
// strokeColor (strings), at least one field, else SetRejected.
func (p *PagePreviews[T]) Set(id string, fields []Member, now time.Time) SetResult {
	st, ok := p.byID[id]
	if !ok {
		return SetUnknown
	}
	st.last = now
	if len(fields) == 0 {
		return SetRejected
	}
	for _, f := range fields {
		isString, allowed := setFields[f.Key]
		if !allowed {
			return SetRejected
		}
		if isString {
			if len(f.Value) == 0 || f.Value[0] != '"' {
				return SetRejected
			}
		} else if _, ok := finiteNumber(f.Value); !ok {
			return SetRejected
		}
	}
	st.base = merge(st.base, fields)
	st.accepted = now
	if st.cur != nil {
		for i := range st.cur {
			st.cur[i].set = merge(st.cur[i].set, fields)
			st.cur[i].changed = true
		}
		p.dirty()
	} else {
		st.set = merge(st.set, fields)
	}
	st.changed = true
	st.json = nil
	return SetOK
}

// End ends the stream of an element id and returns its handle; readers get {s,end:1} once, after what
// the stream got in this tick, or without it when discard is set (a commit supersedes it). With a
// non zero openedBy only a stream opened or restarted at or before it ends. False when no stream
// ended.
func (p *PagePreviews[T]) End(id string, now time.Time, discard bool, openedBy time.Time) (int, bool) {
	st, ok := p.byID[id]
	if !ok {
		return 0, false
	}
	if !openedBy.IsZero() && st.opened.After(openedBy) {
		return 0, false
	}
	p.close(st, !discard)
	return st.s, true
}

// Sweep ends the streams without input for more than Timeout and returns their handles.
func (p *PagePreviews[T]) Sweep(now time.Time) []int {
	var out []int
	for _, st := range slices.Clone(p.live) {
		if now.Sub(st.last) > p.opts.Timeout {
			p.close(st, true)
			out = append(out, st.s)
		}
	}
	return out
}

func (p *PagePreviews[T]) close(st *stream[T], keep bool) {
	delete(p.byID, st.id)
	delete(p.byHandle, st.s)
	if i := slices.Index(p.live, st); i >= 0 {
		p.live = slices.Delete(p.live, i, i+1)
	}
	if p.tiers != nil {
		p.tiers[tierEditor].ended = append(p.tiers[tierEditor].ended, endedStream[T]{st, keep})
		p.tiers[tierViewer].ended = append(p.tiers[tierViewer].ended, endedStream[T]{st, keep})
		p.dirty()
	} else {
		p.ended = append(p.ended, endedStream[T]{st, keep})
	}
}

func (p *PagePreviews[T]) dirty() {
	if p.tiers == nil {
		return
	}
	p.tiers[tierEditor].dirty = true
	p.tiers[tierViewer].dirty = true
}

// Drain is the text form of Tick.
func (p *PagePreviews[T]) Drain() (delta, legacy [][]byte) {
	tk := p.Tick()
	for _, i := range tk.Delta {
		delta = append(delta, i.Text)
	}
	for _, i := range tk.Legacy {
		legacy = append(legacy, i.Text)
	}
	return delta, legacy
}

// Tick is the M3 drain (tiers off): ended streams first (their pending items when kept, then the
// end), then each changed stream's keyframe, deltas since the last tick and set fields, with its
// legacy item (base, sets and every point so far); the shared cursor is reset.
func (p *PagePreviews[T]) Tick() Tick[T] {
	var out Tick[T]
	changed := func(st *stream[T]) {
		if st.keyframe != "" {
			out.Delta = append(out.Delta, Item[T]{
				S: st.s, By: st.by, Tag: st.tag, Kind: KindKeyframe, Reason: st.keyframe, Text: keyframeText(st, st.keyframeJSON),
			})
		}
		if len(st.pts) > 0 {
			out.Delta = append(out.Delta, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindDelta, Text: deltaText(st.s, st.from, st.pts)})
		}
		if st.set != nil {
			out.Delta = append(out.Delta, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindSet, Text: setText(st.s, st.set)})
		}
		st.tickJSON = elementJSON(st)
		out.Legacy = append(out.Legacy, LegacyItem[T]{S: st.s, By: st.by, Tag: st.tag, Text: LegacyText(st.by, st.tickJSON)})
		st.keyframe = ""
		st.from = len(st.points)
		st.pts = nil
		st.set = nil
		st.changed = false
	}
	// Ended streams first: a reader hides an ended stream by element id, so its end must come
	// before a new stream of the same id opened in the same tick.
	for _, e := range p.ended {
		if e.keep && e.st.changed {
			changed(e.st)
		}
		out.Delta = append(out.Delta, Item[T]{S: e.st.s, By: e.st.by, Tag: e.st.tag, Kind: KindEnd, Text: endText(e.st.s)})
	}
	p.ended = nil
	for _, st := range p.live {
		if st.changed {
			changed(st)
		}
	}
	return out
}

// Keyframes is the text form of KeyframeItems(nil, false).
func (p *PagePreviews[T]) Keyframes() [][]byte {
	var out [][]byte
	for _, i := range p.KeyframeItems(nil, false) {
		out = append(out, i.Text)
	}
	return out
}

// listOf is the live streams of these handles in their order (unknown ones skipped), or every
// live stream when only is nil.
func (p *PagePreviews[T]) listOf(only []int) []*stream[T] {
	if only == nil {
		return p.live
	}
	out := make([]*stream[T], 0, len(only))
	for _, s := range only {
		if st, ok := p.byHandle[s]; ok {
			out = append(out, st)
		}
	}
	return out
}

// KeyframeItems is a keyframe per live stream (only these handles when only is not nil) for one
// reader. asSent: the element as the last drain left it, unless its (re)start is still to be shared.
func (p *PagePreviews[T]) KeyframeItems(only []int, asSent bool) []Item[T] {
	var out []Item[T]
	for _, st := range p.listOf(only) {
		var element []byte
		if asSent && st.keyframe == "" && st.tickJSON != nil {
			element = st.tickJSON
		} else {
			element = elementJSON(st)
		}
		out = append(out, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindKeyframe, Text: keyframeText(st, element)})
	}
	return out
}

// Has reports a live stream with handle s.
func (p *PagePreviews[T]) Has(s int) bool {
	_, ok := p.byHandle[s]
	return ok
}

// Handles are the live handles in ascending order.
func (p *PagePreviews[T]) Handles() []int {
	out := make([]int, len(p.live))
	for i, st := range p.live {
		out[i] = st.s
	}
	return out
}

// CountBy adds the live streams to into, keyed by fn(tag) (wb_preview_streams_active by the author's
// tier).
func (p *PagePreviews[T]) CountBy(fn func(tag T) string, into map[string]int) {
	for _, st := range p.live {
		into[fn(st.tag)]++
	}
}

// enableTiers drains the page per tier from now on: every live stream gets cursors that have not
// seen it.
func (p *PagePreviews[T]) enableTiers() *[2]tierState[T] {
	if p.tiers != nil {
		return p.tiers
	}
	ended := p.ended
	p.ended = nil
	p.tiers = &[2]tierState[T]{
		{ended: slices.Clone(ended), dirty: true},
		{ended: slices.Clone(ended), dirty: true},
	}
	for _, st := range p.live {
		st.cur = &[2]cursor{newCursor(), newCursor()}
		// What the shared M3 cursor held is in the points: the cursors start with a keyframe.
		st.log = nil
		st.logBase = len(st.points)
		st.pts = nil
	}
	return p.tiers
}

// DirtyFor says something changed for tier t since its last drain (before the first tier drain: any
// live or ended stream).
func (p *PagePreviews[T]) DirtyFor(t tiers.Tier) bool {
	ti, ok := tierIndex(t)
	if !ok {
		return false
	}
	if p.tiers != nil {
		return p.tiers[ti].dirty
	}
	return len(p.live) > 0 || len(p.ended) > 0
}

// DrainTier is the text form of TierTick.
func (p *PagePreviews[T]) DrainTier(t tiers.Tier, k int) (delta, legacy [][]byte, entered []int) {
	tt := p.TierTick(t, k)
	for _, i := range tt.Delta {
		delta = append(delta, i.Text)
	}
	for _, i := range tt.Legacy {
		legacy = append(legacy, i.Text)
	}
	return delta, legacy, tt.Entered
}

// TierTick is tierTick(tier, k) of streams.ts, t Editor or Viewer: from the first call on the page is
// drained per tier (Tick is not used any more). The ends of streams the tier knew, then for each
// stream of the tier's sticky K a keyframe when it entered the K (or was opened or restarted), else
// the deltas since the tier's point count (cut from the log since the keyframe) and the fields set.
// Changed streams outside the K send nothing and count in Capped.
func (p *PagePreviews[T]) TierTick(t tiers.Tier, k int) TierTick[T] {
	var out TierTick[T]
	ti, ok := tierIndex(t)
	if !ok {
		return out
	}
	state := &p.enableTiers()[ti]
	state.dirty = false
	emit := func(st *stream[T], c *cursor, enters bool) {
		json := elementJSON(st)
		if enters || c.keyframe != "" {
			reason := ReasonStart
			if c.keyframe == ReasonFields {
				reason = ReasonFields
			} else if c.known || c.keyframe == "" {
				reason = ReasonSkipped
			}
			out.Delta = append(out.Delta, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindKeyframe, Reason: reason, Text: keyframeText(st, json)})
			if enters {
				out.Entered = append(out.Entered, st.s)
			}
		} else {
			if len(st.points) > c.from {
				at := min(max(0, (c.from-st.logBase)*2), len(st.log))
				out.Delta = append(out.Delta, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindDelta, Text: deltaText(st.s, c.from, st.log[at:])})
			}
			if c.set != nil {
				out.Delta = append(out.Delta, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindSet, Text: setText(st.s, c.set)})
			}
		}
		out.Legacy = append(out.Legacy, LegacyItem[T]{S: st.s, By: st.by, Tag: st.tag, Text: LegacyText(st.by, json)})
		c.known = true
		c.inK = true
		c.from = len(st.points)
		c.keyframe = ""
		c.set = nil
		c.changed = false
		c.json = json
	}
	// An ended stream gets its end only: its last points would make it one stream more than the K
	// for that tick, and the commit that usually follows carries the whole element.
	for _, e := range state.ended {
		if e.st.cur == nil || !e.st.cur[ti].known {
			continue
		}
		out.Delta = append(out.Delta, Item[T]{S: e.st.s, By: e.st.by, Tag: e.st.tag, Kind: KindEnd, Text: endText(e.st.s)})
	}
	state.ended = nil
	live := slices.Clone(p.live)
	out.InK = p.pickK(live, ti, k)
	for _, st := range live {
		c := &st.cur[ti]
		if slices.Contains(out.InK, st.s) {
			enters := !c.inK
			if enters || c.changed || c.keyframe != "" {
				emit(st, c, enters)
			}
		} else {
			if c.changed {
				out.Capped++
			}
			c.inK = false
			c.changed = false
			c.set = nil
		}
	}
	return out
}

// pickK is the tier's sticky K for this drain (M4-SPEC section 6): a member that got input in the
// tier's last KHoldDrains drains keeps its slot; the other slots go to the most recent of the rest
// by last accepted input, ties by handle.
func (p *PagePreviews[T]) pickK(live []*stream[T], ti, k int) []int {
	var held, rest []tiers.Candidate
	for _, st := range live {
		c := &st.cur[ti]
		if c.changed {
			c.quiet = 0
		} else {
			c.quiet++
		}
		cand := tiers.Candidate{S: st.s, LastInputAt: st.accepted}
		if c.inK && c.quiet < KHoldDrains {
			held = append(held, cand)
		} else {
			rest = append(rest, cand)
		}
	}
	out := tiers.TopK(held, k)
	return append(out, tiers.TopK(rest, k-len(out))...)
}

// TierKeyframeItems is a keyframe per stream in tier t's K as its last drain left it (the tier's next
// deltas start there), for one reader; only these handles when only is not nil.
func (p *PagePreviews[T]) TierKeyframeItems(t tiers.Tier, only []int) []Item[T] {
	ti, ok := tierIndex(t)
	if !ok {
		return nil
	}
	var out []Item[T]
	for _, st := range p.listOf(only) {
		if st.cur == nil || !st.cur[ti].inK {
			continue
		}
		c := &st.cur[ti]
		element := c.json
		if c.keyframe != "" || c.json == nil {
			element = elementJSON(st)
		}
		out = append(out, Item[T]{S: st.s, By: st.by, Tag: st.tag, Kind: KindKeyframe, Text: keyframeText(st, element)})
	}
	return out
}

func keyframeText[T comparable](st *stream[T], element []byte) []byte {
	b := make([]byte, 0, 48+len(st.id)+len(st.by)+len(element))
	b = append(b, `{"s":`...)
	b = strconv.AppendInt(b, int64(st.s), 10)
	b = append(b, `,"k":1,"id":`...)
	b = appendString(b, st.id)
	b = append(b, `,"by":`...)
	b = appendString(b, st.by)
	b = append(b, `,"element":`...)
	b = append(b, element...)
	b = append(b, `,"q":`...)
	b = strconv.AppendInt(b, Quantum, 10)
	return append(b, '}')
}

func deltaText(s, from int, pts []int64) []byte {
	b := make([]byte, 0, 32+4*len(pts))
	b = append(b, `{"s":`...)
	b = strconv.AppendInt(b, int64(s), 10)
	b = append(b, `,"from":`...)
	b = strconv.AppendInt(b, int64(from), 10)
	b = append(b, `,"pts":[`...)
	b = appendInts(b, pts)
	return append(b, "]}"...)
}

func setText(s int, set []Member) []byte {
	b := append([]byte(`{"s":`), strconv.Itoa(s)...)
	b = append(b, `,"set":`...)
	b = appendObject(b, set)
	return append(b, '}')
}

func endText(s int) []byte {
	b := append([]byte(`{"s":`), strconv.Itoa(s)...)
	return append(b, `,"end":1}`...)
}

// elementJSON is the element as a legacy reader sees it: the base, the sets, every point so far
// ({...base, points} when the points are numeric). Cached until the next delta, set or keyframe.
func elementJSON[T comparable](st *stream[T]) []byte {
	if st.json != nil {
		return st.json
	}
	b := make([]byte, 0, st.size+16)
	b = append(b, '{')
	hasPoints := false
	for i, m := range st.base {
		if i > 0 {
			b = append(b, ',')
		}
		b = appendString(b, m.Key)
		b = append(b, ':')
		if st.numeric && m.Key == "points" {
			b = appendPoints(b, st.points)
			hasPoints = true
		} else {
			b = append(b, m.Value...)
		}
	}
	if st.numeric && !hasPoints {
		if len(st.base) > 0 {
			b = append(b, ',')
		}
		b = append(b, `"points":`...)
		b = appendPoints(b, st.points)
	}
	st.json = append(b, '}')
	return st.json
}
