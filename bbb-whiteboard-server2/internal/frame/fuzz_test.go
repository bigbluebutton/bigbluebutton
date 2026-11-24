// FuzzFrameDecode (B0B1-SPEC.md 2.5): no panic for any bytes, as a text and as a binary frame; a
// text that decodes also decodes the same inside a 0x00 frame and inside a 0x01 frame of its
// deflate stream; EncodeElements of the elements of a decoded item, with the item's own head, decodes
// back to the same elements and head. The seed corpus is testdata/fuzz/FuzzFrameDecode (the Go
// fuzzer reads the package's testdata) plus the texts of frame_test.go.
//
// Symbols relied on: those listed in frame_test.go.
package frame

import (
	"testing"

	"bbb-whiteboard-server2/internal/model"
)

func FuzzFrameDecode(f *testing.F) {
	for _, c := range textFrames {
		f.Add([]byte(c.text))
	}
	f.Add([]byte(batchText))
	f.Add([]byte(batchEmptyText))
	for _, c := range binaryFrames {
		f.Add([]byte(c.text))
		f.Add(fromHex(f, c.jsonHex))
		f.Add(fromHex(f, c.deflateHex))
	}
	for _, c := range encodeCases {
		f.Add([]byte(c.want))
	}
	f.Add([]byte{})
	f.Add([]byte{0x01})
	f.Add([]byte{0x02, '{', '}'})
	f.Fuzz(func(t *testing.T, data []byte) {
		_, _ = DecodeServerFrame(data, true)
		items, err := DecodeServerFrame(data, false)
		if err != nil {
			return
		}
		// The same text inside the two binary forms.
		asJSON, err := DecodeServerFrame(append([]byte{0x00}, data...), true)
		if err != nil {
			t.Fatalf("0x00 frame of a valid text: %v", err)
		}
		sameJSON(t, "0x00 frame", asJSON, items)
		asDeflate, err := DecodeServerFrame(append([]byte{0x01}, deflateRaw(t, data)...), true)
		if err != nil {
			t.Fatalf("0x01 frame of a valid text: %v", err)
		}
		sameJSON(t, "0x01 frame", asDeflate, items)
		// Elements through the encoder and back.
		for _, item := range items {
			raw, ok := item["elements"].([]any)
			if !ok {
				continue
			}
			list := make([]model.Stored, 0, len(raw))
			for _, e := range raw {
				m, ok := e.(map[string]any)
				if !ok {
					list = nil
					break
				}
				list = append(list, model.Stored{Element: m, PageID: "p/1", Seq: 1, CreatedBy: "u", UpdatedBy: "u"})
			}
			if list == nil && len(raw) > 0 {
				continue
			}
			kind, _ := item["t"].(string)
			if kind == "" || kind == "batch" {
				kind = "elements"
			}
			meta := make(map[string]any, len(item))
			for k, v := range item {
				if k != "t" && k != "elements" {
					meta[k] = v
				}
			}
			back, err := DecodeServerFrame(EncodeElements(kind, meta, list), false)
			if err != nil || len(back) != 1 {
				t.Fatalf("encoded frame of %q: %d items, err %v", data, len(back), err)
			}
			if back[0]["t"] != kind {
				t.Fatalf("encoded frame of %q: t = %v, want %q", data, back[0]["t"], kind)
			}
			sameJSON(t, "elements", back[0]["elements"], raw)
			for k, v := range meta {
				sameJSON(t, "head "+k, back[0][k], v)
			}
			if len(back[0]) != len(meta)+2 {
				t.Fatalf("encoded frame of %q: %d keys, want %d", data, len(back[0]), len(meta)+2)
			}
		}
	})
}
