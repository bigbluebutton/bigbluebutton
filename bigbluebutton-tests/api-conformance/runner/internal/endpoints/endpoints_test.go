package endpoints

import (
	"bytes"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// mappings is a UrlMappings.groovy in the real one's form: blocks with an
// action map, one with a constraints block, the catch-all, the root and a
// status code's mapping.
const mappings = `package org.bigbluebutton.web

class UrlMappings {

  static mappings = {
    "/bigbluebutton/presentation/$authzToken/upload"(controller: "presentation") {
      action = [POST: 'upload']
    }

    "/bigbluebutton/presentation/$conference/$room/$presentation_name/png/$id"(controller: "presentation") {
      action = [GET: 'showPng']
      constraints {
        id matches: /\d+/
      }
    }

    "/bigbluebutton/presentation/test-convert"(controller: "presentation") {
      action = [GET: 'testConversion']
    }

    "/bigbluebutton/api/create"(controller: "api") {
      action = [GET: 'create', POST: 'create']
    }

    "/bigbluebutton/api/join"(controller: "api") {
      action = [GET: 'join']
    }

    "/bigbluebutton/$controller/$action?/$id?(.${format})?" {
      constraints {
        // apply constraints here
      }
    }

    "/bigbluebutton/"(controller: "api") {
      action = [GET: 'index']
    }

    "500"(controller: "error", action: "serverError")
  }
}
`

func TestParseURLMappings(t *testing.T) {
	got, err := ParseURLMappings(strings.NewReader(mappings))
	if err != nil {
		t.Fatal(err)
	}
	var paths []string
	for _, m := range got {
		paths = append(paths, m.Path)
	}
	want := []string{
		"/bigbluebutton/presentation/$authzToken/upload",
		"/bigbluebutton/presentation/$conference/$room/$presentation_name/png/$id",
		"/bigbluebutton/presentation/test-convert",
		"/bigbluebutton/api/create",
		"/bigbluebutton/api/join",
		"/bigbluebutton/$controller/$action?/$id?(.${format})?",
		"/bigbluebutton/",
	}
	if !reflect.DeepEqual(paths, want) {
		t.Fatalf("paths:\n%s", strings.Join(paths, "\n"))
	}
	if m := got[3]; m.Controller != "api" || !reflect.DeepEqual(m.Methods, map[string]string{"GET": "create", "POST": "create"}) || m.Line != 21 {
		t.Errorf("create: %+v", m)
	}
	if m := got[5]; !m.CatchAll || m.Controller != "" || len(m.Methods) != 0 {
		t.Errorf("catch-all: %+v", m)
	}
	// A comment at the end of a line is left out, but not one in a string.
	got, err = ParseURLMappings(strings.NewReader(`"/a"(controller: "x") { // the a route
  action = [GET: 'a'] // GET only
}
"/b://c"(controller: "y") {
  action = [GET: 'b']
}
`))
	if err != nil || len(got) != 2 || got[0].Path != "/a" || got[0].Methods["GET"] != "a" || got[1].Path != "/b://c" {
		t.Errorf("comments: %+v, %v", got, err)
	}
	// A mapping in a /* */ comment isn't read, and the lines after it keep
	// their numbers. A status code's mapping may name a view's path.
	got, err = ParseURLMappings(strings.NewReader(`/* "/old"(controller: "x") {
  action = [GET: 'old']
} */
"/a"(controller: "x") {
  action = [GET: 'a'] /* GET: 'b' */
}
"404"(view: '/notFound')
`))
	if err != nil || len(got) != 1 || got[0].Path != "/a" || got[0].Line != 4 || len(got[0].Methods) != 1 {
		t.Errorf("a block comment: %+v, %v", got, err)
	}

	for _, tt := range []struct{ in, want string }{
		{`"/a"(controller: "x") {
  action = [GET: 'a']
}
"/a"(controller: "x") {
  action = [GET: 'b']
}`, "line 4: /a is mapped twice (also line 1)"},
		{`"/a" {
  action = [GET: 'a']
}`, "give the controller"},
		{`"/a"(controller: "x", action: "a")`, "give the controller"},
		{`"/a"(controller: "x")`, "a mapping without a block"},
		{`"/a"(controller: "x") {
  action = "a"
}`, "an action that isn't [METHOD: 'action', ...]"},
		{`"/a"(controller: "x") {
  action = [GET: "a"]
}`, `can't read "GET: \"a\"" as METHOD: 'action'`},
		{`"/a"(controller: "x") {
  action = [GET: 'a', GET: 'b']
}`, "maps GET twice"},
		{`"/a"(controller: "x") {
  constraints {
  }
}`, "/a maps no action by method"},
		{`"/a"(controller: "x") {
  action = [GET: 'a']
`, "the block doesn't end"},
		{`"/a"(controller: "x") { action = [GET: 'a'] }`, `line 1: can't read "/a"(controller: "x") { action = [GET: 'a'] }`},
		// Other forms of mapping, which would otherwise pass unseen.
		{`get "/a"(controller: "x", action: "a")`, `line 1: can't read get "/a"`},
		{`'/a'(controller: 'x') {
  action = [GET: 'a']
}`, `line 1: can't read '/a'`},
		{`name a: "/a"(controller: "x") {
  action = [GET: 'a']
}`, `line 1: can't read name a: "/a"`},
		{`group "/v2", {
  "/a"(controller: "x") {
    action = [GET: 'a']
  }
}`, `line 1: can't read group "/v2", {`},
		{`"/a"(controller: "x") {
  "/b"(controller: "y") {
    action = [GET: 'b']
  }
}`, "line 2: /a: a path inside its block"},
		{`"${prefix}/a"(controller: "x") {
  action = [GET: 'a']
}`, "line 1: ${prefix}/a: a path the check can't read"},
		// A mapping whose path doesn't start with /, on one line, or in
		// another form.
		{`"${prefix}/a"(controller: "x") { action = [GET: 'a'] }`, `line 1: can't read "${prefix}/a"(controller: "x") { action = [GET: 'a'] }`},
		{`'${prefix}/a'(controller: 'x') { action = [GET: 'a'] }`, `line 1: can't read '${prefix}/a'`},
		{`"${prefix}/a" { action = [GET: 'a'] }`, `line 1: can't read "${prefix}/a" {`},
		{`name a: "${prefix}/a"(controller: "x") {
  action = [GET: 'a']
}`, `line 1: can't read name a: "${prefix}/a"`},
		{`"/a"(controller: "x") {
  "${prefix}/b"(controller: "y") { action = [GET: 'b'] }
  action = [GET: 'a']
}`, "line 2: /a: a path inside its block"},
		{`"/a/$controller/$action?" {
}`, "/a/$controller/$action?: the check reads only the catch-all /bigbluebutton/$controller/$action?/$id?(.${format})?"},
	} {
		if _, err := ParseURLMappings(strings.NewReader(tt.in)); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("ParseURLMappings(%q): %v, want %q", tt.in, err, tt.want)
		}
	}
}

