// Package jstext is what the Node server's JavaScript does to texts that the Go standard library does
// differently: JSON.stringify(JSON.parse(text)) (the key order of V8, UTF-16 strings, ECMAScript number
// text) and decodeURIComponent.
package jstext

import (
	"encoding/json"
	"errors"
	"unicode/utf16"
	"unicode/utf8"

	"bbb-whiteboard-server2/internal/model"
)

var errInvalidJSON = errors.New("jstext: invalid JSON")

// Value is one parsed JSON value.
type Value struct{ v jvalue }

// Parse is JSON.parse: one value with JSON whitespace around it.
func Parse(raw []byte) (Value, error) {
	p := parser{s: raw}
	p.space()
	v, err := p.value()
	if err != nil {
		return Value{}, err
	}
	p.space()
	if p.i != len(p.s) {
		return Value{}, errInvalidJSON
	}
	return Value{v}, nil
}

// Append appends JSON.stringify of the value.
func (v Value) Append(b []byte) []byte { return v.v.append(b) }

// Member is the value of key in an object (the last one for a repeated key); false for a value
// that is not an object or has no such key.
func (v Value) Member(key string) (Value, bool) {
	if v.v.kind != 'o' {
		return Value{}, false
	}
	want := utf16.Encode([]rune(key))
	for k, name := range v.v.keys {
		if equalUnits(name, want) {
			return Value{v.v.values[k]}, true
		}
	}
	return Value{}, false
}

// Stringify is JSON.stringify(JSON.parse(raw)).
func Stringify(raw []byte) ([]byte, error) {
	v, err := Parse(raw)
	if err != nil {
		return nil, err
	}
	return v.Append(nil), nil
}

// jvalue is a parsed JSON value that remembers what JSON.stringify needs: the key order and the
// strings as UTF-16 code units (a lone surrogate survives).
type jvalue struct {
	kind   byte // 'n' null, 't' true, 'f' false, '0' number, 's' string, 'a' array, 'o' object
	text   string
	str    []uint16
	items  []jvalue
	keys   [][]uint16
	values []jvalue
}

type parser struct {
	s []byte
	i int
}

func (p *parser) space() {
	for p.i < len(p.s) {
		switch p.s[p.i] {
		case ' ', '\t', '\n', '\r':
			p.i++
		default:
			return
		}
	}
}

func (p *parser) literal(word string, kind byte) (jvalue, error) {
	if len(p.s)-p.i < len(word) || string(p.s[p.i:p.i+len(word)]) != word {
		return jvalue{}, errInvalidJSON
	}
	p.i += len(word)
	return jvalue{kind: kind}, nil
}

func (p *parser) value() (jvalue, error) {
	if p.i >= len(p.s) {
		return jvalue{}, errInvalidJSON
	}
	switch c := p.s[p.i]; {
	case c == '{':
		return p.object()
	case c == '[':
		return p.array()
	case c == '"':
		s, err := p.str()
		return jvalue{kind: 's', str: s}, err
	case c == 't':
		return p.literal("true", 't')
	case c == 'f':
		return p.literal("false", 'f')
	case c == 'n':
		return p.literal("null", 'n')
	case c == '-' || c >= '0' && c <= '9':
		return p.number()
	}
	return jvalue{}, errInvalidJSON
}

func (p *parser) number() (jvalue, error) {
	start := p.i
	if p.s[p.i] == '-' {
		p.i++
	}
	digits := func() int {
		n := 0
		for p.i < len(p.s) && p.s[p.i] >= '0' && p.s[p.i] <= '9' {
			p.i++
			n++
		}
		return n
	}
	if p.i < len(p.s) && p.s[p.i] == '0' {
		p.i++
	} else if digits() == 0 {
		return jvalue{}, errInvalidJSON
	}
	if p.i < len(p.s) && p.s[p.i] == '.' {
		p.i++
		if digits() == 0 {
			return jvalue{}, errInvalidJSON
		}
	}
	if p.i < len(p.s) && (p.s[p.i] == 'e' || p.s[p.i] == 'E') {
		p.i++
		if p.i < len(p.s) && (p.s[p.i] == '+' || p.s[p.i] == '-') {
			p.i++
		}
		if digits() == 0 {
			return jvalue{}, errInvalidJSON
		}
	}
	return jvalue{kind: '0', text: string(p.s[start:p.i])}, nil
}

