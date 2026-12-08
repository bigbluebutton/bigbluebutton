// Package coverage summarises what the suite reaches of bbb-web, from the
// XML report JaCoCo's command line writes (make -C env coverage).
//
// A triage file (coverage/triage.yaml) says which packages are in scope,
// which methods to ignore (generated ones, and ones no run measures the
// same way twice), and what each method the suite doesn't reach is:
// behaviour a case should cover, code with no effect, or code left out
// with a reason. A baseline (coverage/baseline.json) holds the numbers a
// later run is compared with.
package coverage

import (
	"encoding/json"
	"encoding/xml"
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

	"go.yaml.in/yaml/v3"
)

// Counter is a JaCoCo counter: how many items were covered and missed.
type Counter struct {
	Covered int `json:"covered"`
	Missed  int `json:"missed"`
}

func (c *Counter) add(o Counter) { c.Covered += o.Covered; c.Missed += o.Missed }

// Total is covered plus missed.
func (c Counter) Total() int { return c.Covered + c.Missed }

// Percent is the covered share, 0 to 100, and 100 for an empty counter.
func (c Counter) Percent() float64 {
	if c.Total() == 0 {
		return 100
	}
	return 100 * float64(c.Covered) / float64(c.Total())
}

// Method is one method JaCoCo reported.
type Method struct {
	Class   string // the class's name with dots: org.bigbluebutton.api.MeetingService, inner classes with $
	Package string // org.bigbluebutton.api
	Name    string
	Desc    string // the JVM descriptor, (Ljava/lang/String;)Z
	Line    int    // the first line, 0 if unknown
	Source  string // the source file's path from its package root, e.g. org/bigbluebutton/web/controllers/ApiController.groovy
	Reached bool
	// Branches are the method's own: a branch belongs to one method, so
	// they add up. Its line counter doesn't: see Report.Lines.
	Branches Counter
}

// ID names a method for people: Class#name, or Class#name(desc) when the
// name is overloaded.
func (m Method) ID(withDesc bool) string {
	if withDesc {
		return m.Class + "#" + m.Name + m.Desc
	}
	return m.Class + "#" + m.Name
}

// Report is the methods of one JaCoCo report, and its line counters per
// package.
type Report struct {
	Name    string
	Methods []Method
	// Lines holds JaCoCo's line counter for each package, by name with
	// dots. A source line two methods share (a lambda's, a Scala case
	// class's) counts once there; the methods' own line counters would
	// count it twice.
	Lines map[string]Counter
}

type xmlCounter struct {
	Type    string `xml:"type,attr"`
	Missed  int    `xml:"missed,attr"`
	Covered int    `xml:"covered,attr"`
}

type xmlMethod struct {
	Name     string       `xml:"name,attr"`
	Desc     string       `xml:"desc,attr"`
	Line     int          `xml:"line,attr"`
	Counters []xmlCounter `xml:"counter"`
}

type xmlClass struct {
	Name       string      `xml:"name,attr"`
	SourceFile string      `xml:"sourcefilename,attr"`
	Methods    []xmlMethod `xml:"method"`
}

type xmlPackage struct {
	Name     string       `xml:"name,attr"`
	Classes  []xmlClass   `xml:"class"`
	Counters []xmlCounter `xml:"counter"`
}

type xmlGroup struct {
	Groups   []xmlGroup   `xml:"group"`
	Packages []xmlPackage `xml:"package"`
}

type xmlReport struct {
	XMLName  xml.Name     `xml:"report"`
	Name     string       `xml:"name,attr"`
	Groups   []xmlGroup   `xml:"group"`
	Packages []xmlPackage `xml:"package"`
}

// ParseXML reads JaCoCo's XML report. Its DOCTYPE isn't fetched.
func ParseXML(r io.Reader) (*Report, error) {
	var x xmlReport
	dec := xml.NewDecoder(r)
	dec.Strict = true
	if err := dec.Decode(&x); err != nil {
		return nil, fmt.Errorf("JaCoCo XML report: %w", err)
	}
	rep := &Report{Name: x.Name, Lines: map[string]Counter{}}
	var walk func(groups []xmlGroup, pkgs []xmlPackage)
	walk = func(groups []xmlGroup, pkgs []xmlPackage) {
		for _, p := range pkgs {
			pkg := strings.ReplaceAll(p.Name, "/", ".")
			// Groups could split a package; their counters add up.
			lines := rep.Lines[pkg]
			for _, ctr := range p.Counters {
				if ctr.Type == "LINE" {
					lines.add(Counter{ctr.Covered, ctr.Missed})
				}
			}
			rep.Lines[pkg] = lines
			for _, c := range p.Classes {
				class := strings.ReplaceAll(c.Name, "/", ".")
				src := ""
				if c.SourceFile != "" {
					src = p.Name + "/" + c.SourceFile
				}
				for _, m := range c.Methods {
					mm := Method{Class: class, Package: pkg, Name: m.Name, Desc: m.Desc, Line: m.Line, Source: src}
					for _, ctr := range m.Counters {
						switch ctr.Type {
						case "METHOD":
							mm.Reached = ctr.Covered > 0
						case "BRANCH":
							mm.Branches = Counter{ctr.Covered, ctr.Missed}
						}
					}
					rep.Methods = append(rep.Methods, mm)
				}
			}
		}
		for _, g := range groups {
			walk(g.Groups, g.Packages)
		}
	}
	walk(x.Groups, x.Packages)
	return rep, nil
}

