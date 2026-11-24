package meeting

import (
	"iter"
	"strconv"
	"sync"
	"sync/atomic"
	"time"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/frame"
	"bbb-whiteboard-server2/internal/metrics"
	"bbb-whiteboard-server2/internal/model"
)

// PageAnswer is a subscribe answer: its page frames ({"t":"page","pageId","seq","full","complete",
// "elements"}, limits.pageChunkSize elements each, the last complete:true; an empty list is one
// empty complete frame). The writer goroutine encodes the frames as it writes them, so a large page
// does not hold the actor; a full answer shared by several sockets (the snapshot cache) encodes each
// chunk once for all of them. The element list is read-only.
type PageAnswer struct {
	pageID   string
	seq      int64
	full     bool
	size     int
	elements []model.Stored
	texts    *chunkTexts
	done     atomic.Bool
	onDone   func()
	// compress is set for a socket granted deflate (M5): its chunks are written as binary frames.
	compress *pageCompress
}

// pageCompress is how the chunks of an answer to a deflate socket are compressed: through the
// process cache by key (the whole page's class) or, for a restricted view (no key), for this
// socket alone.
type pageCompress struct {
	settings compress.Settings
	cache    *compress.FrameCache
	key      string
	// unit is the page unit of the tick that queues the answer, shared by every deflate socket that
	// gets the same key in that tick (set by the actor before the tick is queued).
	unit *pageUnit
}

// pageUnit is one page answer key in one tick (the "p:" units of ticker.ts compressUnits): each
// chunk is one unit, counted once (skipped_small, the receivers sample) for all its receivers.
type pageUnit struct {
	receivers int
	mu        sync.Mutex
	counted   map[int]bool
}

// first says whether the chunk at offset is counted here (the first of its receivers to write it).
func (u *pageUnit) first(offset int) bool {
	u.mu.Lock()
	defer u.mu.Unlock()
	if u.counted[offset] {
		return false
	}
	if u.counted == nil {
		u.counted = map[int]bool{}
	}
	u.counted[offset] = true
	return true
}

// pageUnitOf joins a deflate socket's answer to the tick's unit of its key (one more receiver).
func (w *tickWork) pageUnitOf(p *PageAnswer) {
	c := p.compress
	if c == nil || c.key == "" {
		return
	}
	if w.pageUnits == nil {
		w.pageUnits = map[string]*pageUnit{}
	}
	u := w.pageUnits[c.key]
	if u == nil {
		u = &pageUnit{}
		w.pageUnits[c.key] = u
	}
	u.receivers++
	c.unit = u
}

// Deflate says the answer goes to a socket granted deflate: the writer writes BinaryFrames.
func (p *PageAnswer) Deflate() bool { return p.compress != nil }

// BinaryFrames yields the answer's chunks as the binary frames of shared compression (M5-SPEC
// section 1 item 4): a chunk under compress.minBytes as 0x00 and its text, a larger one deflated
// (0x01) once per cache key for every socket that gets it (wb_compress_frames_total{kind="page"}).
// Without compression set it yields the chunk texts as 0x00 frames.
func (p *PageAnswer) BinaryFrames() iter.Seq[[]byte] {
	return func(yield func([]byte) bool) {
		at := 0
		for text := range p.Frames() {
			offset := at
			at += max(1, p.size)
			if !yield(p.binaryChunk(text, offset)) {
				return
			}
		}
	}
}

