// Package respschema makes and checks the response schemas: a JSON Schema
// for each call or route and body format, over the response tree the
// recordings hold. That tree is the normalized one (masked, sorted, scoped),
// so a schema says what every recorded answer of its shape has, and checking
// a recording against it needs no server.
//
// A recording lists a body as lines, one per value, in document order
// (normalize's flatten). Fold puts them back into a tree. A repeated element
// has no line of its own, so Fold starts a new one where a path comes round
// again: a second userID under attendee starts the next attendee.
package respschema

import (
	"encoding/json"
	"fmt"
	"strconv"
	"strings"
)

// Node is one XML element or JSON value of a recorded answer.
type Node struct {
	Name  string // the element's or member's name; "[]" for an array item
	Attrs []Attr
	Text  *string // the value of a leaf; "" for an empty XML element
	Raw   bool    // a JSON value that isn't a string: a number, true, false, null, {} or []
	Kids  []*Node
}

// Attr is an XML attribute.
type Attr struct{ Name, Value string }

// line is one parsed body line.
type line struct {
	segs   []string
	attr   string // the attribute the line gives, or ""
	text   string
	hasVal bool // false: an empty XML element, written as its path alone
	raw    bool
}

// parseLine reads one body line of a recording, in format xml or json.
func parseLine(s, format string) (line, error) {
	var l line
	path := s
	switch format {
	case "xml":
		if i := strings.Index(s, ` "`); i >= 0 {
			v, err := strconv.Unquote(s[i+1:])
			if err != nil {
				return l, fmt.Errorf("can't read the value of %q", s)
			}
			path, l.text, l.hasVal = s[:i], v, true
		}
		if !strings.HasPrefix(path, "/") || strings.Contains(path, "//") || strings.HasSuffix(path, "/") {
			return l, fmt.Errorf("%q isn't an XML path", s)
		}
		l.segs = strings.Split(path[1:], "/")
		if last := l.segs[len(l.segs)-1]; strings.HasPrefix(last, "@") {
			if !l.hasVal || len(last) == 1 {
				return l, fmt.Errorf("%q: an attribute without a name or a value", s)
			}
			l.attr, l.segs = last[1:], l.segs[:len(l.segs)-1]
		}
	case "json":
		if i := strings.Index(s, ` "`); i >= 0 {
			v, err := strconv.Unquote(s[i+1:])
			if err != nil {
				return l, fmt.Errorf("can't read the value of %q", s)
			}
			path, l.text = s[:i], v
		} else if i := strings.LastIndex(s, " "); i >= 0 {
			path, l.text, l.raw = s[:i], s[i+1:], true
		} else {
			return l, fmt.Errorf("%q has no value", s)
		}
		l.hasVal = true
		segs, err := jsonPath(path)
		if err != nil {
			return l, fmt.Errorf("%q: %v", s, err)
		}
		l.segs = segs
	default:
		return l, fmt.Errorf("no body format %q", format)
	}
	return l, nil
}

// jsonPath splits a JSON line's path: $ first, then each member's name, as
// .name or ['name'], and [] for an array's item.
func jsonPath(p string) ([]string, error) {
	if !strings.HasPrefix(p, "$") {
		return nil, fmt.Errorf("a JSON path starts with $")
	}
	segs := []string{"$"}
	for rest := p[1:]; rest != ""; {
		switch {
		case strings.HasPrefix(rest, "[]"):
			segs, rest = append(segs, "[]"), rest[2:]
		case strings.HasPrefix(rest, "['"):
			end := strings.Index(rest, "']")
			if end < 0 {
				return nil, fmt.Errorf("a ['name'] that doesn't end")
			}
			segs, rest = append(segs, rest[2:end]), rest[end+2:]
		case strings.HasPrefix(rest, "."):
			end := strings.IndexAny(rest[1:], ".[")
			if end < 0 {
				end = len(rest) - 1
			}
			if end == 0 {
				return nil, fmt.Errorf("a member without a name")
			}
			segs, rest = append(segs, rest[1:end+1]), rest[end+1:]
		default:
			return nil, fmt.Errorf("can't read %q", rest)
		}
	}
	return segs, nil
}

// Fold puts the body lines of a recorded answer back into a tree. Its root
// has the document's one element (xml) or $ (json) as its only kid.
func Fold(lines []string, format string) (*Node, error) {
	root := &Node{}
	for _, s := range lines {
		l, err := parseLine(s, format)
		if err != nil {
			return nil, err
		}
		n := root
		for i, seg := range l.segs {
			if last := lastKid(n); last != nil && last.Name == seg && continues(last, l.segs[i+1:], l.attr, format == "json") {
				n = last
				continue
			}
			kid := &Node{Name: seg}
			n.Kids = append(n.Kids, kid)
			n = kid
		}
		// continues kept n only if it can take the line.
		if l.attr != "" {
			n.Attrs = append(n.Attrs, Attr{l.attr, l.text})
		} else {
			t := l.text
			n.Text, n.Raw = &t, l.raw
		}
	}
	// A JSON line's path starts with $, so a JSON answer's one kid is $.
	if len(root.Kids) != 1 {
		return nil, fmt.Errorf("%d documents, not one", len(root.Kids))
	}
	return root, nil
}

