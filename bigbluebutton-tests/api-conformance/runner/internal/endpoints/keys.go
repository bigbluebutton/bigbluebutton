package endpoints

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strconv"
	"strings"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/docref"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/golden"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// OutcomeUnreachable marks a key bbb-web's code writes but no response
// carries: no request leads there, or the response leaves the key out. It
// needs a note saying where and why.
const OutcomeUnreachable = "unreachable"

// Key is one messageKey bbb-web's responses can carry: the response's
// messageKey, a key of its errors list, or a key in the errors a join
// redirect carries.
type Key struct {
	Key     string   `yaml:"key"`
	About   string   `yaml:"about,omitempty"` // what it tells a client
	Cases   []string `yaml:"cases,omitempty"`
	Outcome string   `yaml:"outcome,omitempty"`
	Ref     string   `yaml:"ref,omitempty"`
	Note    string   `yaml:"note,omitempty"`
}

// KeySource is a place bbb-web's code writes a key.
type KeySource struct {
	Key  string
	File string // under the repository's root, with slashes
	Line int
}

// KeyDirs are the directories, under the repository's root, whose code
// writes the keys of bbb-web's responses: its controllers, and the API code
// of bbb-common-web. The presentation code's keys go to the client over the
// bus, not in a response, and aren't scanned.
var KeyDirs = []string{
	"bigbluebutton-web/grails-app/controllers",
	"bbb-common-web/src/main/java/org/bigbluebutton/api",
	"bbb-common-web/src/main/scala/org/bigbluebutton/api2",
}

// keyCalls are the response helpers that take a key, and which of their
// arguments it is.
var keyCalls = map[string]int{
	"invalid":                      0, // ApiController, RecordingController
	"respondWithError":             0, // RecordingController
	"buildError":                   0, // ResponseBuilder
	"buildEndRunning":              0,
	"respondWithConference":        1, // (meeting, key, message)
	"respondWithInsertDocument":    1, // (returncode, key, message)
	"buildGetMeetingsResponse":     1,
	"buildGetSessionsResponse":     1,
	"GetRecTextTracksResultFailed": 1, // (returncode, key, message)
}

var (
	// An annotation's key = "k", and an assignment or a named argument
	// msgKey = "k" or messageKey = "k".
	keyAssign = regexp.MustCompile(`(?:[(,]\s*key|\bmsgKey|\bmessageKey)\s*=\s*"([^"\\$]*)"`)
	// A constraint's default: String key() default "k".
	keyDefault = regexp.MustCompile(`\bkey\(\)\s*default\s*"([^"\\$]*)"`)
	// An entry of an errors list: errors.add(new String[] {"k", ...}).
	keyList = regexp.MustCompile(`\.(?:add|addError)\(\s*new\s+String\s*\[\s*\]\s*\{\s*"([^"\\$]*)"`)
	// A response written inline: <messageKey>k</messageKey>.
	keyXML = regexp.MustCompile(`<messageKey>([^<$]*)</messageKey>`)
	// A constant a helper can be given: static final String NAME = "k".
	keyConst = regexp.MustCompile(`\bstatic\s+final\s+String\s+([A-Z][A-Z0-9_]*)\s*=\s*"([^"\\$]*)"`)
	keyCall  = regexp.MustCompile(`\b(` + strings.Join(sortedNames(keyCalls), "|") + `)\s*\(`)
	keyLit   = regexp.MustCompile(`^"([^"\\$]*)"$`)
)

func sortedNames(m map[string]int) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

// ScanKeys finds the keys the code under KeyDirs writes, in the forms
// ScanKeySource reads. A directory that isn't there is an error: the scan
// would find nothing in it.
func ScanKeys(root string) ([]KeySource, error) {
	var out []KeySource
	for _, d := range KeyDirs {
		dir := filepath.Join(root, filepath.FromSlash(d))
		if _, err := os.Stat(dir); err != nil {
			return nil, err
		}
		err := filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
			if err != nil || e.IsDir() {
				return err
			}
			switch filepath.Ext(p) {
			case ".groovy", ".java", ".scala":
			default:
				return nil
			}
			data, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			rel, err := filepath.Rel(root, p)
			if err != nil {
				return err
			}
			out = append(out, ScanKeySource(filepath.ToSlash(rel), string(data))...)
			return nil
		})
		if err != nil {
			return nil, err
		}
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("%s: no keys found under %s", root, strings.Join(KeyDirs, ", "))
	}
	return out, nil
}