// closureClass matches a Groovy closure's class: its outer class, then
// $_closureN for a closure in a field (def create = {...}), or
// $_method_closureN for one in a method, then $_closureN per level of
// nesting.
var closureClass = regexp.MustCompile(`^(.*?)\$_(?:(\w+?)_)?closure\d+(?:\$_closure\d+)*$`)

// classDecl matches the line that declares a Groovy class (or interface,
// trait, enum).
var classDecl = regexp.MustCompile(`^\s*(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:public|protected|private|abstract|final|static)\s+)*(?:class|interface|trait|enum)\s+\w`)

// bodyIndent finds a Groovy class body's indent (bbb-web's sources use two
// spaces or a tab): that of the first line of code after a class's opening
// brace. That line is at member level whatever it declares, so a typed
// method (String helper() {) is as good as a def, and a declaration inside
// a member never sets it. An empty class (class Empty {}) has no such line,
// so the next class sets it. It is "" when no class does.
func bodyIndent(lines []string) string {
	for i := range lines {
		if !classDecl.MatchString(lines[i]) {
			continue
		}
		j := i
		for j < len(lines) && !strings.Contains(lines[j], "{") {
			j++
		}
		for j++; j < len(lines); j++ {
			code := strings.TrimSpace(lines[j])
			if code != "" && !strings.HasPrefix(code, "//") && !strings.HasPrefix(code, "/*") && !strings.HasPrefix(code, "*") {
				break
			}
		}
		if j < len(lines) {
			if indent := lines[j][:len(lines[j])-len(strings.TrimLeft(lines[j], " \t"))]; indent != "" {
				return indent
			}
		}
	}
	return ""
}

// memberDecl matches the start of a Groovy class's member at the class
// body's indent: a closure field (def create = {) or a method (private def
// foo(...)). Field constants and statements inside members don't match.
func memberDecl(indent string) *regexp.Regexp {
	return regexp.MustCompile("^" + regexp.QuoteMeta(indent) + `(?:@\w+(?:\([^)]*\))?\s+)*(?:(?:[\w.<>\[\],]+)\s+)*?(\w+)\s*(?:=\s*\{|\()`)
}

// lambdaMethod matches a Java lambda's method, lambda$member$N, and
// scalaFun a Scala anonymous function's, $anonfun$member$N: the compiler
// numbers both per class.
var (
	lambdaMethod = regexp.MustCompile(`^lambda\$(.+)\$\d+$`)
	scalaFun     = regexp.MustCompile(`^\$anonfun\$(.+?)\$\d+$`)
	closureNums  = regexp.MustCompile(`closure(\d+)`)
)

// ResolveClosures gives the code the compilers number per class a name
// that survives code being added elsewhere in the class: a Groovy
// closure's body, a Java lambda and a Scala anonymous function are named
// after the member they are in, and the ones a member holds are numbered in
// line order in desc: {1}, {2}, ...
//
//   - The doCall of ApiController$_closure2 becomes ApiController#create{}:
//     a closure in a method carries the method's name in its class's name;
//     one in a field (def create = {...}, static mappings = {...}) is placed
//     under the nearest member declared above its first line, from the
//     sources under roots (each a package root, as JaCoCo's --sourcefiles
//     takes).
//   - MeetingService#lambda$start$2 becomes MeetingService#start->.
//   - MsgBuilder#$anonfun$build$1 becomes MsgBuilder#build=>.
//
// It returns how many closures it couldn't place, which keep their class
// names.
func ResolveClosures(rep *Report, roots []string) int {
	type source struct {
		lines []string
		decl  *regexp.Regexp // nil when the file isn't found or has no members
	}
	files := map[string]source{}
	read := func(name string) source {
		if src, ok := files[name]; ok {
			return src
		}
		var src source
		for _, r := range roots {
			if data, err := os.ReadFile(r + "/" + name); err == nil {
				src.lines = strings.Split(string(data), "\n")
				break
			}
		}
		if indent := bodyIndent(src.lines); indent != "" {
			src.decl = memberDecl(indent)
		}
		files[name] = src
		return src
	}
	type member struct{ class, name string } // name with its kind: create{}, start->, build=>
	byMember := map[member][]int{}
	unresolved := 0
	for i := range rep.Methods {
		m := &rep.Methods[i]
		if lm := lambdaMethod.FindStringSubmatch(m.Name); lm != nil {
			key := member{m.Class, lm[1] + "->"}
			byMember[key] = append(byMember[key], i)
			continue
		}
		if sf := scalaFun.FindStringSubmatch(m.Name); sf != nil {
			key := member{m.Class, sf[1] + "=>"}
			byMember[key] = append(byMember[key], i)
			continue
		}
		cm := closureClass.FindStringSubmatch(m.Class)
		if cm == nil || m.Name != "doCall" {
			continue
		}
		// A closure in a method carries the method's name; one in a
		// field, an instance one ($_closureN) or a static one
		// ($__clinit__closureN), is placed by its first line.
		name := cm[2]
		if name == "_clinit_" || name == "_init_" {
			name = ""
		}
		if src := read(m.Source); name == "" && src.decl != nil {
			for l := m.Line - 1; l >= 0 && l < len(src.lines); l-- {
				if d := src.decl.FindStringSubmatch(src.lines[l]); d != nil {
					name = d[1]
					break
				}
			}
		}
		if name == "" {
			unresolved++
			continue
		}
		key := member{cm[1], name + "{}"}
		byMember[key] = append(byMember[key], i)
	}
	for key, idx := range byMember {
		sort.SliceStable(idx, func(a, b int) bool {
			ma, mb := rep.Methods[idx[a]], rep.Methods[idx[b]]
			if ma.Line != mb.Line {
				return ma.Line < mb.Line
			}
			return compilerOrder(ma, mb)
		})
		for n, i := range idx {
			m := &rep.Methods[i]
			m.Class, m.Name, m.Desc = key.class, key.name, fmt.Sprintf("{%d}", n+1)
		}
	}
	return unresolved
}

