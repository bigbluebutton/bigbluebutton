package model

import (
	"encoding/json"
	"fmt"
	"testing"
)

// TestTrimmedTextHoldsNoSpareArray: a kept text lives as long as its version, so the array behind it
// is exactly its length: any larger array (the doubled capacity the writer grew to, or one almost
// full) is copied, since hiding the capacity does not free it.
func TestTrimmedTextHoldsNoSpareArray(t *testing.T) {
	for _, c := range []struct{ length, capacity int }{{530, 896}, {990, 1000}, {999, 1000}, {1, 8}} {
		grown := append(make([]byte, 0, c.capacity), make([]byte, c.length)...)
		b := trimmed(grown)
		if &b[0] == &grown[0] {
			t.Fatalf("a text of %d bytes kept its array of %d", c.length, c.capacity)
		}
		if cap(b) != len(b) || len(b) != c.length {
			t.Fatalf("trimmed text len %d cap %d, want %d and %d", len(b), cap(b), c.length, c.length)
		}
	}
	exact := make([]byte, 500)
	if b := trimmed(exact); cap(b) != 500 || len(b) != 500 {
		t.Fatalf("an exact array: len %d cap %d", len(b), cap(b))
	}
	if trimmed(nil) != nil {
		t.Fatal("nil is not nil")
	}
	for _, points := range []int{0, 1, 10, 100, 1000} {
		pts := make([]any, points)
		for i := range pts {
			pts[i] = []any{json.Number(fmt.Sprint(i)), json.Number("1.25")}
		}
		el := Element{"id": "el", "type": "freedraw", "x": json.Number("10.5"), "points": pts}
		b, _ := buildText(el)
		if cap(b) != len(b) {
			t.Fatalf("%d points: built text len %d cap %d", points, len(b), cap(b))
		}
		if got, want := string(b), string(appendJSONRef(nil, map[string]any(el))); got != want {
			t.Fatalf("%d points: the text is not the element's JSON", points)
		}
	}
}
