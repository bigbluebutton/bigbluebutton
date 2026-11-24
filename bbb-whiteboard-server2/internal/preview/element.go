package preview

import (
	"bytes"
	"encoding/json"
	"math"
	"strconv"
	"unicode/utf8"

	"bbb-whiteboard-server2/internal/model"
)

// ParseElement reads the JSON.stringify text of an element (jstext.Stringify of the client's object):
// false when it is not an object or its id is not a string.
func ParseElement(text []byte) (Element, bool) {
	members, ok := ParseMembers(text)
	if !ok {
		return Element{}, false
	}
	var id string
	found := false
	for _, m := range members {
		if m.Key != "id" {
			continue
		}
		if len(m.Value) == 0 || m.Value[0] != '"' || json.Unmarshal(m.Value, &id) != nil {
			return Element{}, false
		}
		found = true
	}
	if !found {
		return Element{}, false
	}
	return Element{ID: id, Members: members, Text: text}, true
}

// ParseMembers splits the JSON.stringify text of an object (a set) into its members, in order; false
// when it is not an object.
func ParseMembers(text []byte) ([]Member, bool) {
	if !json.Valid(text) {
		return nil, false
	}
	s := scanner{b: text}
	s.space()
	if !s.eat('{') {
		return nil, false
	}
	var out []Member
	s.space()
	if s.eat('}') {
		return []Member{}, true
	}
	for {
		s.space()
		start := s.i
		s.skipString()
		var key string
		if json.Unmarshal(text[start:s.i], &key) != nil {
			return nil, false
		}
		s.space()
		s.eat(':')
		s.space()
		vs := s.i
		s.skipValue()
		value := text[vs:s.i]
		replaced := false
		for k := range out {
			if out[k].Key == key {
				out[k].Value = value
				replaced = true
				break
			}
		}
		if !replaced {
			out = append(out, Member{Key: key, Value: value})
		}
		s.space()
		if s.eat('}') {
			return out, true
		}
		s.eat(',')
	}
}

// scanner walks a text json.Valid accepted.
type scanner struct {
	b []byte
	i int
}

func (s *scanner) space() {
	for s.i < len(s.b) {
		switch s.b[s.i] {
		case ' ', '\t', '\n', '\r':
			s.i++
		default:
			return
		}
	}
}

func (s *scanner) eat(c byte) bool {
	if s.i < len(s.b) && s.b[s.i] == c {
		s.i++
		return true
	}
	return false
}

func (s *scanner) skipString() {
	s.i++ // the opening quote
	for s.i < len(s.b) {
		switch s.b[s.i] {
		case '\\':
			s.i += 2
		case '"':
			s.i++
			return
		default:
			s.i++
		}
	}
}

func (s *scanner) skipValue() {
	if s.i >= len(s.b) {
		return
	}
	switch s.b[s.i] {
	case '"':
		s.skipString()
	case '{', '[':
		depth := 0
		for s.i < len(s.b) {
			switch s.b[s.i] {
			case '"':
				s.skipString()
				continue
			case '{', '[':
				depth++
			case '}', ']':
				depth--
				if depth == 0 {
					s.i++
					return
				}
			}
			s.i++
		}
	default:
		for s.i < len(s.b) {
			switch s.b[s.i] {
			case ',', '}', ']', ' ', '\t', '\n', '\r':
				return
			}
			s.i++
		}
	}
}

// parsePoints is the points of an element as streams.ts reads them: numeric when "points" is an
// array whose every entry is an array of at least two finite numbers (an empty array is numeric).
func parsePoints(members []Member) ([]Point, bool) {
	var raw []byte
	for _, m := range members {
		if m.Key == "points" {
			raw = m.Value
		}
	}
	if len(raw) == 0 || raw[0] != '[' {
		return nil, false
	}
	var entries []json.RawMessage
	if json.Unmarshal(raw, &entries) != nil {
		return nil, false
	}
	points := make([]Point, 0, len(entries))
	for _, e := range entries {
		if len(e) == 0 || e[0] != '[' {
			return nil, false
		}
		var pair []json.RawMessage
		if json.Unmarshal(e, &pair) != nil || len(pair) < 2 {
			return nil, false
		}
		var p Point
		for axis := 0; axis < 2; axis++ {
			f, ok := finiteNumber(pair[axis])
			if !ok {
				return nil, false
			}
			p[axis] = f
		}
		points = append(points, p)
	}
	return points, true
}