func TestParseDocsTable(t *testing.T) {
	// Both of the ways the tables write a name, and a name inside a
	// description, which isn't a line of its own.
	in := `const createTableData = [
    {
        "name": "name",
        "required": true,
        "description": (<>Its name: "x", as in {name: 'y'}</>)
    },
    {
        name: "userdata-*",
        required: false,
    },
];`
	got, err := ParseDocsTable("create", strings.NewReader(in))
	if err != nil {
		t.Fatal(err)
	}
	if want := []DocParam{{"create", "name"}, {"create", "userdata-*"}}; !reflect.DeepEqual(got, want) {
		t.Errorf("got %v", got)
	}
	// An entry in a comment isn't read; a string that holds // or /* isn't
	// a comment.
	in = `const t = [
    /* {
        name: "oldParam",
    }, */
    // name: "oldToo",
    {
        name: "kept",
        description: (<>{` + "`a=1 // and /* not a comment`" + `}, "b // c"</>)
    },
    {
        name: "kept2",
    },
];`
	got, err = ParseDocsTable("create", strings.NewReader(in))
	if want := []DocParam{{"create", "kept"}, {"create", "kept2"}}; err != nil || !reflect.DeepEqual(got, want) {
		t.Errorf("comments: %v, %v", got, err)
	}
	if _, err := ParseDocsTable("x", strings.NewReader("  name: \"a\",\n  name: \"a\",\n")); err == nil || !strings.Contains(err.Error(), "line 2: a is listed twice") {
		t.Errorf("a repeat: %v", err)
	}
	if _, err := ParseDocsTable("x", strings.NewReader("const x = [];\n")); err == nil || !strings.Contains(err.Error(), "no params") {
		t.Errorf("an empty table: %v", err)
	}
	// An entry whose name shares its line is refused, not missed.
	for _, in := range []string{"  name: \"a\",\n  { name: \"b\", required: false },\n", "  name: \"a\",\n  name: \"b\", required: false,\n", "  name: \"a\",\n  {\"x\": 1, \"name\": \"b\"},\n", "  name: \"a\",\n  name: 'b',\n", "  name: \"a\",\n  name: `b`,\n"} {
		if _, err := ParseDocsTable("x", strings.NewReader(in)); err == nil || !strings.Contains(err.Error(), "line 2: a name that isn't on a line of its own") {
			t.Errorf("ParseDocsTable(%q): %v", in, err)
		}
	}
}

func TestLoaders(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) string {
		t.Helper()
		p := filepath.Join(dir, name)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	// The tables come in file name order, whatever order they were made in.
	write("docs/join.tsx", "  name: \"fullName\",\n")
	write("docs/end.tsx", "  name: \"meetingID\",\n  name: \"password\",\n")
	write("docs/README.md", "  name: \"ignored\",\n")
	docs, err := LoadDocs(filepath.Join(dir, "docs"))
	if err != nil {
		t.Fatal(err)
	}
	if want := []DocParam{{"end", "meetingID"}, {"end", "password"}, {"join", "fullName"}}; !reflect.DeepEqual(docs, want) {
		t.Errorf("docs %v", docs)
	}
	if _, err := LoadDocs(filepath.Join(dir, "nope")); err == nil || !strings.Contains(err.Error(), "no .tsx tables") {
		t.Errorf("no tables: %v", err)
	}
	write("bad/end.tsx", "nothing\n")
	if _, err := LoadDocs(filepath.Join(dir, "bad")); err == nil || !strings.Contains(err.Error(), "end.tsx: no params") {
		t.Errorf("a table without params: %v", err)
	}

	routes, err := LoadTargetRoutes(write("target.yaml", "name: t\nroutes:\n  upload: {path: \"/x/{token}/upload\"}\n"))
	if err != nil || routes["upload"] != "/x/{token}/upload" {
		t.Errorf("routes %v, %v", routes, err)
	}

	if _, err := LoadURLMappings(write("UrlMappings.groovy", `"/a"(controller: "x")`+"\n")); err == nil || !strings.Contains(err.Error(), "UrlMappings.groovy: line 1") {
		t.Errorf("a mapping it can't read: %v", err)
	}

	// Grails maps the routes of any class under grails-app/controllers whose
	// name ends in UrlMappings, so another such file there stops the check.
	// One whose name only starts that way, or one elsewhere, doesn't.
	ok := `"/a"(controller: "x") {` + "\n  action = [GET: 'a']\n}\n"
	real := write("grails-app/controllers/org/x/web/UrlMappings.groovy", ok)
	write("grails-app/controllers/org/x/web/UrlMappingsHelper.groovy", ok)
	write("grails-app/ConformUrlMappings.groovy", ok)
	if m, err := LoadURLMappings(real); err != nil || len(m) != 1 {
		t.Errorf("one UrlMappings: %v, %v", m, err)
	}
	for _, other := range []string{"grails-app/controllers/org/y/ConformUrlMappings.groovy", "grails-app/controllers/JavaUrlMappings.java"} {
		p := write(other, ok)
		if _, err := LoadURLMappings(real); err == nil || !strings.Contains(err.Error(), other+": Grails maps its routes too, but the check reads only UrlMappings.groovy") {
			t.Errorf("%s: %v", other, err)
		}
		if err := os.Remove(p); err != nil {
			t.Fatal(err)
		}
	}

	if _, err := Load(write("table.yaml", "routes: []\nparams:\n  - call: create\n    name: x\n    reason: y\n")); err == nil || !strings.Contains(err.Error(), "field reason not found") {
		t.Errorf("an unknown key: %v", err)
	}
	if _, err := Load(write("routecases.yaml", "routes:\n  - path: /x\n    cases: [a]\n")); err == nil || !strings.Contains(err.Error(), "field cases not found") {
		t.Errorf("a route's cases: %v", err)
	}
	if tb, err := Load(write("empty.yaml", "")); err != nil || len(tb.Routes)+len(tb.Params) != 0 {
		t.Errorf("an empty table: %+v, %v", tb, err)
	}
}