// compilerOrder orders two closures or functions on one line as the
// compiler numbered them: by their numbers as numbers, level by level, so
// $_closure9 comes before $_closure10 and an outer closure before the ones
// in it.
func compilerOrder(a, b Method) bool {
	na, nb := numbers(a), numbers(b)
	for i := 0; i < len(na) && i < len(nb); i++ {
		if na[i] != nb[i] {
			return na[i] < nb[i]
		}
	}
	return len(na) < len(nb)
}

func numbers(m Method) []int {
	var out []int
	for _, g := range closureNums.FindAllStringSubmatch(m.Class, -1) {
		n, _ := strconv.Atoi(g[1])
		out = append(out, n)
	}
	if i := strings.LastIndex(m.Name, "$"); i >= 0 {
		if n, err := strconv.Atoi(m.Name[i+1:]); err == nil {
			out = append(out, n)
		}
	}
	return out
}

// Config is a triage file.
type Config struct {
	// Scope lists packages; each covers its subpackages too.
	Scope []string `yaml:"scope"`
	// Ignore leaves out methods the compilers generate.
	Ignore []IgnoreRule `yaml:"ignore"`
	// Methods says what each unreached method is.
	Methods []Entry `yaml:"methods"`

	ignore []compiledRule
	groups []compiledGroup
}

// IgnoreRule leaves out the methods whose name matches Methods in the
// classes that match Classes, a glob over dotted class names: * stays within
// one name segment, ** doesn't, and {a,b} matches a or b.
//
// With Forwarders, it leaves out only the Scala static forwarders among
// them: a method of class C that has no line and whose name and descriptor
// C$, the companion object, has too. The object's method does the work, and
// counts. With Companions, it leaves out only the apply that the Scala
// compiler writes in a case class's companion object: an apply in C$ that
// takes what a constructor of C takes and returns a C (a hand-written apply
// with that signature too). Methods may then be left out, for any name.
type IgnoreRule struct {
	Classes    string `yaml:"classes"`
	Methods    string `yaml:"methods,omitempty"`
	Forwarders bool   `yaml:"forwarders,omitempty"`
	Companions bool   `yaml:"companions,omitempty"`
	Reason     string `yaml:"reason"`
}

type compiledRule struct {
	classes, methods       *regexp.Regexp
	forwarders, companions bool
}

// matches says whether m's class and name match the rule.
func (r compiledRule) matches(m Method) bool {
	return r.classes.MatchString(m.Class) && r.methods.MatchString(m.Name)
}

// compileRule compiles a class glob and a method regular expression; with
// anyName, an empty one matches every name. Its errors name the field.
func compileRule(classes, methods string, anyName bool) (compiledRule, error) {
	cls, err := globRegexp(classes)
	if err != nil {
		return compiledRule{}, fmt.Errorf("classes: %w", err)
	}
	if methods == "" {
		if !anyName {
			return compiledRule{}, errors.New("methods: give a regular expression")
		}
		methods = ".*"
	}
	meth, err := regexp.Compile("^(?:" + methods + ")$")
	if err != nil {
		return compiledRule{}, fmt.Errorf("methods: %w", err)
	}
	return compiledRule{classes: cls, methods: meth}, nil
}

// Outcomes a triage entry can have.
const (
	OutcomeCase     = "case"     // behaviour the suite misses: Ref names the case or ticket to add it in
	OutcomeLeftover = "leftover" // code with no effect: Ref names the issue or the list in this repository that has it
	OutcomeExcluded = "excluded" // left out of the suite: Reason says why
)

// Entry is one unreached method's triage, or a group's: Classes, a class
// glob as ignore rules take, and Methods, a regular expression over the
// method names (every name when empty), give one outcome to every unreached
// method they match that no single entry claims. The first group that
// matches a method claims it.
type Entry struct {
	Class   string `yaml:"class,omitempty"`
	Method  string `yaml:"method,omitempty"`
	Desc    string `yaml:"desc,omitempty"` // only when the name is overloaded
	Classes string `yaml:"classes,omitempty"`
	Methods string `yaml:"methods,omitempty"`
	Outcome string `yaml:"outcome"`
	Ref     string `yaml:"ref,omitempty"`
	Reason  string `yaml:"reason,omitempty"`
	Note    string `yaml:"note,omitempty"`
}

func (e Entry) id() string {
	switch {
	case e.Classes != "" && e.Methods != "":
		return e.Classes + " " + e.Methods
	case e.Classes != "":
		return e.Classes
	case e.Desc != "":
		return e.Class + "#" + e.Method + e.Desc
	}
	return e.Class + "#" + e.Method
}

// outcomeProblem says what an entry's outcome lacks, or "".
func outcomeProblem(e Entry) string {
	switch e.Outcome {
	case OutcomeCase, OutcomeLeftover:
		if strings.TrimSpace(e.Ref) == "" {
			return "a " + e.Outcome + " needs ref"
		}
	case OutcomeExcluded:
		if strings.TrimSpace(e.Reason) == "" {
			return "excluded needs reason"
		}
	default:
		return fmt.Sprintf("outcome %q isn't one of case, leftover, excluded", e.Outcome)
	}
	return ""
}

type compiledGroup struct {
	entry int // its index in Methods
	compiledRule
}

