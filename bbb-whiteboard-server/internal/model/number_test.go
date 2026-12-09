package model

import (
	"encoding/json"
	"math"
	"math/rand/v2"
	"strconv"
	"testing"
)

// The number fast path of AppendJSON: a json.Number literal already in the form numberText writes
// for its double is appended as it is, without the parse and the shortest formatting. canonicalNumber
// decides it; appendJSONRef is the reference writer (always the slow path).

// slowNumber is what the reference writer appends for the literal.
func slowNumber(lit string) string { return string(appendJSONRef(nil, json.Number(lit))) }

// checkNumber fails unless the fast and the reference writers agree on lit, and a literal the fast
// path takes is exactly what the slow path writes.
func checkNumber(t *testing.T, lit string) {
	t.Helper()
	fast := string(AppendJSON(nil, json.Number(lit)))
	slow := slowNumber(lit)
	if fast != slow {
		t.Fatalf("AppendJSON(%q) = %q, reference writer %q", lit, fast, slow)
	}
	if canonicalNumber(lit) && slow != lit {
		t.Fatalf("canonicalNumber(%q) but the slow path writes %q", lit, slow)
	}
}

func TestCanonicalNumber(t *testing.T) {
	cases := []struct {
		lit  string
		want bool
	}{
		// Zero: only "0" itself; -0 is written 0.
		{"0", true}, {"-0", false}, {"0.0", false}, {"-0.0", false}, {"00", false},
		// Integers: no sign but minus, no leading zero.
		{"1", true}, {"-1", true}, {"10", true}, {"1200", true}, {"01", false}, {"+1", false}, {"-01", false},
		// Fractions: digits on both sides, no trailing zero.
		{"1.5", true}, {"-1.5", true}, {"12.34", true}, {"0.5", true}, {"-0.5", true},
		{"1.50", false}, {"1.0", false}, {"-12.340", false}, {".5", false}, {"5.", false}, {"-.5", false},
		// Exponents: always the slow path (JavaScript writes some of them in fixed form).
		{"1e3", false}, {"1E3", false}, {"1e+21", false}, {"1e-7", false}, {"1.5e2", false}, {"0e0", false},
		// The fixed range of Number::toString: 1e-6 <= |x| < 1e21.
		{"0.000001", true}, {"-0.000001", true}, {"0.0000015", true}, {"0.000001000000001", true},
		{"0.0000001", false}, {"0.0000009999999999", false}, {"-0.00000099", false},
		{"100000000000000000000", true}, {"-100000000000000000000", true}, {"999999999999999000000", true},
		{"1000000000000000000000", false}, {"1234567890123450000000", false},
		// Significant digits: 15 always round-trip to themselves, more may not be the shortest.
		{"123456789012345", true}, {"999999999999999", true}, {"123.456789012345", true},
		{"0.123456789012345", true}, {"0.00000123456789012345", true}, {"123456789012345000000", true},
		{"1234567890123456", false}, {"9007199254740993", false}, {"0.30000000000000004", false},
		{"0.1234567890123456", false}, {"1234567.89012345678", false}, {"99999999999999999999", false},
		{"0.000001234567890123456", false}, {"1.000000000000001", false},
		// Not JSON number text at all.
		{"", false}, {"-", false}, {"1.2.3", false}, {"Infinity", false}, {"-Infinity", false}, {"NaN", false},
		{"0x10", false}, {"1_000", false}, {" 1", false}, {"1 ", false}, {"1a", false}, {"--1", false},
	}
	for _, tc := range cases {
		if got := canonicalNumber(tc.lit); got != tc.want {
			t.Errorf("canonicalNumber(%q) = %v, want %v", tc.lit, got, tc.want)
		}
		checkNumber(t, tc.lit)
	}
}