func lastKid(n *Node) *Node {
	if len(n.Kids) == 0 {
		return nil
	}
	return n.Kids[len(n.Kids)-1]
}

// continues says whether a line for rest (under n) can still be part of n,
// as the lines give a node's attributes (sorted), then its value or its
// kids. If not, the line starts another node of n's name.
//
// Where n's last kid has the line's next name, the line goes on in n: an XML
// element or a JSON array item can repeat, so a kid that can't take it is
// followed by another of its name. A JSON member can't repeat, so there n
// goes on only if the member can take the line.
func continues(n *Node, rest []string, attr string, isJSON bool) bool {
	if len(rest) == 0 {
		if attr != "" {
			return n.Text == nil && len(n.Kids) == 0 && (len(n.Attrs) == 0 || n.Attrs[len(n.Attrs)-1].Name < attr)
		}
		return n.Text == nil && len(n.Kids) == 0
	}
	if n.Text != nil {
		return false
	}
	if last := lastKid(n); last != nil && last.Name == rest[0] {
		if isJSON && rest[0] != "[]" {
			return continues(last, rest[1:], attr, isJSON)
		}
		return true
	}
	for _, k := range n.Kids {
		if k.Name == rest[0] {
			return false
		}
	}
	return true
}

// Repeated adds to out the XML element paths (/response/attendees/attendee)
// that occur more than once under one parent in the tree.
func Repeated(root *Node, out map[string]bool) {
	var visit func(n *Node, path string)
	visit = func(n *Node, path string) {
		seen := map[string]bool{}
		for _, k := range n.Kids {
			p := path + "/" + k.Name
			if seen[k.Name] {
				out[p] = true
			}
			seen[k.Name] = true
			visit(k, p)
		}
	}
	visit(root, "")
}

// Value turns a folded answer into the JSON value its schema checks.
//
// A JSON answer is the value of $. An XML answer is an object with its
// document element as the one member. An element with neither attributes
// nor kids is its text, a string; another is an object, with its attributes
// as "@name" members, its text, if any, as "#text", and each kid's name as a
// member. A kid that occurs more than once, or whose path is in arrays, is an
// array of its occurrences.
func Value(root *Node, format string, arrays map[string]bool) (any, error) {
	if format == "json" {
		return jsonValue(root.Kids[0])
	}
	return map[string]any{root.Kids[0].Name: xmlValue(root.Kids[0], "/"+root.Kids[0].Name, arrays)}, nil
}

func xmlValue(n *Node, path string, arrays map[string]bool) any {
	text := ""
	if n.Text != nil {
		text = *n.Text
	}
	if len(n.Attrs) == 0 && len(n.Kids) == 0 {
		return text
	}
	obj := map[string]any{}
	for _, a := range n.Attrs {
		obj["@"+a.Name] = a.Value
	}
	if text != "" {
		obj["#text"] = text
	}
	var names []string
	byName := map[string][]any{}
	for _, k := range n.Kids {
		if _, ok := byName[k.Name]; !ok {
			names = append(names, k.Name)
		}
		byName[k.Name] = append(byName[k.Name], xmlValue(k, path+"/"+k.Name, arrays))
	}
	for _, name := range names {
		vs := byName[name]
		if len(vs) == 1 && !arrays[path+"/"+name] {
			obj[name] = vs[0]
		} else {
			obj[name] = vs
		}
	}
	return obj
}

func jsonValue(n *Node) (any, error) {
	if n.Text != nil {
		if !n.Raw {
			return *n.Text, nil
		}
		switch *n.Text {
		case "{}":
			return map[string]any{}, nil
		case "[]":
			return []any{}, nil
		}
		dec := json.NewDecoder(strings.NewReader(*n.Text))
		dec.UseNumber()
		var v any
		if err := dec.Decode(&v); err != nil || dec.More() {
			return nil, fmt.Errorf("can't read the JSON value %s", *n.Text)
		}
		if _, ok := v.(string); ok {
			return nil, fmt.Errorf("can't read the JSON value %s", *n.Text)
		}
		return v, nil
	}
	if len(n.Kids) > 0 && n.Kids[0].Name == "[]" {
		out := []any{}
		for _, k := range n.Kids {
			if k.Name != "[]" {
				return nil, fmt.Errorf("an array with a member %q", k.Name)
			}
			v, err := jsonValue(k)
			if err != nil {
				return nil, err
			}
			out = append(out, v)
		}
		return out, nil
	}
	out := map[string]any{}
	for _, k := range n.Kids {
		if k.Name == "[]" {
			return nil, fmt.Errorf("an object with an array item")
		}
		v, err := jsonValue(k)
		if err != nil {
			return nil, err
		}
		out[k.Name] = v
	}
	return out, nil
}