// LoadConfig reads a triage file, refusing unknown keys, and checks it on
// its own; Summarize checks it against a report.
func LoadConfig(name string) (*Config, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	dec := yaml.NewDecoder(strings.NewReader(string(data)))
	dec.KnownFields(true)
	var c Config
	if err := dec.Decode(&c); err != nil && !errors.Is(err, io.EOF) {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	var probs []string
	if len(c.Scope) == 0 {
		probs = append(probs, "scope: name at least one package")
	}
	for i, r := range c.Ignore {
		where := fmt.Sprintf("ignore[%d]", i)
		rule, err := compileRule(r.Classes, r.Methods, r.Forwarders || r.Companions)
		if err != nil {
			probs = append(probs, fmt.Sprintf("%s.%v", where, err))
			continue
		}
		if strings.TrimSpace(r.Reason) == "" {
			probs = append(probs, where+".reason: say why these methods don't count")
		}
		rule.forwarders, rule.companions = r.Forwarders, r.Companions
		c.ignore = append(c.ignore, rule)
	}
	for i, e := range c.Methods {
		where := fmt.Sprintf("methods[%d] (%s)", i, e.id())
		switch {
		case e.Classes != "" && (e.Class != "" || e.Method != "" || e.Desc != ""):
			probs = append(probs, where+": give class and method, or classes for a group, not both")
			continue
		case e.Classes != "":
			rule, err := compileRule(e.Classes, e.Methods, true)
			if err != nil {
				probs = append(probs, fmt.Sprintf("%s: %v", where, err))
				continue
			}
			c.groups = append(c.groups, compiledGroup{i, rule})
		case e.Methods != "":
			probs = append(probs, where+": methods is a group's: give classes, or method for one method")
			continue
		case e.Class == "" || e.Method == "":
			probs = append(probs, fmt.Sprintf("methods[%d]: give class and method, or classes for a group", i))
			continue
		}
		if p := outcomeProblem(e); p != "" {
			probs = append(probs, where+": "+p)
		}
	}
	if len(probs) > 0 {
		return nil, fmt.Errorf("%s:\n  %s", name, strings.Join(probs, "\n  "))
	}
	return &c, nil
}

// CheckRefs checks the refs that name a file in the suite, a path with a
// slash such as cases/end/markers/chapter-break.yaml or
// coverage/leftovers.md#user2-model, against the suite directory root: the
// file must exist, and a #fragment in a Markdown file must be one of its
// headings' anchors, made as GitHub makes them. Other refs, such as URLs,
// are left alone.
func CheckRefs(cfg *Config, root string) []string {
	var probs []string
	anchors := map[string]map[string]bool{}
	for i, e := range cfg.Methods {
		ref := strings.TrimSpace(e.Ref)
		if strings.Contains(ref, "://") || !strings.Contains(ref, "/") {
			continue
		}
		where := fmt.Sprintf("methods[%d] (%s): ref %s", i, e.id(), ref)
		file, frag, _ := strings.Cut(ref, "#")
		path := filepath.Join(root, filepath.FromSlash(file))
		if _, err := os.Stat(path); err != nil {
			probs = append(probs, where+": no such file in the suite")
			continue
		}
		if frag == "" || !strings.HasSuffix(file, ".md") {
			continue
		}
		if anchors[file] == nil {
			a, err := markdownAnchors(path)
			if err != nil {
				probs = append(probs, fmt.Sprintf("%s: %v", where, err))
				continue
			}
			anchors[file] = a
		}
		if !anchors[file][frag] {
			probs = append(probs, where+": no such heading")
		}
	}
	return probs
}

// markdownAnchors returns the anchors GitHub gives a Markdown file's ATX
// headings (# to ######, up to three spaces in, a closing run of # left
// out), outside ``` and ~~~ fences: lower case, without punctuation,
// spaces as hyphens, and -1, -2 and so on after a repeat (one no other
// heading has). It takes a heading's text as written, so a link, inline
// HTML or _emphasis_ in it gives another anchor than GitHub's, and it
// doesn't see a heading underlined with === or ---.
func markdownAnchors(path string) (map[string]bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	anchors := map[string]bool{}
	seen := map[string]int{} // how many repeats of an anchor so far
	fence := ""              // the open fence's run of ` or ~
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if indent := len(line) - len(strings.TrimLeft(line, " ")); indent > 3 {
			continue
		}
		line = strings.TrimLeft(line, " ")
		run := fenceRun(line)
		if fence != "" {
			// Only a run of the same mark, at least as long, with nothing
			// after it, closes a fence.
			if len(run) >= len(fence) && run[0] == fence[0] && strings.TrimSpace(line[len(run):]) == "" {
				fence = ""
			}
			continue
		}
		// A ``` run with a ` after it starts no fence.
		if run != "" && (run[0] == '~' || !strings.Contains(line[len(run):], "`")) {
			fence = run
			continue
		}
		text := strings.TrimLeft(line, "#")
		level := len(line) - len(text)
		if level == 0 || level > 6 || (text != "" && text[0] != ' ' && text[0] != '\t') {
			continue
		}
		text = strings.TrimSpace(text)
		if t := strings.TrimRight(text, "#"); t != text && (t == "" || strings.HasSuffix(t, " ")) {
			text = strings.TrimSpace(t) // a closing run of #
		}
		var b strings.Builder
		for _, r := range strings.ToLower(text) {
			switch {
			case r == ' ':
				b.WriteRune('-')
			case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r):
				b.WriteRune(r)
			}
		}
		// A repeat gets the next -n no earlier heading has, as on GitHub:
		// # A, # A and # A-1 are a, a-1 and a-1-1.
		a := b.String()
		for base := a; anchors[a]; {
			seen[base]++
			a = fmt.Sprintf("%s-%d", base, seen[base])
		}
		anchors[a] = true
	}
	return anchors, nil
}

