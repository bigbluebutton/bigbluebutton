// Package settings checks the suite's table of bbb-web's settings
// (catalogue/settings.yaml): one row per key of bigbluebutton.properties,
// with the value it ships with, what reads it, and either the cases that
// check its effect or an outcome that says why none does.
//
// Coverage can't show whether a setting is tested: a setting that is only
// passed on runs the same code whatever its value. The table names the
// cases, and the check keeps it in step with the properties file, so a
// setting added upstream, or a default that changes, gets looked at.
package settings

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf16"

	"go.yaml.in/yaml/v3"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/docref"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// The outcomes of a row that names no case.
const (
	OutcomePlumbing        = "plumbing"         // directories, connections, the salt, test mocks: needs reason
	OutcomeNoEffect        = "no-effect"        // nothing reads it, or what reads it changes nothing: needs ref
	OutcomeConversionSuite = "conversion-suite" // the presentation conversion suite covers it: needs note
	OutcomeGap             = "gap"              // it has an effect no case checks yet: needs effect and ref
)

// Table is catalogue/settings.yaml.
type Table struct {
	Settings []Row `yaml:"settings"`
}

// Row is one setting.
type Row struct {
	Key string `yaml:"key"`
	// Default is the value bigbluebutton.properties gives it; a pointer, so
	// that an empty value is written out rather than left out.
	Default *string `yaml:"default"`
	Reader  string  `yaml:"reader"`           // the bean property, or the code, that reads it
	Effect  string  `yaml:"effect,omitempty"` // what it changes that a client can see
	// Shipped are the cases that check the shipped value's effect, Other
	// the ones that run under a profile that sets another value. A row
	// with cases has each kind, or says why not.
	Shipped   []string `yaml:"shipped,omitempty"`
	NoShipped string   `yaml:"noShipped,omitempty"` // why no case checks the shipped value
	Other     []string `yaml:"other,omitempty"`
	NoOther   string   `yaml:"noOther,omitempty"` // why no case sets another value
	Tier1     string   `yaml:"tier1,omitempty"`   // why Tier 1 runs its own value
	Outcome   string   `yaml:"outcome,omitempty"`
	Reason    string   `yaml:"reason,omitempty"`
	Ref       string   `yaml:"ref,omitempty"`
	Note      string   `yaml:"note,omitempty"`
}

// Properties is a .properties file: its keys in order, and their values.
type Properties struct {
	Keys   []string
	Values map[string]string
}

var propLine = regexp.MustCompile(`^([A-Za-z][A-Za-z0-9_.]*)=(.*)$`)

// ParseProperties reads key=value lines, comments (# or !) and blank lines,
// and the escapes in a value as Java does (the profiles use \u0020 and \n).
// It refuses what it doesn't read the way bbb-web does: a continuation,
// another separator, a repeated key, a carriage return inside a line (which
// ends the line for Java), and a byte outside ASCII in a setting (bbb-web
// reads the file as ISO-8859-1). So a file that starts using one is looked
// at rather than misread.
func ParseProperties(r io.Reader) (*Properties, error) {
	p := &Properties{Values: map[string]string{}}
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, 64*1024), 1024*1024)
	for n := 1; sc.Scan(); n++ {
		line := strings.TrimSuffix(sc.Text(), "\r")
		if strings.ContainsRune(line, '\r') {
			return nil, fmt.Errorf("line %d: a carriage return inside the line, which ends a line for Java, isn't read here", n)
		}
		// Java's blanks are space, tab and form feed: a line that starts
		// with another, a vertical tab say, holds a key for Java.
		trimmed := strings.TrimLeft(line, " \t\f")
		if trimmed == "" || trimmed[0] == '#' || trimmed[0] == '!' {
			continue
		}
		m := propLine.FindStringSubmatch(line)
		if m == nil {
			return nil, fmt.Errorf("line %d: not key=value with the key at the start of the line: %q", n, line)
		}
		if _, ok := p.Values[m[1]]; ok {
			return nil, fmt.Errorf("line %d: %s is set twice", n, m[1])
		}
		for i := 0; i < len(m[2]); i++ {
			if m[2][i] >= 0x80 {
				return nil, fmt.Errorf("line %d: %s: a byte outside ASCII, which bbb-web reads as ISO-8859-1: write the character as \\uXXXX", n, m[1])
			}
		}
		// Java drops the blanks before a value, not after it.
		v, err := unescape(strings.TrimLeft(m[2], " \t\f"))
		if err != nil {
			return nil, fmt.Errorf("line %d: %s: %w", n, m[1], err)
		}
		p.Keys = append(p.Keys, m[1])
		p.Values[m[1]] = v
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	return p, nil
}

