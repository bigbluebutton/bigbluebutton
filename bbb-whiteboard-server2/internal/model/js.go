package model

import (
	"encoding/json"
	"math"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode/utf16"
	"unicode/utf8"
)

// The Node model reads loose client JSON with JavaScript semantics. These helpers give the same
// answers for the values encoding/json decodes (with UseNumber) and for the Go numbers the model
// itself writes.

// number reads v as a JavaScript number when it is one (typeof v === 'number').
func number(v any) (float64, bool) {
	switch n := v.(type) {
	case json.Number:
		// JSON.parse gives Infinity for a literal past the float64 range, which ParseFloat also returns
		// (with a range error that does not matter here).
		f, err := strconv.ParseFloat(string(n), 64)
		if err != nil {
			if ne, ok := err.(*strconv.NumError); !ok || ne.Err != strconv.ErrRange {
				return 0, false
			}
		}
		return f, true
	case float64:
		return n, true
	case float32:
		return float64(n), true
	case int:
		return float64(n), true
	case int64:
		return float64(n), true
	case int32:
		return float64(n), true
	}
	return 0, false
}

// toInt is merge.ts toInt: the floor of a finite number, otherwise the fallback.
func toInt(v any, fallback float64) float64 {
	if f, ok := number(v); ok && !math.IsInf(f, 0) && !math.IsNaN(f) {
		return math.Floor(f)
	}
	return fallback
}

// jsDecimal is the StringNumericLiteral grammar of JavaScript for decimal text.
var jsDecimal = regexp.MustCompile(`^[+-]?(?:[0-9]+\.?[0-9]*|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$`)

// toNumber is JavaScript ToNumber, the coercion of relational operators and Math.max. present false
// is undefined (NaN).
func toNumber(v any, present bool) float64 {
	if !present {
		return math.NaN()
	}
	if f, ok := number(v); ok {
		return f
	}
	switch x := v.(type) {
	case nil:
		return 0
	case bool:
		if x {
			return 1
		}
		return 0
	case string:
		return stringToNumber(x)
	case []any:
		return stringToNumber(jsString(x, true))
	}
	return math.NaN()
}

func stringToNumber(s string) float64 {
	s = strings.TrimFunc(s, isJSSpace)
	if s == "" {
		return 0
	}
	switch s {
	case "Infinity", "+Infinity":
		return math.Inf(1)
	case "-Infinity":
		return math.Inf(-1)
	}
	if len(s) > 2 && s[0] == '0' {
		base := 0
		switch s[1] {
		case 'x', 'X':
			base = 16
		case 'o', 'O':
			base = 8
		case 'b', 'B':
			base = 2
		}
		if base != 0 {
			digits := s[2:]
			if digits == "" || strings.ContainsAny(digits, "_+-") {
				return math.NaN()
			}
			f := 0.0
			for _, c := range digits {
				d, err := strconv.ParseInt(string(c), base, 64)
				if err != nil {
					return math.NaN()
				}
				f = f*float64(base) + float64(d)
			}
			return f
		}
	}
	if !jsDecimal.MatchString(s) {
		return math.NaN()
	}
	f, _ := strconv.ParseFloat(s, 64)
	return f
}

// truthy is JavaScript ToBoolean.
func truthy(v any, present bool) bool {
	if !present {
		return false
	}
	switch x := v.(type) {
	case nil:
		return false
	case bool:
		return x
	case string:
		return x != ""
	}
	if f, ok := number(v); ok {
		return f != 0 && !math.IsNaN(f)
	}
	return true
}

// isJSSpace is the WhiteSpace and LineTerminator set of JavaScript (String.prototype.trim and \s).
func isJSSpace(r rune) bool {
	switch r {
	case '\t', '\n', '\v', '\f', '\r', ' ', 0xa0, 0x1680, 0x2028, 0x2029, 0x202f, 0x205f, 0x3000, 0xfeff:
		return true
	}
	return r >= 0x2000 && r <= 0x200a
}

// utf16Len is JavaScript `length`: UTF-16 code units, two for a character outside the BMP.
func utf16Len(s string) int {
	n := 0
	for _, r := range s {
		if r >= 0x10000 {
			n += 2
		} else {
			n++
		}
	}
	return n
}

