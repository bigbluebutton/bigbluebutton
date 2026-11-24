package preview_test

// The delta codec (M3-SPEC section 1 item 2 and section 2, test/preview-codec.test.ts): a writer
// sends the new points of a freedraw as integer differences in 1/10 px, each relative to the
// previous point (the first relative to point from - 1; [0,0] when from is 0), quantized against the
// quantized previous point (d = round(p * 10) - round(prev * 10)), so a reader that keeps
// round(p * 10) / 10 never drifts: error at most 0.05 px however long the stroke.

import (
	"math"
	"testing"

	"bbb-whiteboard-server2/internal/preview"
)

// maxError is half a quantum plus a little float slack: the bound M3-SPEC puts on the reconstruction.
const maxError = 0.05 + 1e-9

// rng is the deterministic generator of the Node test (an LCG on 32 bits).
func rng(seed uint32) func() float64 {
	state := seed
	return func() float64 {
		state = state*1664525 + 1013904223
		return float64(state) / 0x100000000
	}
}

// walk is a freedraw as Excalidraw builds it: point 0 is [0,0], every next point a small float step.
func walk(n int, seed uint32, step float64) []preview.Point {
	next := rng(seed)
	points := []preview.Point{{0, 0}}
	for i := 1; i < n; i++ {
		p := points[i-1]
		points = append(points, preview.Point{p[0] + (next()*2-1)*step, p[1] + (next()*2-1)*step})
	}
	return points
}

// jsRound is Math.round: floor(x + 0.5), so -2.5 rounds to -2 (math.Round would give -3).
func jsRound(v float64) float64 { return math.Floor(v + 0.5) }

func quantized(v float64) float64 { return jsRound(v*preview.Quantum) / preview.Quantum }

func assertClose(t *testing.T, got, want []preview.Point, where string) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("%s: point count %d, want %d", where, len(got), len(want))
	}
	for i := range want {
		for axis := 0; axis < 2; axis++ {
			if e := math.Abs(got[i][axis] - want[i][axis]); e > maxError {
				t.Fatalf("%s: point %d axis %d: %v vs %v (error %v)", where, i, axis, got[i][axis], want[i][axis], e)
			}
		}
	}
}

func equalInts(a, b []int64) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func equalPoints(a, b []preview.Point) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

func TestQuantumIsTen(t *testing.T) {
	if preview.Quantum != 10 {
		t.Fatalf("Quantum %d, want 10 (q:10 of the keyframe item)", preview.Quantum)
	}
}

func TestEncodeDeltasFromZero(t *testing.T) {
	points := []preview.Point{{0, 0}, {1.26, 2.34}, {1.26, 2.34}, {-0.5, 0.75}}
	// round(12.6) = 13, round(23.4) = 23; then no move; then round(-5) - 13 = -18, round(7.5) - 23 = -15.
	want := []int64{0, 0, 13, 23, 0, 0, -18, -15}
	if got := preview.EncodeDeltas(points, 0); !equalInts(got, want) {
		t.Fatalf("EncodeDeltas from 0: %v, want %v", got, want)
	}
}

func TestEncodeDeltasFromN(t *testing.T) {
	points := []preview.Point{{0, 0}, {1, 1}, {2.04, 1.96}, {2.04, 3}}
	cases := []struct {
		from int
		want []int64
	}{
		// From 2: round(20.4) - round(10) = 10, round(19.6) - round(10) = 10; then 0, round(30) - round(19.6) = 10.
		{2, []int64{10, 10, 0, 10}},
		{3, []int64{0, 10}},
		// Nothing new: nothing to send.
		{4, []int64{}},
	}
	for _, c := range cases {
		if got := preview.EncodeDeltas(points, c.from); !equalInts(got, c.want) {
			t.Fatalf("EncodeDeltas from %d: %v, want %v", c.from, got, c.want)
		}
	}
	// A one point stroke: the single [0,0].
	if got := preview.EncodeDeltas([]preview.Point{{0, 0}}, 0); !equalInts(got, []int64{0, 0}) {
		t.Fatalf("one point: %v, want [0 0]", got)
	}
}