func (p *PageAnswer) binaryChunk(text []byte, offset int) []byte {
	c := p.compress
	if c == nil {
		return frame.JSONFrame(text)
	}
	// Counted once per unit: once per chunk for the receivers of a key in a tick, once per socket
	// for a restricted view (its own unit).
	once := c.unit == nil || c.unit.first(offset)
	if !compress.ShouldCompress(compress.KindPage, len(text), c.settings.MinBytes) {
		if once {
			metrics.CompressFrames.WithLabelValues("page", string(compress.SkippedSmall)).Inc()
		}
		return frame.JSONFrame(text)
	}
	deflate := func() []byte {
		start := time.Now()
		f, err := frame.DeflateFrame(text, c.settings.Level)
		took := time.Since(start)
		if err != nil || len(f) >= 1+len(text) {
			metrics.CompressFrames.WithLabelValues("page", string(compress.SkippedWorse)).Inc()
			metrics.CompressSeconds.WithLabelValues("page").Observe(took.Seconds())
			return frame.JSONFrame(text)
		}
		metrics.CompressSeconds.WithLabelValues("page").Observe(took.Seconds())
		metrics.CompressFrames.WithLabelValues("page", string(compress.Compressed)).Inc()
		metrics.FrameCompressRatio.WithLabelValues("page").Observe(float64(len(f)-1) / float64(len(text)))
		return f
	}
	receivers := 1
	if c.unit != nil {
		receivers = c.unit.receivers
	}
	if once {
		metrics.SharedFrameReceivers.WithLabelValues("page").Observe(float64(receivers))
	}
	if c.key == "" || c.cache == nil {
		return deflate()
	}
	f, hit := c.cache.GetOrMake(c.key+"\x00"+strconv.Itoa(offset), deflate)
	if hit {
		metrics.CompressFrames.WithLabelValues("page", string(compress.CacheHit)).Inc()
	}
	return f
}

// pageElementBytes is what one element is taken to weigh in a page frame before it is encoded (a
// small shape is 200 to 400 bytes of JSON; a stroke is more): enough for the slow consumer rule to
// see page answers that wait unread, without encoding them on the actor.
const pageElementBytes = 256

// EstimatedBytes is the size the answer's frames are taken to have while it waits to be written
// (counted in the peer's QueuedBytes, as ws's bufferedAmount counts the chunks Node has sent).
func (p *PageAnswer) EstimatedBytes() int64 {
	chunks := 1
	if p.size > 0 && len(p.elements) > p.size {
		chunks = (len(p.elements) + p.size - 1) / p.size
	}
	return int64(len(p.elements))*pageElementBytes + int64(chunks)*64
}

// chunkTexts are the encoded chunks of one shared element list, built once.
type chunkTexts struct {
	mu     sync.Mutex
	frames map[int][]byte
}

func (p *PageAnswer) chunk(at int) []byte {
	end := min(at+p.size, len(p.elements))
	encode := func() []byte {
		return frame.EncodeElements("page", map[string]any{
			"pageId": p.pageID, "seq": p.seq, "full": p.full, "complete": end >= len(p.elements),
		}, p.elements[at:end])
	}
	if p.texts == nil {
		return encode()
	}
	p.texts.mu.Lock()
	defer p.texts.mu.Unlock()
	if f, ok := p.texts.frames[at]; ok {
		return f
	}
	f := encode()
	p.texts.frames[at] = f
	return f
}

// Frames yields the answer's frames in order. Safe to call from one goroutine per answer at a
// time; the encoded chunks of a shared answer are built once (concurrent writers wait for them).
func (p *PageAnswer) Frames() iter.Seq[[]byte] {
	return func(yield func([]byte) bool) {
		size := p.size
		if size <= 0 {
			size = len(p.elements)
		}
		if len(p.elements) == 0 {
			yield(frame.EncodeElements("page", map[string]any{"pageId": p.pageID, "seq": p.seq, "full": p.full, "complete": true}, nil))
			return
		}
		for at := 0; at < len(p.elements); at += size {
			if !yield(p.chunk(at)) {
				return
			}
		}
	}
}

// Done tells the actor the answer was written or dropped (the page is no longer busy). The writer
// calls it exactly once per item, even for a socket that closed first; it never blocks.
func (p *PageAnswer) Done() {
	if p.done.Swap(true) {
		return
	}
	if p.onDone != nil {
		p.onDone()
	}
}

// Ended says Done was called (the writer's paths that end an answer are checked with it).
func (p *PageAnswer) Ended() bool { return p.done.Load() }
