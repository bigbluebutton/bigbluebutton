package respschema

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/golden"
)

// flatten writes a tree as the recordings do, so a test can check that
// Fold loses nothing.
func flatten(root *Node, format string) []string {
	var out []string
	var visit func(n *Node, path string)
	visit = func(n *Node, path string) {
		p := path
		switch {
		case format == "xml":
			p += "/" + n.Name
		case n.Name == "$":
			p = "$"
		case n.Name == "[]":
			p += "[]"
		case strings.ContainsAny(n.Name, "./"):
			p += "['" + n.Name + "']"
		default:
			p += "." + n.Name
		}
		for _, a := range n.Attrs {
			out = append(out, p+"/@"+a.Name+" "+strconv.Quote(a.Value))
		}
		if n.Text != nil {
			switch {
			case n.Raw:
				out = append(out, p+" "+*n.Text)
			case *n.Text == "" && format == "xml":
				out = append(out, p)
			default:
				out = append(out, p+" "+strconv.Quote(*n.Text))
			}
		}
		for _, k := range n.Kids {
			visit(k, p)
		}
	}
	for _, k := range root.Kids {
		visit(k, "")
	}
	return out
}

func fold(t *testing.T, format string, lines ...string) *Node {
	t.Helper()
	root, err := Fold(lines, format)
	if err != nil {
		t.Fatal(err)
	}
	if back := flatten(root, format); !reflect.DeepEqual(back, lines) {
		t.Fatalf("flattened again:\n%s\nwant:\n%s", strings.Join(back, "\n"), strings.Join(lines, "\n"))
	}
	return root
}

