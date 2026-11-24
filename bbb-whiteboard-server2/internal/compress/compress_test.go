package compress_test

// The rules of shared compression (M5-SPEC section 1 items 2 and 3, src/compress/settings.ts and
// shouldCompress of src/compress/frames.ts; test/compress-frames.test.ts): what is compressed and
// from which size, the settings clamped as the Node server reads them, and the frames a unit makes
// (0x01 raw deflate when smaller, else 0x00: skipped_worse), checked through the Plan.

import (
	"bytes"
	"compress/flate"
	"fmt"
	"io"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"bbb-whiteboard-server2/internal/compress"
	"bbb-whiteboard-server2/internal/config"
	"bbb-whiteboard-server2/internal/frame"
)

func TestModes(t *testing.T) {
	if compress.Legacy != "legacy" || compress.Shared != "shared" {
		t.Fatalf("modes %q %q, want legacy and shared (compress.mode)", compress.Legacy, compress.Shared)
	}
	if compress.KindPage != "page" || compress.KindShared != "shared" || compress.KindPersonal != "personal" {
		t.Fatalf("kinds %q %q %q", compress.KindPage, compress.KindShared, compress.KindPersonal)
	}
	for _, c := range []struct {
		r    compress.Result
		want string
	}{{compress.Compressed, "compressed"}, {compress.SkippedSmall, "skipped_small"}, {compress.SkippedWorse, "skipped_worse"}, {compress.CacheHit, "cache_hit"}} {
		if string(c.r) != c.want {
			t.Fatalf("result %q, want %q (wb_compress_frames_total{result})", c.r, c.want)
		}
	}
}

// SettingsFrom clamps as compressSettings of settings.ts: the mode is shared only for "shared";
// minBytes and offThreadBytes at least 0; level rounded into [0, 9]; cacheEntries at least 0.
func TestSettingsFrom(t *testing.T) {
	cases := []struct {
		name string
		in   config.Compress
		want compress.Settings
	}{
		{"defaults", config.Compress{Mode: "legacy", MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64},
			compress.Settings{Mode: compress.Legacy, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64}},
		{"shared", config.Compress{Mode: "shared", MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64},
			compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64}},
		{"an unknown mode is legacy", config.Compress{Mode: "zstd", MinBytes: 1, Level: 1, OffThreadBytes: 1, CacheEntries: 1},
			compress.Settings{Mode: compress.Legacy, MinBytes: 1, Level: 1, OffThreadBytes: 1, CacheEntries: 1}},
		{"an empty mode is legacy", config.Compress{Mode: "", Level: 1},
			compress.Settings{Mode: compress.Legacy, MinBytes: 0, Level: 1, OffThreadBytes: 0, CacheEntries: 0}},
		{"Shared with a capital is not shared", config.Compress{Mode: "Shared", Level: 1},
			compress.Settings{Mode: compress.Legacy, Level: 1}},
		{"negatives clamp to 0", config.Compress{Mode: "shared", MinBytes: -5, Level: -2, OffThreadBytes: -1, CacheEntries: -64},
			compress.Settings{Mode: compress.Shared, MinBytes: 0, Level: 0, OffThreadBytes: 0, CacheEntries: 0}},
		{"level above 9 clamps to 9", config.Compress{Mode: "shared", MinBytes: 0, Level: 12, OffThreadBytes: 0, CacheEntries: 0},
			compress.Settings{Mode: compress.Shared, Level: 9}},
		{"level 9 stays", config.Compress{Mode: "shared", Level: 9}, compress.Settings{Mode: compress.Shared, Level: 9}},
		{"level 0 stays", config.Compress{Mode: "shared", Level: 0}, compress.Settings{Mode: compress.Shared, Level: 0}},
	}
	for _, c := range cases {
		if got := compress.SettingsFrom(c.in); got != c.want {
			t.Fatalf("%s: SettingsFrom(%+v) = %+v, want %+v", c.name, c.in, got, c.want)
		}
	}
}