// unescape reads a value's escapes as java.util.Properties does: \t, \n,
// \r, \f, \uXXXX, and a backslash before any other character stands for
// that character. A backslash at the end continues the line, which isn't
// read here.
func unescape(v string) (string, error) {
	if !strings.Contains(v, `\`) {
		return v, nil
	}
	var b strings.Builder
	for i := 0; i < len(v); i++ {
		if v[i] != '\\' {
			b.WriteByte(v[i])
			continue
		}
		i++
		if i == len(v) {
			return "", errors.New("a backslash at the end continues the line, which isn't read here")
		}
		switch c := v[i]; c {
		case 't':
			b.WriteByte('\t')
		case 'n':
			b.WriteByte('\n')
		case 'r':
			b.WriteByte('\r')
		case 'f':
			b.WriteByte('\f')
		case 'u':
			r, err := hex4(v[i+1:])
			if err != nil {
				return "", err
			}
			i += 4
			// A character beyond U+FFFF is two escapes, a UTF-16 pair.
			switch {
			case utf16.IsSurrogate(r) && r < 0xdc00 && strings.HasPrefix(v[i+1:], `\u`):
				lo, err := hex4(v[i+3:])
				if err != nil {
					return "", err
				}
				hi := r
				if r = utf16.DecodeRune(hi, lo); r == unicode.ReplacementChar {
					return "", fmt.Errorf("\\u%04x isn't followed by the second half of a UTF-16 pair", hi)
				}
				i += 6
			case utf16.IsSurrogate(r):
				return "", fmt.Errorf("\\u%04x is half of a UTF-16 pair", r)
			}
			b.WriteRune(r)
		default:
			b.WriteByte(c)
		}
	}
	return b.String(), nil
}

// hex4 reads the four hex digits of a \u escape.
func hex4(s string) (rune, error) {
	if len(s) < 4 {
		return 0, errors.New("a \\u escape needs four hex digits")
	}
	r, err := strconv.ParseUint(s[:4], 16, 16)
	if err != nil {
		return 0, errors.New("a \\u escape needs four hex digits")
	}
	return rune(r), nil
}

// LoadProperties reads a .properties file.
func LoadProperties(name string) (*Properties, error) {
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	p, err := ParseProperties(f)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return p, nil
}

// noProfileFile says that a case names a profile with no file.
func noProfileFile(c *spec.Case) string {
	return fmt.Sprintf("%s names profile %s, which has no %s.properties to run it under", c.ID, c.Profile, c.Profile)
}

// LoadProfiles reads each NAME.properties in dir as profile NAME's settings.
// A profile with only other files (an akka-apps .conf) sets no key here. A
// dir that can't be read is an error: every profile would look empty.
func LoadProfiles(dir string) (map[string]*Properties, error) {
	if _, err := os.ReadDir(dir); err != nil {
		return nil, err
	}
	names, err := filepath.Glob(filepath.Join(dir, "*.properties"))
	if err != nil {
		return nil, err
	}
	profiles := map[string]*Properties{}
	for _, n := range names {
		p, err := LoadProperties(n)
		if err != nil {
			return nil, err
		}
		profiles[strings.TrimSuffix(filepath.Base(n), ".properties")] = p
	}
	return profiles, nil
}

// Load reads a table, refusing keys it doesn't know.
func Load(name string) (*Table, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	dec := yaml.NewDecoder(strings.NewReader(string(data)))
	dec.KnownFields(true)
	var t Table
	if err := dec.Decode(&t); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return &t, nil
}

// Inputs are what a table is checked against.
type Inputs struct {
	Properties *Properties            // bigbluebutton.properties
	Tier1      *Properties            // the keys Tier 1 sets for every run
	Profiles   map[string]*Properties // the profiles' settings, by profile name
	Cases      []*spec.Case           // the suite's cases, variants expanded
	Root       string                 // the suite directory, for refs
}

// Check says what's wrong with the table, in the properties file's order.
func Check(t *Table, in Inputs) []string {
	var probs []string
	rows := map[string]int{} // key -> its row's index
	for i, r := range t.Settings {
		if r.Key == "" {
			probs = append(probs, fmt.Sprintf("settings[%d]: give key", i))
			continue
		}
		if j, ok := rows[r.Key]; ok {
			probs = append(probs, fmt.Sprintf("%s: two rows (settings[%d] and settings[%d])", r.Key, j, i))
			continue
		}
		rows[r.Key] = i
		if _, ok := in.Properties.Values[r.Key]; !ok {
			probs = append(probs, fmt.Sprintf("%s: bigbluebutton.properties has no such key: remove the row", r.Key))
		}
	}
	var keyed []string // the file's keys that have a row, in its order
	for _, k := range in.Properties.Keys {
		if _, ok := rows[k]; !ok {
			probs = append(probs, fmt.Sprintf("%s: no row: add one to the table (README, \"Settings\")", k))
			continue
		}
		keyed = append(keyed, k)
	}
	// The rows follow the file's order, so that a new key's row goes where
	// the key is. Only the first row out of place is named.
	var order []string // the rows' keys the file has, in the table's order
	for _, r := range t.Settings {
		if _, ok := in.Properties.Values[r.Key]; ok {
			order = append(order, r.Key)
		}
	}
	order = dedupe(order)
	for i := range keyed {
		if order[i] != keyed[i] {
			probs = append(probs, fmt.Sprintf("%s: out of order: the properties file has %s there (the rows follow its order)", order[i], keyed[i]))
			break
		}
	}

	idx := indexCases(in.Cases)
	refs := docref.New(in.Root)
	for _, r := range t.Settings {
		if r.Key == "" {
			continue
		}
		probs = append(probs, checkRow(r, in, idx, refs)...)
	}
	return probs
}

func dedupe(keys []string) []string {
	seen := map[string]bool{}
	var out []string
	for _, k := range keys {
		if !seen[k] {
			seen[k] = true
			out = append(out, k)
		}
	}
	return out
}

// caseIndex finds cases by their ID and by the ID their variants share.
type caseIndex struct {
	byID   map[string]*spec.Case
	byBase map[string][]*spec.Case
}

func indexCases(cases []*spec.Case) caseIndex {
	x := caseIndex{byID: map[string]*spec.Case{}, byBase: map[string][]*spec.Case{}}
	for _, c := range cases {
		x.byID[c.ID] = c
		if c.Variant != "" {
			base := strings.TrimSuffix(c.ID, "-"+c.Variant)
			x.byBase[base] = append(x.byBase[base], c)
		}
	}
	return x
}

// resolve returns the cases an ID names: one case or variant, or every
// variant of a case.
func (x caseIndex) resolve(id string) (cases []*spec.Case, whole bool) {
	if c, ok := x.byID[id]; ok {
		return []*spec.Case{c}, false
	}
	return x.byBase[id], true
}

func checkRow(r Row, in Inputs, idx caseIndex, refs *docref.Checker) []string {
	var probs []string
	add := func(format string, args ...any) {
		probs = append(probs, r.Key+": "+fmt.Sprintf(format, args...))
	}
	shipped, ok := in.Properties.Values[r.Key]
	switch {
	case r.Default == nil:
		if ok {
			add("give default: %q, the properties file's value", shipped)
		} else {
			add("give default")
		}
	case ok && *r.Default != shipped:
		add("default is %q, but the properties file has %q: check what the new value changes, then update the row", *r.Default, shipped)
	}
	if strings.TrimSpace(r.Reader) == "" {
		add("give reader: the bean property, or the code, that reads it")
	}
	tier1Value, tier1 := in.Tier1.Values[r.Key]
	switch {
	case tier1 && strings.TrimSpace(r.Tier1) == "":
		add("Tier 1 sets its own value (env/bbb-web/tier1.properties.in): say why in tier1")
	case !tier1 && r.Tier1 != "":
		add("tier1 is only for the keys env/bbb-web/tier1.properties.in sets")
	}
	if p := refs.Check(r.Ref); p != "" {
		add("ref %s: %s", strings.TrimSpace(r.Ref), p)
	}

	cases := len(r.Shipped) > 0 || len(r.Other) > 0 || r.NoShipped != "" || r.NoOther != ""
	if cases && r.Outcome != "" {
		add("give cases or an outcome, not both")
		return probs
	}
	if !cases {
		switch r.Outcome {
		case "":
			add("give cases (shipped, other), or an outcome (%s, %s, %s or %s)", OutcomePlumbing, OutcomeNoEffect, OutcomeConversionSuite, OutcomeGap)
		case OutcomePlumbing:
			if strings.TrimSpace(r.Reason) == "" {
				add("plumbing needs reason")
			}
		case OutcomeNoEffect:
			if strings.TrimSpace(r.Ref) == "" {
				add("no-effect needs ref: the leftovers.md section or issue that says why")
			}
		case OutcomeConversionSuite:
			if strings.TrimSpace(r.Note) == "" {
				add("conversion-suite needs note: what in that suite covers it")
			}
		case OutcomeGap:
			if strings.TrimSpace(r.Effect) == "" {
				add("gap needs effect: what no case checks yet")
			}
			if strings.TrimSpace(r.Ref) == "" {
				add("gap needs ref: the issue for its cases")
			}
		default:
			add("outcome %q isn't one of %s, %s, %s, %s", r.Outcome, OutcomePlumbing, OutcomeNoEffect, OutcomeConversionSuite, OutcomeGap)
		}
		return probs
	}

	if len(r.Shipped) == 0 && len(r.Other) == 0 {
		add("give shipped or other cases: noShipped and noOther say why one kind is missing")
	}
	if strings.TrimSpace(r.Effect) == "" {
		add("give effect: what the cases check")
	}
	switch {
	case len(r.Shipped) == 0 && strings.TrimSpace(r.NoShipped) == "":
		add("give shipped cases (under the shipped value), or say in noShipped why there are none")
	case len(r.Shipped) > 0 && r.NoShipped != "":
		add("give shipped cases or noShipped, not both")
	}
	switch {
	case len(r.Other) == 0 && strings.TrimSpace(r.NoOther) == "":
		add("give other cases (under a profile that sets another value), or say in noOther why there are none")
	case len(r.Other) > 0 && r.NoOther != "":
		add("give other cases or noOther, not both")
	}
	// A shipped-value case must run without a profile that sets the key,
	// and an other-value case under one that sets it to another value. A
	// case that names a profile with no file (NAME.properties) runs under
	// neither: Tier 1 can't switch to it. The built-in default, the
	// server's own file, sets nothing.
	sets := func(c *spec.Case) (v string, ok, noFile bool) {
		if c.Profile == "" || c.Profile == "default" {
			return "", false, false
		}
		p, found := in.Profiles[c.Profile]
		if !found {
			return "", false, true
		}
		v, ok = p.Values[r.Key]
		return v, ok, false
	}
	for _, id := range r.Shipped {
		cases, whole := idx.resolve(id)
		if len(cases) == 0 {
			add("shipped: no case %s", id)
			continue
		}
		var bad []string
		for _, c := range cases {
			switch _, ok, noFile := sets(c); {
			case noFile:
				add("shipped: %s", noProfileFile(c))
			case ok:
				bad = append(bad, c.ID+" (profile "+c.Profile+")")
			}
		}
		if (!whole && len(bad) > 0) || (whole && len(bad) == len(cases)) {
			add("shipped: %s runs under a profile that sets it: %s", id, strings.Join(bad, ", "))
		}
	}
	for _, id := range r.Other {
		cases, whole := idx.resolve(id)
		if len(cases) == 0 {
			add("other: no case %s", id)
			continue
		}
		var bad []string
		for _, c := range cases {
			v, ok, noFile := sets(c)
			switch {
			case noFile:
				add("other: %s", noProfileFile(c))
			case !ok && c.Profile == "":
				bad = append(bad, c.ID+" (no profile)")
			case !ok:
				bad = append(bad, c.ID+" (profile "+c.Profile+" doesn't set it)")
			case ok && v == shipped:
				bad = append(bad, c.ID+" (profile "+c.Profile+" sets the shipped value)")
			case ok && tier1 && v == tier1Value:
				// The shipped cases of a key Tier 1 sets run under Tier 1's value.
				bad = append(bad, c.ID+" (profile "+c.Profile+" sets Tier 1's value)")
			}
		}
		if (!whole && len(bad) > 0) || (whole && len(bad) == len(cases)) {
			add("other: %s doesn't run under another value: %s", id, strings.Join(bad, ", "))
		}
	}
	return probs
}

// Summary counts the table's rows.
type Summary struct {
	Rows      int
	WithCases int            // rows with cases
	Shipped   int            // of those, rows with shipped-value cases
	Other     int            // and rows with other-value cases
	ByOutcome map[string]int // rows with an outcome instead
	Gaps      []Row          // the gap rows
}

// Summarize counts a table's rows.
func Summarize(t *Table) Summary {
	s := Summary{Rows: len(t.Settings), ByOutcome: map[string]int{}}
	for _, r := range t.Settings {
		if len(r.Shipped) > 0 {
			s.Shipped++
		}
		if len(r.Other) > 0 {
			s.Other++
		}
		switch {
		case len(r.Shipped) > 0 || len(r.Other) > 0:
			s.WithCases++
		case r.Outcome != "":
			s.ByOutcome[r.Outcome]++
			if r.Outcome == OutcomeGap {
				s.Gaps = append(s.Gaps, r)
			}
		}
	}
	return s
}

// String is the summary's line.
func (s Summary) String() string {
	parts := []string{fmt.Sprintf("%d with cases (%d for the shipped value, %d for another)", s.WithCases, s.Shipped, s.Other)}
	var outcomes []string
	for o := range s.ByOutcome {
		outcomes = append(outcomes, o)
	}
	sort.Strings(outcomes)
	for _, o := range outcomes {
		parts = append(parts, fmt.Sprintf("%d %s", s.ByOutcome[o], o))
	}
	return fmt.Sprintf("settings: %d rows: %s", s.Rows, strings.Join(parts, ", "))
}

// WriteMarkdown writes the summary and the gap rows, and the problems if
// there are any.
func WriteMarkdown(w io.Writer, s Summary, probs []string) error {
	var b strings.Builder
	b.WriteString("### bbb-web settings\n\n")
	b.WriteString(s.String() + "\n")
	if len(probs) > 0 {
		b.WriteString("\n**The table doesn't fit bigbluebutton.properties or the suite:**\n\n")
		for _, p := range probs {
			b.WriteString("- " + p + "\n")
		}
	}
	if len(s.Gaps) > 0 {
		b.WriteString("\nSettings with an effect no case checks yet:\n\n")
		for _, r := range s.Gaps {
			fmt.Fprintf(&b, "- `%s`: %s (%s)\n", r.Key, strings.TrimSpace(r.Effect), strings.TrimSpace(r.Ref))
		}
	}
	_, err := io.WriteString(w, b.String())
	return err
}