func TestEncodeDeltasQuantizesAgainstQuantizedPrevious(t *testing.T) {
	// Steps of 0.06 px: rounding each raw difference (0.6 -> 1) would drift a full pixel every ten
	// points; against the quantized previous point the deltas alternate 1, 0, 1, 0 and the sum stays right.
	points := []preview.Point{{0, 0}}
	for i := 1; i <= 100; i++ {
		points = append(points, preview.Point{float64(i) * 0.06, 0})
	}
	deltas := preview.EncodeDeltas(points, 0)
	if len(deltas) != 202 {
		t.Fatalf("101 points (point 0 included), one pair each: got %d values", len(deltas))
	}
	var sum int64
	for i := 0; i < len(deltas); i += 2 {
		sum += deltas[i]
	}
	if sum != int64(jsRound(6*preview.Quantum)) {
		t.Fatalf("the deltas add up to %d, want the quantized end point 60 (6.0 px), not 100", sum)
	}
	if head := deltas[:8]; !equalInts(head, []int64{0, 0, 1, 0, 0, 0, 1, 0}) {
		t.Fatalf("the first deltas %v, want [0 0 1 0 0 0 1 0]", head)
	}
}

func TestDecodeDeltasExtendsTheBase(t *testing.T) {
	got := preview.DecodeDeltas(nil, []int64{0, 0, 13, 23, 0, 0, -18, -15})
	want := []preview.Point{{0, 0}, {1.3, 2.3}, {1.3, 2.3}, {-0.5, 0.8}}
	if !equalPoints(got, want) {
		t.Fatalf("decode from an empty base: %v, want %v", got, want)
	}
	base := []preview.Point{{0, 0}, {1.3, 2.3}}
	snapshot := append([]preview.Point(nil), base...)
	out := preview.DecodeDeltas(base, []int64{10, 10, 0, -5})
	if len(out) != 4 {
		t.Fatalf("decode: %d points, want 4", len(out))
	}
	if !equalPoints(out[:2], snapshot) {
		t.Fatalf("the base points come first, unchanged: %v", out[:2])
	}
	if !equalPoints(out[2:], []preview.Point{{2.3, 3.3}, {2.3, 2.8}}) {
		t.Fatalf("the decoded points %v, want [[2.3 3.3] [2.3 2.8]]", out[2:])
	}
	if !equalPoints(base, snapshot) {
		t.Fatalf("DecodeDeltas changed its base: %v", base)
	}
	// Nothing to decode: the base as it is.
	if got := preview.DecodeDeltas([]preview.Point{{1, 1}}, nil); !equalPoints(got, []preview.Point{{1, 1}}) {
		t.Fatalf("empty deltas: %v, want [[1 1]]", got)
	}
	// A trailing odd value is ignored.
	if got := preview.DecodeDeltas(nil, []int64{10, 10, 7}); !equalPoints(got, []preview.Point{{1, 1}}) {
		t.Fatalf("odd deltas: %v, want [[1 1]]", got)
	}
}

func TestDecodeDeltasContinuesFromTheQuantizedLastBasePoint(t *testing.T) {
	// The writer encoded against round(1.26 * 10) = 13; a reader adding 1.0 to the raw 1.26 would sit
	// 0.08 px from the real point 2.34, past the 0.05 px bound, and carry that offset for the whole stroke.
	original := []preview.Point{{0, 0}, {1.26, 2.34}, {2.34, 3.42}, {3.42, 4.5}}
	base := []preview.Point{{0, 0}, {1.26, 2.34}}
	out := preview.DecodeDeltas(base, preview.EncodeDeltas(original, 2))
	assertClose(t, out, original, "from a float base")
	if !equalPoints(out[2:], []preview.Point{{2.3, 3.4}, {3.4, 4.5}}) {
		t.Fatalf("decoded tail %v, want [[2.3 3.4] [3.4 4.5]]", out[2:])
	}
}