// fenceRun returns the run of three or more ` or ~ a line starts with, or
// "".
func fenceRun(line string) string {
	if line == "" || (line[0] != '`' && line[0] != '~') {
		return ""
	}
	n := len(line) - len(strings.TrimLeft(line, line[:1]))
	if n < 3 {
		return ""
	}
	return line[:n]
}

// globRegexp turns a class glob into an anchored regular expression.
func globRegexp(glob string) (*regexp.Regexp, error) {
	if glob == "" {
		return nil, errors.New("give a class glob")
	}
	var b strings.Builder
	b.WriteString("^")
	inBraces := false
	for i := 0; i < len(glob); i++ {
		switch {
		case strings.HasPrefix(glob[i:], "**"):
			b.WriteString(".*")
			i++
		case glob[i] == '*':
			b.WriteString(`[^.]*`)
		case glob[i] == '{' && !inBraces:
			b.WriteString("(?:")
			inBraces = true
		case glob[i] == ',' && inBraces:
			b.WriteString("|")
		case glob[i] == '}' && inBraces:
			b.WriteString(")")
			inBraces = false
		case glob[i] == '{' || glob[i] == '}':
			return nil, fmt.Errorf("%q: braces don't nest or pair", glob)
		default:
			b.WriteString(regexp.QuoteMeta(glob[i : i+1]))
		}
	}
	if inBraces {
		return nil, fmt.Errorf("%q: a { isn't closed", glob)
	}
	b.WriteString("$")
	return regexp.Compile(b.String())
}

func (c *Config) inScope(pkg string) bool {
	for _, s := range c.Scope {
		if pkg == s || strings.HasPrefix(pkg, s+".") {
			return true
		}
	}
	return false
}

// ignored says whether an ignore rule leaves m out.
func (c *Config) ignored(m Method, x scalaIndex) bool {
	for _, r := range c.ignore {
		if !r.matches(m) {
			continue
		}
		if (r.forwarders || r.companions) &&
			!(r.forwarders && x.forwarder(m) || r.companions && x.companionApply(m)) {
			continue
		}
		return true
	}
	return false
}

// scalaIndex holds what the forwarder and companion rules compare a method
// with: the companion objects' methods (Class$#name+desc) and the
// constructors (Class#desc).
type scalaIndex struct {
	modules, constructors map[string]bool
}

func newScalaIndex(methods []Method) scalaIndex {
	x := scalaIndex{map[string]bool{}, map[string]bool{}}
	for _, m := range methods {
		switch {
		case strings.HasSuffix(m.Class, "$"):
			x.modules[m.Class+"#"+m.Name+m.Desc] = true
		case m.Name == "<init>":
			x.constructors[m.Class+"#"+m.Desc] = true
		}
	}
	return x
}

// forwarder says whether m is a Scala static forwarder: a method of class C
// with no line whose name and descriptor C$ has too.
func (x scalaIndex) forwarder(m Method) bool {
	return m.Line == 0 && x.modules[m.Class+"$#"+m.Name+m.Desc]
}

// companionApply says whether m is an apply in C$ that takes what a
// constructor of C takes and returns a C.
func (x scalaIndex) companionApply(m Method) bool {
	class, ok := strings.CutSuffix(m.Class, "$")
	if !ok || m.Name != "apply" {
		return false
	}
	params, ok := strings.CutSuffix(m.Desc, ")L"+strings.ReplaceAll(class, ".", "/")+";")
	return ok && x.constructors[class+"#"+params+")V"]
}

// Row is one package's numbers, or the total.
type Row struct {
	Package   string
	Methods   Counter
	Lines     Counter
	Branches  Counter
	Triaged   map[string]int // unreached methods by outcome
	Untriaged int
}

// Summary is a report seen through a triage file.
type Summary struct {
	Packages  []Row
	Total     Row
	Ignored   int
	Untriaged []Method // unreached methods with no entry
	Stale     []string // entries for methods the suite now reaches
	Idle      []string // groups that claim no unreached method
	// Reached holds, per package, the reached methods by ID relative to the
	// package (Class#name, with the desc only for an overloaded name), for
	// the baseline.
	Reached map[string][]string

	// reached holds every kept method by full ID with its desc, and each
	// kept name by full ID without: whether this run reached it, or any of
	// the name's overloads.
	reached map[string]bool
	// members holds, for the methods the compiler numbers (see
	// numberedKey), by the ID they're counted under, how many of them this
	// run has and how many it reached.
	members map[string]counted
	// present holds the packages the report has a method in, in scope or
	// not, ignored or not.
	present map[string]bool
	// inScope says whether the triage file has a package in scope.
	inScope func(pkg string) bool
}

// counted is how many of the methods counted under one ID (see
// numberedKey) a run has, and reached.
type counted struct{ has, reached int }

