package respschema

import (
	"bytes"
	"encoding/json"
	"fmt"
	"regexp"
	"sort"
	"strings"
)

// Outcomes split a shape's answers: an answer whose returncode is FAILED is
// an error; any other, a success.
const (
	Success = "success"
	Error   = "error"
)

// Shape is what a schema file is for: the answers of one call or route in
// one body format.
type Shape struct {
	Name   string // a call; "version" for the API's root call; "route-" and a route's name
	Format string // xml or json
}

// File is the shape's schema file name.
func (s Shape) File() string { return s.Name + "." + s.Format + ".json" }

// Answer is one recorded answer.
type Answer struct {
	Shape   Shape
	Outcome string
	Where   string // the recording and its step
	Root    *Node
}

// Schema is a JSON Schema, with only the keywords Generate writes. Its
// properties keep their order: the order the answers give their fields in.
type Schema struct {
	Schema               string    `json:"$schema,omitempty"`
	Title                string    `json:"title,omitempty"`
	Description          string    `json:"description,omitempty"`
	Ref                  string    `json:"$ref,omitempty"`
	AnyOf                []*Schema `json:"anyOf,omitempty"`
	Type                 string    `json:"type,omitempty"`
	Enum                 []string  `json:"enum,omitempty"`
	Pattern              string    `json:"pattern,omitempty"`
	Properties           Props     `json:"properties,omitempty"`
	Required             []string  `json:"required,omitempty"`
	AdditionalProperties any       `json:"additionalProperties,omitempty"` // false, or a *Schema for an open map
	Items                *Schema   `json:"items,omitempty"`
	Defs                 *Defs     `json:"$defs,omitempty"`
}

// Defs holds a shape's two schemas.
type Defs struct {
	Success *Schema `json:"success,omitempty"`
	Error   *Schema `json:"error,omitempty"`
}

// Props are an object's properties, in order.
type Props []Prop

// Prop is one property.
type Prop struct {
	Name   string
	Schema *Schema
}

// MarshalJSON writes the properties in their order, without escaping < and
// > (masks such as <time> stay readable).
func (p Props) MarshalJSON() ([]byte, error) {
	var b bytes.Buffer
	b.WriteByte('{')
	for i, prop := range p {
		if i > 0 {
			b.WriteByte(',')
		}
		if err := encode(&b, prop.Name); err != nil {
			return nil, err
		}
		b.WriteByte(':')
		if err := encode(&b, prop.Schema); err != nil {
			return nil, err
		}
	}
	b.WriteByte('}')
	return b.Bytes(), nil
}

func encode(b *bytes.Buffer, v any) error {
	enc := json.NewEncoder(b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(v); err != nil {
		return err
	}
	b.Truncate(b.Len() - 1) // Encode ends with a newline
	return nil
}

// Marshal writes a schema file: indented, ending with a newline.
func Marshal(s *Schema) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(s); err != nil {
		return nil, err
	}
	return b.Bytes(), nil
}

// Generate makes each shape's schema from its answers, in their order.
func Generate(answers []Answer) (map[Shape]*Schema, error) {
	byShape := map[Shape][]Answer{}
	var shapes []Shape
	for _, a := range answers {
		if _, ok := byShape[a.Shape]; !ok {
			shapes = append(shapes, a.Shape)
		}
		byShape[a.Shape] = append(byShape[a.Shape], a)
	}
	out := map[Shape]*Schema{}
	for _, sh := range shapes {
		arrays := map[string]bool{}
		order := map[string][]string{}
		for _, a := range byShape[sh] {
			if sh.Format == "xml" {
				Repeated(a.Root, arrays)
			}
			fieldOrder(a.Root, sh.Format, order)
		}
		vals := map[string][]any{}
		for _, a := range byShape[sh] {
			v, err := Value(a.Root, sh.Format, arrays)
			if err != nil {
				return nil, fmt.Errorf("%s: %v", a.Where, err)
			}
			vals[a.Outcome] = append(vals[a.Outcome], v)
		}
		doc := &Schema{
			Schema:      "https://json-schema.org/draft/2020-12/schema",
			Title:       title(sh),
			Description: "Every recorded answer of this shape, as the recordings hold it: normalized, so masked values read <time>, <random> and so on. Made by bbb-conform schemas from the recordings: record the cases again and run it, rather than edit this file.",
			Defs:        &Defs{},
		}
		for _, o := range []string{Success, Error} {
			if len(vals[o]) == 0 {
				continue
			}
			s := merge(vals[o], "", "", order)
			if o == Success {
				doc.Defs.Success = s
			} else {
				doc.Defs.Error = s
			}
			doc.AnyOf = append(doc.AnyOf, &Schema{Ref: "#/$defs/" + o})
		}
		out[sh] = doc
	}
	return out, nil
}

func title(sh Shape) string {
	f := strings.ToUpper(sh.Format)
	switch {
	case sh.Name == "version":
		return "The API's root call (the version), " + f
	case strings.HasPrefix(sh.Name, "route-"):
		return "Route " + strings.TrimPrefix(sh.Name, "route-") + ", " + f
	}
	return sh.Name + ", " + f
}

// openMaps are the members whose own members' names the request chooses:
// metadata, from the meta_* params, and customdata, from the userdata-*
// params. Their schema allows any name.
var openMaps = map[string]bool{"metadata": true, "customdata": true}

var (
	integer = regexp.MustCompile(`^-?[0-9]+$`)
	// masked is a value that is only masks and separators: <time>,
	// <sha1(meetingID)>-<time>.
	masked = regexp.MustCompile(`^(?:<[^<>]+>|[-_.:/])*<[^<>]+>(?:<[^<>]+>|[-_.:/])*$`)
)

