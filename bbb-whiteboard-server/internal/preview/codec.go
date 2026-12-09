package preview

import "math"

// jsRound is JavaScript's Math.round: the nearest integer, halves toward +Infinity (-2.5 is -2).
// floor(v + 0.5) would round 0.49999999999999994 up, so the half is tested on the fraction.
func jsRound(v float64) float64 {
	if math.IsNaN(v) || math.IsInf(v, 0) {
		return v
	}
	r := math.Floor(v)
	if v-r >= 0.5 {
		r++
	}
	return r
}

func quantize(v float64) float64 { return jsRound(v * Quantum) }

// EncodeDeltas is encodeDeltas: the points from `from` on as [dx, dy, ...], each the difference of
// the quantized point and the quantized previous one ([0, 0] before point 0). Quantizing is
// JavaScript's Math.round(v * Quantum) (halves toward +Infinity: -2.5 rounds to -2, unlike math.Round).
func EncodeDeltas(points []Point, from int) []int64 {
	if from < 0 {
		from = 0
	}
	var px, py float64
	if from > 0 && from <= len(points) {
		px, py = quantize(points[from-1][0]), quantize(points[from-1][1])
	}
	out := make([]int64, 0, 2*max(0, len(points)-from))
	for i := from; i < len(points); i++ {
		x, y := quantize(points[i][0]), quantize(points[i][1])
		out = append(out, int64(x-px), int64(y-py))
		px, py = x, y
	}
	return out
}

// DecodeDeltas is decodeDeltas: base extended with the decoded points, cumulative from the quantized
// last base point (0, 0 for an empty base), each divided by Quantum. A trailing odd value is ignored.
func DecodeDeltas(base []Point, pts []int64) []Point {
	out := make([]Point, len(base), len(base)+len(pts)/2)
	copy(out, base)
	var x, y float64
	if len(base) > 0 {
		last := base[len(base)-1]
		x, y = quantize(last[0]), quantize(last[1])
	}
	for i := 0; i+1 < len(pts); i += 2 {
		// Float arithmetic as in JavaScript: the sums stay exact integers below 2^53.
		x += float64(pts[i])
		y += float64(pts[i+1])
		out = append(out, Point{x / Quantum, y / Quantum})
	}
	return out
}
