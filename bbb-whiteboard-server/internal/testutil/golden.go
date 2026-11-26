// Package testutil reads the domain goldens (testdata/golden/README.md) and compares values under
// canonical JSON: keys sorted, no whitespace, numbers as the goldens write them. Test code only.
package testutil

import (
	"bufio"
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"strconv"
	"testing"
)

// DefaultGoldenDir is where the committed (reduced) goldens live, relative to a package under internal/.
const DefaultGoldenDir = "../../testdata/golden"

// GoldenDir is GOLDEN_DIR when set (a full-volume run of the generator), else DefaultGoldenDir.
func GoldenDir() string {
	if dir := os.Getenv("GOLDEN_DIR"); dir != "" {
		return dir
	}
	return DefaultGoldenDir
}

// GoldenPath returns the path of one golden file and whether it exists.
func GoldenPath(name string) (string, bool) {
	path := filepath.Join(GoldenDir(), name)
	_, err := os.Stat(path)
	return path, err == nil
}

// Decode parses JSON keeping every number as json.Number, as the model does with client JSON.
func Decode(data []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(data))
	dec.UseNumber()
	var v any
	if err := dec.Decode(&v); err != nil {
		return nil, err
	}
	// Anything after the first value is not one JSON line.
	if dec.More() {
		return nil, errors.New("trailing data after the JSON value")
	}
	return v, nil
}

// MustDecode is Decode or a fatal test error.
func MustDecode(t testing.TB, data []byte) any {
	t.Helper()
	v, err := Decode(data)
	if err != nil {
		t.Fatalf("decode %q: %v", truncate(data, 200), err)
	}
	return v
}

// ForEachLine calls fn with every line of a .jsonl golden (1-based line number, raw bytes, decoded value).
// The whole file is read: a reduced golden is a few MB, a full-volume one tens of MB.
func ForEachLine(t testing.TB, path string, fn func(n int, line []byte, v any)) int {
	t.Helper()
	f, err := os.Open(path)
	if err != nil {
		t.Fatalf("open golden: %v", err)
	}
	defer f.Close()
	sc := bufio.NewScanner(f)
	// A G2 scenario line is near 100 KB at scale 1; allow far more for full-volume runs.
	sc.Buffer(make([]byte, 0, 1<<20), 64<<20)
	n := 0
	for sc.Scan() {
		line := sc.Bytes()
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		n++
		v, err := Decode(line)
		if err != nil {
			t.Fatalf("%s:%d: not JSON: %v", path, n, err)
		}
		fn(n, line, v)
	}
	if err := sc.Err(); err != nil {
		t.Fatalf("read golden %s: %v", path, err)
	}
	if n == 0 {
		t.Fatalf("golden %s has no lines", path)
	}
	return n
}

// Canonical writes v as the goldens are written: objects with sorted keys (encoding/json sorts map
// keys), no whitespace, HTML characters literal, json.Number kept as its text. Values must be plain
// JSON data (maps, slices, strings, bools, nil, numbers); struct values are not canonical here.
func Canonical(v any) string {
	normalized, err := normalize(v)
	if err != nil {
		panic(err)
	}
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(normalized); err != nil {
		panic(err)
	}
	return string(bytes.TrimRight(buf.Bytes(), "\n"))
}

// normalize re-decodes v through JSON so that structs, typed slices and Go numbers all become the
// same plain tree the goldens decode to (numbers as json.Number text).
func normalize(v any) (any, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return Decode(buf.Bytes())
}

// JSONBytes is the UTF-8 length of v as JSON.stringify writes it (spec 2.2): a json.Number as the
// double JSON.parse makes of it, which encoding/json writes in the ECMAScript format (but -0 as -0,
// written 0 here; a literal past the float64 range is Infinity, written null), strings escaped as
// JSON.stringify does. encoding/json differs from JSON.stringify for strings in one place, U+2028
// and U+2029, which it writes as \u2028 and \u2029 (6 bytes) where JavaScript writes the character
// (3 bytes); those are corrected here by walking the escapes of the encoded text.
func JSONBytes(v any) int {
	normalized, err := normalize(v)
	if err != nil {
		panic(err)
	}
	s := Canonical(asDoubles(normalized))
	n := len(s)
	for i := 0; i < len(s); i++ {
		if s[i] != '\\' {
			continue
		}
		if i+5 < len(s) && s[i+1] == 'u' && (s[i+2:i+6] == "2028" || s[i+2:i+6] == "2029") {
			n -= 3
			i += 5
			continue
		}
		// Any other escape is two characters; skipping its second one keeps a \\ from being read as a new escape.
		i++
	}
	return n
}

// asDoubles replaces every json.Number of a decoded tree by the value JSON.stringify writes for it.
func asDoubles(v any) any {
	switch x := v.(type) {
	case json.Number:
		f, err := strconv.ParseFloat(string(x), 64)
		if math.IsInf(f, 0) || math.IsNaN(f) {
			return nil
		}
		if err != nil {
			panic(err)
		}
		if f == 0 {
			return float64(0)
		}
		return f
	case map[string]any:
		out := make(map[string]any, len(x))
		for k, val := range x {
			out[k] = asDoubles(val)
		}
		return out
	case []any:
		out := make([]any, len(x))
		for i, val := range x {
			out[i] = asDoubles(val)
		}
		return out
	}
	return v
}

// Equal fails the test when want and got differ under canonical JSON, pointing at the first
// differing byte so a long G2 step is readable.
func Equal(t testing.TB, context string, want, got any) bool {
	t.Helper()
	w := Canonical(want)
	g := Canonical(got)
	if w == g {
		return true
	}
	at := 0
	for at < len(w) && at < len(g) && w[at] == g[at] {
		at++
	}
	lo := at - 120
	if lo < 0 {
		lo = 0
	}
	t.Errorf("%s: differs at byte %d\n want ...%s\n got  ...%s", context, at,
		truncate([]byte(w[lo:]), 400), truncate([]byte(g[lo:]), 400))
	return false
}

func truncate(b []byte, n int) string {
	if len(b) <= n {
		return string(b)
	}
	return fmt.Sprintf("%s...(%d more bytes)", b[:n], len(b)-n)
}
