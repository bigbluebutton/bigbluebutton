package respschema

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// writeSchemas generates the answers' schemas into a new directory.
func writeSchemas(t *testing.T, answers ...Answer) string {
	t.Helper()
	dir := t.TempDir()
	schemas, err := Generate(answers)
	if err != nil {
		t.Fatal(err)
	}
	for sh, s := range schemas {
		data, err := Marshal(s)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, sh.File()), data, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	return dir
}

// wantProblems checks that each want is part of one problem, and that
// there are no others.
func wantProblems(t *testing.T, probs []string, want ...string) {
	t.Helper()
	if len(probs) != len(want) {
		t.Errorf("%d problems, want %d:\n%s", len(probs), len(want), strings.Join(probs, "\n"))
		return
	}
	for i, w := range want {
		if !strings.Contains(probs[i], w) {
			t.Errorf("problem %d: %s\nwant it to contain %q", i, probs[i], w)
		}
	}
}

func TestCheck(t *testing.T) {
	one := answer(t, "getMeetingInfo", "xml", `/response/returncode "SUCCESS"`,
		`/response/attendees/attendee/userID "a"`, `/response/attendees/attendee/role "VIEWER"`,
		`/response/attendees/attendee/userID "b"`, `/response/attendees/attendee/role "VIEWER"`)
	// One attendee: an array all the same, as the schema says.
	single := answer(t, "getMeetingInfo", "xml", `/response/returncode "SUCCESS"`,
		`/response/attendees/attendee/userID "c"`, `/response/attendees/attendee/role "MODERATOR"`)
	failed := answer(t, "getMeetingInfo", "xml", `/response/returncode "FAILED"`, `/response/messageKey "notFound"`)
	tracks := answer(t, "getRecordingTextTracks", "json", `$.response.returncode "SUCCESS"`, `$.response.tracks[].kind "subtitles"`)
	dir := writeSchemas(t, one, single, failed, tracks)

	probs, n := Check(dir, []Answer{one, single, failed, tracks})
	wantProblems(t, probs)
	if n != 4 {
		t.Errorf("checked %d", n)
	}

	// A field the schema lacks, a required one missing, a value it refuses.
	probs, _ = Check(dir, []Answer{
		one, failed, tracks,
		answer(t, "getMeetingInfo", "xml", `/response/returncode "SUCCESS"`,
			`/response/attendees/attendee/userID "d"`, `/response/attendees/attendee/role "x"`, `/response/attendees/attendee/extra "x"`),
		answer(t, "getMeetingInfo", "xml", `/response/returncode "FAILED"`),
		answer(t, "getRecordingTextTracks", "json", `$.response.returncode "SUCCESS"`, `$.response.tracks[].kind 1`),
	})
	wantProblems(t, probs,
		`getMeetingInfo.xml.json: /response/attendees/attendee[0]: additional properties 'extra' not allowed`,
		"getMeetingInfo /response/returncode \"FAILED\": getMeetingInfo.xml.json: /response: missing property 'messageKey'",
		`getRecordingTextTracks.json.json: $.response.tracks[0].kind: got number, want string`,
	)

	// The schema of a shape no answer has. Without the answer with two
	// attendees, attendee no longer repeats: the schema's array is wider
	// than the answers, which still fit it.
	probs, _ = Check(dir, []Answer{single, failed})
	wantProblems(t, probs,
		"getMeetingInfo.xml.json: not what bbb-conform schemas makes from the recordings, though they fit it",
		"getRecordingTextTracks.json.json: no recorded answer has this shape",
	)
	probs, _ = Check(dir, []Answer{failed, tracks, answer(t, "getMeetingInfo", "xml", `/response/returncode "SUCCESS"`)})
	wantProblems(t, probs,
		"getMeetingInfo.xml.json: /response: missing property 'attendees'",
		"getMeetingInfo.xml.json: success /response/attendees: no recorded answer has it",
		"getMeetingInfo.xml.json: success /response/attendees/attendee: no recorded answer has it",
		"getMeetingInfo.xml.json: success /response/attendees/attendee/role: no recorded answer has it",
		"getMeetingInfo.xml.json: success /response/attendees/attendee/userID: no recorded answer has it",
	)
	probs, _ = Check(dir, []Answer{one, single, failed, answer(t, "getRecordingTextTracks", "json", `$.response.returncode "SUCCESS"`, `$.response.tracks []`)})
	wantProblems(t, probs, "getRecordingTextTracks.json.json: success $.response.tracks.kind: no recorded answer has it")

	// A shape with no schema, and an outcome its schema lacks.
	probs, _ = Check(dir, []Answer{one, single, failed, tracks, answer(t, "end", "xml", `/response/returncode "SUCCESS"`)})
	wantProblems(t, probs, "end.xml.json: no schema for 1 recorded answer(s), such as end /response/returncode")
	probs, _ = Check(dir, []Answer{one, single, failed, tracks, answer(t, "getRecordingTextTracks", "json", `$.response.returncode "FAILED"`)})
	wantProblems(t, probs, "getRecordingTextTracks.json.json: no error schema, for 1 recorded answer(s)")

	// An outcome no answer has any more: its schema, and the fields only
	// it names, would otherwise go unchecked.
	probs, _ = Check(dir, []Answer{one, single, tracks})
	wantProblems(t, probs, "getMeetingInfo.xml.json: $defs.error, but no recorded answer has that outcome")
}

