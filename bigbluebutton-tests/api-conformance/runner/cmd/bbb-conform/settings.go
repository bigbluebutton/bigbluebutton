package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"path/filepath"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/settings"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// cmdSettings checks the table of bbb-web's settings against
// bigbluebutton.properties and the suite: a row per key, in the file's
// order, with its shipped value, and cases that exist and run under the
// value the row says. The defaults are the paths from the runner directory.
func cmdSettings(args []string, stdout, stderr io.Writer) int {
	fl := flag.NewFlagSet("settings", flag.ContinueOnError)
	fl.SetOutput(stderr)
	tableFile := fl.String("table", "../catalogue/settings.yaml", "the settings table, in the suite's catalogue directory: its refs are paths from the suite directory")
	propsFile := fl.String("properties", "../../../bigbluebutton-web/grails-app/conf/bigbluebutton.properties", "bbb-web's shipped settings")
	cases := fl.String("cases", "../cases", "directory of case files")
	fixtures := fl.String("fixtures", "", "fixtures directory (default: fixtures next to the cases directory)")
	profilesDir := fl.String("profiles", "../env/bbb-web/profiles", "the bbb-web profiles: NAME.properties sets profile NAME's settings")
	tier1File := fl.String("tier1", "../env/bbb-web/tier1.properties.in", "the settings Tier 1 gives every run")
	mdFile := fl.String("md", "", "write the summary as Markdown here")
	if err := fl.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fl.NArg() > 0 {
		fmt.Fprintf(stderr, "bbb-conform settings: unexpected argument %q\n", fl.Arg(0))
		return exitUsage
	}
	table, err := settings.Load(*tableFile)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	in := settings.Inputs{Root: filepath.Dir(filepath.Dir(*tableFile))}
	if in.Properties, err = settings.LoadProperties(*propsFile); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if in.Tier1, err = settings.LoadProperties(*tier1File); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	if in.Profiles, err = settings.LoadProfiles(*profilesDir); err != nil {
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
	in.Cases = res.Cases

	probs := settings.Check(table, in)
	sum := settings.Summarize(table)
	if err := writeReport(*mdFile, nil, func(w io.Writer) error { return settings.WriteMarkdown(w, sum, probs) }); err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	fmt.Fprintln(stdout, sum.String())
	if len(probs) > 0 {
		for _, p := range probs {
			fmt.Fprintf(stderr, "%s: %s\n", *tableFile, p)
		}
		fmt.Fprintf(stderr, "bbb-conform: the settings table has %d problem(s)\n", len(probs))
		return exitFailed
	}
	return exitOK
}