func call(name string, params ...string) spec.Step {
	cs := &spec.CallStep{Call: name, HasCall: true}
	for _, p := range params {
		cs.Params = append(cs.Params, spec.KV{Key: p, Value: "v"})
	}
	return spec.Step{Kind: spec.KindCall, Call: cs}
}

func goodTable() *Table {
	return &Table{
		Routes: []Route{
			{Path: "/bigbluebutton/presentation/$authzToken/upload", Controller: "presentation", Methods: map[string]string{"POST": "upload"}, About: "an upload"},
			{Path: "/bigbluebutton/presentation/$conference/$room/$presentation_name/png/$id", Controller: "presentation", Methods: map[string]string{"GET": "showPng"}, About: "a slide"},
			{Path: "/bigbluebutton/presentation/test-convert", Controller: "presentation", Methods: map[string]string{"GET": "testConversion"}, About: "a test", Outcome: OutcomeHeld},
			{Path: "/bigbluebutton/api/create", Controller: "api", Methods: map[string]string{"GET": "create", "POST": "create"}, About: "create"},
			{Path: "/bigbluebutton/api/join", Controller: "api", Methods: map[string]string{"GET": "join"}, About: "join"},
			{Path: "/bigbluebutton/", Controller: "api", Methods: map[string]string{"GET": "index"}, About: "the root"},
			{Path: "/bigbluebutton/api", Via: ViaCatchAll, Controller: "api", Methods: map[string]string{"GET": "index"}, About: "the version"},
		},
		Params: []Param{
			{Call: "create", Name: "name", Effect: "the name", Cases: []string{"create.basic", "create.raw"}},
			{Call: "create", Name: "meta", Pattern: "meta_*", Effect: "metadata", Cases: []string{"create.meta"}},
			{Call: "create", Name: "freeJoin", Outcome: OutcomeGap, Effect: "free join", Ref: "https://github.com/o/r/issues/1"},
			{Call: "create", Name: "clientSettingsOverride", Effect: "an override", Cases: []string{"create.xml"}},
			{Call: "create", Name: "record", Outcome: OutcomeNoEffect, Ref: "coverage/leftovers.md#unread"},
			{Call: "create", Name: "secret", Outcome: OutcomeHeld},
			{Call: "join", Name: "fullName", Effect: "the user's name", Cases: []string{"create.basic", "join.presence"}},
			{Call: "join", Name: "userdata-*", Effect: "customdata", Cases: []string{"join.presence"}},
			{Call: "join", Name: "avatarURL", Effect: "the avatar", Cases: []string{"join.form"}},
		},
		Keys: []Key{
			{Key: "checksumError", About: "a bad checksum", Cases: []string{"keys.expect"}},
			{Key: "gone", Outcome: OutcomeUnreachable, Note: "nothing calls it"},
			{Key: "hiddenKey", Outcome: OutcomeHeld},
			{Key: "missingParamFullName", About: "no name", Cases: []string{"keys.redirect"}},
			{Key: "nonUniqueVoiceBridge", About: "a voice bridge in use", Cases: []string{"keys.expect"}},
			{Key: "noRecordings", About: "none", Cases: []string{"keys.recorded"}},
			{Key: "notFound", About: "unknown", Cases: []string{"keys.eventually"}},
			{Key: "Params required", About: "no role", Cases: []string{"keys.variant"}},
			{Key: "unexpectedError", Outcome: OutcomeGap, About: "it failed", Ref: "https://github.com/o/r/issues/3"},
		},
	}
}

