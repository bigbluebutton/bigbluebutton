package model

import (
	"encoding/json"
	"math"
	"strconv"
	"testing"
)

// benchFreedraw is a freedraw element of n points as the decoder holds it (json.Number), the points
// rounded to two decimals (the load generator) or full doubles (pointer math in a browser).
func benchFreedraw(n int, twoDecimals bool) map[string]any {
	s := int64(7)
	rng := func() float64 {
		s = s * 16807 % 2147483647
		return float64(s) / 2147483647
	}
	text := func(f float64) json.Number { return json.Number(strconv.FormatFloat(f, 'f', -1, 64)) }
	points := make([]any, n)
	px, py := 0.0, 0.0
	for k := range points {
		px += rng()*6 - 3
		py += rng()*6 - 3
		x, y := px, py
		if twoDecimals {
			x, y = math.Round(x*100)/100, math.Round(y*100)/100
		}
		points[k] = []any{text(x), text(y)}
	}
	return map[string]any{
		"id": "s1", "type": "freedraw", "x": text(rng() * 1300), "y": text(rng() * 700), "width": json.Number("50"),
		"height": json.Number("50"), "angle": json.Number("0"), "strokeColor": "#e03131", "backgroundColor": "transparent",
		"fillStyle": "solid", "strokeWidth": json.Number("2"), "strokeStyle": "solid", "roughness": json.Number("1"),
		"opacity": json.Number("100"), "groupIds": []any{}, "frameId": nil, "roundness": nil, "seed": json.Number("1"),
		"version": json.Number("1"), "versionNonce": json.Number("1"), "isDeleted": false, "boundElements": nil,
		"updated": json.Number("1700000000000"), "link": nil, "locked": false, "points": points, "pressures": []any{},
		"simulatePressure": true, "lastCommittedPoint": nil, "index": "a1",
		"customData": map[string]any{"bbb": map[string]any{"createdBy": "writer", "pageId": "p1"}},
	}
}

// BenchmarkAppendJSONFreedraw is one encoding of a 300 point stroke.
func BenchmarkAppendJSONFreedraw(b *testing.B) {
	for _, v := range []struct {
		name        string
		twoDecimals bool
	}{{"points2dp", true}, {"pointsFull", false}} {
		b.Run(v.name, func(b *testing.B) {
			el := benchFreedraw(300, v.twoDecimals)
			b.ReportAllocs()
			n := 0
			for i := 0; i < b.N; i++ {
				n += len(AppendJSON(nil, el))
			}
			_ = n
		})
	}
}