func hexValue(c byte) (uint16, bool) {
	switch {
	case c >= '0' && c <= '9':
		return uint16(c - '0'), true
	case c >= 'a' && c <= 'f':
		return uint16(c-'a') + 10, true
	case c >= 'A' && c <= 'F':
		return uint16(c-'A') + 10, true
	}
	return 0, false
}

// str reads a string literal into UTF-16 code units, as JSON.parse does.
func (p *parser) str() ([]uint16, error) {
	p.i++
	var out []uint16
	for {
		if p.i >= len(p.s) {
			return nil, errInvalidJSON
		}
		c := p.s[p.i]
		switch {
		case c == '"':
			p.i++
			return out, nil
		case c < 0x20:
			return nil, errInvalidJSON
		case c == '\\':
			if p.i+1 >= len(p.s) {
				return nil, errInvalidJSON
			}
			e := p.s[p.i+1]
			p.i += 2
			switch e {
			case '"', '\\', '/':
				out = append(out, uint16(e))
			case 'b':
				out = append(out, '\b')
			case 'f':
				out = append(out, '\f')
			case 'n':
				out = append(out, '\n')
			case 'r':
				out = append(out, '\r')
			case 't':
				out = append(out, '\t')
			case 'u':
				if p.i+4 > len(p.s) {
					return nil, errInvalidJSON
				}
				var u uint16
				for k := 0; k < 4; k++ {
					h, ok := hexValue(p.s[p.i+k])
					if !ok {
						return nil, errInvalidJSON
					}
					u = u<<4 | h
				}
				p.i += 4
				out = append(out, u)
			default:
				return nil, errInvalidJSON
			}
		case c < utf8.RuneSelf:
			out = append(out, uint16(c))
			p.i++
		default:
			r, size := utf8.DecodeRune(p.s[p.i:])
			if r == utf8.RuneError && size == 1 {
				return nil, errInvalidJSON
			}
			out = utf16.AppendRune(out, r)
			p.i += size
		}
	}
}

func (p *parser) array() (jvalue, error) {
	p.i++
	v := jvalue{kind: 'a'}
	p.space()
	if p.i < len(p.s) && p.s[p.i] == ']' {
		p.i++
		return v, nil
	}
	for {
		p.space()
		item, err := p.value()
		if err != nil {
			return jvalue{}, err
		}
		v.items = append(v.items, item)
		p.space()
		if p.i >= len(p.s) {
			return jvalue{}, errInvalidJSON
		}
		switch p.s[p.i] {
		case ',':
			p.i++
		case ']':
			p.i++
			return v, nil
		default:
			return jvalue{}, errInvalidJSON
		}
	}
}

func (p *parser) object() (jvalue, error) {
	p.i++
	v := jvalue{kind: 'o'}
	p.space()
	if p.i < len(p.s) && p.s[p.i] == '}' {
		p.i++
		return v, nil
	}
	for {
		p.space()
		if p.i >= len(p.s) || p.s[p.i] != '"' {
			return jvalue{}, errInvalidJSON
		}
		key, err := p.str()
		if err != nil {
			return jvalue{}, err
		}
		p.space()
		if p.i >= len(p.s) || p.s[p.i] != ':' {
			return jvalue{}, errInvalidJSON
		}
		p.i++
		p.space()
		val, err := p.value()
		if err != nil {
			return jvalue{}, err
		}
		// A repeated key keeps its first place and takes the last value, as JSON.parse does.
		replaced := false
		for k := range v.keys {
			if equalUnits(v.keys[k], key) {
				v.values[k] = val
				replaced = true
				break
			}
		}
		if !replaced {
			v.keys = append(v.keys, key)
			v.values = append(v.values, val)
		}
		p.space()
		if p.i >= len(p.s) {
			return jvalue{}, errInvalidJSON
		}
		switch p.s[p.i] {
		case ',':
			p.i++
		case '}':
			p.i++
			return v, nil
		default:
			return jvalue{}, errInvalidJSON
		}
	}
}