func goodInputs(t *testing.T) Inputs {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "coverage"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "coverage", "leftovers.md"), []byte("# Leftovers\n\n## Unread\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	ms, err := ParseURLMappings(strings.NewReader(mappings))
	if err != nil {
		t.Fatal(err)
	}
	casesDir := filepath.Join(root, "cases")
	upload := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{Route: "upload", Method: "post"}}
	png := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${baseUrl}/bigbluebutton/presentation/${id}/${id}/${pres}/png/1?x=1"}}
	elsewhere := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${sinkUrl}/bigbluebutton/api/join?avatarURL=1"}}
	joinURL := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${baseUrl}/bigbluebutton/api/join?redirect=false&${k}=1#x&frag=1", Params: []spec.KV{{Key: "fullName"}}}}
	graphql := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${baseUrl}/graphql"}}
	root2 := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{Route: "root"}}
	xml := call("create")
	xml.Call.Method = "POST"
	xml.Call.Body = &spec.Body{Kind: "xml", Text: `<modules><!-- <module name="commented"/> --><module  name = 'clientSettingsOverride'><![CDATA[{}]]></module><module data-name="no" id='a>b' name="pluginsOverride"/></modules>`}
	raw := call("create")
	raw.Call.RawQuery, raw.Call.HasRawQuery = "${key}=1&%6Eame=${uid}&checksum=${checksum(\"sha1\",\"x\",\"${s}\")}&a%zz=1", true
	form := call("join")
	form.Call.Body = &spec.Body{Kind: "form", Form: []spec.KV{{Key: "avatarURL", Value: "a"}}}
	multipart := call("create")
	multipart.Call.Body = &spec.Body{Kind: "multipart", Multipart: &spec.Multipart{Fields: []spec.KV{{Key: "f1"}}, Files: []spec.File{{Field: "f2"}}}}
	presence := spec.Step{Kind: spec.KindPresence, Presence: &spec.PresenceStep{Action: "join", Args: []spec.KV{{Key: "fullName"}, {Key: "userdata-color"}}}}
	expect := call("create")
	expect.Expect = &spec.Expect{MessageKey: &spec.Matcher{Op: "eq", Arg: "checksumError"},
		XPath: []spec.NamedMatcher{{Key: "/response/errors/error/key", M: spec.Matcher{Op: "eq", Arg: "nonUniqueVoiceBridge"}}}}
	redirect := call("create")
	redirect.Expect = &spec.Expect{Redirect: &spec.RedirectExpect{Query: []spec.NamedMatcher{
		{Key: "errors", M: spec.Matcher{Op: "contains", Arg: `"message":"x","key":"missingParamFullName"`}}}}}
	eventually := call("create")
	eventually.Call.Eventually = &spec.Eventually{Until: &spec.Expect{MessageKey: &spec.Matcher{Op: "eq", Arg: "notFound"}}}
	ignored := call("create")
	ignored.Call.IgnoreResult = true
	ignored.Expect = &spec.Expect{MessageKey: &spec.Matcher{Op: "eq", Arg: "notFound"}}
	variant := call("create")
	variant.Expect = &spec.Expect{MessageKey: &spec.Matcher{Op: "eq", Arg: "Params required"}}
	regex := call("create")
	regex.Expect = &spec.Expect{MessageKey: &spec.Matcher{Op: "regex", Arg: "^(noRecordings|notFound)$"}}
	return Inputs{
		Mappings: ms,
		Docs: []DocParam{{"create", "name"}, {"create", "meta"}, {"create", "freeJoin"}, {"create", "clientSettingsOverride"},
			{"create", "record"}, {"create", "secret"}, {"join", "fullName"}, {"join", "userdata-*"}, {"join", "avatarURL"}},
		Cases: []*spec.Case{
			{ID: "create.basic", Steps: []spec.Step{call("create", "name", "meetingID"), call("join", "fullName")}},
			{ID: "create.meta-a", Variant: "a", Steps: []spec.Step{call("create", "meta_x")}},
			{ID: "create.meta-b", Variant: "b", Steps: []spec.Step{call("create")}},
			{ID: "create.xml", Steps: []spec.Step{xml}},
			{ID: "create.raw", Steps: []spec.Step{raw}},
			{ID: "create.multipart", Steps: []spec.Step{multipart}},
			{ID: "join.presence", Steps: []spec.Step{call("create")}, Teardown: []spec.Step{presence}},
			{ID: "join.form", Steps: []spec.Step{form}},
			{ID: "presentation.upload", Steps: []spec.Step{upload, png, elsewhere}},
			{ID: "version.root", Steps: []spec.Step{root2, call("")}},
			{ID: "keys.expect", Steps: []spec.Step{expect}},
			{ID: "keys.redirect", Steps: []spec.Step{redirect}},
			{ID: "keys.eventually", Steps: []spec.Step{eventually}},
			// A teardown step's or an ignored step's result only makes a
			// warning: neither checks a key.
			{ID: "keys.teardown", Steps: []spec.Step{call("create")}, Teardown: []spec.Step{eventually}},
			{ID: "keys.ignored", Steps: []spec.Step{ignored}},
			{ID: "keys.recorded", Steps: []spec.Step{call("create")}},
			{ID: "keys.variant-a", Variant: "a", Steps: []spec.Step{variant}},
			{ID: "keys.variant-b", Variant: "b", Steps: []spec.Step{call("create")}},
			{ID: "keys.regex", Steps: []spec.Step{regex}},
			{ID: "join.url", Steps: []spec.Step{joinURL, graphql}},
			{ID: "join.fragment", Steps: []spec.Step{{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${baseUrl}/bigbluebutton/api/join#note?fullName=A"}}}},
			{ID: "join.media-url", Steps: []spec.Step{
				{Kind: spec.KindMedia, Media: &spec.MediaStep{Action: "join", JoinURL: "${baseUrl}/bigbluebutton/api/join?fullName=A"}},
				{Kind: spec.KindPresence, Presence: &spec.PresenceStep{Action: "join", JoinURL: "${joinUrl}&avatarURL=x"}},
			}},
			{ID: "enter.removed", File: filepath.Join(casesDir, "common", "removed", "enter.yaml"), Steps: []spec.Step{call("enter")}},
		},
		CasesDir: casesDir,
		Routes:   map[string]string{"upload": "/bigbluebutton/presentation/{token}/upload", "root": "/bigbluebutton/"},
		Keys: []KeySource{{"checksumError", "a/Api.groovy", 1}, {"gone", "a/Errors.java", 2}, {"hiddenKey", "a/Api.groovy", 3},
			{"missingParamFullName", "a/Join.java", 4}, {"nonUniqueVoiceBridge", "a/Errors.java", 5}, {"noRecordings", "a/Rec.scala", 6},
			{"notFound", "a/Api.groovy", 7}, {"Params required", "a/Api.groovy", 8}, {"unexpectedError", "a/Xml.java", 9}, {"notFound", "a/Rec.groovy", 10}},
		Recorded: map[string][]string{"keys.recorded": {"noRecordings"}},
		Root:     root,
	}
}

func TestCheckGood(t *testing.T) {
	if probs := Check(goodTable(), goodInputs(t)); len(probs) > 0 {
		t.Errorf("problems with the good table:\n%s", strings.Join(probs, "\n"))
	}
}

func TestScan(t *testing.T) {
	in := goodInputs(t)
	x := scan(in.Cases, in.Routes, in.Recorded)
	for _, tt := range []struct {
		call, caseID string
		want         []string
	}{
		{"create", "create.basic", []string{"name", "meetingID"}},
		{"join", "create.basic", []string{"fullName"}},
		{"create", "create.xml", []string{"clientSettingsOverride", "pluginsOverride"}},
		// A call by its URL on the target's base URL, not on another one.
		{"join", "join.url", []string{"fullName", "redirect"}},
		// The runner drops the fragment first: a ? after the # starts no
		// query.
		{"join", "join.fragment", nil},
		{"join", "presentation.upload", nil},
		// A key the check can't know is left out; a value it can't know isn't.
		// A key is decoded, unless it can't be.
		{"create", "create.raw", []string{"name", "checksum", "a%zz"}},
		{"create", "create.multipart", []string{"f1", "f2"}},
		{"join", "join.presence", []string{"fullName", "userdata-color"}},
		{"join", "join.form", []string{"avatarURL"}},
		// A browser's join URL sends its query too, when it is the
		// target's join; a captured one says nothing.
		{"join", "join.media-url", []string{"fullName"}},
	} {
		if got := x.params[tt.call][tt.caseID]; !reflect.DeepEqual(got, tt.want) {
			t.Errorf("%s sends %v to %s, want %v", tt.caseID, got, tt.call, tt.want)
		}
	}
	for _, tt := range []struct {
		path, method string
		want         []string
	}{
		{"/bigbluebutton/presentation/$authzToken/upload", "POST", []string{"presentation.upload"}},
		{"/bigbluebutton/presentation/$conference/$room/$presentation_name/png/$id", "GET", []string{"presentation.upload"}},
		{"/bigbluebutton/api/join", "GET", []string{"create.basic", "join.form", "join.fragment", "join.url"}}, // not the sink's URL
		{"/bigbluebutton/api/create", "POST", []string{"create.xml"}},
		{"/bigbluebutton/", "GET", []string{"version.root"}}, // the trailing slash counts
		{"/bigbluebutton/api", "GET", []string{"version.root"}},
		{"/bigbluebutton/api/", "GET", nil},
		{"/bigbluebutton/presentation/test-convert", "GET", nil},
	} {
		if got := x.routeCases(tt.path, tt.method); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("%s %s: %v, want %v", tt.method, tt.path, got, tt.want)
		}
	}
	if got := x.paramCases("create", "meta_*"); !reflect.DeepEqual(got, []string{"create.meta-a"}) {
		t.Errorf("meta_*: %v", got)
	}
}

func TestPaths(t *testing.T) {
	for _, tt := range []struct {
		in   string
		want []string
	}{
		{"/bigbluebutton/presentation/$conference/png/$id", []string{"", "bigbluebutton", "presentation", "*", "png", "*"}},
		{"/x/{token}/upload", []string{"", "x", "*", "upload"}},
		{"/bigbluebutton/", []string{"", "bigbluebutton", ""}},
		{"/a/\x00/d", []string{"", "a", "*", "d"}},
		{"/a/\x00\x00/d", []string{"", "a", "*", "d"}},
		{"/a/b\x00c/d", []string{"", "a", "b\x00c", "d"}}, // partly a template: its text stays
	} {
		if got := segments(tt.in); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("segments(%q) = %q", tt.in, got)
		}
	}
	for _, tt := range []struct {
		mapping, got string
		want         bool
	}{
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/\x00", true},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/not-a-call-\x00", false},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/get\x00", true},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/\x00Meetings", true},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/g\x00Meet\x00s", true},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/g\x00x\x00s", false},
		{"/bigbluebutton/api/getMeetings", "/bigbluebutton/api/getMeetings\x00Meetings", false},
		{"/bigbluebutton/presentation/$c/png/$id", "/bigbluebutton/presentation/pres-\x00/png/1", true},
		{"/bigbluebutton/api/join", "/bigbluebutton/api/create", false},
	} {
		if got := matches(segments(tt.mapping), segments(tt.got)); got != tt.want {
			t.Errorf("matches(%q, %q) = %v", tt.mapping, tt.got, got)
		}
	}
	for _, tt := range []struct {
		in, want string
		ok       bool
	}{
		{"${baseUrl}/bigbluebutton/api/join?x=${y}#f", "/bigbluebutton/api/join", true},
		{"${baseUrl}/bigbluebutton/presentation/${a}/png/1", "/bigbluebutton/presentation/\x00/png/1", true},
		{"${baseUrl}${path}", "\x00", false},
		{"${sinkUrl}/x", "", false},
		{"https://example.com/bigbluebutton/api", "", false},
	} {
		if got, ok := basePath(tt.in); got != tt.want || ok != tt.ok {
			t.Errorf("basePath(%q) = %q, %v", tt.in, got, ok)
		}
	}
	for _, tt := range []struct {
		in   string
		want []string
	}{
		{"${baseUrl}/bigbluebutton/api/join?fullName=A#note", []string{"fullName"}},
		{"${baseUrl}/bigbluebutton/api/join#note?fullName=A", nil},
		{"${baseUrl}/bigbluebutton/api/join?a=1#x?b=2&c=3", []string{"a"}},
		{"${baseUrl}/bigbluebutton/api/join", nil},
	} {
		if got := urlQueryParams(tt.in); !reflect.DeepEqual(got, tt.want) {
			t.Errorf("urlQueryParams(%q) = %q", tt.in, got)
		}
	}
	if got := stripTemplates(`a${checksum("sha1","x","${s}")}c${d}`); got != "a\x00c\x00" {
		t.Errorf("stripTemplates: %q", got)
	}
}

