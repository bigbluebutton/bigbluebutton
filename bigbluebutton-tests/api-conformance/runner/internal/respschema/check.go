package respschema

import (
	"bytes"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"

	"github.com/santhosh-tekuri/jsonschema/v6"
	"golang.org/x/text/language"
	"golang.org/x/text/message"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// maxPerAnswer bounds the problems one answer reports.
const maxPerAnswer = 5

var printer = message.NewPrinter(language.English)

// Check checks the schemas in dir against the answers: each answer fits its
// shape's schema for its outcome, each field a schema names is in some
// answer, each outcome a schema has is some answer's, each schema file is
// for a shape some answer has, and each file is, byte for byte, what
// Generate and Marshal make of the answers (a checkout's CRLF line ends
// aside). The last covers the others, which say what is wrong; it also
// catches a schema that stays wider than the answers, such as a value or
// an array no answer has any more. It returns the problems and how many
// answers it checked.
func Check(dir string, answers []Answer) ([]string, int) {
	byShape := map[Shape][]Answer{}
	for _, a := range answers {
		byShape[a.Shape] = append(byShape[a.Shape], a)
	}
	shapes := make([]Shape, 0, len(byShape))
	for sh := range byShape {
		shapes = append(shapes, sh)
	}
	sort.Slice(shapes, func(i, j int) bool { return shapes[i].File() < shapes[j].File() })

	var probs []string
	made, genErr := Generate(answers)
	if genErr != nil {
		// An answer Value can't read: checkShape reports it too, unless
		// the schema it is checked by reads it.
		probs = append(probs, genErr.Error())
	}
	checked := 0
	files := map[string]bool{}
	for _, sh := range shapes {
		files[sh.File()] = true
		p, n := checkShape(dir, sh, byShape[sh], made[sh])
		for _, x := range p {
			if genErr == nil || x != genErr.Error() {
				probs = append(probs, x)
			}
		}
		checked += n
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		return append(probs, err.Error()), checked
	}
	for _, e := range entries {
		if !e.IsDir() && strings.HasSuffix(e.Name(), ".json") && !files[e.Name()] {
			probs = append(probs, fmt.Sprintf("%s: no recorded answer has this shape: run bbb-conform schemas, which removes the file", filepath.Join(dir, e.Name())))
		}
	}
	return probs, checked
}

// checkShape checks one shape's schema file against its answers and, when
// it finds nothing else wrong, against made, the schema Generate makes of
// them (nil when it couldn't).
func checkShape(dir string, sh Shape, answers []Answer, made *Schema) ([]string, int) {
	name := filepath.Join(dir, sh.File())
	data, err := os.ReadFile(name)
	if errors.Is(err, fs.ErrNotExist) {
		return []string{fmt.Sprintf("%s: no schema for %d recorded answer(s), such as %s: run bbb-conform schemas", name, len(answers), answers[0].Where)}, 0
	}
	if err != nil {
		return []string{err.Error()}, 0
	}
	doc, err := jsonschema.UnmarshalJSON(bytes.NewReader(data))
	if err != nil {
		return []string{fmt.Sprintf("%s: %v", name, err)}, 0
	}
	c := jsonschema.NewCompiler()
	url := "https://bbb-conform.invalid/schemas/" + sh.File()
	if err := c.AddResource(url, doc); err != nil {
		return []string{fmt.Sprintf("%s: %v", name, err)}, 0
	}
	var probs []string
	checked := 0
	for _, o := range []string{Success, Error} {
		var these []Answer
		for _, a := range answers {
			if a.Outcome == o {
				these = append(these, a)
			}
		}
		def := defOf(doc, o)
		if len(these) == 0 {
			if def != nil {
				probs = append(probs, fmt.Sprintf("%s: $defs.%s, but no recorded answer has that outcome: run bbb-conform schemas", name, o))
			}
			continue
		}
		if def == nil {
			probs = append(probs, fmt.Sprintf("%s: no %s schema, for %d recorded answer(s) such as %s: run bbb-conform schemas", name, o, len(these), these[0].Where))
			continue
		}
		sch, err := c.Compile(url + "#/$defs/" + o)
		if err != nil {
			probs = append(probs, fmt.Sprintf("%s: %v", name, err))
			continue
		}
		arrays := map[string]bool{}
		if sh.Format == "xml" {
			arrayPaths(def, "", arrays)
		}
		present := map[string]bool{}
		for _, a := range these {
			v, err := Value(a.Root, sh.Format, arrays)
			if err != nil {
				probs = append(probs, fmt.Sprintf("%s: %v", a.Where, err))
				continue
			}
			checked++
			valuePaths(v, "", present)
			probs = append(probs, validate(sch, v, a.Where, sh)...)
		}
		named := map[string]bool{}
		schemaPaths(def, "", named)
		var unused []string
		for p := range named {
			if !present[p] {
				unused = append(unused, p)
			}
		}
		sort.Strings(unused)
		for _, p := range unused {
			probs = append(probs, fmt.Sprintf("%s: %s %s: no recorded answer has it: run bbb-conform schemas", name, o, display(p, sh.Format)))
		}
	}
	if len(probs) == 0 && made != nil {
		want, err := Marshal(made)
		if err != nil {
			return []string{fmt.Sprintf("%s: %v", name, err)}, checked
		}
		if !bytes.Equal(bytes.ReplaceAll(data, []byte("\r\n"), []byte("\n")), want) {
			probs = append(probs, fmt.Sprintf("%s: not what bbb-conform schemas makes from the recordings, though they fit it: run it and review the diff", name))
		}
	}
	return probs, checked
}

// validate checks one answer's value against its schema.
func validate(sch *jsonschema.Schema, v any, where string, sh Shape) []string {
	err := sch.Validate(v)
	if err == nil {
		return nil
	}
	ve, ok := err.(*jsonschema.ValidationError)
	if !ok {
		return []string{fmt.Sprintf("%s: %s: %v", where, sh.File(), err)}
	}
	var out []string
	seen := map[string]bool{}
	for _, leaf := range spec.SchemaLeaves(ve) {
		msg := fmt.Sprintf("%s: %s: %s: %s", where, sh.File(), location(leaf.InstanceLocation, sh.Format), leaf.ErrorKind.LocalizedString(printer))
		if seen[msg] {
			continue
		}
		seen[msg] = true
		if len(out) == maxPerAnswer {
			out = append(out, fmt.Sprintf("%s: %s: and more", where, sh.File()))
			break
		}
		out = append(out, msg)
	}
	return out
}

// defOf is the schema document's $defs entry for an outcome, or nil.
func defOf(doc any, outcome string) any {
	m, _ := doc.(map[string]any)
	defs, _ := m["$defs"].(map[string]any)
	return defs[outcome]
}

// schemaPaths adds the path of each property a schema names, items going
// by their array's path.
func schemaPaths(s any, path string, out map[string]bool) {
	m, ok := s.(map[string]any)
	if !ok {
		return
	}
	if props, ok := m["properties"].(map[string]any); ok {
		for name, sub := range props {
			p := path + "/" + name
			out[p] = true
			schemaPaths(sub, p, out)
		}
	}
	schemaPaths(m["items"], path, out)
	for _, k := range []string{"anyOf", "oneOf", "allOf"} {
		list, _ := m[k].([]any)
		for _, sub := range list {
			schemaPaths(sub, path, out)
		}
	}
}

// valuePaths adds the path of each member a value has, as schemaPaths
// names them.
func valuePaths(v any, path string, out map[string]bool) {
	switch t := v.(type) {
	case map[string]any:
		for k, sub := range t {
			p := path + "/" + k
			out[p] = true
			valuePaths(sub, p, out)
		}
	case []any:
		for _, sub := range t {
			valuePaths(sub, path, out)
		}
	}
}

// arrayPaths adds the path of each property a schema allows an array for:
// the XML elements that Value makes arrays even where one occurs.
func arrayPaths(s any, path string, out map[string]bool) {
	m, ok := s.(map[string]any)
	if !ok {
		return
	}
	if props, ok := m["properties"].(map[string]any); ok {
		for name, sub := range props {
			p := path + "/" + name
			if allows(sub, "array") {
				out[p] = true
			}
			arrayPaths(sub, p, out)
		}
	}
	arrayPaths(m["items"], path, out)
	for _, k := range []string{"anyOf", "oneOf", "allOf"} {
		list, _ := m[k].([]any)
		for _, sub := range list {
			arrayPaths(sub, path, out)
		}
	}
}

func allows(s any, typ string) bool {
	m, ok := s.(map[string]any)
	if !ok {
		return false
	}
	if m["type"] == typ {
		return true
	}
	list, _ := m["anyOf"].([]any)
	for _, sub := range list {
		if allows(sub, typ) {
			return true
		}
	}
	return false
}

// location writes a place in an answer's value as the recordings write
// paths: /response/attendees/attendee[1]/userID, $.response.tracks[0].kind.
func location(tokens []string, format string) string {
	var b strings.Builder
	if format == "json" {
		b.WriteString("$")
	}
	for _, t := range tokens {
		if _, err := strconv.Atoi(t); err == nil {
			b.WriteString("[" + t + "]")
			continue
		}
		if format == "json" {
			b.WriteString("." + t)
		} else {
			b.WriteString("/" + t)
		}
	}
	if b.Len() == 0 {
		return "(the answer)"
	}
	return b.String()
}

// display writes a schemaPaths path as the recordings write paths.
func display(p, format string) string {
	if format == "json" {
		return "$" + strings.ReplaceAll(p, "/", ".")
	}
	return p
}
