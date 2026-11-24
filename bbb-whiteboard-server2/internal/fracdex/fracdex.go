// Package fracdex generates fractional order keys with the semantics of the npm package
// fractional-indexing 3.2.0, which the Node whiteboard server and Excalidraw use for element indices.
//
// Vendored from roci.dev/fracdex (CC0 1.0, see LICENSE) at commit 82d7df79e312
// (module version v0.0.0-20241211175510-82d7df79e312), then adapted so that every result and every
// error text equals fractional-indexing 3.2.0 (testdata/golden/G0-fracindex.jsonl):
//   - an open end is a separate flag (the JS null), so "" is a key like any other and is refused
//     with the JS message "invalid order key head: undefined";
//   - the error texts and the order of the checks are the library's (a, then b, then a >= b), and the
//     library's own range errors replace "range underflow" and "range overflow";
//   - characters outside base 62 behave as in JS: their digit index is -1, digits[-1] is the string
//     "undefined" when concatenated and an array slot set to it joins as "";
//   - Math.round is JavaScript's (halves round up), and NKeysBetween recurses in the library's order
//     (middle key first, then the lower half, then the upper half), so the first error is the same.
//
// The library works on JavaScript strings: lengths, slices and comparisons are in UTF-16 code units.
// A client chooses an element's index, so keys outside ASCII reach this code; the port works on code
// units too (a key is converted with utf16 on the way in and out). A result holding half of a
// character outside the BMP (a lone surrogate) has no Go string form: it comes out as U+FFFD, which
// is also what a Go JSON decoder makes of the "\udXXX" escape JSON.stringify writes for it.
package fracdex

import (
	"errors"
	"math"
	"slices"
	"unicode/utf16"
	"unicode/utf8"
)

const base62Digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// smallestInt is "A" followed by 26 zeros: the smallest integer part, refused as a key on its own.
const smallestInt = "A00000000000000000000000000"

const zero = "a0"

// jsUndefined is what JavaScript writes when it concatenates digits[-1].
const jsUndefined = "undefined"

// errStackOverflow is the RangeError JavaScript throws for NKeysBetween with a negative n between two
// keys (the library recurses without end).
const errStackOverflow = "Maximum call stack size exceeded"

// units is a JavaScript string: UTF-16 code units.
type units = []uint16

func toUnits(s string) units {
	u := make(units, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] >= utf8.RuneSelf {
			return utf16.Encode([]rune(s))
		}
		u = append(u, uint16(s[i]))
	}
	return u
}

func str(u units) string {
	for _, c := range u {
		if c >= utf8.RuneSelf {
			return string(utf16.Decode(u))
		}
	}
	b := make([]byte, len(u))
	for i, c := range u {
		b[i] = byte(c)
	}
	return string(b)
}

// less and atLeast compare as JavaScript compares strings, code unit by code unit.
func less(a, b units) bool    { return slices.Compare(a, b) < 0 }
func atLeast(a, b units) bool { return slices.Compare(a, b) >= 0 }

func equal(a units, s string) bool {
	if len(a) != len(s) {
		return false
	}
	for i := range a {
		if a[i] != uint16(s[i]) {
			return false
		}
	}
	return true
}

func endsWithZero(u units) bool { return len(u) > 0 && u[len(u)-1] == '0' }

// digitIndex is digits.indexOf(c): -1 for a code unit that is not a base-62 digit.
func digitIndex(c uint16) int {
	switch {
	case c >= '0' && c <= '9':
		return int(c - '0')
	case c >= 'A' && c <= 'Z':
		return int(c-'A') + 10
	case c >= 'a' && c <= 'z':
		return int(c-'a') + 36
	}
	return -1
}

// KeyBetween returns a key that sorts between a and b. hasA false means a is null (no lower bound),
// hasB false means b is null (no upper bound). It is generateKeyBetween(a, b) of the library.
func KeyBetween(a, b string, hasA, hasB bool) (string, error) {
	ua, ub := toUnits(a), toUnits(b)
	key, err := keyBetween(ua, ub, hasA, hasB)
	if err != nil {
		return "", err
	}
	return str(key), nil
}

