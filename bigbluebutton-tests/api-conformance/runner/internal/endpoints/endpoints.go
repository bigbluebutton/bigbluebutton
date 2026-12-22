// Package endpoints checks the suite's table of bbb-web's endpoints
// (catalogue/endpoints.yaml): a row for each route of UrlMappings.groovy,
// with the methods it maps; a row for each param the API docs' tables list
// (docs/docs/data/<call>.tsx), with the cases that check what it does; and a
// row for each messageKey bbb-web's code writes, with the cases that check
// a response carries it.
//
// The check keeps the table in step with its sources and with the suite: a
// route, a documented param or a key added upstream fails it until it has a
// row, and a row's cases must exist and send or check what the row says.
// Which cases reach a route is found from the cases themselves; a param row
// names its cases, because sending a param isn't the same as checking what
// it does.
package endpoints

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"regexp"
	"slices"
	"sort"
	"strings"

	"go.yaml.in/yaml/v3"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/docref"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// The outcomes of a row that no case covers.
const (
	OutcomeGap      = "gap"       // no case checks it yet: needs ref (and effect, on a param)
	OutcomeNoEffect = "no-effect" // a param that changes nothing: needs ref
	OutcomeHeld     = "held"      // not covered publicly: takes no text at all
)

// ViaCatchAll marks a row for a path that only the catch-all mapping
// (/bigbluebutton/$controller/$action?/$id?) reaches.
const ViaCatchAll = "catch-all"

// The API's paths. Cases name an API call (call: create), not its path; the
// version endpoint is the API prefix itself. Every path of bbb-web's is
// under webPrefix.
const (
	apiPrefix   = "/bigbluebutton/api/"
	versionPath = "/bigbluebutton/api"
	webPrefix   = "/bigbluebutton/"
)

// removedDir holds the cases, under the cases directory, that check a
// removed call or route stays gone: the paths they reach need no row.
var removedDir = filepath.Join("common", "removed")

// Table is catalogue/endpoints.yaml.
type Table struct {
	Routes []Route `yaml:"routes"`
	Params []Param `yaml:"params"`
	Keys   []Key   `yaml:"keys"`
}

// Route is one route: an explicit mapping of UrlMappings.groovy, or a path
// the catch-all mapping reaches that the suite relies on.
type Route struct {
	Path       string            `yaml:"path"`
	Via        string            `yaml:"via,omitempty"`
	Controller string            `yaml:"controller"`
	Methods    map[string]string `yaml:"methods"` // method -> action
	About      string            `yaml:"about"`
	Outcome    string            `yaml:"outcome,omitempty"`
	Ref        string            `yaml:"ref,omitempty"`
}

