package respschema

import (
	"encoding/json"
	"strings"
	"testing"
)

// answer folds lines into an answer of shape name and format.
func answer(t *testing.T, name, format string, lines ...string) Answer {
	t.Helper()
	root, err := Fold(lines, format)
	if err != nil {
		t.Fatal(err)
	}
	return Answer{Shape{name, format}, outcome(root), name + " " + lines[0], root}
}

func TestGenerate(t *testing.T) {
	answers := []Answer{
		answer(t, "isMeetingRunning", "xml", `/response/returncode "SUCCESS"`, `/response/running "false"`, `/response/at "<time>"`),
		answer(t, "isMeetingRunning", "xml", `/response/returncode "SUCCESS"`, `/response/running "true"`),
		answer(t, "isMeetingRunning", "xml", `/response/returncode "FAILED"`, `/response/messageKey "notFound"`, `/response/message`),
	}
	got, err := Generate(answers)
	if err != nil {
		t.Fatal(err)
	}
	data, err := Marshal(got[Shape{"isMeetingRunning", "xml"}])
	if err != nil {
		t.Fatal(err)
	}
	want := `{
  "$schema": "https://json-schema.org/draft/2020-12/schema",
  "title": "isMeetingRunning, XML",
  "description": "Every recorded answer of this shape, as the recordings hold it: normalized, so masked values read <time>, <random> and so on. Made by bbb-conform schemas from the recordings: record the cases again and run it, rather than edit this file.",
  "anyOf": [
    {
      "$ref": "#/$defs/success"
    },
    {
      "$ref": "#/$defs/error"
    }
  ],
  "$defs": {
    "success": {
      "type": "object",
      "properties": {
        "response": {
          "type": "object",
          "properties": {
            "returncode": {
              "type": "string",
              "enum": [
                "SUCCESS"
              ]
            },
            "running": {
              "type": "string",
              "enum": [
                "true",
                "false"
              ]
            },
            "at": {
              "type": "string",
              "enum": [
                "<time>"
              ]
            }
          },
          "required": [
            "returncode",
            "running"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "response"
      ],
      "additionalProperties": false
    },
    "error": {
      "type": "object",
      "properties": {
        "response": {
          "type": "object",
          "properties": {
            "returncode": {
              "type": "string",
              "enum": [
                "FAILED"
              ]
            },
            "messageKey": {
              "type": "string"
            },
            "message": {
              "type": "string",
              "enum": [
                ""
              ]
            }
          },
          "required": [
            "returncode",
            "messageKey",
            "message"
          ],
          "additionalProperties": false
        }
      },
      "required": [
        "response"
      ],
      "additionalProperties": false
    }
  }
}
`
	if string(data) != want {
		t.Errorf("got:\n%s", data)
	}
}

// schemaOf generates the one shape of answers and returns its outcome's
// schema as JSON.
func schemaOf(t *testing.T, outcome string, answers ...Answer) string {
	t.Helper()
	got, err := Generate(answers)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("%d shapes", len(got))
	}
	for _, s := range got {
		def := s.Defs.Success
		if outcome == Error {
			def = s.Defs.Error
		}
		b, err := json.Marshal(def)
		if err != nil {
			t.Fatal(err)
		}
		return strings.ReplaceAll(string(b), `\u003c`, "<")
	}
	return ""
}

func TestGenerateKinds(t *testing.T) {
	// JSON: each kind of value, arrays merged item by item, a member that
	// isn't always there, and a member of several kinds.
	got := schemaOf(t, Success,
		answer(t, "x", "json", `$.n 1`, `$.f 1.5`, `$.b true`, `$.z null`, `$.list[].k "a"`, `$.list[].k "b"`, `$.e {}`, `$.mixed 1`),
		answer(t, "x", "json", `$.n -2`, `$.f 2`, `$.b false`, `$.z null`, `$.list []`, `$.e {}`, `$.mixed "x"`, `$.extra "y"`),
	)
	for _, want := range []string{
		`"n":{"type":"integer"}`,
		`"f":{"type":"number"}`,
		`"b":{"type":"boolean"}`,
		`"z":{"type":"null"}`,
		`"list":{"type":"array","items":{"type":"object","properties":{"k":{"type":"string"}},"required":["k"],"additionalProperties":false}}`,
		`"e":{"type":"object","additionalProperties":false}`,
		`"mixed":{"anyOf":[{"type":"string"},{"type":"integer"}]}`,
		`"extra":{"type":"string"}`,
		`"required":["n","f","b","z","list","e","mixed"]`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("lacks %s:\n%s", want, got)
		}
	}
	// An empty array alone has no items.
	if got := schemaOf(t, Success, answer(t, "x", "json", `$.list []`)); !strings.Contains(got, `"list":{"type":"array"}`) {
		t.Errorf("empty list: %s", got)
	}
	// stuns answers FAILED with no response element.
	if got := schemaOf(t, Error, answer(t, "stuns", "json", `$.returncode "FAILED"`)); !strings.Contains(got, `"returncode":{"type":"string","enum":["FAILED"]}`) {
		t.Errorf("stuns: %s", got)
	}
	// Open maps take any member; customdata is empty when nothing was sent.
	got = schemaOf(t, Success,
		answer(t, "x", "xml", `/response/metadata/course "c"`, `/response/a/customdata`),
		answer(t, "x", "xml", `/response/metadata/other "o"`, `/response/a/customdata/color "red"`),
		answer(t, "x", "xml", `/response/metadata`),
	)
	for _, want := range []string{
		`"metadata":{"anyOf":[{"type":"object","additionalProperties":{"type":"string"}},{"type":"string","enum":[""]}]}`,
		`"customdata":{"anyOf":[{"type":"object","additionalProperties":{"type":"string"}},{"type":"string","enum":[""]}]}`,
	} {
		if !strings.Contains(got, want) {
			t.Errorf("lacks %s:\n%s", want, got)
		}
	}
	// An XML element that repeats in one answer is an array in all.
	got = schemaOf(t, Success,
		answer(t, "x", "xml", `/response/list/item "a"`, `/response/list/item "b"`),
		answer(t, "x", "xml", `/response/list/item "c"`),
	)
	if !strings.Contains(got, `"item":{"type":"array","items":{"type":"string"}}`) {
		t.Errorf("repeated: %s", got)
	}
}