// ScanKeySource finds the keys one file writes, in these forms:
//   - an annotation's key = "k", or msgKey = "k", messageKey = "k";
//   - a constraint's key() default "k";
//   - an errors list's entry, .add(new String[] {"k", ...});
//   - an inline <messageKey>k</messageKey>;
//   - a response helper's key argument (keyCalls): a literal, or a
//     static final String of the same file.
//
// A line that starts a comment (//, /*, *) is skipped.
func ScanKeySource(name, src string) []KeySource {
	starts := []int{0}
	for i := 0; i < len(src); i++ {
		if src[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	lineOf := func(pos int) int { return sort.Search(len(starts), func(i int) bool { return starts[i] > pos }) }
	comment := func(line int) bool {
		end := len(src)
		if line < len(starts) {
			end = starts[line]
		}
		t := strings.TrimSpace(src[starts[line-1]:end])
		return strings.HasPrefix(t, "//") || strings.HasPrefix(t, "/*") || strings.HasPrefix(t, "*")
	}
	var out []KeySource
	add := func(k string, pos int) {
		if l := lineOf(pos); k != "" && !comment(l) {
			out = append(out, KeySource{Key: k, File: name, Line: l})
		}
	}
	for _, re := range []*regexp.Regexp{keyAssign, keyDefault, keyList, keyXML} {
		for _, m := range re.FindAllStringSubmatchIndex(src, -1) {
			add(src[m[2]:m[3]], m[0])
		}
	}
	consts := map[string]string{}
	for _, m := range keyConst.FindAllStringSubmatch(src, -1) {
		consts[m[1]] = m[2]
	}
	for _, m := range keyCall.FindAllStringSubmatchIndex(src, -1) {
		args := callArgs(src[m[1]:])
		i := keyCalls[src[m[2]:m[3]]]
		if i >= len(args) {
			continue
		}
		if l := keyLit.FindStringSubmatch(args[i]); l != nil {
			add(l[1], m[0])
		} else if v, ok := consts[args[i]]; ok {
			add(v, m[0])
		}
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Line < out[j].Line })
	return out
}

// callArgs splits the arguments of a call, src starting just after its
// opening parenthesis, at the commas outside brackets and quotes. Each
// argument is trimmed.
func callArgs(src string) []string {
	var out []string
	depth, start := 0, 0
	for i := 0; i < len(src); i++ {
		switch c := src[i]; c {
		case '"', '\'':
			for i++; i < len(src) && src[i] != c; i++ {
				if src[i] == '\\' {
					i++
				}
			}
		case '(', '[', '{':
			depth++
		case ')', ']', '}':
			if depth == 0 {
				return append(out, strings.TrimSpace(src[start:i]))
			}
			depth--
		case ',':
			if depth == 0 {
				out = append(out, strings.TrimSpace(src[start:i]))
				start = i + 1
			}
		}
	}
	return out // the call doesn't end: what was read
}

// recordedKey is a line of a recording that holds a key: the response's
// messageKey, as XML or JSON, or a key of its errors list.
var recordedKey = regexp.MustCompile(`^(?:/response/messageKey|\$\.response\.messageKey|/response/errors/error/key) (".*")$`)

// RecordedKeys reads each case's recording under dir, and returns the keys
// its compared steps hold, by case ID: in a response, or in the errors of a
// redirect's location. A case without a recording has none; a step
// recorded as golden: document isn't compared, so its keys don't count.
func RecordedKeys(dir string, cases []*spec.Case) (map[string][]string, error) {
	out := map[string][]string{}
	for _, c := range cases {
		f, err := golden.Read(golden.Path(dir, c))
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		for _, s := range f.Sections {
			if s.Document {
				continue
			}
			for _, l := range s.Lines {
				if m := recordedKey.FindStringSubmatch(l); m != nil {
					if k, err := strconv.Unquote(m[1]); err == nil && k != "" {
						out[c.ID] = append(out[c.ID], k)
					}
				} else if strings.HasPrefix(l, "location ") {
					for _, m := range redirectKey.FindAllStringSubmatch(l, -1) {
						out[c.ID] = append(out[c.ID], m[1])
					}
				}
			}
		}
	}
	return out, nil
}

// redirectKey is a key in the errors a join redirect carries, as a case
// and a recording write it: "key":"k".
var redirectKey = regexp.MustCompile(`"key":"([^"]+)"`)

// expectedKeys are the keys an expectation checks exactly: its messageKey,
// its errors list's key (/response/errors/error/key), and the keys of a
// redirect's errors, as the whole of an eq or a part of a contains.
func expectedKeys(e *spec.Expect) []string {
	if e == nil {
		return nil
	}
	var out []string
	if m := e.MessageKey; m != nil && m.Op == "eq" && m.Arg != "" {
		out = append(out, m.Arg)
	}
	for _, nm := range e.XPath {
		if nm.Key == "/response/errors/error/key" && nm.M.Op == "eq" && nm.M.Arg != "" {
			out = append(out, nm.M.Arg)
		}
	}
	if r := e.Redirect; r != nil {
		for _, nm := range r.Query {
			if nm.Key == "errors" && (nm.M.Op == "eq" || nm.M.Op == "contains") {
				for _, m := range redirectKey.FindAllStringSubmatch(nm.M.Arg, -1) {
					out = append(out, m[1])
				}
			}
		}
	}
	return out
}

// addKeys notes the keys a case's steps expect.
func (x *sent) addKeys(c *spec.Case, s spec.Step) {
	ks := expectedKeys(s.Expect)
	if s.Call != nil && s.Call.Eventually != nil {
		ks = append(ks, expectedKeys(s.Call.Eventually.Until)...)
	}
	for _, k := range ks {
		x.addKey(c.ID, k)
	}
}

func (x *sent) addKey(caseID, k string) {
	if x.keys[k] == nil {
		x.keys[k] = map[string]bool{}
	}
	x.keys[k][caseID] = true
}

// keyCases are the cases that check key k, sorted.
func (x *sent) keyCases(k string) []string {
	var out []string
	for id := range x.keys[k] {
		out = append(out, id)
	}
	sort.Strings(out)
	return out
}

// keyLess is the keys' order: alphabetical, case ignored.
func keyLess(a, b string) bool {
	la, lb := strings.ToLower(a), strings.ToLower(b)
	if la != lb {
		return la < lb
	}
	return a < b
}

func checkKeys(t *Table, in Inputs, x *sent, refs *docref.Checker) []string {
	var probs []string
	where := map[string][]KeySource{}
	for _, s := range in.Keys {
		where[s.Key] = append(where[s.Key], s)
	}
	rows := map[string]bool{}
	prev := ""
	for i, k := range t.Keys {
		switch {
		case k.Key == "":
			probs = append(probs, fmt.Sprintf("keys[%d]: give key", i))
			continue
		case rows[k.Key]:
			probs = append(probs, fmt.Sprintf("key %s: two rows", k.Key))
			continue
		}
		rows[k.Key] = true
		if prev != "" && keyLess(k.Key, prev) {
			probs = append(probs, fmt.Sprintf("key %s: out of order: it goes before %s (the rows are in alphabetical order, case ignored)", k.Key, prev))
		}
		prev = k.Key
		if where[k.Key] == nil {
			probs = append(probs, fmt.Sprintf("key %s: bbb-web's code doesn't write it: remove the row", k.Key))
			continue
		}
		probs = append(probs, checkKey(k, x, refs)...)
	}
	var missing []string
	for k := range where {
		if !rows[k] {
			missing = append(missing, k)
		}
	}
	sort.Slice(missing, func(i, j int) bool { return keyLess(missing[i], missing[j]) })
	for _, k := range missing {
		s := where[k][0]
		probs = append(probs, fmt.Sprintf("key %s: no row: add one to the table (README, \"Endpoints\"); %s:%d writes it", k, s.File, s.Line))
	}
	return probs
}

func checkKey(k Key, x *sent, refs *docref.Checker) []string {
	var probs []string
	add := func(format string, args ...any) {
		probs = append(probs, "key "+k.Key+": "+fmt.Sprintf(format, args...))
	}
	if k.Ref != "" {
		if e := refs.Check(k.Ref); e != "" {
			add("ref %s: %s", strings.TrimSpace(k.Ref), e)
		}
	}
	checking := x.keyCases(k.Key)
	hint := ""
	if len(checking) > 0 {
		cs := checking
		if len(cs) > 5 {
			cs = append(cs[:5:5], "...")
		}
		hint = strings.Join(cs, ", ")
	}
	if len(k.Cases) > 0 && k.Outcome != "" {
		add("give cases or an outcome, not both")
		return probs
	}
	if len(k.Cases) == 0 {
		switch k.Outcome {
		case "":
			if hint != "" {
				hint = "; cases that check it: " + hint
			}
			add("give cases (and about), or an outcome (%s, %s, %s)%s", OutcomeGap, OutcomeUnreachable, OutcomeHeld, hint)
		case OutcomeHeld:
			if k.About != "" || k.Ref != "" || k.Note != "" {
				add("a held row takes no about, ref or note")
			}
		case OutcomeGap, OutcomeUnreachable:
			// An unreachable key tells a client nothing: its note says
			// where the code writes it, and why no response carries it.
			if k.Outcome == OutcomeGap && strings.TrimSpace(k.About) == "" {
				add("give about: what it tells a client")
			}
			if k.Outcome == OutcomeGap && strings.TrimSpace(k.Ref) == "" {
				add("gap needs ref: the issue for its cases")
			}
			if k.Outcome == OutcomeUnreachable && strings.TrimSpace(k.Note) == "" {
				add("unreachable needs note: where the code writes it, and why no response carries it")
			}
			if hint != "" {
				add("outcome %s, but cases check it: name them instead (%s)", k.Outcome, hint)
			}
		default:
			add("outcome %q isn't one of %s, %s, %s", k.Outcome, OutcomeGap, OutcomeUnreachable, OutcomeHeld)
		}
		return probs
	}
	if strings.TrimSpace(k.About) == "" {
		add("give about: what it tells a client")
	}
	for _, cid := range k.Cases {
		cs, _ := x.idx.resolve(cid)
		if len(cs) == 0 {
			add("cases: no case %s", cid)
			continue
		}
		n := 0 // one case, or at least one of its variants, must check it
		for _, c := range cs {
			if x.keys[k.Key][c.ID] {
				n++
			}
		}
		if n == 0 {
			add("cases: %s doesn't check it: no step expects it, and no compared recording holds it", cid)
		}
	}
	return probs
}