// compareJS compares two strings as JavaScript does, by UTF-16 code units. It is the byte order
// except where a character outside the BMP (a surrogate pair, 0xD800..0xDFFF first) meets one of
// U+E000..U+FFFF: code point order puts the pair above, UTF-16 order below.
func compareJS(a, b string) int {
	i := 0
	for i < len(a) && i < len(b) && a[i] == b[i] {
		i++
	}
	if i == len(a) || i == len(b) {
		return len(a) - len(b)
	}
	if a[i] < utf8.RuneSelf || b[i] < utf8.RuneSelf {
		return int(a[i]) - int(b[i])
	}
	differ := i
	// Back to the start of the character both strings differ in (the bytes before it are equal).
	for i > 0 && !utf8.RuneStart(a[i]) {
		i--
	}
	ra, _ := utf8.DecodeRuneInString(a[i:])
	rb, _ := utf8.DecodeRuneInString(b[i:])
	if ra < 0x10000 || rb < 0x10000 {
		// Among characters outside the BMP UTF-16 order is code point order; otherwise it is the order
		// of the first code units.
		ra, rb = firstUnit(ra), firstUnit(rb)
	}
	if ra != rb {
		return int(ra - rb)
	}
	// Invalid UTF-8 (which decoded JSON never holds) decodes to U+FFFD on both sides.
	return int(a[differ]) - int(b[differ])
}

// firstUnit is the first UTF-16 code unit of r: the high surrogate outside the BMP.
func firstUnit(r rune) rune {
	if r >= 0x10000 {
		return 0xd800 + (r-0x10000)>>10
	}
	return r
}

// numberText is the ECMAScript Number::toString of f, which is also what JSON.stringify writes
// (encoding/json uses the same format for float64; -0 is written 0).
func numberText(f float64) string {
	if f == 0 {
		return "0"
	}
	if math.IsNaN(f) {
		return "NaN"
	}
	if math.IsInf(f, 1) {
		return "Infinity"
	}
	if math.IsInf(f, -1) {
		return "-Infinity"
	}
	abs := math.Abs(f)
	format := byte('f')
	if abs < 1e-6 || abs >= 1e21 {
		format = 'e'
	}
	b := strconv.AppendFloat(nil, f, format, -1, 64)
	if format == 'e' {
		// e-07 becomes e-7, as JavaScript writes it.
		n := len(b)
		if n >= 4 && b[n-4] == 'e' && b[n-3] == '-' && b[n-2] == '0' {
			b[n-2] = b[n-1]
			b = b[:n-1]
		}
	}
	return string(b)
}

// appendNumberText appends numberText(f) to dst without the intermediate string. numberText stays
// the reference (appendJSONRef uses it; the number tests compare both).
func appendNumberText(dst []byte, f float64) []byte {
	if f == 0 || math.IsNaN(f) || math.IsInf(f, 0) {
		return append(dst, numberText(f)...)
	}
	abs := math.Abs(f)
	if abs >= 1e-6 && abs < 1e21 {
		return strconv.AppendFloat(dst, f, 'f', -1, 64)
	}
	start := len(dst)
	dst = strconv.AppendFloat(dst, f, 'e', -1, 64)
	// e-07 becomes e-7, as JavaScript writes it.
	n := len(dst)
	if n-start >= 4 && dst[n-4] == 'e' && dst[n-3] == '-' && dst[n-2] == '0' {
		dst[n-2] = dst[n-1]
		dst = dst[:n-1]
	}
	return dst
}

// num is a number the server writes into an element, as JSON number text. NaN and the infinities
// have no JSON form: JSON.stringify writes null for them.
func num(f float64) any {
	if math.IsNaN(f) || math.IsInf(f, 0) {
		return nil
	}
	return json.Number(numberText(f))
}

// jsString is JavaScript String(v) for the values of loose JSON; present false is undefined.
func jsString(v any, present bool) string {
	if !present {
		return "undefined"
	}
	if f, ok := number(v); ok {
		return numberText(f)
	}
	switch x := v.(type) {
	case nil:
		return "null"
	case bool:
		if x {
			return "true"
		}
		return "false"
	case string:
		return x
	case []any:
		parts := make([]string, len(x))
		for i, e := range x {
			// Array.prototype.join writes null and undefined as the empty string.
			if e != nil {
				parts[i] = jsString(e, true)
			}
		}
		return strings.Join(parts, ",")
	}
	return "[object Object]"
}

// plainObject is merge.ts isPlainObject: a JSON object (not null, not an array).
func plainObject(v any) (map[string]any, bool) {
	m, ok := v.(map[string]any)
	return m, ok
}