func keyBetween(a, b units, hasA, hasB bool) (units, error) {
	if hasA {
		if err := validateOrderKey(a); err != nil {
			return nil, err
		}
	}
	if hasB {
		if err := validateOrderKey(b); err != nil {
			return nil, err
		}
	}
	if hasA && hasB && atLeast(a, b) {
		return nil, errors.New(str(a) + " >= " + str(b))
	}
	if !hasA {
		if !hasB {
			return toUnits(zero), nil
		}
		ib, err := getIntPart(b)
		if err != nil {
			return nil, err
		}
		fb := b[len(ib):]
		if equal(ib, smallestInt) {
			return midpoint(slices.Clip(ib), nil, fb, true)
		}
		if less(ib, b) {
			return ib, nil
		}
		res, ok, err := decrementInt(ib)
		if err != nil {
			return nil, err
		}
		if !ok {
			return nil, errors.New("cannot decrement any more")
		}
		return res, nil
	}

	if !hasB {
		ia, err := getIntPart(a)
		if err != nil {
			return nil, err
		}
		fa := a[len(ia):]
		i, ok, err := incrementInt(ia)
		if err != nil {
			return nil, err
		}
		if !ok {
			return midpoint(slices.Clip(ia), fa, nil, false)
		}
		return i, nil
	}

	ia, err := getIntPart(a)
	if err != nil {
		return nil, err
	}
	fa := a[len(ia):]
	ib, err := getIntPart(b)
	if err != nil {
		return nil, err
	}
	fb := b[len(ib):]
	if slices.Equal(ia, ib) {
		return midpoint(slices.Clip(ia), fa, fb, true)
	}
	i, ok, err := incrementInt(ia)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, errors.New("cannot increment any more")
	}
	if less(i, b) {
		return i, nil
	}
	return midpoint(slices.Clip(ia), fa, nil, false)
}

// midpoint appends to out a fraction between a and b; hasB false means b is null. a < b when b is
// set, neither ends in the zero digit. The library recurses once per digit of a run it walks (and
// builds the result by concatenation at every level); this is the same walk as a loop, so a long key
// costs linear time. Every check of a level is made, in the same order, so the errors are the same.
func midpoint(out, a, b units, hasB bool) (units, error) {
	for {
		if hasB && atLeast(a, b) {
			return nil, errors.New(str(a) + " >= " + str(b))
		}
		if endsWithZero(a) || endsWithZero(b) {
			return nil, errors.New("trailing zero")
		}
		if len(b) > 0 {
			// Remove the longest common prefix, padding a with zeros as we go. b need not be padded: it
			// cannot end before a while traversing the common prefix.
			n := 0
			for n < len(b) {
				c := uint16('0')
				if n < len(a) {
					c = a[n]
				}
				if c != b[n] {
					break
				}
				n++
			}
			if n > 0 {
				out = append(out, b[:n]...)
				if n < len(a) {
					a = a[n:]
				} else {
					a = nil
				}
				b = b[n:]
				continue
			}
		}

		// First digits (or lack of digit) are different.
		digitA := 0
		if len(a) > 0 {
			digitA = digitIndex(a[0])
		}
		digitB := len(base62Digits)
		if hasB {
			digitB = -1 // indexOf(undefined) for an empty b
			if len(b) > 0 {
				digitB = digitIndex(b[0])
			}
		}
		if digitB-digitA > 1 {
			return append(out, uint16(base62Digits[jsRound(0.5*float64(digitA+digitB))])), nil
		}
		// First digits are consecutive.
		if len(b) > 1 {
			return append(out, b[0]), nil
		}
		// b is null or a single digit: the first digit of a is the one before b (or the last digit
		// when b is null). For example midpoint("49", "5") is "4" + midpoint("9", null), which is "495".
		out = appendDigit(out, digitA)
		if len(a) > 0 {
			a = a[1:]
		}
		b, hasB = nil, false
	}
}

// appendDigit appends digits[i] as JavaScript concatenates it: "undefined" outside the digits.
func appendDigit(out units, i int) units {
	if i < 0 || i >= len(base62Digits) {
		for j := 0; j < len(jsUndefined); j++ {
			out = append(out, uint16(jsUndefined[j]))
		}
		return out
	}
	return append(out, uint16(base62Digits[i]))
}

// jsRound is JavaScript's Math.round: the nearest integer, halves towards +Infinity.
func jsRound(x float64) int {
	f := math.Floor(x)
	if x-f >= 0.5 {
		f++
	}
	return int(f)
}

func validateInt(i units) error {
	exp, err := getIntLen(i)
	if err != nil {
		return err
	}
	if len(i) != exp {
		return errors.New("invalid integer part of order key: " + str(i))
	}
	return nil
}

// getIntLen is the length of the integer part a key with this first code unit has.
func getIntLen(key units) (int, error) {
	if len(key) == 0 {
		return 0, errors.New("invalid order key head: " + jsUndefined)
	}
	head := key[0]
	if head >= 'a' && head <= 'z' {
		return int(head-'a') + 2, nil
	}
	if head >= 'A' && head <= 'Z' {
		return int('Z'-head) + 2, nil
	}
	return 0, errors.New("invalid order key head: " + str(key[:1]))
}

func getIntPart(key units) (units, error) {
	intPartLen, err := getIntLen(key)
	if err != nil {
		return nil, err
	}
	if intPartLen > len(key) {
		return nil, errors.New("invalid order key: " + str(key))
	}
	return key[:intPartLen], nil
}

func validateOrderKey(key units) error {
	if equal(key, smallestInt) {
		return errors.New("invalid order key: " + smallestInt)
	}
	// getIntPart fails when the first character is bad or the key is too short; it is called for
	// those checks even though the result is not needed.
	i, err := getIntPart(key)
	if err != nil {
		return err
	}
	if endsWithZero(key[len(i):]) {
		return errors.New("invalid order key: " + str(key))
	}
	return nil
}

