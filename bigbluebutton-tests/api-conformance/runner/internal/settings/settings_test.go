package settings

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

func TestParseProperties(t *testing.T) {
	p, err := ParseProperties(strings.NewReader("# a comment\n! another\n \t\f# indented\n\nalpha=1\nbeta=  two words  \r\nempty=\ngamma.x=a=b\n"))
	if err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(p.Keys, ","); got != "alpha,beta,empty,gamma.x" {
		t.Errorf("keys %s", got)
	}
	// Blanks before a value go, as in Java; blanks after it stay.
	for k, want := range map[string]string{"alpha": "1", "beta": "two words  ", "empty": "", "gamma.x": "a=b"} {
		if got := p.Values[k]; got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	// Escapes, as the userdata blocklist profiles use them.
	p, err = ParseProperties(strings.NewReader("a=x, ALL\\u0020\nb=b ,\\tc\\n\nc=C:\\\\dir\\:\\=\nd=\\u00e9\\\\\ne=\\uD83D\\ude00!\nf=\\\\ud83d\n# a comment ends \\\n# a comment in UTF-8: é\n"))
	if err != nil {
		t.Fatal(err)
	}
	for k, want := range map[string]string{"a": "x, ALL ", "b": "b ,\tc\n", "c": `C:\dir:=`, "d": `é\`, "e": "😀!", "f": `\ud83d`} {
		if got := p.Values[k]; got != want {
			t.Errorf("%s = %q, want %q", k, got, want)
		}
	}
	for _, tt := range []struct{ in, want string }{
		{"a=1\\\n  2\n", "continues the line"},     // a continuation
		{"a=1\\\\\\\n  2\n", "continues the line"}, // a continuation after an escaped backslash
		{"a=\\u12\n", "four hex digits"},
		{"a=\\u12zz\n", "four hex digits"},
		{"a=\\ud83d\n", "half of a UTF-16 pair"},
		{"a=\\ude00\\ud83d\n", "half of a UTF-16 pair"},
		{"a=\\ud83d\\u0041\n", "isn't followed by the second half"},
		{"a=\\ud83d\\u00\n", "four hex digits"},
		{"a=b\rc=d\n", "a carriage return inside the line"}, // Java: a=b and c=d
		{"# x\rc=d\n", "a carriage return inside the line"}, // Java: a comment and c=d
		{"a=caf\xc3\xa9\n", "a byte outside ASCII"},
		{"a=caf\xe9\n", "a byte outside ASCII"},
		{"a=1\na=2\n", "a is set twice"},   // a repeat
		{"a: 1\n", "not key=value"},        // another separator
		{"a 1\n", "not key=value"},         // another separator
		{"  a=1\n", "not key=value"},       // indented
		{"\v#hidden=2\n", "not key=value"}, // not a blank for Java, so a key
		{"\v\n", "not key=value"},
		{"a.b =1\n", "not key=value"}, // a blank before =
		{"1a=x\n", "not key=value"},   // not a key
		{"ok=1\nbad line\n", "line 2: not key=value"},
	} {
		if _, err := ParseProperties(strings.NewReader(tt.in)); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("ParseProperties(%q): %v, want %q", tt.in, err, tt.want)
		}
	}
}

func props(kv ...string) *Properties {
	p := &Properties{Values: map[string]string{}}
	for i := 0; i < len(kv); i += 2 {
		p.Keys = append(p.Keys, kv[i])
		p.Values[kv[i]] = kv[i+1]
	}
	return p
}

func str(s string) *string { return &s }

// goodTable passes Check against goodInputs; each test case below breaks it
// in one way.
func goodTable() *Table {
	return &Table{Settings: []Row{
		{Key: "dir", Default: str("/var/x"), Reader: "svc.dir", Outcome: OutcomePlumbing, Reason: "a directory"},
		{Key: "welcome", Default: str("hi"), Reader: "util.welcome", Effect: "the welcome text",
			Shipped: []string{"create.welcome"}, Other: []string{"create.welcome-alt"}},
		{Key: "layout", Default: str("custom"), Reader: "util.layout", Effect: "the layout",
			Shipped: []string{"create.layout"}, NoOther: "only passed on to akka-apps"},
		{Key: "unused", Default: str(""), Reader: "svc.unused", Outcome: OutcomeNoEffect, Ref: "coverage/leftovers.md#unread"},
		{Key: "logo", Default: str("https://x/logo.png"), Reader: "util.logo", Outcome: OutcomeGap, Effect: "the logo URL", Ref: "https://github.com/o/r/issues/1"},
		{Key: "threshold", Default: str("100"), Reader: "svg.threshold", Outcome: OutcomeConversionSuite, Note: "fixture many-paths"},
		{Key: "serverURL", Default: str("http://example.com"), Reader: "util.serverURL", Effect: "the URLs in answers",
			Shipped: []string{"join.redirect"}, NoOther: "Tier 1 runs one URL", Tier1: "Tier 1 serves https://localhost:8443"},
		{Key: "timeout", Default: str("15"), Reader: "util.timeout", Effect: "a slow fetch fails",
			NoShipped: "a 15 s wait shows nothing more", Other: []string{"create.welcome-alt"}},
	}}
}

func goodInputs(t *testing.T) Inputs {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "coverage"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "coverage", "leftovers.md"), []byte("# Leftovers\n\n## Unread\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	return Inputs{
		Properties: props("dir", "/var/x", "welcome", "hi", "layout", "custom", "unused", "", "logo", "https://x/logo.png",
			"threshold", "100", "serverURL", "http://example.com", "timeout", "15"),
		Tier1: props("serverURL", "https://localhost:8443"),
		Profiles: map[string]*Properties{
			"alt":     props("welcome", "hello", "layout", "custom", "timeout", "1"), // layout at its shipped value
			"unknown": props("other", "x"),
		},
		Cases: []*spec.Case{
			{ID: "create.welcome"},
			{ID: "create.welcome-alt", Variant: "alt", Profile: "alt"},
			{ID: "create.welcome-plain", Variant: "plain"},
			{ID: "create.layout"},
			{ID: "create.layout-alt", Profile: "alt"},
			{ID: "create.mixed-a", Variant: "a"},
			{ID: "create.mixed-b", Variant: "b", Profile: "alt"},
			{ID: "create.unknown-profile", Profile: "unknown"},
			{ID: "join.redirect"},
		},
		Root: root,
	}
}

func TestCheckGood(t *testing.T) {
	if probs := Check(goodTable(), goodInputs(t)); len(probs) > 0 {
		t.Errorf("problems with the good table:\n%s", strings.Join(probs, "\n"))
	}
	// The built-in default profile, the server's own file, needs none.
	in := goodInputs(t)
	in.Cases[0].Profile = "default" // create.welcome, a shipped case
	if probs := Check(goodTable(), in); len(probs) > 0 {
		t.Errorf("a shipped case under the default profile:\n%s", strings.Join(probs, "\n"))
	}
}

func TestCheckProblems(t *testing.T) {
	for _, tt := range []struct {
		name   string
		change func(*Table, *Inputs)
		want   string
	}{
		{"a key with no row", func(tb *Table, in *Inputs) {
			in.Properties = props(append(flat(in.Properties), "newKey", "1")...)
		}, "newKey: no row"},
		{"a row for a key the file lacks", func(tb *Table, in *Inputs) {
			tb.Settings = append(tb.Settings, Row{Key: "gone", Default: str("1"), Reader: "r", Outcome: OutcomePlumbing, Reason: "r"})
		}, "gone: bigbluebutton.properties has no such key"},
		{"two rows", func(tb *Table, in *Inputs) { tb.Settings = append(tb.Settings, tb.Settings[0]) }, "dir: two rows"},
		{"no key", func(tb *Table, in *Inputs) { tb.Settings[0].Key = "" }, "settings[0]: give key"},
		{"out of order", func(tb *Table, in *Inputs) {
			tb.Settings[1], tb.Settings[2] = tb.Settings[2], tb.Settings[1]
		}, "layout: out of order: the properties file has welcome there"},
		{"a changed default", func(tb *Table, in *Inputs) { in.Properties.Values["welcome"] = "hey" },
			`welcome: default is "hi", but the properties file has "hey"`},
		{"no default", func(tb *Table, in *Inputs) { tb.Settings[3].Default = nil }, `unused: give default: ""`},
		{"no reader", func(tb *Table, in *Inputs) { tb.Settings[0].Reader = " " }, "dir: give reader"},
		{"tier1 missing", func(tb *Table, in *Inputs) { tb.Settings[6].Tier1 = "" }, "serverURL: Tier 1 sets its own value"},
		{"tier1 on another key", func(tb *Table, in *Inputs) { tb.Settings[1].Tier1 = "x" }, "welcome: tier1 is only for"},
		{"a missing ref file", func(tb *Table, in *Inputs) { tb.Settings[3].Ref = "coverage/nope.md#unread" },
			"unused: ref coverage/nope.md#unread: no such file in the suite"},
		{"a missing heading", func(tb *Table, in *Inputs) { tb.Settings[3].Ref = "coverage/leftovers.md#nope" },
			"unused: ref coverage/leftovers.md#nope: no such heading"},
		{"cases and an outcome", func(tb *Table, in *Inputs) { tb.Settings[1].Outcome = OutcomeGap }, "welcome: give cases or an outcome, not both"},
		{"a reason and an outcome", func(tb *Table, in *Inputs) { tb.Settings[0].NoOther = "x" }, "dir: give cases or an outcome, not both"},
		{"neither", func(tb *Table, in *Inputs) { tb.Settings[0].Outcome = "" }, "dir: give cases (shipped, other), or an outcome"},
		{"an unknown outcome", func(tb *Table, in *Inputs) { tb.Settings[0].Outcome = "maybe" }, `dir: outcome "maybe" isn't one of`},
		{"only reasons", func(tb *Table, in *Inputs) {
			tb.Settings[2].Shipped, tb.Settings[2].NoShipped = nil, "x"
		}, "layout: give shipped or other cases"},
		{"plumbing without reason", func(tb *Table, in *Inputs) { tb.Settings[0].Reason = "" }, "dir: plumbing needs reason"},
		{"no-effect without ref", func(tb *Table, in *Inputs) { tb.Settings[3].Ref = "" }, "unused: no-effect needs ref"},
		{"conversion-suite without note", func(tb *Table, in *Inputs) { tb.Settings[5].Note = "" }, "threshold: conversion-suite needs note"},
		{"gap without effect", func(tb *Table, in *Inputs) { tb.Settings[4].Effect = "" }, "logo: gap needs effect"},
		{"gap without ref", func(tb *Table, in *Inputs) { tb.Settings[4].Ref = "" }, "logo: gap needs ref"},
		{"cases without effect", func(tb *Table, in *Inputs) { tb.Settings[1].Effect = "" }, "welcome: give effect"},
		{"no other or noOther", func(tb *Table, in *Inputs) { tb.Settings[1].Other = nil }, "welcome: give other cases"},
		{"other and noOther", func(tb *Table, in *Inputs) { tb.Settings[1].NoOther = "x" }, "welcome: give other cases or noOther, not both"},
		{"no shipped or noShipped", func(tb *Table, in *Inputs) { tb.Settings[1].Shipped = nil }, "welcome: give shipped cases"},
		{"a blank noShipped", func(tb *Table, in *Inputs) { tb.Settings[7].NoShipped = " " }, "timeout: give shipped cases"},
		{"shipped and noShipped", func(tb *Table, in *Inputs) { tb.Settings[1].NoShipped = "x" }, "welcome: give shipped cases or noShipped, not both"},
		{"an unknown shipped case", func(tb *Table, in *Inputs) { tb.Settings[1].Shipped = []string{"create.nope"} }, "welcome: shipped: no case create.nope"},
		{"an unknown other case", func(tb *Table, in *Inputs) { tb.Settings[1].Other = []string{"create.nope"} }, "welcome: other: no case create.nope"},
		{"a shipped case under a profile that sets it", func(tb *Table, in *Inputs) { tb.Settings[1].Shipped = []string{"create.welcome-alt"} },
			"welcome: shipped: create.welcome-alt runs under a profile that sets it: create.welcome-alt (profile alt)"},
		{"an other case under no profile", func(tb *Table, in *Inputs) { tb.Settings[1].Other = []string{"create.welcome"} },
			"welcome: other: create.welcome doesn't run under another value: create.welcome (no profile)"},
		{"an other case under a profile that doesn't set it", func(tb *Table, in *Inputs) {
			tb.Settings[1].Other = []string{"create.unknown-profile"}
		}, "create.unknown-profile (profile unknown doesn't set it)"},
		{"an other case under the shipped value", func(tb *Table, in *Inputs) {
			tb.Settings[2].NoOther, tb.Settings[2].Other = "", []string{"create.layout-alt"}
		}, "layout: other: create.layout-alt doesn't run under another value: create.layout-alt (profile alt sets the shipped value)"},
		{"an other case under Tier 1's value", func(tb *Table, in *Inputs) {
			in.Profiles["alt"].Values["serverURL"] = "https://localhost:8443"
			tb.Settings[6].NoOther, tb.Settings[6].Other = "", []string{"create.welcome-alt"}
		}, "serverURL: other: create.welcome-alt doesn't run under another value: create.welcome-alt (profile alt sets Tier 1's value)"},
		{"a shipped case under a profile with no file", func(tb *Table, in *Inputs) {
			in.Cases[0].Profile = "ship-test"
			tb.Settings[1].Shipped = []string{"create.welcome"}
		}, "welcome: shipped: create.welcome names profile ship-test, which has no ship-test.properties to run it under"},
		{"an other case under a profile with no file", func(tb *Table, in *Inputs) {
			delete(in.Profiles, "alt")
			tb.Settings[7].Other = []string{"create.welcome-alt"}
		}, "timeout: other: create.welcome-alt names profile alt, which has no alt.properties to run it under"},
		{"no variant of a case runs under the shipped value", func(tb *Table, in *Inputs) {
			in.Cases[5].Profile = "alt" // create.mixed-a; create.mixed-b already runs under alt
			tb.Settings[1].Shipped = []string{"create.mixed"}
		}, "welcome: shipped: create.mixed runs under a profile that sets it: create.mixed-a (profile alt), create.mixed-b (profile alt)"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tb, in := goodTable(), goodInputs(t)
			tt.change(tb, &in)
			probs := Check(tb, in)
			if !strings.Contains(strings.Join(probs, "\n"), tt.want) {
				t.Errorf("problems:\n%s\nwant one with %q", strings.Join(probs, "\n"), tt.want)
			}
		})
	}
}