// TestCheckExact covers what only the comparison with Generate catches: a
// schema the answers fit, every field of which some answer has, that is
// still not what schemas would write.
func TestCheckExact(t *testing.T) {
	timed := answer(t, "x", "json", `$.at "<time>"`, `$.n 1`)
	random := answer(t, "x", "json", `$.at "<random>"`, `$.n 2`)
	dir := writeSchemas(t, timed, random)
	name := filepath.Join(dir, "x.json.json")
	probs, _ := Check(dir, []Answer{timed, random})
	wantProblems(t, probs)

	// A value no answer has any more stays allowed.
	probs, _ = Check(dir, []Answer{timed})
	wantProblems(t, probs, "x.json.json: not what bbb-conform schemas makes from the recordings, though they fit it: run it and review the diff")

	// The answers in another order: the fields go in another order too.
	reordered := answer(t, "x", "json", `$.n 1`, `$.at "<time>"`)
	probs, _ = Check(dir, []Answer{reordered, random})
	wantProblems(t, probs, "x.json.json: not what bbb-conform schemas makes")

	// A checkout with CRLF line ends is the same file.
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, bytes.ReplaceAll(data, []byte("\n"), []byte("\r\n")), 0o644); err != nil {
		t.Fatal(err)
	}
	probs, _ = Check(dir, []Answer{timed, random})
	wantProblems(t, probs)

	// An edit by hand that changes nothing a validator sees.
	if err := os.WriteFile(name, append(data, '\n'), 0o644); err != nil {
		t.Fatal(err)
	}
	probs, _ = Check(dir, []Answer{timed, random})
	wantProblems(t, probs, "x.json.json: not what bbb-conform schemas makes")

	// A problem that says more is reported instead.
	probs, _ = Check(dir, []Answer{timed, random, answer(t, "x", "json", `$.at "<time>"`, `$.n 1`, `$.extra 1`)})
	wantProblems(t, probs, "x.json.json: $: additional properties 'extra' not allowed")
}

func TestCheckLimits(t *testing.T) {
	base := answer(t, "x", "json", `$.a "1"`)
	dir := writeSchemas(t, base)
	// Many problems in one answer are cut short.
	probs, _ := Check(dir, []Answer{base, answer(t, "x", "json", `$.a "1"`, `$.b 1`, `$.c 1`, `$.d 1`, `$.e 1`, `$.f 1`, `$.g 1`)})
	if len(probs) != 1 || !strings.Contains(probs[0], "additional properties") {
		t.Errorf("problems:\n%s", strings.Join(probs, "\n"))
	}
	probs, _ = Check(dir, []Answer{base, answer(t, "x", "json", `$.a 1`), answer(t, "x", "json", `$.a []`), answer(t, "x", "json", `$.a {}`),
		answer(t, "x", "json", `$.a true`), answer(t, "x", "json", `$.a null`), answer(t, "x", "json", `$ 1`)})
	if len(probs) != 6 {
		t.Errorf("problems:\n%s", strings.Join(probs, "\n"))
	}
	var many []string
	for i := 0; i < 8; i++ {
		many = append(many, `$.list[] `+string(rune('1'+i)))
	}
	dir = writeSchemas(t, answer(t, "y", "json", `$.list[] "a"`))
	probs, _ = Check(dir, []Answer{answer(t, "y", "json", `$.list[] "a"`), answer(t, "y", "json", many...)})
	if len(probs) != maxPerAnswer+1 || !strings.HasSuffix(probs[maxPerAnswer], "and more") {
		t.Errorf("problems:\n%s", strings.Join(probs, "\n"))
	}
}