func TestRoundTripLongRandomWalk(t *testing.T) {
	for _, seed := range []uint32{1, 7, 42, 1234} {
		points := walk(5000, seed, 3)
		deltas := preview.EncodeDeltas(points, 0)
		if len(deltas) != len(points)*2 {
			t.Fatalf("seed %d: %d values for %d points", seed, len(deltas), len(points))
		}
		decoded := preview.DecodeDeltas(nil, deltas)
		assertClose(t, decoded, points, "seed walk")
		// No drift: the last point is as exact as the first, and every decoded value is a multiple of 1/Quantum.
		last, want := decoded[len(decoded)-1], points[len(points)-1]
		if math.Abs(last[0]-want[0]) > maxError || math.Abs(last[1]-want[1]) > maxError {
			t.Fatalf("seed %d: the end of the walk %v vs %v", seed, last, want)
		}
		for i, p := range decoded {
			for axis := 0; axis < 2; axis++ {
				v := p[axis] * preview.Quantum
				if math.Abs(v-jsRound(v)) >= 1e-6 {
					t.Fatalf("seed %d: point %d axis %d: %v is not a multiple of 1/%d", seed, i, axis, p[axis], preview.Quantum)
				}
				// The decoded value is exactly the quantized original: the only error is the quantization itself.
				if math.Abs(p[axis]-quantized(points[i][axis])) >= 1e-9 {
					t.Fatalf("seed %d: point %d axis %d: %v is not round(p * 10) / 10 of %v", seed, i, axis, p[axis], points[i][axis])
				}
			}
		}
	}
}

func TestStrokeSentInChunksDecodesLikeOneShot(t *testing.T) {
	points := walk(1203, 99, 2.5)
	whole := preview.DecodeDeltas(nil, preview.EncodeDeltas(points, 0))
	var reader []preview.Point
	for from := 0; from < len(points); from += 4 {
		end := min(len(points), from+4)
		chunk := preview.EncodeDeltas(points[:end], from)
		if len(chunk) != min(4, len(points)-from)*2 {
			t.Fatalf("chunk from %d: %d values", from, len(chunk))
		}
		reader = preview.DecodeDeltas(reader, chunk)
		if len(reader) != end {
			t.Fatalf("after the chunk from %d: %d points, want %d", from, len(reader), end)
		}
	}
	if !equalPoints(reader, whole) {
		t.Fatalf("the chunked stroke differs from the one shot decode")
	}
	assertClose(t, reader, points, "chunked")
}

func TestLargeAndNegativeCoordinates(t *testing.T) {
	points := []preview.Point{{0, 0}, {-12345.678, 98765.432}, {0.04, -0.04}, {0.05, -0.05}, {1e6, -1e6}}
	deltas := preview.EncodeDeltas(points, 0)
	for _, d := range deltas {
		if d > 9007199254740991 || d < -9007199254740991 {
			t.Fatalf("not a safe integer: %d", d)
		}
	}
	assertClose(t, preview.DecodeDeltas(nil, deltas), points, "extremes")
}

// Math.round of a negative half: -2.5 rounds to -2 in JavaScript (floor(x + 0.5)), so a point at
// -0.25 quantizes to -2, not -3, on both sides of the codec.
func TestNegativeHalvesRoundLikeJavaScript(t *testing.T) {
	points := []preview.Point{{-0.25, -0.35}, {0.25, 0.35}}
	// round(-2.5) = -2, round(-3.5) = -3; round(2.5) = 3, round(3.5) = 4.
	want := []int64{-2, -3, 5, 7}
	if got := preview.EncodeDeltas(points, 0); !equalInts(got, want) {
		t.Fatalf("EncodeDeltas of negative halves: %v, want %v", got, want)
	}
	// Decoding continues from the quantized last base point: round(-2.5) = -2.
	got := preview.DecodeDeltas([]preview.Point{{-0.25, -0.35}}, []int64{1, 1})
	if !equalPoints(got[1:], []preview.Point{{-0.1, -0.2}}) {
		t.Fatalf("decode from a negative half base: %v, want [[-0.1 -0.2]]", got[1:])
	}
}
