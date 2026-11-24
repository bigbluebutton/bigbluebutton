// Symbols of internal/fracdex these tests rely on (B0B1-SPEC.md section 2.1):
//
//	func KeyBetween(a, b string, hasA, hasB bool) (string, error)
//	func NKeysBetween(a, b string, hasA, hasB bool, n int) ([]string, error)
//
// An error's Error() text must be the exact message of fractional-indexing 3.2.0 (G0 README).
package fracdex_test

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/fracdex"
	"bbb-whiteboard-server2/internal/testutil"
)

// key reads a G0 end: a string, or null for an open end.
func key(t *testing.T, v any) (string, bool) {
	t.Helper()
	switch k := v.(type) {
	case nil:
		return "", false
	case string:
		return k, true
	default:
		t.Fatalf("a key is a string or null, got %T %v", v, v)
		return "", false
	}
}

// outcome is a G0 `out` as the port computes it.
func outcome(key string, keys []string, err error, many bool) map[string]any {
	if err != nil {
		return map[string]any{"error": err.Error()}
	}
	if many {
		if keys == nil {
			keys = []string{}
		}
		return map[string]any{"keys": keys}
	}
	return map[string]any{"key": key}
}

// TestGoldenG0 checks every line of G0-fracindex.jsonl (55,000 lines in a full-volume GOLDEN_DIR).
func TestGoldenG0(t *testing.T) {
	path, ok := testutil.GoldenPath("G0-fracindex.jsonl")
	if !ok {
		t.Fatalf("golden missing: %s", path)
	}
	counts := map[string]int{}
	n := testutil.ForEachLine(t, path, func(n int, line []byte, v any) {
		entry, ok := v.(map[string]any)
		if !ok {
			t.Fatalf("line %d: not an object", n)
		}
		a, hasA := key(t, entry["a"])
		b, hasB := key(t, entry["b"])
		op, _ := entry["op"].(string)
		counts[op]++
		var got map[string]any
		switch op {
		case "between":
			k, err := fracdex.KeyBetween(a, b, hasA, hasB)
			got = outcome(k, nil, err, false)
		case "nkeys":
			num, ok := entry["n"].(json.Number)
			if !ok {
				t.Fatalf("line %d: n is not a number", n)
			}
			count, err := strconv.Atoi(num.String())
			if err != nil {
				t.Fatalf("line %d: n %q: %v", n, num, err)
			}
			keys, err := fracdex.NKeysBetween(a, b, hasA, hasB, count)
			got = outcome("", keys, err, true)
		default:
			t.Fatalf("line %d: unknown op %q", n, op)
		}
		testutil.Equal(t, "G0 line "+strconv.Itoa(n)+" "+string(line), entry["out"], got)
	})
	t.Logf("G0: %d lines (%d between, %d nkeys)", n, counts["between"], counts["nkeys"])
	if counts["between"] == 0 || counts["nkeys"] == 0 {
		t.Errorf("G0 must hold both kinds of line, got %v", counts)
	}
}

// TestErrorTexts pins the messages the README lists, including the JavaScript `undefined` head of the
// empty string and the validation order (a before b, then the >= check).
func TestErrorTexts(t *testing.T) {
	smallest := "A" + strings.Repeat("0", 26)
	cases := []struct {
		name       string
		a, b       string
		hasA, hasB bool
		want       string
	}{
		{"empty a", "", "a0", true, true, "invalid order key head: undefined"},
		{"empty b", "a0", "", true, true, "invalid order key head: undefined"},
		{"bad head", "0", "", true, false, "invalid order key head: 0"},
		{"bad head punctuation", "!", "", true, false, "invalid order key head: !"},
		{"short for head", "b0", "", true, false, "invalid order key: b0"},
		{"trailing zero in fraction", "a00", "", true, false, "invalid order key: a00"},
		{"smallest integer alone", smallest, "", true, false, "invalid order key: " + smallest},
		{"equal keys", "a0", "a0", true, true, "a0 >= a0"},
		{"reversed keys", "a1", "a0", true, true, "a1 >= a0"},
		{"a validated before b", "a", "0", true, true, "invalid order key: a"},
		{"b validated before the order check", "a1", "a", true, true, "invalid order key: a"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			k, err := fracdex.KeyBetween(c.a, c.b, c.hasA, c.hasB)
			if err == nil {
				t.Fatalf("KeyBetween(%q, %q) = %q, want error %q", c.a, c.b, k, c.want)
			}
			if err.Error() != c.want {
				t.Errorf("KeyBetween(%q, %q) error = %q, want %q", c.a, c.b, err.Error(), c.want)
			}
			keys, err := fracdex.NKeysBetween(c.a, c.b, c.hasA, c.hasB, 2)
			if err == nil || err.Error() != c.want {
				t.Errorf("NKeysBetween(%q, %q, 2) = %v, %v; want error %q", c.a, c.b, keys, err, c.want)
			}
		})
	}
}

// TestBasics pins the shape the goldens only show in bulk.
func TestBasics(t *testing.T) {
	cases := []struct {
		a, b       string
		hasA, hasB bool
		want       string
	}{
		{"", "", false, false, "a0"},
		{"a0", "", true, false, "a1"},
		{"", "a0", false, true, "Zz"},
		{"a0", "a1", true, true, "a0V"},
		{"aQ", "aQ0125", true, true, "aQ01"},
		{"Zz", "a0", true, true, "ZzV"},
		{"zz" + strings.Repeat("z", 25), "", true, false, "z" + strings.Repeat("z", 26) + "V"},
	}
	for _, c := range cases {
		k, err := fracdex.KeyBetween(c.a, c.b, c.hasA, c.hasB)
		if err != nil || k != c.want {
			t.Errorf("KeyBetween(%q, %q, %v, %v) = %q, %v; want %q", c.a, c.b, c.hasA, c.hasB, k, err, c.want)
		}
	}
	keys, err := fracdex.NKeysBetween("", "", false, false, 0)
	if err != nil || len(keys) != 0 {
		t.Errorf("NKeysBetween(null, null, 0) = %v, %v; want []", keys, err)
	}
	keys, err = fracdex.NKeysBetween("a0", "", true, false, 3)
	if err != nil || strings.Join(keys, ",") != "a1,a2,a3" {
		t.Errorf("NKeysBetween(a0, null, 3) = %v, %v; want [a1 a2 a3]", keys, err)
	}
	keys, err = fracdex.NKeysBetween("a0", "a1", true, true, 3)
	if err != nil || len(keys) != 3 || !(keys[0] < keys[1] && keys[1] < keys[2]) || keys[0] <= "a0" || keys[2] >= "a1" {
		t.Errorf("NKeysBetween(a0, a1, 3) = %v, %v; want 3 ascending keys inside (a0, a1)", keys, err)
	}
}
