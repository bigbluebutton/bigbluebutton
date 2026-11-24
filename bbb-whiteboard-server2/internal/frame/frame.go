// Package frame encodes and decodes the server frames of the whiteboard protocol: v1 JSON texts,
// the batch envelopes of the batch capability (src/tick/packet.ts) and the prefixed binary frames of
// shared compression M5 (src/compress/frames.ts: 0x00 JSON as UTF-8, 0x01 raw deflate, RFC 1951).
package frame

import (
	"bytes"
	"compress/flate"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sort"

	"bbb-whiteboard-server2/internal/model"
)

// The prefix bytes of the binary frames; 0x02 to 0xff are reserved.
const (
	PrefixJSON    byte = 0x00
	PrefixDeflate byte = 0x01
)

// DefaultDeflateLevel is the zlib level the Node server deflates with (compress.level).
const DefaultDeflateLevel = 1

// MaxInflatedBytes bounds the text of a 0x01 frame, so a small hostile frame cannot inflate to
// gigabytes before the JSON is read. The largest page answer of the default limits is about 75 MiB
// (300 elements of 256 KiB). Node's inflateRawSync only stops at buffer.kMaxLength.
const MaxInflatedBytes = 256 << 20

var (
	errEmptyFrame = errors.New("frame: empty binary frame")
	errNotObject  = errors.New("frame: the JSON is not an object")
	errBadItems   = errors.New("frame: batch items is not an array of objects")
	errTooLarge   = errors.New("frame: inflated text over the limit")
)

// DecodeServerFrame returns the v1 messages of one frame: the object of a v1 text, the items of a
// batch envelope in order (an item that is itself an envelope is not opened), or, for a binary
// frame, the same for the text its 0x00 or 0x01 payload holds. Numbers are json.Number.
func DecodeServerFrame(data []byte, binary bool) ([]map[string]any, error) {
	if !binary {
		return decodeText(data)
	}
	if len(data) == 0 {
		return nil, errEmptyFrame
	}
	switch data[0] {
	case PrefixJSON:
		return decodeText(data[1:])
	case PrefixDeflate:
		text, err := inflate(data[1:], MaxInflatedBytes)
		if err != nil {
			return nil, err
		}
		return decodeText(text)
	}
	return nil, fmt.Errorf("frame: reserved frame prefix %#02x", data[0])
}

// inflate is the text of a raw deflate stream of at most limit bytes.
func inflate(payload []byte, limit int64) ([]byte, error) {
	text, err := io.ReadAll(io.LimitReader(flate.NewReader(bytes.NewReader(payload)), limit+1))
	if err != nil {
		return nil, fmt.Errorf("frame: inflate: %w", err)
	}
	if int64(len(text)) > limit {
		return nil, errTooLarge
	}
	return text, nil
}

func decodeText(text []byte) ([]map[string]any, error) {
	dec := json.NewDecoder(bytes.NewReader(text))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, fmt.Errorf("frame: invalid JSON: %w", err)
	}
	for _, c := range text[dec.InputOffset():] {
		if c != ' ' && c != '\t' && c != '\n' && c != '\r' {
			return nil, errors.New("frame: data after the JSON value")
		}
	}
	msg, ok := v.(map[string]any)
	if !ok {
		return nil, errNotObject
	}
	if msg["t"] != "batch" {
		return []map[string]any{msg}, nil
	}
	list, ok := msg["items"].([]any)
	if !ok {
		return nil, errBadItems
	}
	items := make([]map[string]any, len(list))
	for i, item := range list {
		if items[i], ok = item.(map[string]any); !ok {
			return nil, errBadItems
		}
	}
	return items, nil
}

// headOrder is the order the Node server writes the head fields of its element frames in
// (connection.ts, meetings.ts, ticker.ts); other fields follow in key order.
var headOrder = []string{"pageId", "seq", "full", "complete", "by"}

var headRank = func() map[string]int {
	m := make(map[string]int, len(headOrder))
	for i, k := range headOrder {
		m[k] = i
	}
	return m
}()

// EncodeElements is elementsFrame of src/frames.ts: {"t":kind,...meta,"elements":[...]}, the
// elements in list order as model.AppendJSON writes them: the text the board kept with each version
// (Stored.JSON), so an element takes on the wire the bytes the merge measured and is not written
// again. A "t" in meta replaces the value of t at its place, as the object spread does.
func EncodeElements(kind string, meta map[string]any, elements []model.Stored) []byte {
	keys := make([]string, 0, len(meta))
	for k := range meta {
		if k != "t" {
			keys = append(keys, k)
		}
	}
	sort.Slice(keys, func(i, j int) bool {
		ri, iKnown := headRank[keys[i]]
		rj, jKnown := headRank[keys[j]]
		if iKnown != jKnown {
			return iKnown
		}
		if iKnown {
			return ri < rj
		}
		return keys[i] < keys[j]
	})
	size := 64 + len(elements)
	for _, s := range elements {
		size += len(s.JSON())
	}
	for k := range meta {
		size += len(k) + 32
	}
	b := make([]byte, 0, size)
	b = append(b, `{"t":`...)
	if t, ok := meta["t"]; ok {
		b = model.AppendJSON(b, t)
	} else {
		b = model.AppendJSON(b, kind)
	}
	for _, k := range keys {
		b = append(b, ',')
		b = model.AppendJSON(b, k)
		b = append(b, ':')
		b = model.AppendJSON(b, meta[k])
	}
	b = append(b, `,"elements":[`...)
	for i, s := range elements {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, s.JSON()...)
	}
	return append(b, ']', '}')
}

// JSONFrame is jsonFrame of src/compress/frames.ts: 0x00 and the text.
func JSONFrame(text []byte) []byte {
	frame := make([]byte, 1+len(text))
	frame[0] = PrefixJSON
	copy(frame[1:], text)
	return frame
}

// DeflateFrame is deflateFrameSync of src/compress/frames.ts: 0x01 and the text deflated raw at
// level, or the 0x00 frame when that is not smaller. The deflated bytes are not those of zlib, but
// any RFC 1951 stream inflates to the same text on either side. The pick can differ from Node's:
// compress/flate only Huffman codes an input under 128 bytes at every level (no matches), so a short
// repetitive text that zlib shrinks goes out as 0x00 here. Below the default compress.minBytes (1024)
// nothing is deflated, so only a lowered minBytes shows it.
func DeflateFrame(text []byte, level int) ([]byte, error) {
	var buf bytes.Buffer
	buf.WriteByte(PrefixDeflate)
	w, err := flate.NewWriter(&buf, level)
	if err != nil {
		return nil, err
	}
	if _, err := w.Write(text); err != nil {
		return nil, err
	}
	if err := w.Close(); err != nil {
		return nil, err
	}
	if buf.Len()-1 < len(text) {
		return buf.Bytes(), nil
	}
	return JSONFrame(text), nil
}

// BatchEnvelope is batchEnvelope of src/tick/packet.ts: the items are v1 JSON texts, inserted as they are.
func BatchEnvelope(items [][]byte, ts int64) []byte {
	n := 32
	for _, item := range items {
		n += len(item) + 1
	}
	b := make([]byte, 0, n)
	b = append(b, `{"t":"batch","ts":`...)
	b = model.AppendJSON(b, ts)
	b = append(b, `,"items":[`...)
	for i, item := range items {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, item...)
	}
	return append(b, ']', '}')
}