// spreadInto copies the own enumerable properties of v into dst, as `{ ...v }` does: an object's
// keys, an array's or a string's indices; nothing for null and the other primitives.
func spreadInto(dst map[string]any, v any) {
	switch x := v.(type) {
	case map[string]any:
		for k, val := range x {
			dst[k] = val
		}
	case []any:
		for i, val := range x {
			dst[strconv.Itoa(i)] = val
		}
	case []string:
		for i, val := range x {
			dst[strconv.Itoa(i)] = val
		}
	case string:
		// One key per UTF-16 code unit. A character outside the BMP splits into two lone surrogates,
		// which a Go string cannot hold: each half becomes U+FFFD.
		i := 0
		for _, r := range x {
			if r >= 0x10000 {
				dst[strconv.Itoa(i)] = string(utf8.RuneError)
				dst[strconv.Itoa(i+1)] = string(utf8.RuneError)
				i += 2
				continue
			}
			dst[strconv.Itoa(i)] = string(r)
			i++
		}
	}
}

// copyObject is `{ ...m }`.
func copyObject(m map[string]any) map[string]any {
	out := make(map[string]any, len(m)+4)
	for k, v := range m {
		out[k] = v
	}
	return out
}

// AppendJSON appends v as JSON.stringify writes it (keys sorted here; the order does not change the
// length): strings escaped as JavaScript does (no HTML escaping, U+2028 and U+2029 literal), numbers
// as ECMAScript number text (a json.Number as the double JSON.parse makes of it: 1.0 is 1, -0 is 0),
// NaN and infinities (a literal past the float64 range) as null. A json.Number already in that form
// (canonicalNumber) is appended as it is.
func AppendJSON(dst []byte, v any) []byte {
	if _, ok := v.(map[string]any); ok {
		textBuilds.Add(1)
	}
	return appendJSON(dst, v, true)
}

// appendJSONRef is AppendJSON without the number fast path: every json.Number is parsed and written
// again. It is the reference the fast path and the kept texts are checked against.
func appendJSONRef(dst []byte, v any) []byte { return appendJSON(dst, v, false) }

func appendJSON(dst []byte, v any, fast bool) []byte { return appendJSONTo(dst, v, fast, nil) }

// appendJSONTo is appendJSON that also sets *lineSep (when not nil) once it writes U+2028 or U+2029,
// the two characters encoding/json escapes: the akka message then knows it without reading the text.
func appendJSONTo(dst []byte, v any, fast bool, lineSep *bool) []byte {
	switch x := v.(type) {
	case nil:
		return append(dst, "null"...)
	case bool:
		if x {
			return append(dst, "true"...)
		}
		return append(dst, "false"...)
	case string:
		return appendJSStringTo(dst, x, lineSep)
	case json.Number:
		if fast && canonicalNumber(string(x)) {
			return append(dst, x...)
		}
		// JSON.parse made a double of the client's text; JSON.stringify writes that double.
		if f, ok := number(x); ok {
			if math.IsInf(f, 0) || math.IsNaN(f) {
				return append(dst, "null"...)
			}
			if fast {
				return appendNumberText(dst, f)
			}
			return append(dst, numberText(f)...)
		}
		if x == "" {
			return append(dst, '0')
		}
		return append(dst, x...)
	case map[string]any:
		keys := make([]string, 0, len(x))
		for k := range x {
			keys = append(keys, k)
		}
		sort.Strings(keys)
		dst = append(dst, '{')
		for i, k := range keys {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendJSStringTo(dst, k, lineSep)
			dst = append(dst, ':')
			dst = appendJSONTo(dst, x[k], fast, lineSep)
		}
		return append(dst, '}')
	case []any:
		dst = append(dst, '[')
		for i, e := range x {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendJSONTo(dst, e, fast, lineSep)
		}
		return append(dst, ']')
	case []string:
		dst = append(dst, '[')
		for i, e := range x {
			if i > 0 {
				dst = append(dst, ',')
			}
			dst = appendJSStringTo(dst, e, lineSep)
		}
		return append(dst, ']')
	}
	if f, ok := number(v); ok {
		if math.IsNaN(f) || math.IsInf(f, 0) {
			return append(dst, "null"...)
		}
		return append(dst, numberText(f)...)
	}
	// Any other Go value: encoding/json, without HTML escaping.
	b, err := json.Marshal(v)
	if err != nil {
		return append(dst, "null"...)
	}
	return append(dst, b...)
}

const hexDigits = "0123456789abcdef"

