package coverage

import (
	"bytes"
	"errors"
	"flag"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"sort"
	"strings"
	"testing"
)

var update = flag.Bool("update", false, "rewrite the golden files")

func load(t *testing.T) (*Report, *Config) {
	t.Helper()
	f, err := os.Open("testdata/jacoco.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rep, err := ParseXML(f)
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig("testdata/triage.yaml")
	if err != nil {
		t.Fatal(err)
	}
	return rep, cfg
}

func TestParseXML(t *testing.T) {
	rep, _ := load(t)
	if rep.Name != "bbb-web" || len(rep.Methods) != 9 {
		t.Fatalf("name %q, %d methods", rep.Name, len(rep.Methods))
	}
	m := rep.Methods[0]
	if m.Class != "org.bigbluebutton.api.MeetingService" || m.Package != "org.bigbluebutton.api" || m.Name != "createMeeting" ||
		!m.Reached || m.Branches != (Counter{3, 1}) || m.Line != 550 {
		t.Errorf("first method %+v", m)
	}
	// The package's own line counter; its source file's isn't added again.
	if l := rep.Lines["org.bigbluebutton.api"]; l != (Counter{9, 5}) {
		t.Errorf("api package lines %+v", l)
	}
	if rep.Methods[1].Reached {
		t.Error("endMeeting has METHOD covered 0, so it isn't reached")
	}
}

func TestSummarize(t *testing.T) {
	rep, cfg := load(t)
	s, probs := Summarize(rep, cfg)
	if len(probs) > 0 {
		t.Fatalf("problems: %v", probs)
	}
	// common2 is out of scope; Thing.copy is ignored.
	if len(s.Packages) != 3 || s.Ignored != 1 {
		t.Fatalf("%d packages, %d ignored", len(s.Packages), s.Ignored)
	}
	api := s.Packages[0]
	if api.Package != "org.bigbluebutton.api" || api.Methods != (Counter{1, 3}) || api.Untriaged != 1 ||
		api.Triaged[OutcomeCase] != 1 || api.Triaged[OutcomeExcluded] != 1 {
		t.Errorf("api row %+v", api)
	}
	if got := s.Untriaged; len(got) != 1 || got[0].ID(true) != "org.bigbluebutton.api.MeetingService#log(Ljava/lang/String;I)V" {
		t.Errorf("untriaged %+v", got)
	}
	// Lines are the packages' counters: the two log overloads share a
	// line, which counts once (their own counters add up to 2). Branches
	// are the kept methods'.
	if s.Total.Methods != (Counter{3, 4}) || s.Total.Lines != (Counter{90, 14}) || s.Total.Branches != (Counter{43, 8}) {
		t.Errorf("total %+v", s.Total)
	}
}

// A package whose methods are all ignored keeps its lines; a scope with no
// method left in it is a problem rather than 100%.
func TestIgnoredAndEmptyScope(t *testing.T) {
	rep, _ := load(t)
	data, err := os.ReadFile("testdata/triage.yaml")
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(t.TempDir(), "triage.yaml")
	all := strings.Replace(string(data), "ignore:\n", "ignore:\n  - {classes: \"org.bigbluebutton.api2.**\", methods: name, reason: r}\n", 1)
	if err := os.WriteFile(name, []byte(all), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	s, probs := Summarize(rep, cfg)
	if len(probs) > 0 || s.Ignored != 2 || len(s.Packages) != 3 {
		t.Fatalf("problems %v, %d ignored, %d packages", probs, s.Ignored, len(s.Packages))
	}
	if d := s.Packages[1]; d.Package != "org.bigbluebutton.api2.domain" || d.Methods != (Counter{}) || d.Lines != (Counter{1, 0}) {
		t.Errorf("api2.domain row %+v", d)
	}
	if s.Total.Lines != (Counter{90, 14}) {
		t.Errorf("total lines %+v", s.Total.Lines)
	}
	// Nothing to compare there, so the baseline leaves it out.
	if _, ok := s.Baseline(cfg.Scope).Packages["org.bigbluebutton.api2.domain"]; ok {
		t.Error("the baseline has a package with no method left in it")
	}
	cfg.Scope, cfg.Methods = []string{"org.bigbluebutton.nope"}, nil
	s, probs = Summarize(rep, cfg)
	if len(probs) != 2 || !strings.Contains(probs[0], "no package in org.bigbluebutton.nope") ||
		!strings.Contains(probs[1], "no method in scope") || s.Total.Methods.Total() != 0 {
		t.Errorf("empty scope: problems %v, total %+v", probs, s.Total.Methods)
	}
	// One misspelt entry among good ones is a problem too.
	cfg.Scope = []string{"org.bigbluebutton.api", "org.bigbluebutton.apii"}
	if _, probs := Summarize(rep, cfg); len(probs) != 1 || !strings.Contains(probs[0], "no package in org.bigbluebutton.apii") {
		t.Errorf("misspelt scope entry: problems %v", probs)
	}
}

func TestGroups(t *testing.T) {
	rep, cfg := load(t)
	cfg.Methods = []Entry{
		// A single entry claims first, whatever the groups say.
		{Class: "org.bigbluebutton.api.MeetingService", Method: "endMeeting", Outcome: OutcomeCase, Ref: "end.x"},
		// The first group that matches claims: the log overloads, without
		// their descs, and not the reached createMeeting.
		{Classes: "org.bigbluebutton.api.*", Methods: "log|createMeeting", Outcome: OutcomeExcluded, Reason: "logging"},
		{Classes: "org.bigbluebutton.**", Outcome: OutcomeLeftover, Ref: "leftovers.md#all"},
		// Matches only what earlier ones claim: idle.
		{Classes: "org.bigbluebutton.api.MeetingService", Methods: "log", Outcome: OutcomeExcluded, Reason: "again"},
		// Matches no kept method: an ignored one, then a misspelt class.
		{Classes: "org.bigbluebutton.api2.domain.Thing", Methods: "copy", Outcome: OutcomeExcluded, Reason: "x"},
		{Classes: "org.bigbluebutton.api.MeetingServise", Outcome: OutcomeExcluded, Reason: "x"},
	}
	if err := compileGroups(cfg); err != nil {
		t.Fatal(err)
	}
	s, probs := Summarize(rep, cfg)
	if len(probs) != 2 || !strings.Contains(probs[0], "api2.domain.Thing copy: the group matches no method") ||
		!strings.Contains(probs[1], "MeetingServise: the group matches no method") {
		t.Errorf("problems %q", probs)
	}
	if s.Total.Untriaged != 0 || s.Total.Triaged[OutcomeCase] != 1 || s.Total.Triaged[OutcomeExcluded] != 2 || s.Total.Triaged[OutcomeLeftover] != 1 {
		t.Errorf("untriaged %d, triaged %v", s.Total.Untriaged, s.Total.Triaged)
	}
	if !reflect.DeepEqual(s.Idle, []string{"org.bigbluebutton.api.MeetingService log"}) {
		t.Errorf("idle %q", s.Idle)
	}
}

// compileGroups compiles cfg's groups as LoadConfig does, for entries set
// in code.
func compileGroups(cfg *Config) error {
	cfg.groups = nil
	for i, e := range cfg.Methods {
		if e.Classes == "" {
			continue
		}
		rule, err := compileRule(e.Classes, e.Methods, true)
		if err != nil {
			return err
		}
		cfg.groups = append(cfg.groups, compiledGroup{i, rule})
	}
	return nil
}

// TestScalaRules checks the forwarder and companion rules: each leaves out
// only the methods of its kind among the ones its classes match.
func TestScalaRules(t *testing.T) {
	f, err := os.Open("testdata/scala.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rep, err := ParseXML(f)
	if err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(t.TempDir(), "triage.yaml")
	yaml := "scope: [org.bigbluebutton.api2]\nignore:\n" +
		"  - {classes: \"org.bigbluebutton.api2.**\", forwarders: true, reason: Scala static forwarders}\n" +
		"  - {classes: \"org.bigbluebutton.api2.**\", companions: true, reason: case class companions' apply}\n"
	if err := os.WriteFile(name, []byte(yaml), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	s, probs := Summarize(rep, cfg)
	if len(probs) > 0 || s.Ignored != 4 {
		t.Fatalf("problems %v, %d ignored, want three forwarders and Thing$'s apply", probs, s.Ignored)
	}
	var kept []string
	for _, ids := range s.Reached {
		kept = append(kept, ids...)
	}
	for _, m := range s.Untriaged {
		kept = append(kept, strings.TrimPrefix(m.ID(false), m.Package+"."))
	}
	sort.Strings(kept)
	want := []string{"MsgBuilder#helper", "MsgBuilder#onlyHere", "MsgBuilder$#build", "MsgBuilder$#buildOther", "MsgBuilder$#helper",
		"Other$#apply", "Thing#<init>", "Thing$#apply", "Thing$#make"}
	if !reflect.DeepEqual(kept, want) {
		t.Errorf("kept %q, want %q", kept, want)
	}
}

func TestTriageProblems(t *testing.T) {
	rep, cfg := load(t)
	cfg.Methods = append(cfg.Methods,
		Entry{Class: "org.bigbluebutton.api.MeetingService", Method: "endMeeting", Outcome: OutcomeCase, Ref: "x"}, // twice
		Entry{Class: "org.bigbluebutton.api.MeetingService", Method: "log", Outcome: OutcomeExcluded, Reason: "x"}, // overloaded
		Entry{Class: "org.bigbluebutton.api.Nope", Method: "x", Outcome: OutcomeExcluded, Reason: "x"},             // unknown
		Entry{Class: "org.bigbluebutton.api2.domain.Thing", Method: "copy", Outcome: OutcomeExcluded, Reason: "x"}, // ignored
		Entry{Class: "org.bigbluebutton.common2.msgs.Msg", Method: "apply", Outcome: OutcomeExcluded, Reason: "x"}, // out of scope
		Entry{Class: "org.bigbluebutton.api.MeetingService", Method: "log", Desc: "()V", Outcome: OutcomeExcluded, Reason: "x"},
		Entry{Class: "org.bigbluebutton.api.MeetingService", Method: "createMeeting", Outcome: OutcomeCase, Ref: "x"}, // reached
		// The same method again, now with its desc.
		Entry{Class: "org.bigbluebutton.api.MeetingService", Method: "endMeeting", Desc: "(Ljava/lang/String;)V", Outcome: OutcomeExcluded, Reason: "x"},
		// An ignored method named with its desc.
		Entry{Class: "org.bigbluebutton.api2.domain.Thing", Method: "copy", Desc: "()Lorg/bigbluebutton/api2/domain/Thing;", Outcome: OutcomeExcluded, Reason: "x"},
	)
	s, probs := Summarize(rep, cfg)
	want := []string{"claimed by an earlier entry", "overloaded; give desc", "Nope#x: no such method", "ignore rule", "Msg#apply: no such method",
		"no overload has this desc", "claimed by an earlier entry", "ignore rule"}
	if len(probs) != len(want) {
		t.Fatalf("problems %q", probs)
	}
	for i, w := range want {
		if !strings.Contains(probs[i], w) {
			t.Errorf("problem %d = %q, want %q", i, probs[i], w)
		}
	}
	if len(s.Stale) != 1 || !strings.HasSuffix(s.Stale[0], "#createMeeting") {
		t.Errorf("stale %v", s.Stale)
	}
}

func TestGlob(t *testing.T) {
	for _, tt := range []struct {
		glob, class string
		want        bool
	}{
		{"a.*", "a.B", true},
		{"a.*", "a.b.C", false},
		{"a.**", "a.b.C", true},
		{"a.**$", "a.b.C$", true},
		{"a.**$", "a.b.C", false},
		{"a.{B,C}*", "a.Cx", true},
		{"a.{B,C}*", "a.D", false},
		{"a.{B,C.D}", "a.C.D", true},
		{"a.{B,}", "a.", true},
		{"a.B{$,}", "a.B$", true},
		{"a.B{$,}", "a.B$1", false},
	} {
		re, err := globRegexp(tt.glob)
		if err != nil {
			t.Fatalf("%s: %v", tt.glob, err)
		}
		if got := re.MatchString(tt.class); got != tt.want {
			t.Errorf("%s matches %s: %v, want %v", tt.glob, tt.class, got, tt.want)
		}
	}
}

func TestCheckRefs(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "cases", "end"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(root, "coverage"), 0o755); err != nil {
		t.Fatal(err)
	}
	md := "# bbb-web code\n\n## User2 model\n\n```\n## Not a heading\n```\n\n## The `Prop2` classes!\n\n## User2 model\n\n#No space\n" +
		"\n### Closed ##\n\n   ## Indented\n\n~~~\n## Tilde fenced\n~~~\n\n    ## Code, four spaces in\n" +
		"\n````md\n```\n## Inside a longer fence\n```go\n~~~\n## Still inside\n````\n\n## After the fences\n" +
		"\n``` not `a` fence\n## After a run that opens no fence\n" +
		"\n## Again\n\n## Again\n\n## Again-1\n"
	for name, data := range map[string]string{"coverage/leftovers.md": md, "cases/end/x.yaml": "id: x\n"} {
		if err := os.WriteFile(filepath.Join(root, filepath.FromSlash(name)), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	refs := []string{
		"cases/end/x.yaml",                  // a case file
		"coverage/leftovers.md#user2-model", // a heading
		"coverage/leftovers.md#user2-model-1",
		"coverage/leftovers.md#the-prop2-classes",
		"https://github.com/bigbluebutton/bigbluebutton/issues/1", // a URL
		"T25",                                 // no slash: not a path
		"cases/end/y.yaml",                    // missing
		"coverage/leftovers.md#not-a-heading", // in a code block
		"coverage/leftovers.md#no-space",
		"cases/end/x.yaml#anchor",        // not Markdown: the fragment isn't checked
		"coverage/leftovers.md#closed",   // the closing # left out
		"coverage/leftovers.md#indented", // up to three spaces in
		"coverage/leftovers.md#tilde-fenced",
		"coverage/leftovers.md#code-four-spaces-in",
		"coverage/leftovers.md#inside-a-longer-fence", // a shorter run doesn't close it
		"coverage/leftovers.md#still-inside",          // nor does another mark, or a run with text after it
		"coverage/leftovers.md#after-the-fences",
		"coverage/leftovers.md#after-a-run-that-opens-no-fence",
		"coverage/leftovers.md#again-1-1", // the third: again-1 is the second's
	}
	cfg := &Config{}
	for _, r := range refs {
		cfg.Methods = append(cfg.Methods, Entry{Class: "a.B", Method: "m", Outcome: OutcomeCase, Ref: r})
	}
	got := strings.Join(CheckRefs(cfg, root), "\n")
	want := strings.Join([]string{
		"methods[6] (a.B#m): ref cases/end/y.yaml: no such file in the suite",
		"methods[7] (a.B#m): ref coverage/leftovers.md#not-a-heading: no such heading",
		"methods[8] (a.B#m): ref coverage/leftovers.md#no-space: no such heading",
		"methods[12] (a.B#m): ref coverage/leftovers.md#tilde-fenced: no such heading",
		"methods[13] (a.B#m): ref coverage/leftovers.md#code-four-spaces-in: no such heading",
		"methods[14] (a.B#m): ref coverage/leftovers.md#inside-a-longer-fence: no such heading",
		"methods[15] (a.B#m): ref coverage/leftovers.md#still-inside: no such heading",
	}, "\n")
	if got != want {
		t.Errorf("CheckRefs:\n%s\nwant:\n%s", got, want)
	}
}

func TestLoadConfigProblems(t *testing.T) {
	dir := t.TempDir()
	name := filepath.Join(dir, "triage.yaml")
	for _, tt := range []struct{ yaml, want string }{
		{"methods: []\n", "scope: name at least one package"},
		{"scope: [a]\nignore: [{classes: a, methods: '(', reason: r}]\n", "ignore[0].methods"},
		{"scope: [a]\nignore: [{classes: a, methods: x}]\n", "say why"},
		{"scope: [a]\nmethods: [{class: a.B, method: m, outcome: case}]\n", "needs ref"},
		{"scope: [a]\nmethods: [{class: a.B, method: m, outcome: excluded}]\n", "needs reason"},
		{"scope: [a]\nmethods: [{class: a.B, method: m, outcome: maybe}]\n", "isn't one of"},
		{"scope: [a]\nextra: 1\n", "not found"},
		{"scope: [a]\nmethods: [{classes: a.B, class: a.B, method: m, outcome: excluded, reason: r}]\n", "not both"},
		{"scope: [a]\nmethods: [{class: a.B, methods: m, outcome: excluded, reason: r}]\n", "methods is a group's"},
		{"scope: [a]\nmethods: [{classes: a.B, methods: '(', outcome: excluded, reason: r}]\n", "methods: error parsing"},
		{"scope: [a]\nmethods: [{classes: a.B, outcome: leftover}]\n", "a leftover needs ref"},
		{"scope: [a]\nignore: [{classes: a, forwarders: true}]\n", "say why"},
		{"scope: [a]\nignore: [{classes: 'a.{B,C', methods: x, reason: r}]\n", "isn't closed"},
		{"scope: [a]\nignore: [{classes: 'a.{B,{C}}', methods: x, reason: r}]\n", "don't nest"},
		{"scope: [a]\nmethods: [{classes: 'a.B}', outcome: excluded, reason: r}]\n", "classes: \"a.B}\""},
	} {
		if err := os.WriteFile(name, []byte(tt.yaml), 0o644); err != nil {
			t.Fatal(err)
		}
		if _, err := LoadConfig(name); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("%q: err %v, want %q", tt.yaml, err, tt.want)
		}
	}
}

func TestBaseline(t *testing.T) {
	rep, cfg := load(t)
	s, _ := Summarize(rep, cfg)
	var buf bytes.Buffer
	if err := WriteBaseline(&buf, s.Baseline(cfg.Scope)); err != nil {
		t.Fatal(err)
	}
	name := filepath.Join(t.TempDir(), "baseline.json")
	if err := os.WriteFile(name, buf.Bytes(), 0o644); err != nil {
		t.Fatal(err)
	}
	b, err := LoadBaseline(name)
	if err != nil {
		t.Fatal(err)
	}
	if got := b.Packages["org.bigbluebutton.api"].Reached; !reflect.DeepEqual(got, []string{"MeetingService#createMeeting"}) {
		t.Errorf("api's reached methods %q", got)
	}
	if lost := Compare(b, s); len(lost) != 0 {
		t.Errorf("a run compared with its own baseline lost %q", lost)
	}
	if why := b.Mismatch(cfg); why != "" {
		t.Errorf("mismatch %q", why)
	}
	// What counts: a method the baseline reached that the run has, in scope
	// and not ignored, but doesn't reach, and a name overloaded since when
	// none of its overloads is reached (log). A method gone from the code,
	// an ignored method and one out of scope don't. A package the report
	// has no method in at all is lost whole.
	b.Packages["org.bigbluebutton.api"] = Totals{Reached: []string{"MeetingService#createMeeting", "MeetingService#endMeeting",
		"MeetingService#gone", "MeetingService#log", "MeetingService#log(Ljava/lang/String;I)V"}}
	b.Packages["org.bigbluebutton.api2.domain"] = Totals{Reached: []string{"Thing#copy", "Thing#name"}}
	b.Packages["org.bigbluebutton.common2.msgs"] = Totals{Reached: []string{"Msg#apply"}}
	b.Packages["org.bigbluebutton.api.util"] = Totals{Reached: []string{"ParamsUtil#escapeHTMLTags", "ParamsUtil$1#run"}}
	want := []string{"org.bigbluebutton.api.MeetingService#endMeeting", "org.bigbluebutton.api.MeetingService#log",
		"org.bigbluebutton.api.MeetingService#log(Ljava/lang/String;I)V",
		"org.bigbluebutton.api.util.ParamsUtil#escapeHTMLTags", "org.bigbluebutton.api.util.ParamsUtil$1#run"}
	if lost := Compare(b, s); !reflect.DeepEqual(lost, want) {
		t.Errorf("lost %q, want %q", lost, want)
	}
	// So is everything in scope, from a report with no method in it.
	empty, _ := Summarize(&Report{}, cfg)
	if lost := Compare(b, empty); len(lost) != 10 || slices.Contains(lost, "org.bigbluebutton.common2.msgs.Msg#apply") {
		t.Errorf("an empty report lost %q, want the 10 in scope", lost)
	}
	delete(b.Packages, "org.bigbluebutton.api.util")
	if why := b.Mismatch(cfg); why != "" {
		t.Errorf("mismatch %q", why)
	}
	b.Scope = b.Scope[1:]
	if why := b.Mismatch(cfg); !strings.Contains(why, "scope") {
		t.Errorf("mismatch %q, want the scope", why)
	}
	// A baseline with no reached methods can't catch anything.
	if why := (&Baseline{Tool: Tool, Scope: cfg.Scope, Packages: map[string]Totals{"org.bigbluebutton.api": {}}}).Mismatch(cfg); !strings.Contains(why, "no reached methods") {
		t.Errorf("mismatch %q, want no reached methods", why)
	}
}

// TestCompareNumbered checks that a member's closures and lambdas, and a
// class's anonymous classes, which adding or removing one renumbers, are
// compared by how many of them are reached.
func TestCompareNumbered(t *testing.T) {
	name := filepath.Join(t.TempDir(), "triage.yaml")
	if err := os.WriteFile(name, []byte("scope: [org.bigbluebutton.web]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := LoadConfig(name)
	if err != nil {
		t.Fatal(err)
	}
	const class = "org.bigbluebutton.web.ApiController"
	m := func(name, desc string, reached bool) Method {
		return Method{Class: class, Package: "org.bigbluebutton.web", Name: name, Desc: desc, Reached: reached}
	}
	anon := func(n, name string, reached bool) Method {
		return Method{Class: class + "$" + n, Package: "org.bigbluebutton.web", Name: name, Desc: "()V", Reached: reached}
	}
	run := func(ms ...Method) *Summary {
		s, probs := Summarize(&Report{Methods: ms}, cfg)
		if len(probs) > 0 {
			t.Fatal(probs)
		}
		return s
	}
	b := run(m("create{}", "{1}", true), m("create{}", "{2}", true), m("end{}", "{1}", true), m("start->", "{1}", true),
		m("show", "()V", true)).Baseline(cfg.Scope)
	anons := run(anon("1", "run", true), anon("2", "run", true), anon("2", "close", true)).Baseline(cfg.Scope)
	for _, c := range []struct {
		name string
		now  *Summary
		want []string
	}{
		{"a closure added before the second",
			run(m("create{}", "{1}", true), m("create{}", "{2}", false), m("create{}", "{3}", true), m("end{}", "{1}", true), m("start->", "{1}", true), m("show", "()V", true)), nil},
		{"a second closure in a member that had one",
			run(m("create{}", "{1}", true), m("create{}", "{2}", true), m("end{}", "{1}", true), m("end{}", "{2}", false), m("start->", "{1}", true), m("show", "()V", true)), nil},
		{"the second no longer reached",
			run(m("create{}", "{1}", true), m("create{}", "{2}", false), m("end{}", "{1}", true), m("start->", "{1}", true), m("show", "()V", true)), []string{class + "#create{}{2}"}},
		{"one closure removed and the other no longer reached",
			run(m("create{}", "{1}", false), m("end{}", "{1}", true), m("start->", "{1}", true), m("show", "()V", true)), []string{class + "#create{}{1}"}},
		{"a lambda no longer reached, a member gone",
			run(m("start->", "{1}", false), m("show", "()V", false)), []string{class + "#show", class + "#start->"}},
	} {
		if lost := Compare(&b, c.now); !reflect.DeepEqual(lost, c.want) {
			t.Errorf("%s: lost %q, want %q", c.name, lost, c.want)
		}
	}
	for _, c := range []struct {
		name string
		now  *Summary
		want []string
	}{
		{"an anonymous class added before the second",
			run(anon("1", "run", true), anon("2", "run", false), anon("3", "run", true), anon("3", "close", true)), nil},
		{"the second's run no longer reached",
			run(anon("1", "run", true), anon("2", "run", false), anon("2", "close", true)), []string{class + "$2#run"}},
		{"the first removed, and the second's close no longer reached",
			run(anon("1", "run", true), anon("1", "close", false)), []string{class + "$2#close"}},
	} {
		if lost := Compare(&anons, c.now); !reflect.DeepEqual(lost, c.want) {
			t.Errorf("%s: lost %q, want %q", c.name, lost, c.want)
		}
	}
}

func TestNumberedKey(t *testing.T) {
	for _, c := range []struct{ id, want string }{
		{"a.C#create{}", "a.C#create{}"},
		{"a.C#create{}{2}", "a.C#create{}"},
		{"a.C#start->{1}", "a.C#start->"},
		{"a.C#build=>", "a.C#build=>"},
		{"a.C$1#run", "a.C$N#run"},
		{"a.C$$anon$2#message(Ljava/lang/String;)V", "a.C$$anon$N#message"},
		{"a.C$$anonfun$receive$1#applyOrElse", "a.C$$anonfun$receive$N#applyOrElse"},
		{"a.C$1$2#<init>", "a.C$N$N#<init>"},
		{"a.C#show", ""},
		{"a.C#show(I)V", ""},
		{"a.C$Inner#show", ""},
		{"a.C$1Local#show", ""},
	} {
		got, ok := numberedKey(c.id)
		if ok != (c.want != "") || got != c.want {
			t.Errorf("numberedKey(%q) = %q, %v; want %q", c.id, got, ok, c.want)
		}
	}
}

func TestMarkdown(t *testing.T) {
	rep, cfg := load(t)
	s, _ := Summarize(rep, cfg)
	b := s.Baseline(cfg.Scope)
	b.Packages["org.bigbluebutton.api"] = Totals{Reached: []string{"MeetingService#createMeeting", "MeetingService#endMeeting"}}
	s.Idle = []string{"org.bigbluebutton.api.* log"}
	var buf bytes.Buffer
	if err := WriteMarkdown(&buf, s, []string{"methods[3] (org.bigbluebutton.api.Gone#log): no such method in scope in the report"}, Compare(&b, s), 2, true); err != nil {
		t.Fatal(err)
	}
	buf.WriteString("\n---\n")
	if err := WriteUntriaged(&buf, s); err != nil {
		t.Fatal(err)
	}
	golden := "testdata/summary.md"
	if *update {
		if err := os.WriteFile(golden, buf.Bytes(), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	want, err := os.ReadFile(golden)
	if err != nil {
		t.Fatal(err)
	}
	if buf.String() != string(want) {
		t.Errorf("got:\n%s\nwant:\n%s", buf.String(), want)
	}
}

// failAfter accepts n bytes, then fails every write.
type failAfter struct{ n int }

func (f *failAfter) Write(p []byte) (int, error) {
	if len(p) > f.n {
		n := f.n
		f.n = 0
		return n, errors.New("disk full")
	}
	f.n -= len(p)
	return len(p), nil
}

func TestWriteErrors(t *testing.T) {
	rep, cfg := load(t)
	s, _ := Summarize(rep, cfg)
	// A failure at the first write and one part-way through both surface.
	for _, n := range []int{0, 100} {
		if err := WriteMarkdown(&failAfter{n}, s, nil, nil, 0, false); err == nil {
			t.Errorf("WriteMarkdown after %d bytes: no error", n)
		}
	}
	if err := WriteUntriaged(&failAfter{0}, s); err == nil {
		t.Error("WriteUntriaged: no error")
	}
}

func TestResolveClosures(t *testing.T) {
	f, err := os.Open("testdata/closures.xml")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	rep, err := ParseXML(f)
	if err != nil {
		t.Fatal(err)
	}
	if n := ResolveClosures(rep, []string{"testdata/nowhere", "testdata/src"}); n != 1 {
		t.Errorf("%d unresolved, want 1 (Lost.groovy isn't there)", n)
	}
	var got []string
	for _, m := range rep.Methods {
		got = append(got, m.ID(true))
	}
	want := []string{
		// A closure's constructor keeps its class's name.
		"org.bigbluebutton.web.controllers.DemoController$_closure1#<init>(Ljava/lang/Object;Ljava/lang/Object;)V",
		// The action and its nested closures, numbered in line order, then
		// on one line by the compiler's numbers as numbers (9 before 10).
		"org.bigbluebutton.web.controllers.DemoController#create{}{1}",
		"org.bigbluebutton.web.controllers.DemoController#create{}{3}",
		"org.bigbluebutton.web.controllers.DemoController#create{}{2}",
		"org.bigbluebutton.web.controllers.DemoController#create{}{5}",
		"org.bigbluebutton.web.controllers.DemoController#create{}{4}",
		// A static field's closure, placed by its line.
		"org.bigbluebutton.web.controllers.DemoController#mappings{}{1}",
		// A closure in a method carries the method's name.
		"org.bigbluebutton.web.controllers.DemoController#helper{}{1}",
		// After an empty class, a class whose first member is typed: a
		// closure field is placed at the class body's indent, not at a
		// local declaration's.
		"org.bigbluebutton.web.controllers.TypedController#helper{}{1}",
		"org.bigbluebutton.web.controllers.TypedController#create{}{1}",
		"org.bigbluebutton.web.controllers.Lost$_closure1#doCall()Ljava/lang/Object;",
		// A tab-indented file with CRLF line ends.
		"org.bigbluebutton.web.services.DemoService#deleteDirectory{}{1}",
		// Java lambdas and Scala functions, by member, line and number.
		"org.bigbluebutton.api.Svc#start->{2}",
		"org.bigbluebutton.api.Svc#start->{1}",
		"org.bigbluebutton.api.Svc#stop->{1}",
		"org.bigbluebutton.api.Svc#build=>{2}",
		"org.bigbluebutton.api.Svc#build=>{1}",
	}
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		t.Errorf("got:\n%s\nwant:\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	// A triage entry names a closure by member and number.
	cfg := &Config{Scope: []string{"org.bigbluebutton.web"}, Methods: []Entry{
		{Class: "org.bigbluebutton.web.controllers.DemoController", Method: "create{}", Desc: "{3}", Outcome: OutcomeExcluded, Reason: "x"},
		{Class: "org.bigbluebutton.web.controllers.DemoController", Method: "helper{}", Outcome: OutcomeExcluded, Reason: "x"},
	}}
	s, probs := Summarize(rep, cfg)
	if len(probs) > 0 || s.Total.Untriaged != 5 {
		t.Errorf("problems %v, %d untriaged (want create{}{4,5}, mappings{}, Lost and DemoService's)", probs, s.Total.Untriaged)
	}
}