// TestNumberFastPathOnWrittenNumbers: the literals JavaScript and the load generator send (shortest
// text of doubles, two-decimal coordinates, integers), over every magnitude.
func TestNumberFastPathOnWrittenNumbers(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 2))
	taken := 0
	for i := 0; i < 200000; i++ {
		var f float64
		switch i % 5 {
		case 0:
			f = math.Float64frombits(rng.Uint64())
		case 1:
			f = (rng.Float64()*2 - 1) * math.Pow(10, float64(rng.IntN(50)-25))
		case 2:
			f = math.Round((rng.Float64()*600-300)*100) / 100
		case 3:
			f = float64(rng.Int64N(1<<62) - 1<<61)
		case 4:
			f = math.Round(rng.Float64()*1e6) / math.Pow(10, float64(rng.IntN(12)))
		}
		if math.IsNaN(f) || math.IsInf(f, 0) {
			continue
		}
		for _, lit := range []string{numberText(f), strconv.FormatFloat(f, 'f', -1, 64), strconv.FormatFloat(f, 'e', -1, 64), strconv.FormatFloat(f, 'g', 15, 64), strconv.FormatFloat(f, 'f', 2, 64)} {
			checkNumber(t, lit)
			if canonicalNumber(lit) {
				taken++
			}
		}
	}
	if taken == 0 {
		t.Fatalf("the fast path took none of the literals")
	}
}

// FuzzNumberFastPath compares the fast path with the reference writer for arbitrary literals, and
// for literals written from arbitrary doubles.
func FuzzNumberFastPath(f *testing.F) {
	for _, s := range []string{"0", "-0", "1", "-1.5", "0.000001", "0.0000001", "123456789012345", "1234567890123456",
		"100000000000000000000", "1000000000000000000000", "1.50", "1e3", "0.30000000000000004", "", "-", "1.", ".1", "00",
		"999999999999999000000", "0.00000123456789012345", "-0.000001", "12.34"} {
		f.Add(s, uint64(0))
	}
	f.Add("", math.Float64bits(0.1))
	f.Add("", math.Float64bits(1e21))
	f.Add("", math.Float64bits(1e-6))
	f.Add("", math.Float64bits(-123.456))
	f.Fuzz(func(t *testing.T, lit string, bits uint64) {
		checkNumber(t, lit)
		v := math.Float64frombits(bits)
		if got, want := string(appendNumberText([]byte("x"), v)), "x"+numberText(v); got != want {
			t.Fatalf("appendNumberText(%v) = %q, numberText %q", v, got, want)
		}
		if math.IsNaN(v) || math.IsInf(v, 0) {
			return
		}
		for _, w := range []string{numberText(v), strconv.FormatFloat(v, 'f', -1, 64), strconv.FormatFloat(v, 'g', 15, 64), strconv.FormatFloat(v, 'f', 3, 64)} {
			checkNumber(t, w)
		}
	})
}

// TestAppendNumberText: the appending writer of the slow path is numberText, over every magnitude
// and the edges of the fixed range.
func TestAppendNumberText(t *testing.T) {
	check := func(f float64) {
		t.Helper()
		if got, want := string(appendNumberText([]byte("x"), f)), "x"+numberText(f); got != want {
			t.Fatalf("appendNumberText(%v) = %q, numberText %q", f, got, want)
		}
	}
	for _, f := range []float64{0, math.Copysign(0, -1), math.NaN(), math.Inf(1), math.Inf(-1), 1e-6, math.Nextafter(1e-6, 0), 1e-7,
		-1e-7, 1.5e-7, 1e21, math.Nextafter(1e21, 0), -1e21, 1e100, 5e-324, math.MaxFloat64, 0.1, 123.456, -42} {
		check(f)
	}
	rng := rand.New(rand.NewPCG(3, 4))
	for i := 0; i < 200000; i++ {
		check(math.Float64frombits(rng.Uint64()))
		check((rng.Float64()*2 - 1) * math.Pow(10, float64(rng.IntN(60)-30)))
	}
}

// TestAppendJSONMatchesTheReferenceWriter: whole elements, nested numbers included.
func TestAppendJSONMatchesTheReferenceWriter(t *testing.T) {
	el := map[string]any{
		"id": "e1", "x": json.Number("12.50"), "y": json.Number("-0"), "w": json.Number("1e3"), "h": json.Number("7"),
		"points":  []any{[]any{json.Number("0"), json.Number("0.1")}, []any{json.Number("1.25"), json.Number("0.30000000000000004")}},
		"nested":  map[string]any{"a": json.Number("0.0000001"), "b": []any{json.Number("100000000000000000000")}},
		"strings": []string{"a", "b"}, "f": 1.5, "n": nil, "t": true,
	}
	if got, want := string(AppendJSON(nil, el)), string(appendJSONRef(nil, el)); got != want {
		t.Fatalf("AppendJSON\n%s\nreference\n%s", got, want)
	}
}