// appendJSString is JSON.stringify of a string. Invalid UTF-8 (which decoded JSON never holds) is
// written as U+FFFD, as a JavaScript string decoded from those bytes would hold.
func appendJSString(dst []byte, s string) []byte { return appendJSStringTo(dst, s, nil) }

// appendJSStringTo is appendJSString that sets *lineSep (when not nil) when s holds U+2028 or U+2029.
func appendJSStringTo(dst []byte, s string, lineSep *bool) []byte {
	dst = append(dst, '"')
	for i := 0; i < len(s); {
		c := s[i]
		if c < utf8.RuneSelf {
			switch c {
			case '"':
				dst = append(dst, '\\', '"')
			case '\\':
				dst = append(dst, '\\', '\\')
			case '\b':
				dst = append(dst, '\\', 'b')
			case '\f':
				dst = append(dst, '\\', 'f')
			case '\n':
				dst = append(dst, '\\', 'n')
			case '\r':
				dst = append(dst, '\\', 'r')
			case '\t':
				dst = append(dst, '\\', 't')
			default:
				if c < 0x20 {
					dst = append(dst, '\\', 'u', '0', '0', hexDigits[c>>4], hexDigits[c&0xf])
				} else {
					dst = append(dst, c)
				}
			}
			i++
			continue
		}
		r, size := utf8.DecodeRuneInString(s[i:])
		if r == utf8.RuneError && size == 1 {
			dst = utf8.AppendRune(dst, utf8.RuneError)
		} else if utf16.IsSurrogate(r) {
			dst = utf8.AppendRune(dst, utf8.RuneError)
		} else {
			if lineSep != nil && (r == '\u2028' || r == '\u2029') {
				*lineSep = true
			}
			dst = append(dst, s[i:i+size]...)
		}
		i += size
	}
	return append(dst, '"')
}

// canonicalNumber says lit is JSON number text that numberText writes back unchanged for the double
// it parses to, so AppendJSON may copy it instead of parsing and formatting it again. It answers
// true only when that is proven, and false whenever in doubt (the slow path then gives the answer):
//
//   - the JSON grammar without exponent: an optional minus, an integer part without leading zeros, an
//     optional fraction of at least one digit; Number::toString never writes a plus sign, a leading
//     zero or an exponent in its fixed range, and a literal with an exponent is left to the slow path;
//   - no trailing zero in the fraction (toString writes the shortest digits), and zero only as "0"
//     itself ("-0" and "0.0" are written "0");
//   - inside the fixed range 1e-6 <= |x| < 1e21: at most 21 integer digits (rounding is monotonic,
//     so a literal below 1e21 never parses above it; 1e21 is exact), and for 0.x at most 5 zeros
//     after the point (0.000001 is the lower bound; again rounding cannot cross it);
//   - at most 15 significant digits: every decimal of 15 digits or fewer is the unique decimal of that
//     length or shorter that rounds to its double (15 is the decimal precision of a binary64, and the
//     doubles of the fixed range are all normal), so the shortest round-trip digits that
//     strconv.FormatFloat(f, 'f', -1, 64) writes are exactly the literal's digits, at the same
//     place. With 16 or 17 digits the literal may not be the shortest form (0.30000000000000004 is,
//     1.0000000000000001 is not), and only the slow path can tell.
func canonicalNumber(lit string) bool {
	n := len(lit)
	i := 0
	if n > 0 && lit[0] == '-' {
		i = 1
	}
	start := i
	if i >= n {
		return false
	}
	switch c := lit[i]; {
	case c == '0':
		i++
	case c >= '1' && c <= '9':
		for i < n && lit[i] >= '0' && lit[i] <= '9' {
			i++
		}
	default:
		return false
	}
	intDigits := i - start
	if intDigits > 21 {
		return false
	}
	if i == n {
		if lit[start] == '0' {
			return start == 0
		}
		sig := intDigits
		for lit[start+sig-1] == '0' {
			sig--
		}
		return sig <= 15
	}
	if lit[i] != '.' {
		return false
	}
	i++
	fracStart := i
	for i < n && lit[i] >= '0' && lit[i] <= '9' {
		i++
	}
	if i != n || i == fracStart || lit[n-1] == '0' {
		return false
	}
	fracDigits := n - fracStart
	if lit[start] != '0' {
		return intDigits+fracDigits <= 15
	}
	zeros := 0
	for lit[fracStart+zeros] == '0' {
		zeros++
	}
	return zeros <= 5 && fracDigits-zeros <= 15
}