// Param is one param of one call, as the API docs list it.
type Param struct {
	Call string `yaml:"call"`
	Name string `yaml:"name"`
	// Pattern is what the cases send for it, when that isn't the name: a
	// prefix param such as meta stands for meta_<name>, so its pattern is
	// meta_*, the only pattern a row can give. A name with a * is its own
	// pattern.
	Pattern string   `yaml:"pattern,omitempty"`
	Effect  string   `yaml:"effect,omitempty"` // what it changes that a client can see
	Cases   []string `yaml:"cases,omitempty"`
	Outcome string   `yaml:"outcome,omitempty"`
	Ref     string   `yaml:"ref,omitempty"`
	Note    string   `yaml:"note,omitempty"`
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

// Mapping is one mapping of UrlMappings.groovy.
type Mapping struct {
	Path       string
	Controller string
	Methods    map[string]string // method -> action
	CatchAll   bool              // /bigbluebutton/$controller/$action?/$id?
	Line       int
}

// catchAllMapping is the catch-all mapping's path, as UrlMappings.groovy
// writes it: the via rows' paths are read against it.
const catchAllMapping = "/bigbluebutton/$controller/$action?/$id?(.${format})?"

var (
	mappingLine   = regexp.MustCompile(`^\s*"([^"]+)"\s*(?:\(([^)]*)\))?\s*(\{)?\s*$`)
	controllerArg = regexp.MustCompile(`^\s*controller:\s*"([A-Za-z]+)"\s*$`)
	actionLine    = regexp.MustCompile(`^\s*action\s*=\s*\[(.*)\]\s*$`)
	actionPair    = regexp.MustCompile(`^\s*([A-Z]+):\s*'([A-Za-z]+)'\s*$`)
	// quotedPath is a string that starts with /, in either quotes: a path,
	// wherever a line holds one.
	quotedPath = regexp.MustCompile(`["']/`)
	// quotedCall is a quoted string followed by ( or {: a mapping, whatever
	// its path, such as "${prefix}/x"(...) { ... } on one line.
	quotedCall = regexp.MustCompile(`(?:"[^"\n]*"|'[^'\n]*')\s*[({]`)
	statusCode = regexp.MustCompile(`^[0-9]{3}$`)
)

// unreadMapping says whether a line the parser doesn't read as a mapping,
// or as part of one's block, still looks like one.
func unreadMapping(line string) bool {
	return quotedPath.MatchString(line) || quotedCall.MatchString(line)
}

// ParseURLMappings reads the mappings of UrlMappings.groovy: a path in
// double quotes, its controller, and an action map by method. It refuses
// what it doesn't read: any other line that holds a quoted string starting
// with / or followed by ( or { (another form of mapping, such as
// get "/x"(...), '/x'(...), name x: "/x"(...), a group, or a whole
// mapping on one line, "${prefix}/x"(...) { ... }), a mapping's path that
// is neither a literal starting with / nor a status code, an action given
// another way, another catch-all, or a path mapped twice, so that a file
// that starts using one is looked at rather than misread. Comments, // and
// /* */, are left out. Mappings to a status code ("500") aren't paths, and
// are left out.
func ParseURLMappings(r io.Reader) ([]Mapping, error) {
	data, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	var out []Mapping
	seen := map[string]int{}
	var cur *Mapping
	depth := 0 // braces open inside the current mapping's block
	sc := bufio.NewScanner(strings.NewReader(stripComments(string(data))))
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for n := 1; sc.Scan(); n++ {
		line := sc.Text()
		trimmed := strings.TrimSpace(line)
		if cur != nil {
			switch {
			case trimmed == "}" && depth == 0:
				if !cur.CatchAll && len(cur.Methods) == 0 {
					return nil, fmt.Errorf("line %d: %s maps no action by method", cur.Line, cur.Path)
				}
				out = append(out, *cur)
				cur = nil
			case strings.HasPrefix(trimmed, "action"):
				m := actionLine.FindStringSubmatch(line)
				if m == nil {
					return nil, fmt.Errorf("line %d: %s: an action that isn't [METHOD: 'action', ...]", n, cur.Path)
				}
				for _, pair := range strings.Split(m[1], ",") {
					p := actionPair.FindStringSubmatch(pair)
					if p == nil {
						return nil, fmt.Errorf("line %d: %s: can't read %q as METHOD: 'action'", n, cur.Path, strings.TrimSpace(pair))
					}
					if _, dup := cur.Methods[p[1]]; dup {
						return nil, fmt.Errorf("line %d: %s maps %s twice", n, cur.Path, p[1])
					}
					cur.Methods[p[1]] = p[2]
				}
			case unreadMapping(line):
				return nil, fmt.Errorf("line %d: %s: a path inside its block, which the check doesn't read", n, cur.Path)
			case strings.HasSuffix(trimmed, "{"):
				depth++ // a constraints block
			case trimmed == "}":
				depth--
			}
			continue
		}
		m := mappingLine.FindStringSubmatch(line)
		if m == nil {
			if unreadMapping(line) {
				return nil, fmt.Errorf("line %d: can't read %s as \"path\"(controller: \"name\") {", n, trimmed)
			}
			continue
		}
		p, args, block := m[1], m[2], m[3] != ""
		if statusCode.MatchString(p) {
			continue // a status code's mapping
		}
		if !strings.HasPrefix(p, "/") {
			return nil, fmt.Errorf("line %d: %s: a path the check can't read: give it as a literal that starts with /", n, p)
		}
		if j, ok := seen[p]; ok {
			return nil, fmt.Errorf("line %d: %s is mapped twice (also line %d)", n, p, j)
		}
		seen[p] = n
		mp := Mapping{Path: p, Methods: map[string]string{}, Line: n}
		if strings.Contains(p, "$controller") {
			if p != catchAllMapping {
				return nil, fmt.Errorf("line %d: %s: the check reads only the catch-all %s", n, p, catchAllMapping)
			}
			mp.CatchAll = true
		} else {
			c := controllerArg.FindStringSubmatch(args)
			if c == nil {
				return nil, fmt.Errorf("line %d: %s: give the controller as (controller: \"name\")", n, p)
			}
			mp.Controller = c[1]
		}
		if !block {
			return nil, fmt.Errorf("line %d: %s: a mapping without a block", n, p)
		}
		cur = &mp
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if cur != nil {
		return nil, fmt.Errorf("line %d: %s: the block doesn't end", cur.Line, cur.Path)
	}
	return out, nil
}

// LoadURLMappings reads UrlMappings.groovy. Grails maps the routes of every
// class under grails-app/controllers whose name ends in UrlMappings, so
// when name is under such a directory, another file there named that way
// is refused: its routes would go unread.
func LoadURLMappings(name string) ([]Mapping, error) {
	if err := otherURLMappings(name); err != nil {
		return nil, err
	}
	f, err := os.Open(name)
	if err != nil {
		return nil, err
	}
	defer f.Close()
	m, err := ParseURLMappings(f)
	if err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return m, nil
}

// otherURLMappings finds the grails-app/controllers directory name is
// under, if it is under one, and refuses a Groovy or Java file there,
// other than name, whose name ends in UrlMappings.
func otherURLMappings(name string) error {
	self, err := os.Stat(name)
	if err != nil {
		return err
	}
	abs, err := filepath.Abs(name)
	if err != nil {
		return err
	}
	dir := filepath.Dir(abs)
	for filepath.Base(dir) != "controllers" || filepath.Base(filepath.Dir(dir)) != "grails-app" {
		up := filepath.Dir(dir)
		if up == dir {
			return nil // not under grails-app/controllers
		}
		dir = up
	}
	return filepath.WalkDir(dir, func(p string, e fs.DirEntry, err error) error {
		if err != nil || e.IsDir() {
			return err
		}
		ext := filepath.Ext(p)
		if (ext != ".groovy" && ext != ".java") || !strings.HasSuffix(strings.TrimSuffix(e.Name(), ext), "UrlMappings") {
			return nil
		}
		if fi, err := os.Stat(p); err == nil && os.SameFile(fi, self) {
			return nil
		}
		return fmt.Errorf("%s: Grails maps its routes too, but the check reads only %s: put them there", p, filepath.Base(name))
	})
}

// DocParam is one entry of a docs table.
type DocParam struct {
	Call, Name string
}

var (
	docName = regexp.MustCompile(`^\s*"?name"?\s*:\s*"([^"]+)"\s*,?\s*$`)
	// anyName is a name as an entry gives it, in any quotes: first on its
	// line, or after a { or a comma. It is looked for before a
	// description's JSX, (<, whose text can hold a name: of its own.
	anyName = regexp.MustCompile("(?:^\\s*|[{,]\\s*)[\"']?name[\"']?\\s*:\\s*[\"'`]")
)

// ParseDocsTable reads the params of one API docs table: each entry's name,
// in order. A name is a line of its own, "name": "x" or name: "x", which is
// how every table writes it; a name given another way on a line, as in
// { name: "x", ... }, is refused rather than missed. An entry in a comment,
// // or /* */, isn't read.
func ParseDocsTable(call string, r io.Reader) ([]DocParam, error) {
	data, err := io.ReadAll(r)
	if err != nil {
		return nil, err
	}
	var out []DocParam
	seen := map[string]bool{}
	sc := bufio.NewScanner(strings.NewReader(stripComments(string(data))))
	sc.Buffer(make([]byte, 0, 64*1024), 4*1024*1024)
	for n := 1; sc.Scan(); n++ {
		m := docName.FindStringSubmatch(sc.Text())
		if m == nil {
			if head, _, _ := strings.Cut(sc.Text(), "(<"); anyName.MatchString(head) {
				return nil, fmt.Errorf("line %d: a name that isn't on a line of its own: give it one, as name: \"x\",", n)
			}
			continue
		}
		if seen[m[1]] {
			return nil, fmt.Errorf("line %d: %s is listed twice", n, m[1])
		}
		seen[m[1]] = true
		out = append(out, DocParam{Call: call, Name: m[1]})
	}
	if err := sc.Err(); err != nil {
		return nil, err
	}
	if len(out) == 0 {
		return nil, errors.New("no params: no line of its own gives a name")
	}
	return out, nil
}

// LoadDocs reads every <call>.tsx table in dir, in file name order.
func LoadDocs(dir string) ([]DocParam, error) {
	names, err := filepath.Glob(filepath.Join(dir, "*.tsx"))
	if err != nil {
		return nil, err
	}
	if len(names) == 0 {
		return nil, fmt.Errorf("%s: no .tsx tables", dir)
	}
	sort.Strings(names)
	var out []DocParam
	for _, n := range names {
		f, err := os.Open(n)
		if err != nil {
			return nil, err
		}
		ps, err := ParseDocsTable(strings.TrimSuffix(filepath.Base(n), ".tsx"), f)
		f.Close()
		if err != nil {
			return nil, fmt.Errorf("%s: %w", n, err)
		}
		out = append(out, ps...)
	}
	return out, nil
}

// LoadTargetRoutes reads the route paths of a target file, by route name.
func LoadTargetRoutes(name string) (map[string]string, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	var tg struct {
		Routes map[string]struct {
			Path string `yaml:"path"`
		} `yaml:"routes"`
	}
	if err := yaml.Unmarshal(data, &tg); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	out := map[string]string{}
	for k, r := range tg.Routes {
		out[k] = r.Path
	}
	return out, nil
}

// Inputs are what a table is checked against.
type Inputs struct {
	Mappings []Mapping           // UrlMappings.groovy
	Docs     []DocParam          // the API docs' tables
	Cases    []*spec.Case        // the suite's cases, variants expanded
	Routes   map[string]string   // the target's route paths, by name
	Keys     []KeySource         // the keys bbb-web's code writes
	Recorded map[string][]string // the keys each case's compared recording holds, by case ID
	CasesDir string              // the cases' directory, under which removedDir is
	Root     string              // the suite directory, for refs
}

// Check says what's wrong with the table: its routes in the mappings'
// order, its params in the docs' order, then its keys.
func Check(t *Table, in Inputs) []string {
	x := scan(in.Cases, in.Routes, in.Recorded)
	refs := docref.New(in.Root)
	probs := checkRoutes(t, in, x, refs)
	probs = append(probs, checkParams(t, in, x, refs)...)
	return append(probs, checkKeys(t, in, x, refs)...)
}

func checkRoutes(t *Table, in Inputs, x *sent, refs *docref.Checker) []string {
	var probs []string
	explicit := map[string]Mapping{}
	var catchAll *Mapping
	for i, m := range in.Mappings {
		if m.CatchAll {
			catchAll = &in.Mappings[i]
			continue
		}
		explicit[m.Path] = m
	}
	rows := map[string]int{}
	var order []string // the explicit rows' paths, in the table's order
	for i, r := range t.Routes {
		switch {
		case r.Path == "":
			probs = append(probs, fmt.Sprintf("routes[%d]: give path", i))
			continue
		case rows[r.Path] > 0:
			probs = append(probs, fmt.Sprintf("%s: two rows", r.Path))
			continue
		}
		rows[r.Path] = i + 1
		_, isExplicit := explicit[r.Path]
		switch {
		case r.Via == "" && !isExplicit:
			probs = append(probs, fmt.Sprintf("%s: UrlMappings.groovy doesn't map it: remove the row, or give via: %s if only the catch-all reaches it", r.Path, ViaCatchAll))
		case r.Via == "":
			order = append(order, r.Path)
		case r.Via != ViaCatchAll:
			probs = append(probs, fmt.Sprintf("%s: via %q isn't %s", r.Path, r.Via, ViaCatchAll))
		case isExplicit:
			probs = append(probs, fmt.Sprintf("%s: UrlMappings.groovy maps it: drop via", r.Path))
		case catchAll == nil:
			probs = append(probs, fmt.Sprintf("%s: UrlMappings.groovy has no catch-all mapping: remove the row", r.Path))
		}
	}
	var mapped []string
	for _, m := range in.Mappings {
		if m.CatchAll {
			continue
		}
		if rows[m.Path] == 0 {
			probs = append(probs, fmt.Sprintf("%s: no row: add one to the table (README, \"Endpoints\")", m.Path))
			continue
		}
		mapped = append(mapped, m.Path)
	}
	for i := range mapped {
		if i < len(order) && order[i] != mapped[i] {
			probs = append(probs, fmt.Sprintf("%s: out of order: UrlMappings.groovy has %s there (the rows follow its order)", order[i], mapped[i]))
			break
		}
	}
	for _, r := range t.Routes {
		if r.Path == "" {
			continue
		}
		probs = append(probs, checkRoute(r, explicit, x, refs)...)
	}
	return append(probs, unrowed(t, in, x)...)
}

// unrowed finds the paths of bbb-web's that cases reach but no row covers,
// such as a controller only the catch-all mapping reaches, leaving out the
// cases in removedDir.
func unrowed(t *Table, in Inputs, x *sent) []string {
	var rows [][]string
	for _, r := range t.Routes {
		if r.Path != "" {
			rows = append(rows, segments(r.Path))
		}
	}
	removed := filepath.Join(in.CasesDir, removedDir)
	byPath := map[string][]string{}
	for _, r := range x.routes {
		if !strings.HasPrefix(r.raw+"/", webPrefix) {
			continue // another server's, such as nginx's /graphql
		}
		if c := x.idx.byID[r.caseID]; c != nil && in.CasesDir != "" {
			if rel, err := filepath.Rel(removed, c.File); err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) {
				continue
			}
		}
		covered := false
		for _, row := range rows {
			if matches(row, r.path) {
				covered = true
				break
			}
		}
		if !covered && !slices.Contains(byPath[r.raw], r.caseID) {
			byPath[r.raw] = append(byPath[r.raw], r.caseID)
		}
	}
	var paths []string
	for p := range byPath {
		paths = append(paths, p)
	}
	sort.Strings(paths)
	var probs []string
	for _, p := range paths {
		cs := byPath[p]
		sort.Strings(cs)
		n := len(cs)
		if n > 3 {
			cs = append(cs[:3], "...")
		}
		probs = append(probs, fmt.Sprintf("%s: %d case(s) reach it (%s), but no row covers it: add one, with via: %s if only the catch-all mapping reaches it (README, \"Endpoints\")", p, n, strings.Join(cs, ", "), ViaCatchAll))
	}
	return probs
}

// catchAllPath is a path the catch-all mapping reaches: a controller, then
// at most an action and an ID.
var catchAllPath = regexp.MustCompile(`^/bigbluebutton/([A-Za-z]+)(?:/([A-Za-z]*)(?:/([^/]+))?)?$`)

func checkRoute(r Route, explicit map[string]Mapping, x *sent, refs *docref.Checker) []string {
	var probs []string
	add := func(format string, args ...any) {
		probs = append(probs, r.Path+": "+fmt.Sprintf(format, args...))
	}
	if strings.TrimSpace(r.About) == "" {
		add("give about: what the route is for")
	}
	// What the mapping says, against what the row says.
	if m, ok := explicit[r.Path]; ok && r.Via == "" {
		if r.Controller != m.Controller {
			add("controller is %q, but UrlMappings.groovy maps it to %q", r.Controller, m.Controller)
		}
		if !sameMethods(r.Methods, m.Methods) {
			add("methods are %s, but UrlMappings.groovy maps %s", fmtMethods(r.Methods), fmtMethods(m.Methods))
		}
	} else if r.Via == ViaCatchAll {
		mm := catchAllPath.FindStringSubmatch(r.Path)
		if mm == nil {
			add("the catch-all mapping doesn't reach it: it reaches /bigbluebutton/<controller>[/<action>[/<id>]]")
		} else {
			action := mm[2]
			if action == "" {
				action = "index"
			}
			if r.Controller != mm[1] {
				add("controller is %q, but the path names %q", r.Controller, mm[1])
			}
			if len(r.Methods) == 0 {
				add("give methods: the ones the suite relies on, each to %s", action)
			}
			for meth, a := range r.Methods {
				if a != action {
					add("methods: %s goes to %s, the action the path names, not %s", meth, action, a)
				}
			}
		}
	}
	if p := refs.Check(r.Ref); p != "" {
		add("ref %s: %s", strings.TrimSpace(r.Ref), p)
	}

	// Which methods some case sends to it: by its call, a target route, or a
	// URL on the target's base URL. A URL a case captures (a slide's
	// address from a conversion event, say) can point anywhere, so it
	// doesn't count: a case that relies on one adds a route step.
	var missing []string
	for _, meth := range sortedMethods(r.Methods) {
		if len(x.routeCases(r.Path, meth)) == 0 {
			missing = append(missing, meth)
		}
	}
	switch {
	case len(missing) == 0 && r.Outcome != "":
		add("outcome %s, but cases reach every method: drop the outcome", r.Outcome)
	case len(missing) > 0 && r.Outcome == "":
		add("no case sends %s to it: add one, or give an outcome (%s, %s)", strings.Join(missing, " or "), OutcomeGap, OutcomeHeld)
	case len(missing) > 0:
		probs = append(probs, checkOutcome(r.Path, r.Outcome, "", r.Ref, "", false)...)
	}
	return probs
}

// checkOutcome checks a row's outcome and the text it needs. A held row
// carries no text: whatever holds it isn't written down here.
func checkOutcome(id, outcome, effect, ref, note string, param bool) []string {
	var probs []string
	add := func(format string, args ...any) {
		probs = append(probs, id+": "+fmt.Sprintf(format, args...))
	}
	switch outcome {
	case OutcomeHeld:
		if effect != "" || ref != "" || note != "" {
			add("a held row takes no effect, ref or note")
		}
	case OutcomeGap:
		if param && strings.TrimSpace(effect) == "" {
			add("gap needs effect: what no case checks yet")
		}
		if strings.TrimSpace(ref) == "" {
			add("gap needs ref: the issue for its cases")
		}
	case OutcomeNoEffect:
		if !param {
			add("no-effect is for params")
		} else if strings.TrimSpace(ref) == "" {
			add("no-effect needs ref: what says it changes nothing")
		}
	default:
		if param {
			add("outcome %q isn't one of %s, %s, %s", outcome, OutcomeGap, OutcomeNoEffect, OutcomeHeld)
		} else {
			add("outcome %q isn't one of %s, %s", outcome, OutcomeGap, OutcomeHeld)
		}
	}
	return probs
}

func checkParams(t *Table, in Inputs, x *sent, refs *docref.Checker) []string {
	var probs []string
	key := func(call, name string) string { return call + " " + name }
	docs := map[string]bool{}
	for _, d := range in.Docs {
		docs[key(d.Call, d.Name)] = true
	}
	calls := map[string]bool{}
	for _, r := range t.Routes {
		if strings.HasPrefix(r.Path, apiPrefix) {
			calls[strings.TrimPrefix(r.Path, apiPrefix)] = true
		}
	}
	rows := map[string]bool{}
	var order []string
	for i, p := range t.Params {
		k := key(p.Call, p.Name)
		switch {
		case p.Call == "" || p.Name == "":
			probs = append(probs, fmt.Sprintf("params[%d]: give call and name", i))
			continue
		case rows[k]:
			probs = append(probs, fmt.Sprintf("%s %s: two rows", p.Call, p.Name))
			continue
		}
		rows[k] = true
		if !docs[k] {
			probs = append(probs, fmt.Sprintf("%s %s: the API docs' %s table doesn't list it: remove the row", p.Call, p.Name, p.Call))
			continue
		}
		order = append(order, k)
	}
	var listed []string
	for _, d := range in.Docs {
		k := key(d.Call, d.Name)
		if !rows[k] {
			probs = append(probs, fmt.Sprintf("%s: no row: add one to the table (README, \"Endpoints\")", k))
			continue
		}
		listed = append(listed, k)
	}
	for i := range listed {
		if i < len(order) && order[i] != listed[i] {
			probs = append(probs, fmt.Sprintf("%s: out of order: the docs have %s there (the rows follow docs/docs/data, a table at a time, in file name order)", order[i], listed[i]))
			break
		}
	}
	for _, p := range t.Params {
		if p.Call == "" || p.Name == "" || !docs[key(p.Call, p.Name)] {
			continue
		}
		id := key(p.Call, p.Name)
		if !calls[p.Call] {
			probs = append(probs, fmt.Sprintf("%s: the table has no route %s%s", id, apiPrefix, p.Call))
		}
		probs = append(probs, checkParam(p, id, x, refs)...)
	}
	return probs
}

func checkParam(p Param, id string, x *sent, refs *docref.Checker) []string {
	var probs []string
	add := func(format string, args ...any) {
		probs = append(probs, id+": "+fmt.Sprintf(format, args...))
	}
	pattern := p.pattern()
	if p.Pattern != "" && p.Pattern != p.Name+"_*" {
		add("pattern %q: a row gives only a prefix param's pattern, %s_*", p.Pattern, p.Name)
		return probs
	}
	if _, err := path.Match(pattern, ""); err != nil {
		add("pattern %q: %v", pattern, err)
		return probs
	}
	if p.Ref != "" {
		if e := refs.Check(p.Ref); e != "" {
			add("ref %s: %s", strings.TrimSpace(p.Ref), e)
		}
	}
	if len(p.Cases) > 0 && p.Outcome != "" {
		add("give cases or an outcome, not both")
		return probs
	}
	if len(p.Cases) == 0 {
		if p.Outcome == "" {
			hint := ""
			if cs := x.paramCases(p.Call, pattern); len(cs) > 0 {
				if len(cs) > 5 {
					cs = append(cs[:5], "...")
				}
				hint = "; cases that send it: " + strings.Join(cs, ", ")
			}
			add("give cases (and effect), or an outcome (%s, %s, %s)%s", OutcomeGap, OutcomeNoEffect, OutcomeHeld, hint)
			return probs
		}
		return append(probs, checkOutcome(id, p.Outcome, p.Effect, p.Ref, p.Note, true)...)
	}
	if strings.TrimSpace(p.Effect) == "" {
		add("give effect: what the cases check")
	}
	for _, cid := range p.Cases {
		cs, whole := x.idx.resolve(cid)
		if len(cs) == 0 {
			add("cases: no case %s", cid)
			continue
		}
		var bad []string
		for _, c := range cs {
			if !x.sends(c, p.Call, pattern) {
				bad = append(bad, c.ID)
			}
		}
		if (!whole && len(bad) > 0) || (whole && len(bad) == len(cs)) {
			add("cases: %s doesn't send %s to %s", cid, pattern, p.Call)
		}
	}
	return probs
}

// pattern is what the cases send for the param.
func (p Param) pattern() string {
	if p.Pattern != "" {
		return p.Pattern
	}
	return p.Name
}

// sent is what the cases send, and the keys they check, found from their
// steps and recordings.
type sent struct {
	idx    caseIndex
	routes []reach                        // the paths and methods each case sends
	params map[string]map[string][]string // call -> case ID -> the param names it sends
	keys   map[string]map[string]bool     // key -> the IDs of the cases that check it
}

type reach struct {
	raw    string   // the path, as the case or the target gives it
	path   []string // segments, as segments gives them
	method string
	caseID string
}

func scan(cases []*spec.Case, routes map[string]string, recorded map[string][]string) *sent {
	x := &sent{idx: indexCases(cases), params: map[string]map[string][]string{}, keys: map[string]map[string]bool{}}
	// The loader has already put each variant's vars in, and left out what a
	// null var held.
	for _, c := range cases {
		for _, k := range recorded[c.ID] {
			x.addKey(c.ID, k)
		}
		steps := append(append([]spec.Step{}, c.Steps...), c.Teardown...)
		for i, s := range steps {
			if i < len(c.Steps) && !ignoresResult(s) {
				x.addKeys(c, s)
			}
			switch {
			case s.Kind == spec.KindPresence && s.Presence != nil:
				x.addJoinParams(c.ID, s.Presence.Args, s.Presence.JoinURL)
			case s.Kind == spec.KindMedia && s.Media != nil:
				x.addJoinParams(c.ID, s.Media.Args, s.Media.JoinURL)
			case s.Kind == spec.KindCall && s.Call != nil:
				cs := s.Call
				meth := strings.ToUpper(cs.Method)
				if meth == "" {
					meth = "GET"
				}
				switch {
				case cs.HasCall:
					call := cs.Call
					p := apiPrefix + call
					if call == "" {
						p = versionPath
					}
					x.routes = append(x.routes, reach{p, segments(p), meth, c.ID})
					for _, k := range callParams(cs) {
						x.addParam(call, c.ID, k)
					}
				case cs.Route != "":
					if p, ok := routes[cs.Route]; ok {
						x.routes = append(x.routes, reach{p, segments(p), meth, c.ID})
					}
				case cs.URL != "":
					if p, ok := basePath(cs.URL); ok {
						x.routes = append(x.routes, reach{strings.ReplaceAll(p, "\x00", "${...}"), segments(p), meth, c.ID})
						// A call by its URL sends its params as a call
						// step does, those in the URL's query too.
						if call, ok := strings.CutPrefix(p, apiPrefix); ok && call != "" && !strings.ContainsAny(call, "/\x00") {
							for _, k := range callParams(cs) {
								x.addParam(call, c.ID, k)
							}
							for _, k := range urlQueryParams(cs.URL) {
								x.addParam(call, c.ID, k)
							}
						}
					}
				}
			}
		}
	}
	return x
}

// addJoinParams adds what a presence or media join sends: its args, or
// the query of its join URL when that is the target's own join.
func (x *sent) addJoinParams(caseID string, args []spec.KV, joinURL string) {
	for _, kv := range args {
		x.addParam("join", caseID, kv.Key)
	}
	if p, ok := basePath(joinURL); ok && p == apiPrefix+"join" {
		for _, k := range urlQueryParams(joinURL) {
			x.addParam("join", caseID, k)
		}
	}
}

func (x *sent) addParam(call, caseID, name string) {
	if x.params[call] == nil {
		x.params[call] = map[string][]string{}
	}
	x.params[call][caseID] = append(x.params[call][caseID], name)
}

var (
	// A module element's name attribute, wherever it is among the
	// element's attributes.
	xmlModule  = regexp.MustCompile(`<module\b(?:[^>"']|"[^"]*"|'[^']*')*?\sname\s*=\s*(?:"([^"]+)"|'([^']+)')`)
	xmlComment = regexp.MustCompile(`(?s)<!--.*?-->`)
)

// callParams are the param names a call step sends: in its query, its raw
// query, its form or multipart body, and the modules of its XML body.
func callParams(cs *spec.CallStep) []string {
	var out []string
	for _, kv := range cs.Params {
		out = append(out, kv.Key)
	}
	if cs.HasRawQuery {
		out = append(out, queryParams(cs.RawQuery)...)
	}
	if b := cs.Body; b != nil {
		// A param the docs say is sent as an XML module, such as
		// clientSettingsOverride, is sent by a module of that name in an
		// inline XML body.
		if b.Kind == "xml" {
			for _, m := range xmlModule.FindAllStringSubmatch(xmlComment.ReplaceAllString(b.Text, ""), -1) {
				out = append(out, m[1]+m[2])
			}
		}
		for _, kv := range b.Form {
			out = append(out, kv.Key)
		}
		if b.Multipart != nil {
			for _, kv := range b.Multipart.Fields {
				out = append(out, kv.Key)
			}
			for _, f := range b.Multipart.Files {
				out = append(out, f.Field)
			}
		}
	}
	return out
}

// queryParams are the param names of a query, k=v&..., decoded; a name
// that is or holds a template isn't known, and is left out.
func queryParams(q string) []string {
	var out []string
	for _, part := range strings.Split(stripTemplates(q), "&") {
		k, _, _ := strings.Cut(part, "=")
		if k == "" || strings.Contains(k, "\x00") {
			continue
		}
		if d, err := url.QueryUnescape(k); err == nil {
			k = d
		}
		out = append(out, k)
	}
	return out
}

// urlQueryParams are the param names in a URL's own query. The runner
// drops a URL's fragment before it reads the query, so a ? after the #
// starts no query.
func urlQueryParams(u string) []string {
	s, _, _ := strings.Cut(stripTemplates(u), "#")
	_, q, ok := strings.Cut(s, "?")
	if !ok {
		return nil
	}
	return queryParams(q)
}

// routeCases are the cases that send method to a path the mapping p
// matches, sorted.
func (x *sent) routeCases(p, method string) []string {
	want := segments(p)
	seen := map[string]bool{}
	var out []string
	for _, r := range x.routes {
		if r.method == method && matches(want, r.path) && !seen[r.caseID] {
			seen[r.caseID] = true
			out = append(out, r.caseID)
		}
	}
	sort.Strings(out)
	return out
}

// paramCases are the cases that send a param matching pattern to call.
func (x *sent) paramCases(call, pattern string) []string {
	var out []string
	for id, names := range x.params[call] {
		for _, n := range names {
			if ok, _ := path.Match(pattern, n); ok {
				out = append(out, id)
				break
			}
		}
	}
	sort.Strings(out)
	return out
}

func (x *sent) sends(c *spec.Case, call, pattern string) bool {
	for _, n := range x.params[call][c.ID] {
		if ok, _ := path.Match(pattern, n); ok {
			return true
		}
	}
	return false
}

// stripTemplates replaces each ${...}, braces balanced, with a NUL byte:
// a value the check can't know.
func stripTemplates(s string) string {
	var b strings.Builder
	for i := 0; i < len(s); i++ {
		if s[i] == '$' && i+1 < len(s) && s[i+1] == '{' {
			depth := 0
			j := i + 1
			for ; j < len(s); j++ {
				if s[j] == '{' {
					depth++
				} else if s[j] == '}' {
					depth--
					if depth == 0 {
						break
					}
				}
			}
			b.WriteByte(0)
			i = j
			continue
		}
		b.WriteByte(s[i])
	}
	return b.String()
}

// basePath is the path of a URL that starts with ${baseUrl}, the server's
// base URL; other URLs are another server's, or captured whole.
func basePath(u string) (string, bool) {
	const base = "${baseUrl}"
	if !strings.HasPrefix(u, base) {
		return "", false
	}
	p := stripTemplates(strings.TrimPrefix(u, base))
	p, _, _ = strings.Cut(p, "?")
	p, _, _ = strings.Cut(p, "#")
	return p, strings.HasPrefix(p, "/")
}

// anySegment stands for a variable segment: $x in a mapping, {x} in a
// target route, a template that is a whole segment of a case's URL.
const anySegment = "*"

// segments splits a path, with each variable segment as anySegment. A
// segment of a case's URL that is only partly a template keeps its literal
// text, with a NUL byte for each template. An empty segment, as after a
// trailing slash, stays empty.
func segments(p string) []string {
	parts := strings.Split(p, "/")
	for i, s := range parts {
		if strings.HasPrefix(s, "$") || (strings.HasPrefix(s, "{") && strings.HasSuffix(s, "}")) || (s != "" && strings.Trim(s, "\x00") == "") {
			parts[i] = anySegment
		}
	}
	return parts
}

// matches says whether a case's path fits a mapping's: same length, and
// each segment equal, a variable on either side, or a partly templated
// segment whose literal text the mapping's segment has, in order.
func matches(mapping, got []string) bool {
	if len(mapping) != len(got) {
		return false
	}
	for i := range mapping {
		m, g := mapping[i], got[i]
		switch {
		case m == anySegment || g == anySegment || m == g:
		case strings.Contains(g, "\x00"):
			if !fits(m, strings.Split(g, "\x00")) {
				return false
			}
		default:
			return false
		}
	}
	return true
}

// fits says whether s starts with the first part, ends with the last and
// has the others between them, in order: the parts of a segment around its
// templates.
func fits(s string, parts []string) bool {
	first, last := parts[0], parts[len(parts)-1]
	if !strings.HasPrefix(s, first) || !strings.HasSuffix(s[len(first):], last) {
		return false
	}
	mid := s[len(first) : len(s)-len(last)]
	for _, p := range parts[1 : len(parts)-1] {
		j := strings.Index(mid, p)
		if j < 0 {
			return false
		}
		mid = mid[j+len(p):]
	}
	return true
}

func sameMethods(a, b map[string]string) bool {
	if len(a) != len(b) {
		return false
	}
	for k, v := range a {
		if b[k] != v {
			return false
		}
	}
	return true
}

func sortedMethods(m map[string]string) []string {
	var out []string
	for k := range m {
		out = append(out, k)
	}
	sort.Strings(out)
	return out
}

func fmtMethods(m map[string]string) string {
	var parts []string
	for _, k := range sortedMethods(m) {
		parts = append(parts, k+": "+m[k])
	}
	return "{" + strings.Join(parts, ", ") + "}"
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

// Summary counts the table's rows.
type Summary struct {
	Routes, RoutesReached int
	RouteOutcomes         map[string]int
	Params, ParamsCovered int
	ParamOutcomes         map[string]int
	Keys, KeysCovered     int
	KeyOutcomes           map[string]int
	RouteGaps             []Route
	ParamGaps             []Param
	KeyGaps               []Key
	KeysUnreachable       []Key
}

// Summarize counts a table's rows.
func Summarize(t *Table) Summary {
	s := Summary{Routes: len(t.Routes), Params: len(t.Params), Keys: len(t.Keys),
		RouteOutcomes: map[string]int{}, ParamOutcomes: map[string]int{}, KeyOutcomes: map[string]int{}}
	for _, r := range t.Routes {
		if r.Outcome == "" {
			s.RoutesReached++
			continue
		}
		s.RouteOutcomes[r.Outcome]++
		if r.Outcome == OutcomeGap {
			s.RouteGaps = append(s.RouteGaps, r)
		}
	}
	for _, p := range t.Params {
		if len(p.Cases) > 0 {
			s.ParamsCovered++
			continue
		}
		if p.Outcome != "" {
			s.ParamOutcomes[p.Outcome]++
		}
		if p.Outcome == OutcomeGap {
			s.ParamGaps = append(s.ParamGaps, p)
		}
	}
	for _, k := range t.Keys {
		if len(k.Cases) > 0 {
			s.KeysCovered++
			continue
		}
		if k.Outcome != "" {
			s.KeyOutcomes[k.Outcome]++
		}
		switch k.Outcome {
		case OutcomeGap:
			s.KeyGaps = append(s.KeyGaps, k)
		case OutcomeUnreachable:
			s.KeysUnreachable = append(s.KeysUnreachable, k)
		}
	}
	return s
}

func outcomes(m map[string]int) string {
	var keys []string
	for k := range m {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	var parts []string
	for _, k := range keys {
		parts = append(parts, fmt.Sprintf(", %d %s", m[k], k))
	}
	return strings.Join(parts, "")
}

// String is the summary's line.
func (s Summary) String() string {
	return fmt.Sprintf("endpoints: %d routes: %d reached by cases%s; %d params: %d with cases%s; %d keys: %d with cases%s",
		s.Routes, s.RoutesReached, outcomes(s.RouteOutcomes), s.Params, s.ParamsCovered, outcomes(s.ParamOutcomes),
		s.Keys, s.KeysCovered, outcomes(s.KeyOutcomes))
}

// WriteMarkdown writes the summary, the gap rows and the unreachable keys,
// and the problems if there are any.
func WriteMarkdown(w io.Writer, s Summary, probs []string) error {
	var b strings.Builder
	b.WriteString("### bbb-web endpoints\n\n")
	b.WriteString(s.String() + "\n")
	if len(probs) > 0 {
		b.WriteString("\n**The table doesn't fit its sources or the suite:**\n\n")
		for _, p := range probs {
			b.WriteString("- " + p + "\n")
		}
	}
	if len(s.RouteGaps) > 0 || len(s.ParamGaps) > 0 || len(s.KeyGaps) > 0 {
		b.WriteString("\nWhat no case checks yet:\n\n")
		for _, r := range s.RouteGaps {
			fmt.Fprintf(&b, "- `%s` (%s)\n", r.Path, strings.TrimSpace(r.Ref))
		}
		for _, p := range s.ParamGaps {
			fmt.Fprintf(&b, "- `%s` `%s`: %s (%s)\n", p.Call, p.Name, strings.TrimSpace(p.Effect), strings.TrimSpace(p.Ref))
		}
		for _, k := range s.KeyGaps {
			fmt.Fprintf(&b, "- key `%s`: %s (%s)\n", k.Key, strings.TrimSpace(k.About), strings.TrimSpace(k.Ref))
		}
	}
	if len(s.KeysUnreachable) > 0 {
		b.WriteString("\nKeys the code writes that no response carries:\n\n")
		for _, k := range s.KeysUnreachable {
			fmt.Fprintf(&b, "- `%s`: %s\n", k.Key, strings.TrimSpace(k.Note))
		}
	}
	_, err := io.WriteString(w, b.String())
	return err
}