func TestCheckBadFiles(t *testing.T) {
	a := answer(t, "x", "xml", `/response/returncode "SUCCESS"`)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "x.xml.json"), []byte("{"), 0o644); err != nil {
		t.Fatal(err)
	}
	probs, _ := Check(dir, []Answer{a})
	wantProblems(t, probs, "x.xml.json: ")
	if err := os.WriteFile(filepath.Join(dir, "x.xml.json"), []byte(`{"$defs":{"success":{"type":"nonsense"}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	probs, _ = Check(dir, []Answer{a})
	wantProblems(t, probs, "x.xml.json: ")
	if !strings.Contains(probs[0], "/$defs/success/type") {
		t.Errorf("a schema that doesn't compile: %s", probs[0])
	}
	if err := os.WriteFile(filepath.Join(dir, "x.xml.json"), []byte(`{"$defs":{"error":{}}}`), 0o644); err != nil {
		t.Fatal(err)
	}
	probs, _ = Check(dir, []Answer{a})
	wantProblems(t, probs,
		"x.xml.json: no success schema, for 1 recorded answer(s)",
		"x.xml.json: $defs.error, but no recorded answer has that outcome",
	)
	if err := os.Mkdir(filepath.Join(dir, "x.json.json"), 0o755); err != nil {
		t.Fatal(err)
	}
	probs, _ = Check(dir, []Answer{answer(t, "x", "json", `$.a 1`)})
	wantProblems(t, probs, "x.json.json: is a directory", "x.xml.json: no recorded answer has this shape")
	probs, _ = Check(filepath.Join(dir, "missing"), nil)
	wantProblems(t, probs, "missing")
}

func TestLocation(t *testing.T) {
	for _, tt := range []struct {
		tokens []string
		format string
		want   string
	}{
		{nil, "xml", "(the answer)"},
		{nil, "json", "$"},
		{[]string{"response", "attendees", "attendee", "1", "@id"}, "xml", "/response/attendees/attendee[1]/@id"},
		{[]string{"response", "tracks", "0", "kind"}, "json", "$.response.tracks[0].kind"},
	} {
		if got := location(tt.tokens, tt.format); got != tt.want {
			t.Errorf("location(%q, %s) = %q, want %q", tt.tokens, tt.format, got, tt.want)
		}
	}
}

func TestSchemaWalks(t *testing.T) {
	s := map[string]any{"anyOf": []any{
		map[string]any{"properties": map[string]any{
			"a": map[string]any{"type": "array", "items": map[string]any{"properties": map[string]any{"b": map[string]any{}}}},
			"c": map[string]any{"anyOf": []any{map[string]any{"type": "array"}, map[string]any{"type": "string"}}},
			"d": map[string]any{"oneOf": []any{map[string]any{"properties": map[string]any{"e": true}}}},
		}},
		"not a schema",
	}}
	paths := map[string]bool{}
	schemaPaths(s, "", paths)
	for _, p := range []string{"/a", "/a/b", "/c", "/d", "/d/e"} {
		if !paths[p] {
			t.Errorf("schemaPaths lacks %s: %v", p, paths)
		}
	}
	arrays := map[string]bool{}
	arrayPaths(s, "", arrays)
	if len(arrays) != 2 || !arrays["/a"] || !arrays["/c"] {
		t.Errorf("arrayPaths: %v", arrays)
	}
	if allows("x", "array") || defOf("x", Success) != nil {
		t.Error("a schema that isn't an object")
	}
}