func TestMergeStrings(t *testing.T) {
	for _, tt := range []struct {
		name string
		vals []string
		want string
	}{
		{"returncode", []string{"SUCCESS", "SUCCESS"}, `{"type":"string","enum":["SUCCESS"]}`},
		{"x", []string{"", ""}, `{"type":"string","enum":[""]}`},
		{"x", []string{"false", "false"}, `{"type":"string","enum":["true","false"]}`},
		{"x", []string{"true", ""}, `{"type":"string","enum":["true","false",""]}`},
		{"x", []string{"0", "-12"}, `{"type":"string","pattern":"^-?[0-9]+$"}`},
		{"x", []string{"0", ""}, `{"type":"string","pattern":"^(-?[0-9]+)?$"}`},
		{"x", []string{"<time>", "<sha1(meetingID)>-<time>", "<time>"}, `{"type":"string","enum":["<sha1(meetingID)>-<time>","<time>"]}`},
		{"x", []string{"<random>", ""}, `{"type":"string","enum":["<random>",""]}`},
		{"x", []string{"<time>", "0"}, `{"type":"string"}`},
		{"x", []string{"w_<id>"}, `{"type":"string"}`},
		{"x", []string{"true", "1"}, `{"type":"string"}`},
	} {
		b, err := json.Marshal(mergeStrings(tt.vals, tt.name))
		if err != nil {
			t.Fatal(err)
		}
		if got := strings.ReplaceAll(string(b), `\u003c`, "<"); strings.ReplaceAll(got, `\u003e`, ">") != tt.want {
			t.Errorf("%s %q: %s, want %s", tt.name, tt.vals, b, tt.want)
		}
	}
}

func TestTitle(t *testing.T) {
	for sh, want := range map[Shape]string{
		{"version", "xml"}:                   "The API's root call (the version), XML",
		{"route-presentation-slides", "xml"}: "Route presentation-slides, XML",
		{"getJoinUrl", "json"}:               "getJoinUrl, JSON",
	} {
		if got := title(sh); got != want {
			t.Errorf("title(%v) = %q", sh, got)
		}
	}
	if (Shape{"getJoinUrl", "json"}).File() != "getJoinUrl.json.json" {
		t.Error("File")
	}
}

func TestGenerateBadValue(t *testing.T) {
	root, err := Fold([]string{`$.a[] 1`, `$.a.b 2`}, "json")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := Generate([]Answer{{Shape{"x", "json"}, Success, "here", root}}); err == nil || !strings.Contains(err.Error(), "here: an array with a member") {
		t.Errorf("Generate: %v", err)
	}
}

func TestPropsOrder(t *testing.T) {
	// The order the answers give, the first answer's first; a name only a
	// later answer has comes after those.
	got := schemaOf(t, Success,
		answer(t, "x", "xml", `/response/c "1"`, `/response/a "1"`),
		answer(t, "x", "xml", `/response/c "1"`, `/response/b "1"`, `/response/a "1"`),
	)
	if i, j, k := strings.Index(got, `"c":`), strings.Index(got, `"a":`), strings.Index(got, `"b":`); !(i < j && j < k) {
		t.Errorf("order: %s", got)
	}
	// An order from elsewhere is ignored: the names are sorted.
	s := mergeObjects([]map[string]any{{"b": "1", "a": "1"}}, "", map[string][]string{"": {"z"}})
	if s.Properties[0].Name != "a" || s.Properties[1].Name != "b" {
		t.Errorf("fallback order: %+v", s.Properties)
	}
}