func TestShouldCompress(t *testing.T) {
	const minBytes = 1024
	// Personal (ack, layer, permissions, bye, welcome, error): never, whatever the size.
	for _, bytes := range []int{0, 1, minBytes - 1, minBytes, minBytes + 1, 1 << 20} {
		if compress.ShouldCompress(compress.KindPersonal, bytes, minBytes) {
			t.Fatalf("personal, %d bytes: compressed", bytes)
		}
	}
	if compress.ShouldCompress(compress.KindPersonal, 10, 0) {
		t.Fatalf("personal with minBytes 0: still never")
	}
	// Page answers and shared texts: at least minBytes (the boundary included).
	for _, kind := range []compress.Kind{compress.KindPage, compress.KindShared} {
		cases := []struct {
			bytes, min int
			want       bool
		}{
			{minBytes - 1, minBytes, false},
			{minBytes, minBytes, true},
			{minBytes + 1, minBytes, true},
			{1 << 20, minBytes, true},
			{0, minBytes, false},
			{0, 0, true}, // minBytes 0 compresses everything, the empty text included
			{5, 0, true},
			{0, 1, false},
			{65535, 65536, false},
			{65536, 65536, true},
		}
		for _, c := range cases {
			if got := compress.ShouldCompress(kind, c.bytes, c.min); got != c.want {
				t.Fatalf("%s: ShouldCompress(%d bytes, minBytes %d) = %v, want %v", kind, c.bytes, c.min, got, c.want)
			}
		}
	}
}