// A case ID without its variant names every variant: shipped needs one
// that runs under the shipped value, other one under another value.
func TestCheckWholeCase(t *testing.T) {
	tb, in := goodTable(), goodInputs(t)
	tb.Settings[1].Shipped = []string{"create.mixed"}
	tb.Settings[1].Other = []string{"create.mixed"}
	if probs := Check(tb, in); len(probs) > 0 {
		t.Errorf("create.mixed has a variant of each kind:\n%s", strings.Join(probs, "\n"))
	}
	in.Cases[6].Profile = "" // create.mixed-b
	probs := strings.Join(Check(tb, in), "\n")
	if !strings.Contains(probs, "welcome: other: create.mixed doesn't run under another value: create.mixed-a (no profile), create.mixed-b (no profile)") {
		t.Errorf("no variant under another value:\n%s", probs)
	}
}

func flat(p *Properties) []string {
	var kv []string
	for _, k := range p.Keys {
		kv = append(kv, k, p.Values[k])
	}
	return kv
}

func TestLoad(t *testing.T) {
	dir := t.TempDir()
	name := filepath.Join(dir, "settings.yaml")
	good := "settings:\n  - key: a\n    default: \"\"\n    reader: r\n    outcome: plumbing\n    reason: x\n  - key: b\n    default: 30000000\n    reader: r\n    outcome: plumbing\n    reason: x\n"
	if err := os.WriteFile(name, []byte(good), 0o644); err != nil {
		t.Fatal(err)
	}
	tb, err := Load(name)
	if err != nil {
		t.Fatal(err)
	}
	// An empty default is given, not left out; a number keeps its text.
	if d := tb.Settings[0].Default; d == nil || *d != "" {
		t.Errorf("a's default %v", d)
	}
	if d := tb.Settings[1].Default; d == nil || *d != "30000000" {
		t.Errorf("b's default %v", d)
	}
	if err := os.WriteFile(name, []byte("settings:\n  - key: a\n    defualt: x\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := Load(name); err == nil || !strings.Contains(err.Error(), "defualt") {
		t.Errorf("an unknown field: %v", err)
	}
}

func TestSummaryAndMarkdown(t *testing.T) {
	s := Summarize(goodTable())
	if got, want := s.String(), "settings: 8 rows: 4 with cases (3 for the shipped value, 2 for another), 1 conversion-suite, 1 gap, 1 no-effect, 1 plumbing"; got != want {
		t.Errorf("summary %q, want %q", got, want)
	}
	var b bytes.Buffer
	if err := WriteMarkdown(&b, s, []string{"x: a problem"}); err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"### bbb-web settings", "- x: a problem", "- `logo`: the logo URL (https://github.com/o/r/issues/1)"} {
		if !strings.Contains(b.String(), want) {
			t.Errorf("markdown lacks %q:\n%s", want, b.String())
		}
	}
}

func TestLoadProfiles(t *testing.T) {
	dir := t.TempDir()
	for name, data := range map[string]string{"alt.properties": "a=1\n", "alt.conf": "x = 1\n"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	got, err := LoadProfiles(dir)
	if err != nil || len(got) != 1 || got["alt"] == nil || got["alt"].Values["a"] != "1" {
		t.Errorf("profiles: %v, %v", got, err)
	}
	// A dir with no .properties is fine; one that isn't there is not.
	if got, err := LoadProfiles(t.TempDir()); err != nil || len(got) != 0 {
		t.Errorf("an empty dir: %v, %v", got, err)
	}
	if _, err := LoadProfiles(filepath.Join(dir, "missing")); err == nil {
		t.Error("a dir that isn't there: no error")
	}
}
