package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/endpoints"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// cmdEndpoints checks the table of bbb-web's endpoints against
// UrlMappings.groovy, the API docs' param tables, the keys bbb-web's code
// writes and the suite: a row per route, per documented param and per key,
// with cases that exist and reach the route, send the param or check the
// key. The defaults are the paths from the runner directory.
func cmdEndpoints(args []string, stdout, stderr io.Writer) int {
	fl := flag.NewFlagSet("endpoints", flag.ContinueOnError)
	fl.SetOutput(stderr)
	tableFile := fl.String("table", "../catalogue/endpoints.yaml", "the endpoints table, in the suite's catalogue directory: its refs are paths from the suite directory")
	mappingsFile := fl.String("mappings", "../../../bigbluebutton-web/grails-app/controllers/org/bigbluebutton/web/UrlMappings.groovy", "bbb-web's routes")
	docsDir := fl.String("docs", "../../../docs/docs/data", "the API docs' param tables, one <call>.tsx per call")
	sourceDir := fl.String("source", "../../..", "the repository's root, whose bbb-web and bbb-common-web code is scanned for keys")
	cases := fl.String("cases", "../cases", "directory of case files")
	fixtures := fl.String("fixtures", "", "fixtures directory (default: fixtures next to the cases directory)")
	targetFile := fl.String("target", "../targets/bbb-web.yaml", "the target whose routes the cases name")
	goldenDir := fl.String("golden", "../golden/bbb-web", "the target's recordings: a key a compared step's recording holds is checked")
	mdFile := fl.String("md", "", "write the summary as Markdown here")
	if err := fl.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fl.NArg() > 0 {
		fmt.Fprintf(stderr, "bbb-conform endpoints: unexpected argument %q\n", fl.Arg(0))
		return exitUsage
	}
	table, err := endpoints.Load(*tableFile)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	in := endpoints.Inputs{Root: filepath.Dir(filepath.Dir(*tableFile))}
	if in.Mappings, err = endpoints.LoadURLMappings(*mappingsFile); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if in.Docs, err = endpoints.LoadDocs(*docsDir); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if in.Routes, err = endpoints.LoadTargetRoutes(*targetFile); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if in.Keys, err = endpoints.ScanKeys(*sourceDir); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if *fixtures == "" {
		*fixtures = filepath.Join(filepath.Dir(filepath.Clean(*cases)), "fixtures")
	}
	res, err := spec.LoadDir(*cases, spec.Options{FixturesDir: *fixtures})
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if len(res.Problems) > 0 {
		for _, p := range res.Problems {
			fmt.Fprintln(stderr, p)
		}
		fmt.Fprintf(stderr, "bbb-conform: %d problem(s) loading the cases in %s\n", len(res.Problems), *cases)
		return exitUsage
	}
	in.Cases, in.CasesDir = res.Cases, *cases
	if in.Recorded, err = endpoints.RecordedKeys(*goldenDir, in.Cases); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}

	probs := endpoints.Check(table, in)
	sum := endpoints.Summarize(table)
	if err := writeReport(*mdFile, nil, func(w io.Writer) error { return endpoints.WriteMarkdown(w, sum, probs) }); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	fmt.Fprintln(stdout, sum.String())
	if len(probs) > 0 {
		for _, p := range probs {
			fmt.Fprintf(stderr, "%s: %s\n", *tableFile, p)
		}
		fmt.Fprintf(stderr, "bbb-conform: the endpoints table has %d problem(s)\n", len(probs))
		return exitFailed
	}
	return exitOK
}