// elementsJSON is an elements frame of n rectangles, as the tick writes them (about 290 bytes each).
func elementsJSON(n int) []byte {
	var b strings.Builder
	fmt.Fprintf(&b, `{"t":"elements","pageId":"pres-1/1","seq":%d,"by":"user-1","elements":[`, n)
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"id":"el-%d","type":"rectangle","x":%d,"y":%v,"width":%d,"height":50,"angle":0,"strokeColor":"#1e1e1e","backgroundColor":"transparent","fillStyle":"solid","strokeWidth":2,"roughness":1,"opacity":100,"version":%d,"versionNonce":%d,"isDeleted":false,"index":"a%d","customData":{"bbb":{"createdBy":"user-1","pageId":"pres-1/1"}}}`,
			i, i*10, float64(i%13)*7.5, 100+i, 1+i%5, 1000+i, i)
	}
	b.WriteString("]}")
	return []byte(b.String())
}

// nonASCIIJSON is a previews frame whose texts are not ASCII: accents, CJK, symbols and an emoji
// outside the BMP.
func nonASCIIJSON(n int) []byte {
	var b strings.Builder
	b.WriteString(`{"t":"previews","pageId":"prés-1/1","previews":[`)
	for i := 0; i < n; i++ {
		if i > 0 {
			b.WriteByte(',')
		}
		fmt.Fprintf(&b, `{"by":"Zoë-%d 😀","element":{"id":"é%d","type":"text","text":"%s","x":%d,"y":%d}}`,
			i, i, strings.Repeat("日本語テキスト ✓ Ünïcödé ∑ 𝄞 ", 1+i%3), i, i*2)
	}
	b.WriteString("]}")
	return []byte(b.String())
}

func inflateRaw(t *testing.T, payload []byte) []byte {
	t.Helper()
	out, err := io.ReadAll(flate.NewReader(bytes.NewReader(payload)))
	if err != nil {
		t.Fatalf("inflate: %v", err)
	}
	return out
}

// runUnit plans one shared unit and runs it to completion.
func runUnit(t *testing.T, s compress.Settings, text []byte) *compress.Unit {
	t.Helper()
	p := compress.NewPlan()
	u := p.Unit("e:1", compress.KindShared, text, "")
	var done atomic.Int32
	p.Run(s, compress.NewFrameCache(0), func(*compress.Unit) { done.Add(1) })
	waitUnit(t, u)
	// Done closes before done runs (a slow done never holds the writers), so wait for the call.
	if n := waitCalls(func() int { return int(done.Load()) }, 1); n != 1 {
		t.Fatalf("done called %d times for one unit", n)
	}
	return u
}

// waitCalls waits until count reaches want (bounded), then a moment more to catch an extra call;
// it returns the count.
func waitCalls(count func() int, want int) int {
	deadline := time.Now().Add(10 * time.Second)
	for count() < want && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	time.Sleep(5 * time.Millisecond)
	return count()
}

// waitUnit waits for a unit's Done, bounded so a unit that never finishes fails instead of hanging.
func waitUnit(t *testing.T, u *compress.Unit) {
	t.Helper()
	if u == nil {
		t.Fatalf("Plan.Unit returned nil")
	}
	select {
	case <-u.Done():
	case <-time.After(10 * time.Second):
		t.Fatalf("the unit never finished")
	}
}

var shared = compress.Settings{Mode: compress.Shared, MinBytes: 1024, Level: 1, OffThreadBytes: 65536, CacheEntries: 64}

// A compressible text becomes 0x01 followed by raw deflate (RFC 1951, no zlib or gzip header) that
// inflates to the text and is smaller than the 0x00 frame; the websocket frame is a binary one.
func TestUnitDeflatesACompressibleText(t *testing.T) {
	for _, c := range []struct {
		name string
		text []byte
	}{{"about 2.5 KB", elementsJSON(10)}, {"about 64 KB", elementsJSON(225)}, {"non-ASCII, large", nonASCIIJSON(60)}} {
		u := runUnit(t, shared, c.text)
		f := u.Frame()
		if len(f) == 0 || f[0] != frame.PrefixDeflate {
			t.Fatalf("%s: prefix %#x, want 0x01", c.name, f[:1])
		}
		if len(f) >= 1+len(c.text) {
			t.Fatalf("%s: not smaller than the JSON frame (%d vs %d)", c.name, len(f), 1+len(c.text))
		}
		if got := inflateRaw(t, f[1:]); !bytes.Equal(got, c.text) {
			t.Fatalf("%s: the payload does not inflate raw to the text", c.name)
		}
		if u.Result() != compress.Compressed {
			t.Fatalf("%s: result %q, want compressed", c.name, u.Result())
		}
		if u.Took() <= 0 {
			t.Fatalf("%s: a compression takes time, Took %v", c.name, u.Took())
		}
		if u.Kind() != compress.KindShared || !bytes.Equal(u.Text(), c.text) || u.CacheKey() != "" {
			t.Fatalf("%s: kind %q, cache key %q, text kept %v", c.name, u.Kind(), u.CacheKey(), bytes.Equal(u.Text(), c.text))
		}
		if cf := u.Compiled(); cf == nil || !cf.Binary() || cf.PayloadLen() != len(f) {
			t.Fatalf("%s: Compiled is not a binary frame of the payload", c.name)
		}
		// Whatever the level, the frame round trips; the level is a parameter, not a constant.
		six := runUnit(t, compress.Settings{Mode: compress.Shared, MinBytes: 0, Level: 6, OffThreadBytes: 1 << 30}, c.text)
		if six.Frame()[0] != frame.PrefixDeflate || !bytes.Equal(inflateRaw(t, six.Frame()[1:]), c.text) {
			t.Fatalf("%s: level 6 does not round trip", c.name)
		}
		// Byte for byte what frame.DeflateFrame gives at that level (one deflate per text).
		want, err := frame.DeflateFrame(c.text, 1)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(f, want) {
			t.Fatalf("%s: the unit's frame differs from frame.DeflateFrame at level 1", c.name)
		}
	}
}

// A text under minBytes is sent as the 0x00 frame without deflating it (skipped_small); a text at
// least minBytes whose deflate is not smaller comes back as the 0x00 frame too (skipped_worse); a
// frame is never larger than the JSON frame.
func TestUnitSkippedSmallAndWorse(t *testing.T) {
	small := []byte(`{"t":"ack","txId":"w-1","seq":7,"results":[]}`)
	u := runUnit(t, shared, small)
	if !bytes.Equal(u.Frame(), frame.JSONFrame(small)) {
		t.Fatalf("under minBytes: frame %q, want the 0x00 frame", u.Frame())
	}
	if u.Result() != compress.SkippedSmall || u.Took() != 0 {
		t.Fatalf("under minBytes: result %q took %v, want skipped_small and no deflate time", u.Result(), u.Took())
	}
	if cf := u.Compiled(); cf == nil || !cf.Binary() {
		t.Fatalf("a 0x00 frame is still a binary websocket frame")
	}
	// The boundary: exactly minBytes is deflated, one byte less is not.
	exact := bytes.Repeat([]byte("a"), 1024)
	if got := runUnit(t, shared, exact); got.Result() != compress.Compressed || got.Frame()[0] != frame.PrefixDeflate {
		t.Fatalf("exactly minBytes: %q %#x", got.Result(), got.Frame()[:1])
	}
	if got := runUnit(t, shared, exact[:1023]); got.Result() != compress.SkippedSmall || got.Frame()[0] != frame.PrefixJSON {
		t.Fatalf("one byte under minBytes: %q %#x", got.Result(), got.Frame()[:1])
	}
	// With minBytes 0 the deflate overhead alone makes these worse: the 0x00 frame, byte for byte.
	zero := compress.Settings{Mode: compress.Shared, MinBytes: 0, Level: 1, OffThreadBytes: 1 << 30}
	for _, text := range []string{"", "x", "{}", `{"t":"x"}`} {
		got := runUnit(t, zero, []byte(text))
		if !bytes.Equal(got.Frame(), frame.JSONFrame([]byte(text))) {
			t.Fatalf("%q: frame %q, want the 0x00 frame", text, got.Frame())
		}
		if got.Result() != compress.SkippedWorse {
			t.Fatalf("%q: result %q, want skipped_worse", text, got.Result())
		}
	}
	// Random-ish texts from 0 to 96 bytes: whichever way the deflate goes, the frame follows the rule.
	alphabet := "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789{}[]\":,"
	state := uint32(7)
	for length := 0; length <= 96; length++ {
		b := make([]byte, length)
		for i := range b {
			state = state*1664525 + 1013904223
			b[i] = alphabet[int(state>>8)%len(alphabet)]
		}
		got := runUnit(t, zero, b)
		want, err := frame.DeflateFrame(b, 1)
		if err != nil {
			t.Fatal(err)
		}
		if !bytes.Equal(got.Frame(), want) {
			t.Fatalf("%q: frame differs from frame.DeflateFrame", b)
		}
		if len(got.Frame()) > 1+len(b) {
			t.Fatalf("%q: larger than the JSON frame", b)
		}
		if got.Frame()[0] == frame.PrefixDeflate && len(got.Frame()) >= 1+len(b) {
			t.Fatalf("%q: a 0x01 frame is strictly smaller", b)
		}
		wantResult := compress.SkippedWorse
		if got.Frame()[0] == frame.PrefixDeflate {
			wantResult = compress.Compressed
		}
		if got.Result() != wantResult {
			t.Fatalf("%q: result %q, want %q", b, got.Result(), wantResult)
		}
	}
}

// The texts the tick produces, from empty to a megabyte, ASCII and not: the frame decodes to the
// text whatever the prefix (what the client applies is byte identical).
func TestUnitRoundTripsEverySize(t *testing.T) {
	texts := []struct {
		name string
		text []byte
	}{
		{"empty", []byte("")},
		{"two bytes", []byte("{}")},
		{"an ack", []byte(`{"t":"ack","txId":"w-1","seq":7,"results":[]}`)},
		{"one element", elementsJSON(1)},
		{"about 1 KB", elementsJSON(4)},
		{"about 64 KB", elementsJSON(225)},
		{"about 1 MB", elementsJSON(3600)},
		{"non-ASCII, small", nonASCIIJSON(1)},
		{"non-ASCII, large", nonASCIIJSON(60)},
		{"every JSON escape", []byte(`{"t":"x","s":"quote \" backslash \\ newline \n tab \t nul \u0000 bell \u0007 del \u007f"}`)},
	}
	for _, s := range []compress.Settings{shared, {Mode: compress.Shared, MinBytes: 0, Level: 1, OffThreadBytes: 256}} {
		for _, c := range texts {
			u := runUnit(t, s, c.text)
			f := u.Frame()
			if len(f) == 0 {
				t.Fatalf("%s: an empty frame", c.name)
			}
			var got []byte
			switch f[0] {
			case frame.PrefixJSON:
				got = f[1:]
			case frame.PrefixDeflate:
				got = inflateRaw(t, f[1:])
			default:
				t.Fatalf("%s: reserved prefix %#x", c.name, f[0])
			}
			if !bytes.Equal(got, c.text) {
				t.Fatalf("%s: the frame does not decode to the text", c.name)
			}
			items, err := frame.DecodeServerFrame(f, true)
			if c.name == "empty" {
				if err == nil {
					t.Fatalf("an empty text is not a JSON object")
				}
				continue
			}
			if err != nil {
				t.Fatalf("%s: DecodeServerFrame: %v", c.name, err)
			}
			if len(items) != 1 {
				t.Fatalf("%s: %d messages", c.name, len(items))
			}
		}
	}
}
