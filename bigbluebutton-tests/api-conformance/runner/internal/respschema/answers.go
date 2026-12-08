package respschema

import (
	"errors"
	"fmt"
	"io/fs"
	"sort"
	"strings"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/golden"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// ReadAnswers reads the answers the recordings in dir hold: each compared
// step (not golden: document) that calls bbb-web's API or one of the
// target's routes and got an XML or JSON body. A case with no recording is
// left out; validate reports it. It returns the answers in the recordings'
// order, and what it couldn't read.
func ReadAnswers(dir string, cases []*spec.Case) ([]Answer, []string) {
	type rec struct {
		path string
		c    *spec.Case
	}
	var recs []rec
	for _, c := range cases {
		if len(golden.Sections(c)) > 0 {
			recs = append(recs, rec{golden.Path(dir, c), c})
		}
	}
	sort.Slice(recs, func(i, j int) bool { return recs[i].path < recs[j].path })
	var out []Answer
	var probs []string
	for _, r := range recs {
		f, err := golden.Read(r.path)
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			probs = append(probs, err.Error())
			continue
		}
		for _, s := range f.Sections {
			name := shapeName(s.Label)
			if s.Document || name == "" {
				continue
			}
			format, body := bodyOf(s.Lines)
			if format == "" {
				continue
			}
			where := r.path + ": " + stepName(s)
			root, err := Fold(body, format)
			if err != nil {
				probs = append(probs, fmt.Sprintf("%s: can't read the answer: %v", where, err))
				continue
			}
			out = append(out, Answer{Shape{name, format}, outcome(root), where, root})
		}
	}
	return out, probs
}

// shapeName names a section's shape from its label, such as call create,
// call create (POST), call "" or route x: "" for other steps.
func shapeName(label string) string {
	kind, rest, _ := strings.Cut(label, " ")
	name, _, _ := strings.Cut(rest, " ")
	switch {
	case kind == "call" && name == `""`:
		return "version"
	case kind == "call" && name != "":
		return name
	case kind == "route" && name != "":
		return "route-" + name
	}
	return ""
}

// bodyOf returns a section's body format and lines, after its "body xml"
// or "body json" line; "" for another body or none.
func bodyOf(lines []string) (string, []string) {
	for i, l := range lines {
		switch l {
		case "body xml":
			return "xml", lines[i+1:]
		case "body json":
			return "json", lines[i+1:]
		}
	}
	return "", nil
}

func stepName(s golden.Section) string {
	phase := "step"
	if s.Phase == "teardown" {
		phase = "teardown"
	}
	return fmt.Sprintf("%s %d", phase, s.Index+1)
}

// outcome is Error for an answer whose returncode, at the top or in
// response, is FAILED.
func outcome(root *Node) string {
	doc := root.Kids[0]
	for _, n := range []*Node{doc, kid(doc, "response")} {
		if rc := kid(n, "returncode"); rc != nil && rc.Text != nil && *rc.Text == "FAILED" && !rc.Raw {
			return Error
		}
	}
	return Success
}

// kid is n's kid of that name, if it has exactly one.
func kid(n *Node, name string) *Node {
	if n == nil {
		return nil
	}
	var found *Node
	for _, k := range n.Kids {
		if k.Name == name {
			if found != nil {
				return nil
			}
			found = k
		}
	}
	return found
}