// fieldOrder adds to order, for each object's path (array items going by
// their array's path), the names of its members in the order the answer
// gives them: an XML element's attributes, its text, then its kids.
func fieldOrder(root *Node, format string, order map[string][]string) {
	add := func(path, name string) {
		for _, n := range order[path] {
			if n == name {
				return
			}
		}
		order[path] = append(order[path], name)
	}
	var visit func(n *Node, path string)
	visit = func(n *Node, path string) {
		for _, a := range n.Attrs {
			add(path, "@"+a.Name)
		}
		// As in xmlValue: the text of an element that isn't a leaf.
		if n.Text != nil && *n.Text != "" && (len(n.Attrs) > 0 || len(n.Kids) > 0) {
			add(path, "#text")
		}
		for _, k := range n.Kids {
			if k.Name == "[]" {
				visit(k, path)
				continue
			}
			add(path, k.Name)
			visit(k, path+"/"+k.Name)
		}
	}
	if format == "json" {
		visit(root.Kids[0], "")
	} else {
		visit(root, "")
	}
}

// merge makes the schema all of vals fit: the values at path, of property
// name. order gives each object's properties their order.
func merge(vals []any, path, name string, order map[string][]string) *Schema {
	var objs []map[string]any
	var arrs [][]any
	var strs []string
	var nums []json.Number
	var bools, nulls int
	for _, v := range vals {
		switch t := v.(type) {
		case map[string]any:
			objs = append(objs, t)
		case []any:
			arrs = append(arrs, t)
		case string:
			strs = append(strs, t)
		case json.Number:
			nums = append(nums, t)
		case bool:
			bools++
		case nil:
			nulls++
		}
	}
	var kinds []*Schema
	switch {
	case len(objs) > 0 && openMaps[name]:
		var members []any
		for _, o := range objs {
			for _, v := range o {
				members = append(members, v)
			}
		}
		s := &Schema{Type: "object"}
		if len(members) > 0 {
			s.AdditionalProperties = merge(members, path+"/*", "", order)
		}
		kinds = append(kinds, s)
	case len(objs) > 0:
		kinds = append(kinds, mergeObjects(objs, path, order))
	}
	if len(arrs) > 0 {
		s := &Schema{Type: "array"}
		var items []any
		for _, a := range arrs {
			items = append(items, a...)
		}
		if len(items) > 0 {
			s.Items = merge(items, path, name, order)
		}
		kinds = append(kinds, s)
	}
	if len(strs) > 0 {
		kinds = append(kinds, mergeStrings(strs, name))
	}
	if len(nums) > 0 {
		t := "integer"
		for _, n := range nums {
			if !integer.MatchString(n.String()) {
				t = "number"
			}
		}
		kinds = append(kinds, &Schema{Type: t})
	}
	if bools > 0 {
		kinds = append(kinds, &Schema{Type: "boolean"})
	}
	if nulls > 0 {
		kinds = append(kinds, &Schema{Type: "null"})
	}
	if len(kinds) == 1 {
		return kinds[0]
	}
	return &Schema{AnyOf: kinds}
}

func mergeObjects(objs []map[string]any, path string, order map[string][]string) *Schema {
	count := map[string]int{}
	for _, o := range objs {
		for k := range o {
			count[k]++
		}
	}
	var names []string
	for _, n := range order[path] {
		if count[n] > 0 {
			names = append(names, n)
		}
	}
	if len(names) != len(count) {
		// An order that isn't from these values: keep them all, sorted.
		names = names[:0]
		for n := range count {
			names = append(names, n)
		}
		sort.Strings(names)
	}
	s := &Schema{Type: "object", AdditionalProperties: false}
	for _, n := range names {
		var vs []any
		for _, o := range objs {
			if v, ok := o[n]; ok {
				vs = append(vs, v)
			}
		}
		s.Properties = append(s.Properties, Prop{n, merge(vs, path+"/"+n, n, order)})
		if count[n] == len(objs) {
			s.Required = append(s.Required, n)
		}
	}
	return s
}

// mergeStrings types a field's strings: a returncode by its values, and
// others as true or false, an integer, masks, or any string. An empty value
// is allowed beside the first three if one was seen.
func mergeStrings(strs []string, name string) *Schema {
	distinct := map[string]bool{}
	empty := false
	var bools, num, mask int
	nonEmpty := len(strs)
	for _, s := range strs {
		distinct[s] = true
		switch {
		case s == "":
			empty = true
			nonEmpty--
		case s == "true" || s == "false":
			bools++
		case integer.MatchString(s):
			num++
		case masked.MatchString(s):
			mask++
		}
	}
	withEmpty := func(e []string) []string {
		if empty {
			e = append(e, "")
		}
		return e
	}
	switch {
	case name == "returncode":
		return &Schema{Type: "string", Enum: sorted(distinct)}
	case nonEmpty == 0:
		return &Schema{Type: "string", Enum: []string{""}}
	case bools == nonEmpty:
		return &Schema{Type: "string", Enum: withEmpty([]string{"true", "false"})}
	case num == nonEmpty && empty:
		return &Schema{Type: "string", Pattern: "^(-?[0-9]+)?$"}
	case num == nonEmpty:
		return &Schema{Type: "string", Pattern: integer.String()}
	case mask == nonEmpty:
		d := map[string]bool{}
		for s := range distinct {
			if s != "" {
				d[s] = true
			}
		}
		return &Schema{Type: "string", Enum: withEmpty(sorted(d))}
	}
	return &Schema{Type: "string"}
}

func sorted(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for s := range set {
		out = append(out, s)
	}
	sort.Strings(out)
	return out
}
