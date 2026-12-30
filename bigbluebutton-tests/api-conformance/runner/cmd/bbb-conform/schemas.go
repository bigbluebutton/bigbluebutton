package main

import (
	"bytes"
	"errors"
	"flag"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/respschema"
)

// cmdSchemas writes the response schemas, one per call or route and body
// format, from the answers the recordings in --golden hold, into the
// fixtures directory's schemas/. It removes the schema files no answer has
// a shape for. validate --golden checks them.
func cmdSchemas(args []string, stdout, stderr io.Writer) int {
	fl := flag.NewFlagSet("schemas", flag.ContinueOnError)
	fl.SetOutput(stderr)
	cases := fl.String("cases", "cases", "directory of case files")
	fixtures := fl.String("fixtures", "", "fixtures directory (default: fixtures next to the cases directory); the schemas go in its schemas/")
	goldenDir := fl.String("golden", "", "the recordings to make them from, e.g. golden/bbb-web")
	if err := fl.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fl.NArg() > 0 {
		fmt.Fprintf(stderr, "bbb-conform schemas: unexpected argument %q\n", fl.Arg(0))
		return exitUsage
	}
	if *goldenDir == "" {
		fmt.Fprintln(stderr, "bbb-conform schemas: --golden is required")
		return exitUsage
	}
	res, fixturesDir, code := load(*cases, *fixtures, stderr)
	if res == nil {
		return code
	}
	if len(res.Problems) > 0 {
		for _, p := range res.Problems {
			fmt.Fprintln(stderr, p)
		}
		fmt.Fprintf(stderr, "bbb-conform schemas: %d problem(s) in the cases: run bbb-conform validate\n", len(res.Problems))
		return exitUsage
	}
	answers, probs := respschema.ReadAnswers(*goldenDir, res.Cases)
	if len(probs) > 0 {
		for _, p := range probs {
			fmt.Fprintln(stderr, p)
		}
		fmt.Fprintf(stderr, "bbb-conform schemas: %d recording(s) can't be read\n", len(probs))
		return exitFailed
	}
	if len(answers) == 0 {
		fmt.Fprintf(stderr, "bbb-conform schemas: no recorded answers in %s\n", *goldenDir)
		return exitUsage
	}
	schemas, err := respschema.Generate(answers)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform schemas: %v\n", err)
		return exitFailed
	}
	out := filepath.Join(fixturesDir, "schemas")
	if err := os.MkdirAll(out, 0o755); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	var names []string
	byName := map[string]*respschema.Schema{}
	for sh, s := range schemas {
		names = append(names, sh.File())
		byName[sh.File()] = s
	}
	sort.Strings(names)
	var written, removed []string
	for _, n := range names {
		data, err := respschema.Marshal(byName[n])
		if err != nil {
			fmt.Fprintf(stderr, "bbb-conform: %s: %v\n", n, err)
			return exitFailed
		}
		p := filepath.Join(out, n)
		if old, err := os.ReadFile(p); err == nil && bytes.Equal(old, data) {
			continue
		} else if err != nil && !errors.Is(err, fs.ErrNotExist) {
			fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
			return exitFailed
		}
		if err := os.WriteFile(p, data, 0o644); err != nil {
			fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
			return exitFailed
		}
		written = append(written, n)
	}
	entries, err := os.ReadDir(out)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitFailed
	}
	for _, e := range entries {
		if e.IsDir() || !strings.HasSuffix(e.Name(), ".json") || byName[e.Name()] != nil {
			continue
		}
		if err := os.Remove(filepath.Join(out, e.Name())); err != nil {
			fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
			return exitFailed
		}
		removed = append(removed, e.Name())
	}
	for _, n := range written {
		fmt.Fprintf(stdout, "wrote %s\n", filepath.Join(out, n))
	}
	for _, n := range removed {
		fmt.Fprintf(stdout, "removed %s\n", filepath.Join(out, n))
	}
	fmt.Fprintf(stdout, "schemas: %d shapes from %d recorded answers: %d written, %d removed, %d unchanged\n",
		len(names), len(answers), len(written), len(removed), len(names)-len(written))
	return exitOK
}