// Summarize keeps the methods in scope and not ignored, counts them and
// their branches per package, and matches the triage entries with the
// unreached ones. A package's lines are JaCoCo's count for it: all its
// code, generated methods too, with a line two methods share counted once.
// It returns the problems with the triage file: a scope entry the report
// has no package in, an entry that names no method in scope, an overloaded
// name without desc, an entry for an ignored method, an entry given twice,
// and a group that matches no method in scope.
func Summarize(rep *Report, cfg *Config) (*Summary, []string) {
	type key struct{ class, name string }
	byName := map[key][]Method{}
	var kept []Method
	s := &Summary{Reached: map[string][]string{}, reached: map[string]bool{}, members: map[string]counted{}, present: map[string]bool{}, inScope: cfg.inScope}
	ignoredIDs := map[key]bool{}
	ignoredFull := map[string]bool{} // method ID with desc
	x := newScalaIndex(rep.Methods)
	for _, m := range rep.Methods {
		s.present[m.Package] = true
		if !cfg.inScope(m.Package) {
			continue
		}
		if cfg.ignored(m, x) {
			s.Ignored++
			ignoredIDs[key{m.Class, m.Name}] = true
			ignoredFull[m.ID(true)] = true
			continue
		}
		kept = append(kept, m)
		byName[key{m.Class, m.Name}] = append(byName[key{m.Class, m.Name}], m)
	}
	var probs []string
	for _, sc := range cfg.Scope {
		found := false
		for pkg := range rep.Lines {
			found = found || pkg == sc || strings.HasPrefix(pkg, sc+".")
		}
		for i := 0; i < len(rep.Methods) && !found; i++ {
			pkg := rep.Methods[i].Package
			found = pkg == sc || strings.HasPrefix(pkg, sc+".")
		}
		if !found {
			probs = append(probs, "scope: the report has no package in "+sc)
		}
	}
	// Each entry claims one method, or all of a name's overloads when the
	// name isn't overloaded, and no method is claimed twice.
	triage := map[string]string{}  // method ID with desc -> outcome
	claimed := map[string]string{} // method ID with desc -> the entry that claims it
	for _, e := range cfg.Methods {
		if e.Classes != "" {
			continue // a group, below
		}
		ms := byName[key{e.Class, e.Method}]
		switch {
		case e.Desc != "" && ignoredFull[e.Class+"#"+e.Method+e.Desc]:
			probs = append(probs, e.id()+": an ignore rule already leaves this method out")
			continue
		case len(ms) == 0 && ignoredIDs[key{e.Class, e.Method}]:
			probs = append(probs, e.id()+": an ignore rule already leaves this method out")
			continue
		case len(ms) == 0:
			probs = append(probs, e.id()+": no such method in scope in the report")
			continue
		case e.Desc == "" && len(ms) > 1:
			probs = append(probs, e.id()+": the name is overloaded; give desc")
			continue
		}
		matched := false
		for _, m := range ms {
			if e.Desc != "" && m.Desc != e.Desc {
				continue
			}
			matched = true
			if by, ok := claimed[m.ID(true)]; ok {
				probs = append(probs, e.id()+": "+m.ID(true)+" is claimed by an earlier entry too, "+by)
				continue
			}
			claimed[m.ID(true)] = e.id()
			if m.Reached {
				s.Stale = append(s.Stale, e.id())
				continue
			}
			triage[m.ID(true)] = e.Outcome
		}
		if !matched {
			probs = append(probs, e.id()+": no overload has this desc")
		}
	}
	// Then the groups, in order: the first that matches an unreached method
	// no entry claims, claims it. A group that matches no kept method at all
	// is a problem (a misspelt glob, say); one that matches some but claims
	// none is idle.
	matchedAny := make([]bool, len(cfg.groups))
	claims := make([]int, len(cfg.groups))
	for _, m := range kept {
		_, taken := claimed[m.ID(true)]
		for gi, g := range cfg.groups {
			if !g.matches(m) {
				continue
			}
			matchedAny[gi] = true
			if m.Reached || taken {
				continue
			}
			e := cfg.Methods[g.entry]
			claimed[m.ID(true)] = e.id()
			triage[m.ID(true)] = e.Outcome
			claims[gi]++
			taken = true
		}
	}
	for gi, g := range cfg.groups {
		id := cfg.Methods[g.entry].id()
		switch {
		case !matchedAny[gi]:
			probs = append(probs, id+": the group matches no method in scope that an ignore rule leaves in")
		case claims[gi] == 0:
			s.Idle = append(s.Idle, id)
		}
	}
	rows := map[string]*Row{}
	for _, m := range kept {
		r := rows[m.Package]
		if r == nil {
			r = &Row{Package: m.Package, Lines: rep.Lines[m.Package], Triaged: map[string]int{}}
			rows[m.Package] = r
		}
		overloaded := len(byName[key{m.Class, m.Name}]) > 1
		s.reached[m.ID(true)] = m.Reached
		s.reached[m.ID(false)] = s.reached[m.ID(false)] || m.Reached
		if key, ok := numberedKey(m.ID(false)); ok {
			c := s.members[key]
			c.has++
			if m.Reached {
				c.reached++
			}
			s.members[key] = c
		}
		if m.Reached {
			r.Methods.Covered++
			s.Reached[m.Package] = append(s.Reached[m.Package], strings.TrimPrefix(m.ID(overloaded), m.Package+"."))
		} else {
			r.Methods.Missed++
			if o, ok := triage[m.ID(true)]; ok {
				r.Triaged[o]++
			} else {
				r.Untriaged++
				s.Untriaged = append(s.Untriaged, m)
			}
		}
		r.Branches.add(m.Branches)
	}
	// A package whose methods are all ignored still has its lines.
	for pkg, l := range rep.Lines {
		if rows[pkg] == nil && l.Total() > 0 && cfg.inScope(pkg) {
			rows[pkg] = &Row{Package: pkg, Lines: l, Triaged: map[string]int{}}
		}
	}
	if len(kept) == 0 {
		probs = append(probs, "the report has no method in scope that an ignore rule leaves in: check scope")
	}
	s.Total = Row{Package: "total", Triaged: map[string]int{}}
	for _, r := range rows {
		s.Packages = append(s.Packages, *r)
		s.Total.Methods.add(r.Methods)
		s.Total.Lines.add(r.Lines)
		s.Total.Branches.add(r.Branches)
		s.Total.Untriaged += r.Untriaged
		for o, n := range r.Triaged {
			s.Total.Triaged[o] += n
		}
	}
	sort.Slice(s.Packages, func(i, j int) bool { return s.Packages[i].Package < s.Packages[j].Package })
	sort.Slice(s.Untriaged, func(i, j int) bool {
		a, b := s.Untriaged[i], s.Untriaged[j]
		if a.Class != b.Class {
			return a.Class < b.Class
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.Desc < b.Desc
	})
	sort.Strings(s.Stale)
	for _, ids := range s.Reached {
		sort.Strings(ids)
	}
	return s, probs
}

// Baseline is the numbers a later run is compared with.
type Baseline struct {
	Tool     string            `json:"tool"`
	Scope    []string          `json:"scope"`
	Packages map[string]Totals `json:"packages"`
	Total    Totals            `json:"total"`
}

// Totals are one package's counters, or the whole scope's, and a package's
// reached methods (Summary.Reached), which a later run is checked against.
type Totals struct {
	Methods  Counter  `json:"methods"`
	Lines    Counter  `json:"lines"`
	Branches Counter  `json:"branches"`
	Reached  []string `json:"reached,omitempty"`
}

// Tool names what measured, for the baseline.
const Tool = "jacoco 0.8.13"

// Baseline returns s's numbers and reached methods as a baseline. A package
// with no method left in it (all ignored) has nothing to compare, and is
// left out.
func (s *Summary) Baseline(scope []string) Baseline {
	b := Baseline{Tool: Tool, Scope: scope, Packages: map[string]Totals{},
		Total: Totals{Methods: s.Total.Methods, Lines: s.Total.Lines, Branches: s.Total.Branches}}
	for _, r := range s.Packages {
		if r.Methods.Total() == 0 {
			continue
		}
		b.Packages[r.Package] = Totals{Methods: r.Methods, Lines: r.Lines, Branches: r.Branches, Reached: s.Reached[r.Package]}
	}
	return b
}

// LoadBaseline reads a baseline file.
func LoadBaseline(name string) (*Baseline, error) {
	data, err := os.ReadFile(name)
	if err != nil {
		return nil, err
	}
	dec := json.NewDecoder(strings.NewReader(string(data)))
	dec.DisallowUnknownFields()
	var b Baseline
	if err := dec.Decode(&b); err != nil {
		return nil, fmt.Errorf("%s: %w", name, err)
	}
	return &b, nil
}

// WriteBaseline writes b as indented JSON, with <init> and the like as
// they are.
func WriteBaseline(w io.Writer, b Baseline) error {
	enc := json.NewEncoder(w)
	enc.SetIndent("", "  ")
	enc.SetEscapeHTML(false)
	return enc.Encode(b)
}

// Compare returns the methods the baseline reached that this run has, in
// scope and not ignored, but doesn't reach, by full ID, sorted. A method
// gone from the code, renamed, now ignored or out of scope isn't one; nor
// is a method added since, reached or not. A name overloaded since counts
// when none of its overloads is reached.
//
// A package in scope that the report has no method in at all is lost
// whole: that's more often a run that measured less (classes left out of
// the report, say) than a package deleted from the code, and when it was
// deleted, a new baseline says so.
//
// The compiler numbers a member's closures and lambdas, and anonymous
// classes, in the order they come in the source, so adding or removing one
// renumbers those after it: they are compared by how many of them the run
// reaches (see numberedKey). When it reaches fewer than the baseline did
// (or than it has, if it has fewer now), that many of the baseline's are
// lost, named from those it doesn't reach now (or no longer has under that
// number). The price is that one no longer reached while another starts
// being reached, in the same member or among the same class's anonymous
// classes, goes unseen.
func Compare(b *Baseline, s *Summary) []string {
	var lost []string
	numberedIDs := map[string][]string{}
	for pkg, t := range b.Packages {
		for _, id := range t.Reached {
			full := pkg + "." + id
			if !s.present[pkg] {
				if s.inScope == nil || s.inScope(pkg) { // nil: a Summary not from Summarize
					lost = append(lost, full)
				}
				continue
			}
			if key, ok := numberedKey(full); ok {
				numberedIDs[key] = append(numberedIDs[key], full)
				continue
			}
			if reached, ok := s.reached[full]; ok && !reached {
				lost = append(lost, full)
			}
		}
	}
	for key, ids := range numberedIDs {
		c := s.members[key] // none if they are all gone
		drop := min(len(ids), c.has) - c.reached
		if drop <= 0 {
			continue
		}
		var gone []string
		for _, full := range ids {
			if !s.reached[full] {
				gone = append(gone, full)
			}
		}
		sort.Strings(gone)
		// Fewer are reached than the baseline's, so at least that many of
		// the baseline's aren't reached under their numbers.
		lost = append(lost, gone[:min(drop, len(gone))]...)
	}
	sort.Strings(lost)
	return lost
}

// numbered says whether name is one ResolveClosures gives a member's
// Groovy closures (name{}), Java lambdas (name->) or Scala anonymous
// functions (name=>), which it numbers in line order as their desc, {n}.
func numbered(name string) bool {
	return strings.HasSuffix(name, "{}") || strings.HasSuffix(name, "->") || strings.HasSuffix(name, "=>")
}

// anonNumber is the compiler's number in an anonymous class's name: the 1
// of Outer$1 (Java), Outer$$anon$1 and Outer$$anonfun$name$1 (Scala).
var anonNumber = regexp.MustCompile(`\$\d+\b`)

// numberedKey returns the ID a method is counted under when the compiler
// numbers it, from its full ID with or without desc, and whether it does:
// a numbered closure or lambda is counted under its member's ID
// (Class#name{}, without the {n}), and a method of an anonymous class
// under its name with each class number as N (Outer$N#run).
func numberedKey(full string) (string, bool) {
	class, name, ok := strings.Cut(full, "#")
	if !ok {
		return "", false
	}
	if i := strings.IndexByte(name, '('); i >= 0 {
		name = name[:i] // a JVM desc
	} else if i := strings.LastIndexByte(name, '{'); i > 0 && numbered(name[:i]) {
		name = name[:i] // a closure's {n}
	}
	anon := anonNumber.ReplaceAllLiteralString(class, "$N")
	if anon == class && !numbered(name) {
		return "", false
	}
	return anon + "#" + name, true
}

// Mismatch says how a baseline was measured differently from this run:
// by another tool, or over another scope, so its numbers compare loosely.
// It is "" when they match.
func (b *Baseline) Mismatch(cfg *Config) string {
	listed := false
	for _, t := range b.Packages {
		listed = listed || len(t.Reached) > 0
	}
	if !listed {
		return "the baseline lists no reached methods, so no method can fall below it"
	}
	if b.Tool != Tool {
		return fmt.Sprintf("the baseline was measured with %s, this run with %s", b.Tool, Tool)
	}
	was, now := append([]string{}, b.Scope...), append([]string{}, cfg.Scope...)
	sort.Strings(was)
	sort.Strings(now)
	if strings.Join(was, ",") != strings.Join(now, ",") {
		return fmt.Sprintf("the baseline's scope is %s, the triage file's %s", strings.Join(was, ", "), strings.Join(now, ", "))
	}
	return ""
}

// errWriter keeps the first error of a series of writes, and skips the
// writes after it.
type errWriter struct {
	w   io.Writer
	err error
}

func (e *errWriter) printf(format string, args ...any) {
	if e.err == nil {
		_, e.err = fmt.Fprintf(e.w, format, args...)
	}
}

// WriteMarkdown writes the summary for a job summary: one row per package,
// then the triage file's problems, the methods the baseline reached that
// the run doesn't (lost, of which allowance may be), and the stale entries
// and idle groups, if any.
func WriteMarkdown(out io.Writer, s *Summary, problems, lost []string, allowance int, baseline bool) error {
	w := &errWriter{w: out}
	w.printf("# bbb-web coverage\n\n")
	w.printf("The suite reached %s of the methods in scope and %s of their branches, and %s of the lines in their packages (JaCoCo's count, generated code included).\n\n",
		pct(s.Total.Methods), pct(s.Total.Branches), pct(s.Total.Lines))
	w.printf("- Methods not reached: %d (triaged: %d; untriaged: %d)\n- Methods ignored (generated, or not measured the same way twice): %d\n\n",
		s.Total.Methods.Missed, s.Total.Methods.Missed-s.Total.Untriaged, s.Total.Untriaged, s.Ignored)
	w.printf("| Package | Methods | Lines | Branches | Untriaged |\n|---|---|---|---|---|\n")
	for _, r := range append(append([]Row{}, s.Packages...), s.Total) {
		name := "`" + r.Package + "`"
		if r.Package == "total" {
			name = "**Total**"
		}
		w.printf("| %s | %s | %s | %s | %d |\n", name, frac(r.Methods), frac(r.Lines), frac(r.Branches), r.Untriaged)
	}
	if len(problems) > 0 {
		w.printf("\n## The triage file doesn't fit the report\n\n")
		for _, p := range problems {
			w.printf("- %s\n", p)
		}
	}
	switch {
	case len(lost) > 0:
		w.printf("\n## Reached in the baseline, not now\n\n%d method(s); the allowance is %d.\n\n", len(lost), allowance)
		for _, id := range lost {
			w.printf("- `%s`\n", id)
		}
	case baseline:
		w.printf("\nThe run reaches every method the baseline reached.\n")
	}
	if len(s.Stale) > 0 {
		w.printf("\n## Triage entries for methods the suite now reaches\n\n")
		for _, id := range s.Stale {
			w.printf("- `%s`\n", id)
		}
	}
	if len(s.Idle) > 0 {
		w.printf("\n## Triage groups that claim no unreached method\n\n")
		for _, id := range s.Idle {
			w.printf("- `%s`\n", id)
		}
	}
	return w.err
}

// WriteUntriaged lists the unreached methods with no triage entry, one per
// line: class, name, descriptor and first line.
func WriteUntriaged(out io.Writer, s *Summary) error {
	w := &errWriter{w: out}
	for _, m := range s.Untriaged {
		w.printf("%s#%s%s line %d\n", m.Class, m.Name, m.Desc, m.Line)
	}
	return w.err
}

// pct and frac print an empty counter's share as n/a: there is nothing to
// reach, so 100% would claim too much.
func pct(c Counter) string {
	if c.Total() == 0 {
		return "n/a"
	}
	return fmt.Sprintf("%.1f%%", c.Percent())
}

func frac(c Counter) string {
	return fmt.Sprintf("%d/%d (%s)", c.Covered, c.Total(), pct(c))
}