func equalUnits(a, b []uint16) bool {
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

// arrayIndex says the key is an array index (a canonical integer below 2^32 - 1): V8 lists those
// first, in ascending order, then the other keys in insertion order.
func arrayIndex(key []uint16) (uint64, bool) {
	if len(key) == 0 || len(key) > 10 || (key[0] == '0' && len(key) > 1) {
		return 0, false
	}
	var n uint64
	for _, c := range key {
		if c < '0' || c > '9' {
			return 0, false
		}
		n = n*10 + uint64(c-'0')
	}
	return n, n < 1<<32-1
}

func (v jvalue) append(b []byte) []byte {
	switch v.kind {
	case 'n':
		return append(b, "null"...)
	case 't':
		return append(b, "true"...)
	case 'f':
		return append(b, "false"...)
	case '0':
		return model.AppendJSON(b, json.Number(v.text))
	case 's':
		return appendUnits(b, v.str)
	case 'a':
		b = append(b, '[')
		for i, item := range v.items {
			if i > 0 {
				b = append(b, ',')
			}
			b = item.append(b)
		}
		return append(b, ']')
	}
	type entry struct {
		index uint64
		at    int
	}
	var indices []entry
	var others []int
	for k, key := range v.keys {
		if n, ok := arrayIndex(key); ok {
			indices = append(indices, entry{n, k})
		} else {
			others = append(others, k)
		}
	}
	// Insertion sort: objects are small and the order must be stable.
	for i := 1; i < len(indices); i++ {
		for j := i; j > 0 && indices[j].index < indices[j-1].index; j-- {
			indices[j], indices[j-1] = indices[j-1], indices[j]
		}
	}
	order := make([]int, 0, len(v.keys))
	for _, e := range indices {
		order = append(order, e.at)
	}
	order = append(order, others...)
	b = append(b, '{')
	for i, k := range order {
		if i > 0 {
			b = append(b, ',')
		}
		b = appendUnits(b, v.keys[k])
		b = append(b, ':')
		b = v.values[k].append(b)
	}
	return append(b, '}')
}

const hexDigits = "0123456789abcdef"

// appendUnits is JSON.stringify of a string (well-formed JSON.stringify: a lone surrogate as \uXXXX).
func appendUnits(b []byte, s []uint16) []byte {
	b = append(b, '"')
	for i := 0; i < len(s); i++ {
		c := s[i]
		switch {
		case c == '"':
			b = append(b, '\\', '"')
		case c == '\\':
			b = append(b, '\\', '\\')
		case c == '\b':
			b = append(b, '\\', 'b')
		case c == '\f':
			b = append(b, '\\', 'f')
		case c == '\n':
			b = append(b, '\\', 'n')
		case c == '\r':
			b = append(b, '\\', 'r')
		case c == '\t':
			b = append(b, '\\', 't')
		case c < 0x20:
			b = append(b, '\\', 'u', '0', '0', hexDigits[c>>4], hexDigits[c&0xf])
		case utf16.IsSurrogate(rune(c)):
			if c < 0xdc00 && i+1 < len(s) && s[i+1] >= 0xdc00 && s[i+1] <= 0xdfff {
				b = utf8.AppendRune(b, utf16.DecodeRune(rune(c), rune(s[i+1])))
				i++
				continue
			}
			b = append(b, '\\', 'u')
			b = append(b, hexDigits[c>>12], hexDigits[c>>8&0xf], hexDigits[c>>4&0xf], hexDigits[c&0xf])
		default:
			b = utf8.AppendRune(b, rune(c))
		}
	}
	return append(b, '"')
}

// DecodeURIComponent is the JavaScript function: an escape that is not %XX, or escapes that do not
// form one well-formed UTF-8 character, is an error (URIError).
func DecodeURIComponent(s string) (string, error) {
	errURI := errors.New("URIError: URI malformed")
	hexByte := func(i int) (byte, bool) {
		if i+3 > len(s) || s[i] != '%' {
			return 0, false
		}
		h, ok1 := hexValue(s[i+1])
		l, ok2 := hexValue(s[i+2])
		return byte(h<<4 | l), ok1 && ok2
	}
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); {
		if s[i] != '%' {
			out = append(out, s[i])
			i++
			continue
		}
		if i+3 > len(s) {
			return "", errURI
		}
		lead, ok := hexByte(i)
		if !ok {
			return "", errURI
		}
		i += 3
		if lead < 0x80 {
			out = append(out, lead)
			continue
		}
		n := 0
		switch {
		case lead&0xe0 == 0xc0:
			n = 2
		case lead&0xf0 == 0xe0:
			n = 3
		case lead&0xf8 == 0xf0:
			n = 4
		default:
			return "", errURI
		}
		group := []byte{lead}
		for k := 1; k < n; k++ {
			if i+3 > len(s) {
				return "", errURI
			}
			c, ok := hexByte(i)
			if !ok || c&0xc0 != 0x80 {
				return "", errURI
			}
			group = append(group, c)
			i += 3
		}
		if !utf8.Valid(group) {
			return "", errURI
		}
		out = append(out, group...)
	}
	return string(out), nil
}
