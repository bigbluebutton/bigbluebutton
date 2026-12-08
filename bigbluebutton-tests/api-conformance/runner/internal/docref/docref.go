// Package docref checks the refs the suite's own files give: a path in the
// suite such as cases/end/markers/chapter-break.yaml or
// coverage/leftovers.md#user2-model, which must exist, with its #fragment
// one of a Markdown file's headings' anchors, made as GitHub makes them.
package docref

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"unicode"
)

// Checker checks refs against a suite directory, reading each Markdown
// file's anchors once.
type Checker struct {
	root    string
	anchors map[string]map[string]bool
}

// New returns a Checker for the suite directory root.
func New(root string) *Checker {
	return &Checker{root: root, anchors: map[string]map[string]bool{}}
}

// Check says what's wrong with ref, or returns "". Only a ref with a slash
// that isn't a URL names a file in the suite; others, such as URLs, are
// left alone.
func (c *Checker) Check(ref string) string {
	ref = strings.TrimSpace(ref)
	if strings.Contains(ref, "://") || !strings.Contains(ref, "/") {
		return ""
	}
	file, frag, _ := strings.Cut(ref, "#")
	path := filepath.Join(c.root, filepath.FromSlash(file))
	info, err := os.Stat(path)
	if err != nil {
		return "no such file in the suite"
	}
	if info.IsDir() {
		return "a directory, not a file"
	}
	if frag == "" || !strings.HasSuffix(file, ".md") {
		return ""
	}
	if c.anchors[file] == nil {
		a, err := Anchors(path)
		if err != nil {
			return err.Error()
		}
		c.anchors[file] = a
	}
	if !c.anchors[file][frag] {
		return "no such heading"
	}
	return ""
}

// Anchors returns the anchors GitHub gives a Markdown file's ATX headings
// (# to ######, up to three spaces in, a closing run of # left out),
// outside ``` and ~~~ fences: lower case, without punctuation, spaces as
// hyphens, and -1, -2 and so on after a repeat (one no other heading has).
// It takes a heading's text as written, so a link, inline HTML or
// _emphasis_ in it gives another anchor than GitHub's, and it doesn't see a
// heading underlined with === or ---.
func Anchors(path string) (map[string]bool, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	anchors := map[string]bool{}
	seen := map[string]int{} // how many repeats of an anchor so far
	fence := ""              // the open fence's run of ` or ~
	for _, line := range strings.Split(string(data), "\n") {
		line = strings.TrimSuffix(line, "\r")
		if indent := len(line) - len(strings.TrimLeft(line, " ")); indent > 3 {
			continue
		}
		line = strings.TrimLeft(line, " ")
		run := fenceRun(line)
		if fence != "" {
			// Only a run of the same mark, at least as long, with nothing
			// after it, closes a fence.
			if len(run) >= len(fence) && run[0] == fence[0] && strings.TrimSpace(line[len(run):]) == "" {
				fence = ""
			}
			continue
		}
		// A ``` run with a ` after it starts no fence.
		if run != "" && (run[0] == '~' || !strings.Contains(line[len(run):], "`")) {
			fence = run
			continue
		}
		text := strings.TrimLeft(line, "#")
		level := len(line) - len(text)
		if level == 0 || level > 6 || (text != "" && text[0] != ' ' && text[0] != '\t') {
			continue
		}
		text = strings.TrimSpace(text)
		if t := strings.TrimRight(text, "#"); t != text && (t == "" || strings.HasSuffix(t, " ")) {
			text = strings.TrimSpace(t) // a closing run of #
		}
		var b strings.Builder
		for _, r := range strings.ToLower(text) {
			switch {
			case r == ' ':
				b.WriteRune('-')
			case r == '-' || r == '_' || unicode.IsLetter(r) || unicode.IsDigit(r):
				b.WriteRune(r)
			}
		}
		// A repeat gets the next -n no earlier heading has, as on GitHub:
		// # A, # A and # A-1 are a, a-1 and a-1-1.
		a := b.String()
		for base := a; anchors[a]; {
			seen[base]++
			a = fmt.Sprintf("%s-%d", base, seen[base])
		}
		anchors[a] = true
	}
	return anchors, nil
}

// fenceRun returns the run of three or more ` or ~ a line starts with, or
// "".
func fenceRun(line string) string {
	if line == "" || (line[0] != '`' && line[0] != '~') {
		return ""
	}
	n := len(line) - len(strings.TrimLeft(line, line[:1]))
	if n < 3 {
		return ""
	}
	return line[:n]
}
