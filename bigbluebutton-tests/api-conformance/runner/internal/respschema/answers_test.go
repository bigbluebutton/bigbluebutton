package respschema

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/golden"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

func call(name, method string) spec.Step {
	return spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{Call: name, HasCall: true, Method: method}}
}

// record writes c's recording under dir, a section's lines per step.
func record(t *testing.T, dir string, c *spec.Case, lines ...[]string) {
	t.Helper()
	var got []golden.Step
	for i, l := range lines {
		got = append(got, golden.Step{Key: golden.Key{Phase: "steps", Index: i}, Lines: l})
	}
	f, err := golden.Build(c, "bbb-web", got)
	if err != nil {
		t.Fatal(err)
	}
	data, err := f.Format()
	if err != nil {
		t.Fatal(err)
	}
	name := golden.Path(dir, c)
	if err := os.MkdirAll(filepath.Dir(name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, data, 0o644); err != nil {
		t.Fatal(err)
	}
}

func TestReadAnswers(t *testing.T) {
	dir := t.TempDir()
	documented := call("create", "GET")
	documented.Golden = "document"
	route := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{Route: "connection-graphql-authz", Method: "POST"}}
	url := spec.Step{Kind: spec.KindCall, Call: &spec.CallStep{URL: "${sinkUrl}/x", Method: "GET"}}
	bus := spec.Step{Kind: spec.KindBus, Bus: &spec.BusStep{Name: "MeetingCreatedEvtMsg"}}
	a := &spec.Case{ID: "create.a", Endpoint: "create", Steps: []spec.Step{
		call("create", "POST"), call("", "GET"), documented, route, url, bus, call("end", "GET"), call("end", "GET"),
	}}
	record(t, dir, a,
		[]string{"status 200", "body xml", `/response/returncode "SUCCESS"`},
		[]string{"status 200", "body json", `$.response.returncode "SUCCESS"`},
		[]string{"status 200", "body xml", `/response/returncode "SUCCESS"`},
		[]string{"status 200", "body json", `$.response "authorized"`},
		[]string{"status 200", "body xml", `/a "1"`},
		[]string{`MeetingCreatedEvtMsg`},
		[]string{"status 200", "body text 3 bytes, sha256 0", "x"},
		// Cut short: what is there isn't the whole answer.
		[]string{"status 200", "body xml", `/response/returncode "SUCCESS"`, `/response/x "1"`, "body cut short"},
	)
	b := &spec.Case{ID: "create.b", Endpoint: "create", Steps: []spec.Step{call("end", "GET")}}
	record(t, dir, b, []string{"status 200", "body xml", `/response/returncode "FAILED"`, `/response/x//y`})
	// A name that would put its schema file elsewhere.
	c := &spec.Case{ID: "create.c", Endpoint: "create", Steps: []spec.Step{call("../x", "GET")}}
	record(t, dir, c, []string{"status 200", "body xml", `/response/returncode "SUCCESS"`})
	missing := &spec.Case{ID: "create.missing", Endpoint: "create", Steps: []spec.Step{call("end", "GET")}}
	nothing := &spec.Case{ID: "create.nothing", Endpoint: "create", Steps: []spec.Step{{Kind: spec.KindWait}}}

	got, probs := ReadAnswers(dir, []*spec.Case{b, c, missing, nothing, a})
	var shapes []string
	for _, x := range got {
		shapes = append(shapes, x.Shape.File()+" "+x.Outcome+" "+strings.TrimPrefix(x.Where, dir))
	}
	want := []string{
		"create.xml.json success /create/create.a.txt: step 1",
		"version.json.json success /create/create.a.txt: step 2",
		"route-connection-graphql-authz.json.json success /create/create.a.txt: step 4",
	}
	if strings.Join(shapes, "\n") != strings.Join(want, "\n") {
		t.Errorf("answers:\n%s", strings.Join(shapes, "\n"))
	}
	wantProblems(t, probs,
		`create.b.txt: step 1: can't read the answer: "/response/x//y" isn't an XML path`,
		`create.c.txt: step 1: call ../x: "../x" isn't the name of a call or route`,
	)

	// A recording that doesn't parse.
	if err := os.WriteFile(golden.Path(dir, b), []byte("case other\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	_, probs = ReadAnswers(dir, []*spec.Case{b})
	wantProblems(t, probs, "create.b.txt")
}

func TestShapeName(t *testing.T) {
	for label, want := range map[string]string{
		"call create":                    "create",
		"call create (POST)":             "create",
		`call ""`:                        "version",
		`call "" (HEAD)`:                 "version",
		"route x (POST)":                 "route-x",
		"route connection-graphql-authz": "route-connection-graphql-authz",
		"call get_x2":                    "get_x2",
		"url ${sinkUrl}/x":               "",
		"bus MeetingCreatedEvtMsg":       "",
		"call":                           "",
		"route":                          "",
		"call ../x":                      "error",
		"route ../../x":                  "error",
		"call a/b":                       "error",
		`call a\b`:                       "error",
		"call .x":                        "error",
		"call -x":                        "error",
		"route x.y":                      "error",
	} {
		got, err := shapeName(label)
		if err != nil {
			got = "error"
		}
		if got != want {
			t.Errorf("shapeName(%q) = %q (%v), want %q", label, got, err, want)
		}
	}
}

func TestOutcome(t *testing.T) {
	for _, tt := range []struct {
		format string
		lines  []string
		want   string
	}{
		{"xml", []string{`/response/returncode "FAILED"`}, Error},
		{"xml", []string{`/response/returncode "SUCCESS"`}, Success},
		{"xml", []string{`/conference/@id "x"`}, Success},
		{"json", []string{`$.response.returncode "FAILED"`}, Error},
		{"json", []string{`$.returncode "FAILED"`}, Error},
		{"json", []string{`$.response "unauthorized"`}, Success},
		{"json", []string{`$.returncode null`}, Success},
		// Two returncodes: neither decides.
		{"xml", []string{`/response/returncode "FAILED"`, `/response/returncode "FAILED"`}, Success},
	} {
		root, err := Fold(tt.lines, tt.format)
		if err != nil {
			t.Fatal(err)
		}
		if got := outcome(root); got != tt.want {
			t.Errorf("outcome(%q) = %s", tt.lines, got)
		}
	}
}
