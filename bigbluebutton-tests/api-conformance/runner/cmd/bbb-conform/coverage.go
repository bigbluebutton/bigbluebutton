package main

import (
	"errors"
	"flag"
	"fmt"
	"io"
	"os"
	"path/filepath"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/coverage"
)

// cmdCoverage summarises JaCoCo's XML report of bbb-web through a triage
// file, and compares it with a baseline: the methods the baseline reached
// that the run doesn't are a warning, and with --fail-on-drop fail the run
// when there are more than --drop-allowance. A triage file that doesn't fit
// the report fails, or with --warn-on-problems is a warning.
func cmdCoverage(args []string, stdout, stderr io.Writer) int {
	fl := flag.NewFlagSet("coverage", flag.ContinueOnError)
	fl.SetOutput(stderr)
	reportFile := fl.String("report", "", "JaCoCo's XML report (make -C env coverage writes out/coverage/jacoco.xml)")
	triageFile := fl.String("triage", "", "the triage file: scope, ignore rules and unreached methods (coverage/triage.yaml)")
	baselineFile := fl.String("baseline", "", "compare with this baseline (coverage/baseline.json)")
	allowance := fl.Int("drop-allowance", 0, "this many of the methods the baseline reached may go unreached before --fail-on-drop fails (runs differ by a few)")
	failOnDrop := fl.Bool("fail-on-drop", false, "exit 1 when more methods the baseline reached go unreached than --drop-allowance")
	mdFile := fl.String("md", "", "write the summary as Markdown here")
	untriagedFile := fl.String("untriaged", "", "list the unreached methods with no triage entry here")
	writeBaseline := fl.String("write-baseline", "", "write this run's numbers as a baseline here")
	warnProblems := fl.Bool("warn-on-problems", false, "report a triage file that doesn't fit the report as warnings, and don't fail for it (the baseline still isn't written)")
	var sources listFlag
	fl.Var(&sources, "sources", "a Groovy source root (a package root, e.g. bigbluebutton-web/grails-app/controllers), to name closures after the member they are in; give one per root")
	if err := fl.Parse(args); err != nil {
		if errors.Is(err, flag.ErrHelp) {
			return exitOK
		}
		return exitUsage
	}
	if fl.NArg() > 0 || *reportFile == "" || *triageFile == "" {
		fmt.Fprintln(stderr, "bbb-conform coverage: give --report and --triage")
		return exitUsage
	}
	if *allowance < 0 {
		fmt.Fprintln(stderr, "bbb-conform coverage: --drop-allowance can't be negative")
		return exitUsage
	}
	f, err := os.Open(*reportFile)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	rep, err := coverage.ParseXML(f)
	f.Close()
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %s: %v\n", *reportFile, err)
		return exitUsage
	}
	unresolved := coverage.ResolveClosures(rep, sources)
	cfg, err := coverage.LoadConfig(*triageFile)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitFailed
	}
	sum, probs := coverage.Summarize(rep, cfg)
	// A ref with a slash is a path from the suite directory, the one the
	// triage file's directory is in.
	triagePath, err := filepath.Abs(*triageFile)
	if err != nil {
		fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
		return exitUsage
	}
	probs = append(probs, coverage.CheckRefs(cfg, filepath.Dir(filepath.Dir(triagePath)))...)
	var lost []string
	if *baselineFile != "" {
		b, err := coverage.LoadBaseline(*baselineFile)
		if err != nil {
			fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
			return exitUsage
		}
		if why := b.Mismatch(cfg); why != "" {
			fmt.Fprintf(stdout, "warning: %s: write a new baseline\n", why)
		}
		lost = coverage.Compare(b, sum)
	}
	type output struct {
		name  string
		write func(io.Writer) error
	}
	outs := []output{
		{*mdFile, func(w io.Writer) error {
			return coverage.WriteMarkdown(w, sum, probs, lost, *allowance, *baselineFile != "")
		}},
		{*untriagedFile, func(w io.Writer) error { return coverage.WriteUntriaged(w, sum) }},
	}
	// A triage file that doesn't fit the report fails the run, so the run
	// leaves the baseline as it was; the summaries still help find why.
	if len(probs) == 0 {
		outs = append(outs, output{*writeBaseline, func(w io.Writer) error { return coverage.WriteBaseline(w, sum.Baseline(cfg.Scope)) }})
	} else if *writeBaseline != "" {
		fmt.Fprintf(stderr, "bbb-conform: %s not written: the triage file doesn't fit the report\n", *writeBaseline)
	}
	for _, out := range outs {
		if err := writeReport(out.name, nil, out.write); err != nil {
			fmt.Fprintf(stderr, "bbb-conform: %v\n", err)
			return exitUsage
		}
	}
	t := sum.Total
	if t.Methods.Total() == 0 {
		fmt.Fprintf(stdout, "coverage: no methods in scope; %d ignored\n", sum.Ignored)
	} else {
		fmt.Fprintf(stdout, "coverage: %d of %d methods reached (%.1f%%) in %d package(s); %d unreached: %d triaged, %d untriaged; %d ignored\n",
			t.Methods.Covered, t.Methods.Total(), t.Methods.Percent(), len(sum.Packages), t.Methods.Missed,
			t.Methods.Missed-t.Untriaged, t.Untriaged, sum.Ignored)
	}
	if unresolved > 0 {
		fmt.Fprintf(stdout, "warning: %d Groovy closure(s) keep their class names: give --sources for their source roots\n", unresolved)
	}
	if len(lost) > 0 {
		// CI's coverage step reads this line for its annotation
		// (.github/workflows/automated-tests.yml): keep its start.
		fmt.Fprintf(stdout, "warning: %d method(s) the baseline reached aren't reached now (the allowance is %d):\n", len(lost), *allowance)
		for _, id := range lost {
			fmt.Fprintf(stdout, "  %s\n", id)
		}
	}
	for _, id := range sum.Stale {
		fmt.Fprintf(stdout, "warning: %s is triaged but the suite reaches it now\n", id)
	}
	for _, id := range sum.Idle {
		fmt.Fprintf(stdout, "warning: the group %s claims no unreached method: the suite reaches them, or earlier entries claim them\n", id)
	}
	for _, p := range probs {
		if *warnProblems {
			fmt.Fprintf(stdout, "warning: %s: %s\n", *triageFile, p)
		} else {
			fmt.Fprintf(stderr, "%s: %s\n", *triageFile, p)
		}
	}
	if len(probs) > 0 && !*warnProblems {
		return exitFailed
	}
	if *failOnDrop && len(lost) > *allowance {
		fmt.Fprintf(stderr, "bbb-conform: %d method(s) the baseline reached aren't reached now, more than the allowance of %d: add a case that reaches them, or triage them and write a new baseline\n", len(lost), *allowance)
		return exitFailed
	}
	return exitOK
}
