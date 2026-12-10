package endpoints

import (
	"encoding/json"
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
// of bbb-common-web. The presentation code's keys, and the rest of api2's
// (MsgBuilder.scala, bus/, meeting/), go to akka-apps over the bus, not in
// a response, and aren't scanned.
var KeyDirs = []string{
	"bigbluebutton-web/grails-app/controllers",
	"bbb-common-web/src/main/java/org/bigbluebutton/api",
	"bbb-common-web/src/main/scala/org/bigbluebutton/api2/domain",
	"bbb-common-web/src/main/scala/org/bigbluebutton/api2/util",
}

// keyCalls are the response helpers that take a key, and which of their
// arguments it is.
var keyCalls = map[string]int{
	"invalid":                      0, // ApiController, RecordingController
	"respondWithError":             0, // RecordingController
	"respondWithJSONError":         0, // ApiController: (key, message, url)
	"buildError":                   0, // ResponseBuilder
	"buildEndRunning":              0,
	"buildInsertDocumentResponse":  0, // (key, message, returncode)
	"respondWithConference":        1, // (meeting, key, message)
	"respondWithInsertDocument":    1, // (returncode, key, message)
	"buildMeeting":                 1, // (meeting, key, message, returncode)
	"buildGetMeetingsResponse":     1,
	"buildGetSessionsResponse":     1,
	"GetRecTextTracksResultFailed": 1, // (returncode, key, message)
}

// lit is a string literal with no escape or interpolation, in double or
// single quotes (Groovy's plain strings): its text is the first of its two
// groups that matched.
const lit = `(?:"([^"\\$\n]*)"|'([^'\\$\n]*)')`

var (
	// An annotation's key = "k", and an assignment or a named argument
	// msgKey = "k" or messageKey = "k".
	keyAssign = regexp.MustCompile(`(?:[(,]\s*key|\bmsgKey|\bmessageKey)\s*=\s*` + lit)
	// A JSON builder's messageKey "k", or messageKey("k").
	keyBuilder = regexp.MustCompile(`\bmessageKey(?:[ \t]+|\s*\(\s*)` + lit)
	// A constraint's default: String key() default "k".
	keyDefault = regexp.MustCompile(`\bkey\(\)\s*default\s*` + lit)
	// An entry of an errors list: errors.add(new String[] {"k", ...}).
	keyList = regexp.MustCompile(`\.(?:add|addError)\(\s*new\s+String\s*\[\s*\]\s*\{\s*` + lit)
	// A response written inline: <messageKey>k</messageKey>.
	keyXML = regexp.MustCompile(`<messageKey>([^<$]*)</messageKey>`)
	// A constant a helper can be given: static final String NAME = "k", in
	// either order, String left out as Groovy allows.
	keyConst = regexp.MustCompile(`\b(?:static\s+final|final\s+static)\s+(?:String\s+)?([A-Z][A-Z0-9_]*)\s*=\s*` + lit)
	// A helper called with parentheses, or, at the start of a line, as a
	// Groovy command without them: invalid "k", "m".
	keyCall    = regexp.MustCompile(`\b(` + strings.Join(sortedNames(keyCalls), "|") + `)\s*\(`)
	keyCommand = regexp.MustCompile(`(?m)^[ \t]*(` + strings.Join(sortedNames(keyCalls), "|") + `)[ \t]+["'\w]`)
	keyLit     = regexp.MustCompile(`^` + lit + `$`)
)

// group is the text of the first of m's groups from the i-th on that
// matched.
func group(src string, m []int, i int) string {
	for ; 2*i+1 < len(m); i++ {
		if m[2*i] >= 0 {
			return src[m[2*i]:m[2*i+1]]
		}
	}
	return ""
}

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

// ScanKeySource finds the keys one file writes, in these forms, each with
// a literal in double or single quotes:
//   - an annotation's key = "k", or msgKey = "k", messageKey = "k";
//   - a JSON builder's messageKey "k";
//   - a constraint's key() default "k";
//   - an errors list's entry, .add(new String[] {"k", ...});
//   - an inline <messageKey>k</messageKey>;
//   - a response helper's key argument (keyCalls), called with
//     parentheses or, at the start of a line, without: a literal, or a
//     static final constant of the same file.
//
// Comments (//, /* */) are left out; a string that holds // or /* isn't a
// comment.
func ScanKeySource(name, src string) []KeySource {
	src = stripComments(src)
	starts := []int{0}
	for i := 0; i < len(src); i++ {
		if src[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	lineOf := func(pos int) int { return sort.Search(len(starts), func(i int) bool { return starts[i] > pos }) }
	var out []KeySource
	add := func(k string, pos int) {
		if k != "" {
			out = append(out, KeySource{Key: k, File: name, Line: lineOf(pos)})
		}
	}
	for _, re := range []*regexp.Regexp{keyAssign, keyBuilder, keyDefault, keyList, keyXML} {
		for _, m := range re.FindAllStringSubmatchIndex(src, -1) {
			add(group(src, m, 1), m[0])
		}
	}
	consts := map[string]string{}
	for _, m := range keyConst.FindAllStringSubmatchIndex(src, -1) {
		consts[src[m[2]:m[3]]] = group(src, m, 2)
	}
	arg := func(args []string, i, pos int) {
		if i >= len(args) {
			return
		}
		if l := keyLit.FindStringSubmatchIndex(args[i]); l != nil {
			add(group(args[i], l, 1), pos)
		} else if v, ok := consts[args[i]]; ok {
			add(v, pos)
		}
	}
	for _, m := range keyCall.FindAllStringSubmatchIndex(src, -1) {
		arg(callArgs(src[m[1]:], false), keyCalls[src[m[2]:m[3]]], m[2])
	}
	for _, m := range keyCommand.FindAllStringSubmatchIndex(src, -1) {
		arg(callArgs(src[m[3]:], true), keyCalls[src[m[2]:m[3]]], m[2])
	}
	sort.SliceStable(out, func(i, j int) bool { return out[i].Line < out[j].Line })
	return out
}

// stripComments blanks src's comments, // to the line's end and /* to */,
// with spaces, keeping its newlines, so offsets and lines stay. Strings in
// double, single or triple quotes, and TypeScript's template literals in
// backquotes, are read past, so // or /* in one isn't a comment; a string
// in one quote ends at its line's end at the latest.
func stripComments(src string) string {
	b := []byte(src)
	blank := func(from, to int) {
		for i := from; i < to; i++ {
			if b[i] != '\n' && b[i] != '\r' {
				b[i] = ' '
			}
		}
	}
	for i := 0; i < len(b); i++ {
		switch c := b[i]; {
		case c == '/' && i+1 < len(b) && b[i+1] == '/':
			end := i
			for end < len(b) && b[end] != '\n' {
				end++
			}
			blank(i, end)
			i = end
		case c == '/' && i+1 < len(b) && b[i+1] == '*':
			end := strings.Index(src[i+2:], "*/")
			if end < 0 {
				end = len(b)
			} else {
				end += i + 4
			}
			blank(i, end)
			i = end - 1
		case (c == '"' || c == '\'') && strings.HasPrefix(src[i:], strings.Repeat(string(c), 3)):
			end := strings.Index(src[i+3:], strings.Repeat(string(c), 3))
			if end < 0 {
				return string(b)
			}
			i += end + 5
		case c == '`':
			end := strings.IndexByte(src[i+1:], '`')
			if end < 0 {
				return string(b)
			}
			i += end + 1
		case c == '"' || c == '\'':
			for i++; i < len(b) && b[i] != c && b[i] != '\n'; i++ {
				if b[i] == '\\' {
					i++
				}
			}
		}
	}
	return string(b)
}

// callArgs splits the arguments of a call at the commas outside brackets
// and quotes, src starting just after its opening parenthesis, or, for a
// command (no parentheses), after its name, ending with its line. Each
// argument is trimmed.
func callArgs(src string, command bool) []string {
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
		case '\n':
			if command && depth == 0 {
				return append(out, strings.TrimSpace(src[start:i]))
			}
		case ',':
			if depth == 0 {
				out = append(out, strings.TrimSpace(src[start:i]))
				start = i + 1
			}
		}
	}
	if command {
		return append(out, strings.TrimSpace(src[start:]))
	}
	return out // the call doesn't end: what was read
}

// recordedKey is a line of a recording that holds a key: the response's
// messageKey, as XML or JSON, or a key of its errors list.
var recordedKey = regexp.MustCompile(`^(?:/response/messageKey|\$\.response\.messageKey|/response/errors/error/key) (".*")$`)

// RecordedKeys reads each case's recording under dir, and returns the keys
// its compared steps hold, by case ID: in a response, or in the errors of a
// redirect's location. A case without a recording has none; a step
// recorded as golden: document isn't compared, so its keys don't count,
// and neither do a stale recording's, which the case no longer compares
// as it is (validate reports it). Nor do those of a teardown step or one
// with ignoreResult, recorded with golden: compare: a difference there
// only makes a warning.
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
		if golden.Stale(f, c) != "" {
			continue
		}
		for _, s := range f.Sections {
			if s.Document || s.Phase != "steps" || s.Index >= len(c.Steps) || ignoresResult(c.Steps[s.Index]) {
				continue
			}
			for _, l := range s.Lines {
				if m := recordedKey.FindStringSubmatch(l); m != nil {
					if k, err := strconv.Unquote(m[1]); err == nil && k != "" {
						out[c.ID] = append(out[c.ID], k)
					}
				} else if loc, ok := strings.CutPrefix(l, "location "); ok {
					out[c.ID] = append(out[c.ID], redirectErrorKeys(loc)...)
				}
			}
		}
	}
	return out, nil
}

