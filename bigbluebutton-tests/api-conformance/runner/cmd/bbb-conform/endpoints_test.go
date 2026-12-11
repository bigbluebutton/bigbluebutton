package main

import (
	"bytes"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestEndpoints(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) string {
		t.Helper()
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	// Each other call the test cases send has its mapping and row, and the
	// API prefix its via row, so that every path they reach has one.
	var calls = []struct{ name, method string }{{"end", "GET"}, {"getJoinUrl", "GET"}, {"getMeetingInfo", "GET"},
		{"getMeetings", "GET"}, {"insertDocument", "POST"}, {"isMeetingRunning", "GET"}, {"join", "GET"},
		{"putRecordingTextTrack", "POST"}, {"stuns", "GET"}}
	var rows, maps strings.Builder
	for _, c := range calls {
		fmt.Fprintf(&rows, "  - path: \"/bigbluebutton/api/%s\"\n    controller: api\n    methods: {%s: %s}\n    about: \"the %s call\"\n", c.name, c.method, c.name, c.name)
		fmt.Fprintf(&maps, "    \"/bigbluebutton/api/%s\"(controller: \"api\") {\n      action = [%s: '%s']\n    }\n", c.name, c.method, c.name)
	}
	table := write("catalogue/endpoints.yaml", `routes:
  - path: "/bigbluebutton/api/create"
    controller: api
    methods: {GET: create}
    about: "the create call"
`+rows.String()+`  - path: "/bigbluebutton/api"
    via: catch-all
    controller: api
    methods: {GET: index}
    about: "the version"
params:
  - call: create
    name: name
    effect: "the meeting's name"
    cases: [create.validation.name-length]
  - call: create
    name: freeJoin
    outcome: gap
    effect: "free join"
    ref: https://github.com/o/r/issues/1
keys:
  - key: checksumError
    about: "a bad checksum"
    cases: [getMeetings.checksum.errors]
  - key: noConfigFound
    outcome: unreachable
    note: "nothing calls it"
`)
	mappings := write("UrlMappings.groovy", `class UrlMappings {
  static mappings = {
    "/bigbluebutton/api/create"(controller: "api") {
      action = [GET: 'create']
    }
`+maps.String()+`    "/bigbluebutton/$controller/$action?/$id?(.${format})?" {
    }
  }
}
`)
	write("docs/create.tsx", "    {\n        name: \"name\",\n    },\n    {\n        name: \"freeJoin\",\n    },\n")
	write("more-docs/create.tsx", "  name: \"name\",\n  name: \"freeJoin\",\n  name: \"record\",\n")
	target := write("targets/bbb-web.yaml", "name: bbb-web\nroutes: {}\n")
	badMappings := write("bad.groovy", `"/bigbluebutton/api/create"(controller: "api")`+"\n")
	write("src/bigbluebutton-web/grails-app/controllers/ApiController.groovy", `invalid("checksumError", "x")`+"\n")
	write("src/bbb-common-web/src/main/java/org/bigbluebutton/api/ApiErrors.java", `errors.add(new String[] {"noConfigFound", "x"});`+"\n")
	write("src/bbb-common-web/src/main/scala/org/bigbluebutton/api2/domain/Types.scala", "\n")
	write("src/bbb-common-web/src/main/scala/org/bigbluebutton/api2/util/Helper.scala", "\n")
	write("bad-golden/getMeetings/getMeetings.checksum.errors.txt", "case other\n")
	args := func(extra ...string) []string {
		return append([]string{"endpoints", "--table", table, "--mappings", mappings, "--docs", filepath.Join(dir, "docs"),
			"--source", filepath.Join(dir, "src"), "--golden", filepath.Join(dir, "golden"),
			"--target", target, "--cases", "../../testdata/cases", "--fixtures", "../../testdata/fixtures"}, extra...)
	}
	md := filepath.Join(dir, "out", "endpoints.md")
	for _, tt := range []struct {
		name   string
		args   []string
		code   int
		stdout string
		stderr string
	}{
		{"the table fits", args("--md", md), exitOK, "endpoints: 11 routes: 11 reached by cases; 2 params: 1 with cases, 1 gap; 2 keys: 1 with cases, 1 unreachable", ""},
		{"a param with no row", append(args(), "--docs", filepath.Join(dir, "more-docs")), exitFailed, "endpoints: 11 routes", "create record: no row"},
		{"a param with no row: the count", append(args(), "--docs", filepath.Join(dir, "more-docs")), exitFailed, "", "the endpoints table has 1 problem(s)"},
		{"no table", append(args(), "--table", filepath.Join(dir, "nope.yaml")), exitUsage, "", "nope.yaml"},
		{"mappings it can't read", append(args(), "--mappings", badMappings), exitUsage, "", "a mapping without a block"},
		{"no docs", append(args(), "--docs", filepath.Join(dir, "nope")), exitUsage, "", "no .tsx tables"},
		{"no target", append(args(), "--target", filepath.Join(dir, "nope.yaml")), exitUsage, "", "nope.yaml"},
		{"no code to scan", append(args(), "--source", dir), exitUsage, "", "bigbluebutton-web"},
		{"a recording that doesn't parse", append(args(), "--golden", filepath.Join(dir, "bad-golden")), exitUsage, "", `records case "other"`},
		{"cases that don't load", append(args(), "--cases", "../../internal/spec/testdata/invalid"), exitUsage, "", "problem(s) loading the cases in ../../internal/spec/testdata/invalid\n"},
		{"an argument", append(args(), "extra"), exitUsage, "", "unexpected argument"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tt.args, &stdout, &stderr)
			if code != tt.code || !strings.Contains(stdout.String(), tt.stdout) || !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
			}
		})
	}
	data, err := os.ReadFile(md)
	if err != nil || !strings.Contains(string(data), "### bbb-web endpoints") || !strings.Contains(string(data), "`freeJoin`: free join") ||
		!strings.Contains(string(data), "- `noConfigFound`: nothing calls it") {
		t.Errorf("summary: %q, %v", data, err)
	}
}