// finiteNumber is typeof v === 'number' && Number.isFinite(v) for one JSON value text.
func finiteNumber(v []byte) (float64, bool) {
	v = bytes.TrimSpace(v)
	if len(v) == 0 || (v[0] != '-' && (v[0] < '0' || v[0] > '9')) {
		return 0, false
	}
	f, err := strconv.ParseFloat(string(v), 64)
	if err != nil || math.IsInf(f, 0) || math.IsNaN(f) {
		return 0, false
	}
	return f, true
}

// utf16Len is JavaScript's length of a UTF-8 text.
func utf16Len(b []byte) int {
	n := 0
	for len(b) > 0 {
		r, size := utf8.DecodeRune(b)
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
		b = b[size:]
	}
	return n
}

// merge is {...base, ...fields}: a known key keeps its place, a new one is appended. base is not
// changed.
func merge(base, fields []Member) []Member {
	out := make([]Member, len(base), len(base)+len(fields))
	copy(out, base)
	for _, f := range fields {
		replaced := false
		for k := range out {
			if out[k].Key == f.Key {
				out[k].Value = f.Value
				replaced = true
				break
			}
		}
		if !replaced {
			out = append(out, f)
		}
	}
	return out
}

// appendObject is JSON.stringify of an object given as its members.
func appendObject(b []byte, members []Member) []byte {
	b = append(b, '{')
	for i, m := range members {
		if i > 0 {
			b = append(b, ',')
		}
		b = model.AppendJSON(b, m.Key)
		b = append(b, ':')
		b = append(b, m.Value...)
	}
	return append(b, '}')
}

// appendString is JSON.stringify of a string.
func appendString(b []byte, s string) []byte { return model.AppendJSON(b, s) }

// appendNumber is String(n) (also what JSON.stringify writes for a finite number).
func appendNumber(b []byte, f float64) []byte { return model.AppendJSON(b, f) }

// appendPoints is JSON.stringify of [[x, y], ...].
func appendPoints(b []byte, points []Point) []byte {
	b = append(b, '[')
	for i, p := range points {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, '[')
		b = appendNumber(b, p[0])
		b = append(b, ',')
		b = appendNumber(b, p[1])
		b = append(b, ']')
	}
	return append(b, ']')
}

func appendInts(b []byte, v []int64) []byte {
	for i, d := range v {
		if i > 0 {
			b = append(b, ',')
		}
		b = strconv.AppendInt(b, d, 10)
	}
	return b
}

// ItemsFrame is previewItemsFrame of frames.ts: {"t":"previews","pageId":P,"previews":[items...]}.
func ItemsFrame(pageID string, items [][]byte) []byte {
	n := 48 + len(pageID)
	for _, it := range items {
		n += len(it) + 1
	}
	b := make([]byte, 0, n)
	b = append(b, `{"t":"previews","pageId":`...)
	b = model.AppendJSON(b, pageID)
	b = append(b, `,"previews":[`...)
	for i, it := range items {
		if i > 0 {
			b = append(b, ',')
		}
		b = append(b, it...)
	}
	return append(b, "]}"...)
}

// LegacyText is one v1 item {"by":B,"element":E} (E inserted as it is).
func LegacyText(by string, element []byte) []byte {
	b := make([]byte, 0, 24+len(by)+len(element))
	b = append(b, `{"by":`...)
	b = model.AppendJSON(b, by)
	b = append(b, `,"element":`...)
	b = append(b, element...)
	return append(b, '}')
}