// redirectKey is a key in the errors a join redirect carries, as a case
// writes it: "key":"k".
var redirectKey = regexp.MustCompile(`"key":"([^"]+)"`)

// redirectErrors finds a recorded location's errors parameter, which a
// join redirect writes as a JSON list.
var redirectErrors = regexp.MustCompile(`[?&]errors=\[`)

// redirectErrorKeys returns the keys in a recorded location's errors
// parameter, [{"message":"m","key":"k"}, ...]; nothing when it has none, or
// none that reads as such a list. The recording writes the query decoded,
// so the list is read as JSON, which says where it ends, rather than up to
// the next &.
func redirectErrorKeys(loc string) []string {
	m := redirectErrors.FindStringIndex(loc)
	if m == nil {
		return nil
	}
	var list []struct {
		Key string `json:"key"`
	}
	if err := json.NewDecoder(strings.NewReader(loc[m[1]-1:])).Decode(&list); err != nil {
		return nil
	}
	var out []string
	for _, e := range list {
		if e.Key != "" {
			out = append(out, e.Key)
		}
	}
	return out
}

// expectedKeys are the keys an expectation checks exactly: its messageKey,
// as messageKey or as an xpath or jsonpath to it, its errors list's key
// (/response/errors/error/key), and the keys of a redirect's errors, as
// the whole of an eq or a part of a contains.
func expectedKeys(e *spec.Expect) []string {
	if e == nil {
		return nil
	}
	var out []string
	if m := e.MessageKey; m != nil && m.Op == "eq" && m.Arg != "" {
		out = append(out, m.Arg)
	}
	for _, nm := range e.XPath {
		if (nm.Key == "/response/messageKey" || nm.Key == "/response/errors/error/key") && nm.M.Op == "eq" && nm.M.Arg != "" {
			out = append(out, nm.M.Arg)
		}
	}
	for _, nm := range e.JSONPath {
		if nm.Key == "$.response.messageKey" && nm.M.Op == "eq" && nm.M.Arg != "" {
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

// ignoresResult says whether a step's result is ignored: what it gets
// back only makes a warning, so it checks nothing.
func ignoresResult(s spec.Step) bool {
	return s.Call != nil && s.Call.IgnoreResult
}

// addKeys notes the keys a case's step expects. Only a step outside
// teardown whose result isn't ignored checks a key: the run warns, and the
// case still passes, when a teardown step or one with ignoreResult doesn't
// get what it expects.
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
