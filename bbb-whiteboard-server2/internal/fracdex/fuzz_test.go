// Symbols of internal/fracdex this fuzz target relies on (B0B1-SPEC.md section 2.1):
//
//	func KeyBetween(a, b string, hasA, hasB bool) (string, error)
//	func NKeysBetween(a, b string, hasA, hasB bool, n int) ([]string, error)
//
// Seed corpus: testdata/fuzz/FuzzKeyBetween (pairs of G0-fracindex.jsonl).
package fracdex_test

import (
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/fracdex"
)

const base62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"

// isBase62 says whether every character of s is a base-62 digit. The library also accepts keys with
// other ASCII characters in the fraction (G0 README) but then gives no order or validity promise:
// fractional-indexing 3.2.0 returns "a0" for ("a~", null) and "a00" for ("a0!", "a01").
func isBase62(s string) bool {
	for i := 0; i < len(s); i++ {
		if strings.IndexByte(base62, s[i]) < 0 {
			return false
		}
	}
	return true
}

// smallest is the one integer the library can return and then refuse: generateKeyBetween(null,
// "A" + 25 zeros + "1") gives it (G0 README lists the extreme).
var smallest = "A" + strings.Repeat("0", 26)

// FuzzKeyBetween: no panic for any input; when there is no error the key lies strictly between the
// ends, the key is itself accepted as an end, and the same (a, b) gives the same key (spec 2.5).
func FuzzKeyBetween(f *testing.F) {
	f.Add("", "", false, false)
	f.Add("a0", "", true, false)
	f.Add("", "a0", false, true)
	f.Add("a0", "a1", true, true)
	f.Add("aQ", "aQ0125", true, true)
	f.Add("a0", "a0", true, true)
	f.Add("", "a0", true, true)
	f.Add("a00", "", true, false)
	f.Add(smallest, "", true, false)
	f.Add("", "A"+strings.Repeat("0", 25)+"1", false, true)
	f.Add("z"+strings.Repeat("z", 26), "", true, false)
	f.Add("a0!", "a01", true, true)
	// Keys outside ASCII are cut and compared in UTF-16 code units, as in JavaScript.
	f.Add("a0", "a0\u00e9", true, true)
	f.Add("b\U0001F600", "", true, false)
	f.Add("a1\U0001F600", "a1\uFFFF", true, true)
	f.Fuzz(func(t *testing.T, a, b string, hasA, hasB bool) {
		key, err := fracdex.KeyBetween(a, b, hasA, hasB)
		again, errAgain := fracdex.KeyBetween(a, b, hasA, hasB)
		if (err == nil) != (errAgain == nil) || key != again || (err != nil && err.Error() != errAgain.Error()) {
			t.Fatalf("KeyBetween(%q, %q, %v, %v) is not deterministic: (%q, %v) then (%q, %v)",
				a, b, hasA, hasB, key, err, again, errAgain)
		}
		one, errOne := fracdex.NKeysBetween(a, b, hasA, hasB, 1)
		if err == nil && (errOne != nil || len(one) != 1 || one[0] != key) {
			t.Fatalf("NKeysBetween(%q, %q, 1) = %v, %v; want [%q]", a, b, one, errOne, key)
		}
		if err != nil {
			if errOne == nil || errOne.Error() != err.Error() {
				t.Fatalf("NKeysBetween(%q, %q, 1) = %v, %v; want the error %q", a, b, one, errOne, err.Error())
			}
			if key != "" {
				t.Fatalf("KeyBetween(%q, %q) returned both a key %q and an error %v", a, b, key, err)
			}
			return
		}
		if key == "" {
			t.Fatalf("KeyBetween(%q, %q, %v, %v) returned an empty key without error", a, b, hasA, hasB)
		}
		// Order and validity are promised for base-62 keys only (see isBase62).
		if (hasA && !isBase62(a)) || (hasB && !isBase62(b)) {
			return
		}
		if hasA && !(a < key) {
			t.Fatalf("KeyBetween(%q, %q) = %q, not above a", a, b, key)
		}
		if hasB && !(key < b) {
			t.Fatalf("KeyBetween(%q, %q) = %q, not below b", a, b, key)
		}
		if key == smallest {
			// The library's own exception; G0 records it as a key.
			return
		}
		if _, err := fracdex.KeyBetween(key, "", true, false); err != nil {
			t.Fatalf("KeyBetween(%q, %q) = %q, which the library refuses as an end: %v", a, b, key, err)
		}
		if hasA && hasB {
			// A few keys between the same ends must stay strictly ordered inside (a, b).
			keys, err := fracdex.NKeysBetween(a, b, hasA, hasB, 3)
			if err != nil {
				t.Fatalf("NKeysBetween(%q, %q, 3): %v, but KeyBetween succeeded", a, b, err)
			}
			prev := a
			for _, k := range keys {
				if !(prev < k && k < b) {
					t.Fatalf("NKeysBetween(%q, %q, 3) = %v: %q is out of order", a, b, keys, k)
				}
				prev = k
			}
		}
	})
}