func TestCheckProblems(t *testing.T) {
	route := func(tb *Table, p string) *Route {
		for i := range tb.Routes {
			if tb.Routes[i].Path == p {
				return &tb.Routes[i]
			}
		}
		t.Fatalf("no route %s", p)
		return nil
	}
	param := func(tb *Table, call, name string) *Param {
		for i := range tb.Params {
			if tb.Params[i].Call == call && tb.Params[i].Name == name {
				return &tb.Params[i]
			}
		}
		t.Fatalf("no param %s %s", call, name)
		return nil
	}
	key := func(tb *Table, k string) *Key {
		for i := range tb.Keys {
			if tb.Keys[i].Key == k {
				return &tb.Keys[i]
			}
		}
		t.Fatalf("no key %s", k)
		return nil
	}
	const (
		convert = "/bigbluebutton/presentation/test-convert"
		join    = "/bigbluebutton/api/join"
		version = "/bigbluebutton/api"
	)
	for _, tt := range []struct {
		name   string
		change func(*Table, *Inputs)
		want   string
	}{
		// Routes against UrlMappings.groovy.
		{"a mapping with no row", func(tb *Table, in *Inputs) {
			in.Mappings = append(in.Mappings, Mapping{Path: "/bigbluebutton/api/end", Controller: "api", Methods: map[string]string{"GET": "end"}})
		}, "/bigbluebutton/api/end: no row: add one"},
		{"a row for a path it doesn't map", func(tb *Table, in *Inputs) {
			tb.Routes = append(tb.Routes, Route{Path: "/bigbluebutton/api/gone", Controller: "api", Methods: map[string]string{"GET": "gone"}, About: "x"})
		}, "/bigbluebutton/api/gone: UrlMappings.groovy doesn't map it"},
		{"a row without a path", func(tb *Table, in *Inputs) { tb.Routes[0].Path = "" }, "routes[0]: give path"},
		{"two rows", func(tb *Table, in *Inputs) { tb.Routes = append(tb.Routes, tb.Routes[4]) }, join + ": two rows"},
		{"rows out of order", func(tb *Table, in *Inputs) {
			tb.Routes[3], tb.Routes[4] = tb.Routes[4], tb.Routes[3]
		}, join + ": out of order: UrlMappings.groovy has /bigbluebutton/api/create there"},
		{"another controller", func(tb *Table, in *Inputs) { route(tb, join).Controller = "users" }, `controller is "users", but UrlMappings.groovy maps it to "api"`},
		{"other methods", func(tb *Table, in *Inputs) {
			route(tb, join).Methods = map[string]string{"GET": "join", "POST": "join"}
		}, "methods are {GET: join, POST: join}, but UrlMappings.groovy maps {GET: join}"},
		{"no about", func(tb *Table, in *Inputs) { route(tb, join).About = " " }, join + ": give about"},

		// Catch-all rows.
		{"via something else", func(tb *Table, in *Inputs) { route(tb, version).Via = "nginx" }, `via "nginx" isn't catch-all`},
		{"via on a mapped path", func(tb *Table, in *Inputs) { route(tb, join).Via = ViaCatchAll }, join + ": UrlMappings.groovy maps it: drop via"},
		{"no catch-all mapping", func(tb *Table, in *Inputs) {
			in.Mappings = append(in.Mappings[:5:5], in.Mappings[6])
		}, version + ": UrlMappings.groovy has no catch-all mapping"},
		{"a path the catch-all doesn't reach", func(tb *Table, in *Inputs) {
			tb.Routes = append(tb.Routes, Route{Path: "/bigbluebutton/a/b/c/d", Via: ViaCatchAll, Controller: "a", Methods: map[string]string{"GET": "b"}, About: "x", Outcome: OutcomeHeld})
		}, "/bigbluebutton/a/b/c/d: the catch-all mapping doesn't reach it"},
		{"another controller than the path's", func(tb *Table, in *Inputs) { route(tb, version).Controller = "x" }, `controller is "x", but the path names "api"`},
		{"another action than the path's", func(tb *Table, in *Inputs) {
			route(tb, version).Methods = map[string]string{"GET": "show"}
		}, "methods: GET goes to index, the action the path names, not show"},
		{"no methods", func(tb *Table, in *Inputs) { route(tb, version).Methods = nil }, "give methods: the ones the suite relies on, each to index"},

		// Which cases reach a route.
		{"a route no case reaches", func(tb *Table, in *Inputs) { route(tb, convert).Outcome = "" }, convert + ": no case sends GET to it"},
		{"a method no case sends", func(tb *Table, in *Inputs) {
			route(tb, version).Methods = map[string]string{"GET": "index", "POST": "index"}
		}, version + ": no case sends POST to it"},
		{"an outcome for a route cases reach", func(tb *Table, in *Inputs) {
			route(tb, join).Outcome, route(tb, join).Ref = OutcomeGap, "https://x/1"
		}, join + ": outcome gap, but cases reach every method: drop the outcome"},
		// A path cases reach that no row covers, but not one a removed
		// case reaches.
		{"a path with no row", func(tb *Table, in *Inputs) {
			authz := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{Route: "authz"}}
			in.Routes["authz"] = "/bigbluebutton/connection/checkAuthorization"
			for _, id := range []string{"c.a", "c.b", "c.c", "c.d"} {
				in.Cases = append(in.Cases, &spec.Case{ID: id, Steps: []spec.Step{authz, authz}})
			}
		}, "/bigbluebutton/connection/checkAuthorization: 4 case(s) reach it (c.a, c.b, c.c, ...), but no row covers it: add one, with via: catch-all"},
		{"a removed call outside the removed cases", func(tb *Table, in *Inputs) {
			in.Cases = append(in.Cases, &spec.Case{ID: "enter.other", File: filepath.Join(in.CasesDir, "common", "removedx", "e.yaml"), Steps: []spec.Step{call("enter")}})
		}, "/bigbluebutton/api/enter: 1 case(s) reach it (enter.other)"},
		{"a URL with no row", func(tb *Table, in *Inputs) {
			in.Cases = append(in.Cases, &spec.Case{ID: "u", Steps: []spec.Step{{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${baseUrl}/bigbluebutton/x/${id}?a=1"}}}})
		}, "/bigbluebutton/x/${...}: 1 case(s) reach it (u)"},
		{"a held route with a ref", func(tb *Table, in *Inputs) { route(tb, convert).Ref = "https://x/1" }, convert + ": a held row takes no effect, ref or note"},
		{"a gap route without a ref", func(tb *Table, in *Inputs) { route(tb, convert).Outcome = OutcomeGap }, convert + ": gap needs ref"},
		{"no-effect on a route", func(tb *Table, in *Inputs) {
			route(tb, convert).Outcome, route(tb, convert).Ref = OutcomeNoEffect, "https://x/1"
		}, convert + ": no-effect is for params"},
		{"another outcome on a route", func(tb *Table, in *Inputs) { route(tb, convert).Outcome = "skip" }, `outcome "skip" isn't one of gap, held`},
		{"a ref to no file", func(tb *Table, in *Inputs) {
			route(tb, convert).Outcome, route(tb, convert).Ref = OutcomeGap, "coverage/nope.md"
		}, convert + ": ref coverage/nope.md: no such file in the suite"},

		// Params against the docs.
		{"a documented param with no row", func(tb *Table, in *Inputs) {
			in.Docs = append(in.Docs, DocParam{"join", "role"})
		}, "join role: no row: add one"},
		{"a row the docs don't list", func(tb *Table, in *Inputs) {
			tb.Params = append(tb.Params, Param{Call: "join", Name: "gone", Outcome: OutcomeHeld})
		}, "join gone: the API docs' join table doesn't list it"},
		{"a row without a name", func(tb *Table, in *Inputs) { tb.Params[1].Name = "" }, "params[1]: give call and name"},
		{"two param rows", func(tb *Table, in *Inputs) { tb.Params = append(tb.Params, tb.Params[0]) }, "create name: two rows"},
		{"param rows out of order", func(tb *Table, in *Inputs) {
			tb.Params[0], tb.Params[1] = tb.Params[1], tb.Params[0]
		}, "create meta: out of order: the docs have create name there"},
		{"a call with no route", func(tb *Table, in *Inputs) {
			in.Docs = append(in.Docs, DocParam{"stuns", "sessionToken"})
			tb.Params = append(tb.Params, Param{Call: "stuns", Name: "sessionToken", Outcome: OutcomeHeld})
		}, "stuns sessionToken: the table has no route /bigbluebutton/api/stuns"},

		// Param rows against the cases.
		{"no cases and no outcome", func(tb *Table, in *Inputs) {
			p := param(tb, "create", "name")
			p.Cases, p.Effect = nil, ""
		}, "create name: give cases (and effect), or an outcome (gap, no-effect, held); cases that send it: create.basic, create.raw"},
		{"cases without an effect", func(tb *Table, in *Inputs) { param(tb, "create", "name").Effect = "" }, "create name: give effect"},
		{"cases and an outcome on a param", func(tb *Table, in *Inputs) { param(tb, "create", "name").Outcome = OutcomeHeld }, "create name: give cases or an outcome, not both"},
		{"a case that doesn't exist", func(tb *Table, in *Inputs) { param(tb, "create", "name").Cases = []string{"nope"} }, "create name: cases: no case nope"},
		{"a case that doesn't send it", func(tb *Table, in *Inputs) {
			param(tb, "join", "fullName").Cases = []string{"create.xml"}
		}, "join fullName: cases: create.xml doesn't send fullName to join"},
		{"a case that sends it to another call", func(tb *Table, in *Inputs) {
			param(tb, "create", "name").Cases = []string{"join.form"}
		}, "create name: cases: join.form doesn't send name to create"},
		{"a variant that doesn't send it", func(tb *Table, in *Inputs) {
			param(tb, "create", "meta").Cases = []string{"create.meta-b"}
		}, "create meta: cases: create.meta-b doesn't send meta_* to create"},
		{"a name for its pattern", func(tb *Table, in *Inputs) { param(tb, "create", "meta").Pattern = "" }, "create meta: cases: create.meta doesn't send meta to create"},
		{"a bad pattern", func(tb *Table, in *Inputs) {
			param(tb, "join", "userdata-*").Name, in.Docs[7].Name = "userdata-[", "userdata-["
		}, `join userdata-[: pattern "userdata-["`},
		{"a pattern that isn't its name's prefix", func(tb *Table, in *Inputs) {
			p := param(tb, "create", "freeJoin")
			p.Pattern, p.Cases, p.Outcome, p.Ref, p.Effect = "*", []string{"create.basic"}, "", "", "x"
		}, `create freeJoin: pattern "*": a row gives only a prefix param's pattern, freeJoin_*`},
		{"a gap without an effect", func(tb *Table, in *Inputs) { param(tb, "create", "freeJoin").Effect = "" }, "create freeJoin: gap needs effect"},
		{"a gap without a ref", func(tb *Table, in *Inputs) { param(tb, "create", "freeJoin").Ref = "" }, "create freeJoin: gap needs ref"},
		{"no-effect without a ref", func(tb *Table, in *Inputs) { param(tb, "create", "record").Ref = "" }, "create record: no-effect needs ref"},
		{"a ref to no heading", func(tb *Table, in *Inputs) {
			param(tb, "create", "record").Ref = "coverage/leftovers.md#nope"
		}, "create record: ref coverage/leftovers.md#nope: no such heading"},
		{"a held param with a note", func(tb *Table, in *Inputs) { param(tb, "create", "secret").Note = "why" }, "create secret: a held row takes no effect, ref or note"},
		{"another outcome on a param", func(tb *Table, in *Inputs) { param(tb, "create", "secret").Outcome = "later" }, `create secret: outcome "later" isn't one of gap, no-effect, held`},

		// Keys against the code.
		{"keys with no row", func(tb *Table, in *Inputs) {
			in.Keys = append(in.Keys, KeySource{"newKey", "a/B.java", 3}, KeySource{"anotherKey", "a/C.java", 4})
		}, `key newKey: no row: add one to the table (README, "Endpoints"); a/B.java:3 writes it`},
		{"a row for a key the code doesn't write", func(tb *Table, in *Inputs) {
			tb.Keys = append(tb.Keys, Key{Key: "zzz", About: "x", Cases: []string{"keys.expect"}})
		}, "key zzz: bbb-web's code doesn't write it: remove the row"},
		{"a key row without a key", func(tb *Table, in *Inputs) { tb.Keys[0].Key = "" }, "keys[0]: give key"},
		{"two key rows", func(tb *Table, in *Inputs) { tb.Keys = append(tb.Keys, tb.Keys[0]) }, "key checksumError: two rows"},
		{"key rows out of order", func(tb *Table, in *Inputs) {
			tb.Keys[4], tb.Keys[5] = tb.Keys[5], tb.Keys[4]
		}, "key nonUniqueVoiceBridge: out of order: it goes before noRecordings (the rows are in alphabetical order, case ignored)"},

		// Key rows' cases and outcomes.
		{"a key without about", func(tb *Table, in *Inputs) { key(tb, "checksumError").About = " " }, "key checksumError: give about"},
		{"a key with cases and an outcome", func(tb *Table, in *Inputs) { key(tb, "checksumError").Outcome = OutcomeGap }, "key checksumError: give cases or an outcome, not both"},
		{"a key with neither", func(tb *Table, in *Inputs) { key(tb, "checksumError").Cases = nil },
			"key checksumError: give cases (and about), or an outcome (gap, unreachable, held); cases that check it: keys.expect"},
		{"a key with neither, and no case for it", func(tb *Table, in *Inputs) { key(tb, "gone").Outcome = "" },
			"key gone: give cases (and about), or an outcome (gap, unreachable, held)"},
		{"many cases check a key with neither", func(tb *Table, in *Inputs) {
			key(tb, "notFound").Cases = nil
			for _, id := range []string{"create.basic", "create.meta-a", "create.meta-b", "create.xml", "create.raw"} {
				in.Recorded[id] = []string{"notFound"}
			}
		}, "cases that check it: create.basic, create.meta-a, create.meta-b, create.raw, create.xml, ..."},
		{"a held key with about", func(tb *Table, in *Inputs) { key(tb, "hiddenKey").About = "why" }, "key hiddenKey: a held row takes no about, ref or note"},
		{"a gap key without about", func(tb *Table, in *Inputs) { key(tb, "unexpectedError").About = "" }, "key unexpectedError: give about"},
		{"a gap key without a ref", func(tb *Table, in *Inputs) { key(tb, "unexpectedError").Ref = "" }, "key unexpectedError: gap needs ref"},
		{"a key ref to no heading", func(tb *Table, in *Inputs) {
			key(tb, "unexpectedError").Ref = "coverage/leftovers.md#nope"
		}, "key unexpectedError: ref coverage/leftovers.md#nope: no such heading"},
		{"an unreachable key without a note", func(tb *Table, in *Inputs) { key(tb, "gone").Note = "" }, "key gone: unreachable needs note"},
		{"an outcome on a key cases check", func(tb *Table, in *Inputs) {
			k := key(tb, "notFound")
			k.Cases, k.Outcome, k.Note = nil, OutcomeUnreachable, "x"
		}, "key notFound: outcome unreachable, but cases check it: name them instead (keys.eventually)"},
		{"another outcome on a key", func(tb *Table, in *Inputs) { key(tb, "gone").Outcome = OutcomeNoEffect },
			`key gone: outcome "no-effect" isn't one of gap, unreachable, held`},
		{"a key's case that doesn't exist", func(tb *Table, in *Inputs) { key(tb, "notFound").Cases = []string{"nope"} }, "key notFound: cases: no case nope"},
		{"a key's case that doesn't check it", func(tb *Table, in *Inputs) {
			key(tb, "notFound").Cases = []string{"create.basic"}
		}, "key notFound: cases: create.basic doesn't check it: no step expects it, and no compared recording holds it"},
		{"a key's variant that doesn't check it", func(tb *Table, in *Inputs) {
			key(tb, "Params required").Cases = []string{"keys.variant-b"}
		}, "key Params required: cases: keys.variant-b doesn't check it"},
		{"a regex doesn't check a key", func(tb *Table, in *Inputs) { key(tb, "notFound").Cases = []string{"keys.regex"} }, "key notFound: cases: keys.regex doesn't check it"},
		{"a teardown step doesn't check a key", func(tb *Table, in *Inputs) { key(tb, "notFound").Cases = []string{"keys.teardown"} },
			"key notFound: cases: keys.teardown doesn't check it"},
		{"an ignored step doesn't check a key", func(tb *Table, in *Inputs) { key(tb, "notFound").Cases = []string{"keys.ignored"} },
			"key notFound: cases: keys.ignored doesn't check it"},
		{"another key in the recording", func(tb *Table, in *Inputs) {
			in.Recorded["keys.recorded"] = []string{"notFound"}
		}, "key noRecordings: cases: keys.recorded doesn't check it"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			tb, in := goodTable(), goodInputs(t)
			tt.change(tb, &in)
			probs := Check(tb, in)
			for _, p := range probs {
				if strings.Contains(p, tt.want) {
					return
				}
			}
			t.Errorf("want a problem with %q, got:\n%s", tt.want, strings.Join(probs, "\n"))
		})
	}
}

func TestSummary(t *testing.T) {
	tb := goodTable()
	s := Summarize(tb)
	if got, want := s.String(), "endpoints: 7 routes: 6 reached by cases, 1 held; 9 params: 6 with cases, 1 gap, 1 held, 1 no-effect; 9 keys: 6 with cases, 1 gap, 1 held, 1 unreachable"; got != want {
		t.Errorf("summary %q, want %q", got, want)
	}
	var b bytes.Buffer
	if err := WriteMarkdown(&b, s, nil); err != nil {
		t.Fatal(err)
	}
	md := b.String()
	for _, want := range []string{"### bbb-web endpoints\n", "What no case checks yet:", "- `create` `freeJoin`: free join (https://github.com/o/r/issues/1)\n",
		"- key `unexpectedError`: it failed (https://github.com/o/r/issues/3)\n",
		"\nKeys the code writes that no response carries:\n\n- `gone`: nothing calls it\n"} {
		if !strings.Contains(md, want) {
			t.Errorf("markdown lacks %q:\n%s", want, md)
		}
	}
	// A held row isn't listed.
	if strings.Contains(md, "secret") || strings.Contains(md, "test-convert") || strings.Contains(md, "hiddenKey") || strings.Contains(md, "doesn't fit") {
		t.Errorf("markdown:\n%s", md)
	}
	// A gap route is.
	tb.Routes[2].Outcome, tb.Routes[2].Ref = OutcomeGap, "https://github.com/o/r/issues/2"
	b.Reset()
	if err := WriteMarkdown(&b, Summarize(tb), nil); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(b.String(), "- `/bigbluebutton/presentation/test-convert` (https://github.com/o/r/issues/2)\n- `create` `freeJoin`") {
		t.Errorf("markdown with a gap route:\n%s", b.String())
	}
	b.Reset()
	if err := WriteMarkdown(&b, s, []string{"x: a problem"}); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(b.String(), "**The table doesn't fit its sources or the suite:**\n\n- x: a problem\n") {
		t.Errorf("markdown with a problem:\n%s", b.String())
	}
}