func value(t *testing.T, root *Node, format string, arrays map[string]bool) string {
	t.Helper()
	v, err := Value(root, format, arrays)
	if err != nil {
		t.Fatal(err)
	}
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestFoldXML(t *testing.T) {
	root := fold(t, "xml",
		`/response/returncode "SUCCESS"`,
		`/response/messageKey`,
		`/response/attendees/attendee/userID "a"`,
		`/response/attendees/attendee/customdata`,
		`/response/attendees/attendee/userID "b"`,
		`/response/attendees/attendee/customdata/color "red"`,
		`/response/images/image/@alt "one"`,
		`/response/images/image/@width "10"`,
		`/response/images/image "u1"`,
		`/response/images/image/@alt "two"`,
		`/response/images/image "u2"`,
		`/response/slides/slide/@name "s1"`,
		`/response/slides/slide`,
		`/response/slides/slide/@name "s2"`,
		`/response/slides/slide`,
		`/response/one/item "x"`,
	)
	want := `{"response":{"attendees":{"attendee":[{"customdata":"","userID":"a"},{"customdata":{"color":"red"},"userID":"b"}]},` +
		`"images":{"image":[{"#text":"u1","@alt":"one","@width":"10"},{"#text":"u2","@alt":"two"}]},"messageKey":"",` +
		`"one":{"item":["x"]},"returncode":"SUCCESS","slides":{"slide":[{"@name":"s1"},{"@name":"s2"}]}}}`
	if got := value(t, root, "xml", map[string]bool{"/response/one/item": true}); got != want {
		t.Errorf("value:\n%s\nwant\n%s", got, want)
	}
	reps := map[string]bool{}
	Repeated(root, reps)
	if want := map[string]bool{"/response/attendees/attendee": true, "/response/images/image": true, "/response/slides/slide": true}; !reflect.DeepEqual(reps, want) {
		t.Errorf("repeated: %v", reps)
	}
	// A repeated element whose kids repeat too: each recording's formats.
	root = fold(t, "xml",
		`/response/recordings/recording/recordID "r1"`,
		`/response/recordings/recording/playback/format/type "a"`,
		`/response/recordings/recording/playback/format/url "u1"`,
		`/response/recordings/recording/playback/format/type "b"`,
		`/response/recordings/recording/playback/format/url "u2"`,
		`/response/recordings/recording/recordID "r2"`,
		`/response/recordings/recording/playback/format/type "c"`,
		`/response/recordings/recording/playback/format/url "u3"`,
	)
	want = `{"response":{"recordings":{"recording":[{"playback":{"format":[{"type":"a","url":"u1"},{"type":"b","url":"u2"}]},"recordID":"r1"},` +
		`{"playback":{"format":{"type":"c","url":"u3"}},"recordID":"r2"}]}}}`
	if got := value(t, root, "xml", nil); got != want {
		t.Errorf("value:\n%s\nwant\n%s", got, want)
	}
	// Lines can't tell <a><b>1</b></a><a><b>2</b></a> from
	// <a><b>1</b><b>2</b></a>: the repeat goes as deep as it can.
	root = fold(t, "xml", `/response/a/b "1"`, `/response/a/b "2"`)
	if got := value(t, root, "xml", nil); got != `{"response":{"a":{"b":["1","2"]}}}` {
		t.Errorf("value: %s", got)
	}
}

func TestFoldJSON(t *testing.T) {
	root := fold(t, "json",
		`$.response.returncode "SUCCESS"`,
		`$.response.tracks[].href "a"`,
		`$.response.tracks[].href "b"`, // an item of one member: the next item
		`$.response.list[] 1`,
		`$.response.list[] 2.5`,
		`$.response.nested[][] true`,
		`$.response.nested[][] null`,
		`$.response.nested[] []`,
		`$.response.empty {}`,
		`$.response['a.b/c'] "x"`,
		`$.response.n -3`,
	)
	want := `{"response":{"a.b/c":"x","empty":{},"list":[1,2.5],"n":-3,"nested":[[true,null],[]],"returncode":"SUCCESS","tracks":[{"href":"a"},{"href":"b"}]}}`
	if got := value(t, root, "json", nil); got != want {
		t.Errorf("value:\n%s\nwant\n%s", got, want)
	}
	// stuns answers with no response element.
	root = fold(t, "json", `$.returncode "FAILED"`, `$.logoutURL ""`)
	if got := value(t, root, "json", nil); got != `{"logoutURL":"","returncode":"FAILED"}` {
		t.Errorf("value: %s", got)
	}
}

func TestFoldErrors(t *testing.T) {
	for _, tt := range []struct {
		format string
		lines  []string
		want   string
	}{
		{"xml", []string{`/response/a "x`}, "can't read the value"},
		{"xml", []string{`response/a "x"`}, "isn't an XML path"},
		{"xml", []string{`/response//a`}, "isn't an XML path"},
		{"xml", []string{`/response/a/`}, "isn't an XML path"},
		{"xml", []string{`/response/@a`}, "an attribute without a name or a value"},
		{"xml", []string{`/response/@ "x"`}, "an attribute without a name or a value"},
		{"xml", []string{`/a "x"`, `/b "y"`}, "2 documents, not one"},
		{"xml", nil, "0 documents, not one"},
		{"json", []string{`$.a "x`}, "can't read the value"},
		{"json", []string{`$.a`}, "has no value"},
		{"json", []string{`a 1`}, "a JSON path starts with $"},
		{"json", []string{`$['a 1`}, "a ['name'] that doesn't end"},
		{"json", []string{`$..a 1`}, "a member without a name"},
		{"json", []string{`$a 1`}, `can't read "a"`},
		{"json", []string{`$.a 1`, `$.a 2`}, "2 documents, not one"},
		{"text", []string{`x`}, `no body format "text"`},
	} {
		if _, err := Fold(tt.lines, tt.format); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("Fold(%q, %s): %v, want %q", tt.lines, tt.format, err, tt.want)
		}
	}
	// A tree Fold can't have made: JSON with something other than $.
	if _, err := Fold([]string{`/x "1"`}, "json"); err == nil {
		t.Error("an XML line read as JSON: no error")
	}
	for _, tt := range []struct {
		lines []string
		want  string
	}{
		{[]string{`$.a 1x`}, "can't read the JSON value 1x"},
		{[]string{`$.a "x"`, `$.a "y"`}, ""}, // two documents: Fold refuses it first
		{[]string{`$.a[] 1`, `$.a.b 2`}, `an array with a member "b"`},
		{[]string{`$.a.b 1`, `$.a[] 2`}, "an object with an array item"},
		{[]string{`$.a []x`}, "can't read the JSON value []x"},
	} {
		root, err := Fold(tt.lines, "json")
		if tt.want == "" {
			if err == nil {
				t.Errorf("Fold(%q): no error", tt.lines)
			}
			continue
		}
		if err != nil {
			t.Fatalf("Fold(%q): %v", tt.lines, err)
		}
		if _, err := Value(root, "json", nil); err == nil || !strings.Contains(err.Error(), tt.want) {
			t.Errorf("Value(%q): %v, want %q", tt.lines, err, tt.want)
		}
	}
}

// TestFoldSuite folds every compared answer the suite records and writes
// it again: Fold must lose nothing.
func TestFoldSuite(t *testing.T) {
	dir := filepath.Join("..", "..", "..", "golden", "bbb-web")
	files, _ := filepath.Glob(filepath.Join(dir, "*", "*.txt"))
	if len(files) == 0 {
		if os.Getenv("BBB_CONFORM_SUITE") == "1" {
			t.Fatalf("BBB_CONFORM_SUITE is set, but %s has no recordings", dir)
		}
		t.Skip("no recordings")
	}
	n := 0
	for _, name := range files {
		f, err := golden.Read(name)
		if err != nil {
			t.Fatal(err)
		}
		for _, s := range f.Sections {
			format, body := bodyOf(s.Lines)
			if format == "" {
				continue
			}
			root, err := Fold(body, format)
			if err != nil {
				t.Errorf("%s: %s: %v", name, stepName(s), err)
				continue
			}
			if back := flatten(root, format); !reflect.DeepEqual(back, body) {
				t.Errorf("%s: %s: flattened again, it differs", name, stepName(s))
			}
			if _, err := Value(root, format, nil); err != nil {
				t.Errorf("%s: %s: %v", name, stepName(s), err)
			}
			n++
		}
	}
	t.Logf("%d answers", n)
}