// digits is x.split("") without the head, one code unit per digit, as strings so that a slot can hold
// "" (the JS undefined an Array.join writes as nothing).
func digits(x units) []units {
	digs := make([]units, 0, len(x)-1)
	for i := 1; i < len(x); i++ {
		digs = append(digs, x[i:i+1])
	}
	return digs
}

func join(head uint16, digs []units) units {
	out := units{head}
	for _, d := range digs {
		out = append(out, d...)
	}
	return out
}

func digitUnits(i int) units { return units{uint16(base62Digits[i])} }

// incrementInt returns the next integer part; ok false when x is the largest one (the JS null).
func incrementInt(x units) (units, bool, error) {
	if err := validateInt(x); err != nil {
		return nil, false, err
	}
	head := x[0]
	digs := digits(x)
	carry := true
	for i := len(digs) - 1; carry && i >= 0; i-- {
		d := digitIndex(digs[i][0]) + 1
		if d == len(base62Digits) {
			digs[i] = digitUnits(0)
		} else {
			digs[i] = digitUnits(d)
			carry = false
		}
	}
	if carry {
		if head == 'Z' {
			return toUnits("a0"), true, nil
		}
		if head == 'z' {
			return nil, false, nil
		}
		h := head + 1
		if h > 'a' {
			digs = append(digs, digitUnits(0))
		} else if len(digs) > 0 {
			digs = digs[:len(digs)-1]
		}
		return join(h, digs), true, nil
	}
	return join(head, digs), true, nil
}

// decrementInt returns the previous integer part; ok false when x is the smallest one (the JS null).
func decrementInt(x units) (units, bool, error) {
	if err := validateInt(x); err != nil {
		return nil, false, err
	}
	head := x[0]
	digs := digits(x)
	last := digitUnits(len(base62Digits) - 1)
	borrow := true
	for i := len(digs) - 1; borrow && i >= 0; i-- {
		d := digitIndex(digs[i][0]) - 1
		switch {
		case d == -1:
			digs[i] = last
		case d < -1:
			// digits[-2] is undefined, which Array.join writes as "".
			digs[i] = nil
			borrow = false
		default:
			digs[i] = digitUnits(d)
			borrow = false
		}
	}
	if borrow {
		if head == 'a' {
			return units{'Z', last[0]}, true, nil
		}
		if head == 'A' {
			return nil, false, nil
		}
		h := head - 1
		if h < 'Z' {
			digs = append(digs, last)
		} else if len(digs) > 0 {
			digs = digs[:len(digs)-1]
		}
		return join(h, digs), true, nil
	}
	return join(head, digs), true, nil
}

// NKeysBetween returns n keys between a and b in ascending order (generateNKeysBetween of the
// library). With one open end the keys are consecutive integers; with both ends set it takes the
// middle key and recurses on each half.
func NKeysBetween(a, b string, hasA, hasB bool, n int) ([]string, error) {
	if n == 0 {
		return []string{}, nil
	}
	if n == 1 {
		c, err := KeyBetween(a, b, hasA, hasB)
		if err != nil {
			return nil, err
		}
		return []string{c}, nil
	}
	if !hasB {
		c, err := KeyBetween(a, b, hasA, hasB)
		if err != nil {
			return nil, err
		}
		result := make([]string, 0, max(n, 1))
		result = append(result, c)
		for i := 0; i < n-1; i++ {
			c, err = KeyBetween(c, b, true, hasB)
			if err != nil {
				return nil, err
			}
			result = append(result, c)
		}
		return result, nil
	}
	if !hasA {
		c, err := KeyBetween(a, b, hasA, hasB)
		if err != nil {
			return nil, err
		}
		result := make([]string, 0, max(n, 1))
		result = append(result, c)
		for i := 0; i < n-1; i++ {
			c, err = KeyBetween(a, c, hasA, true)
			if err != nil {
				return nil, err
			}
			result = append(result, c)
		}
		for i, j := 0, len(result)-1; i < j; i, j = i+1, j-1 {
			result[i], result[j] = result[j], result[i]
		}
		return result, nil
	}
	c, err := KeyBetween(a, b, hasA, hasB)
	if err != nil {
		return nil, err
	}
	if n < 0 {
		// Math.floor(n / 2) stays negative, so the library recurses until the stack overflows.
		return nil, errors.New(errStackOverflow)
	}
	mid := n / 2
	lower, err := NKeysBetween(a, c, true, true, mid)
	if err != nil {
		return nil, err
	}
	upper, err := NKeysBetween(c, b, true, true, n-mid-1)
	if err != nil {
		return nil, err
	}
	result := make([]string, 0, n)
	result = append(result, lower...)
	result = append(result, c)
	return append(result, upper...), nil
}
