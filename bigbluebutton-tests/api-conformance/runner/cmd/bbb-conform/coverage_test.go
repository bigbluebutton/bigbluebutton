package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestCoverage(t *testing.T) {
	report := "../../internal/coverage/testdata/jacoco.xml"
	triage := "../../internal/coverage/testdata/triage.yaml"
	out := t.TempDir()
	// The baseline the "own baseline" case compares with, written first,
	// so each case runs on its own.
	baseline := filepath.Join(out, "own-baseline.json")
	var setupOut, setupErr bytes.Buffer
	md := filepath.Join(out, "setup.md")
	if code := run([]string{"coverage", "--report", report, "--triage", triage, "--write-baseline", baseline, "--md", md}, &setupOut, &setupErr); code != exitOK {
		t.Fatalf("writing the baseline: exit %d, %s", code, setupErr.String())
	}
	if _, err := os.Stat(md); err != nil {
		t.Fatal(err)
	}
	// The same baseline, with endMeeting reached.
	data, err := os.ReadFile(baseline)
	if err != nil {
		t.Fatal(err)
	}
	dropped := filepath.Join(out, "dropped-baseline.json")
	more := strings.Replace(string(data), `"MeetingService#createMeeting"`, `"MeetingService#createMeeting", "MeetingService#endMeeting"`, 1)
	if more == string(data) {
		t.Fatalf("no createMeeting in the baseline:\n%s", data)
	}
	if err := os.WriteFile(dropped, []byte(more), 0o644); err != nil {
		t.Fatal(err)
	}
	// A report with nothing in it, as from a bbb-web the agent didn't
	// measure.
	emptyReport := filepath.Join(out, "empty.xml")
	if err := os.WriteFile(emptyReport, []byte(`<report name="bbb-web"><sessioninfo id="a" start="1" dump="2"/></report>`), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		name   string
		args   []string
		code   int
		stdout string
		stderr string
	}{
		{"summary", []string{"--report", report, "--triage", triage, "--md", filepath.Join(out, "summary.md"),
			"--write-baseline", filepath.Join(out, "baseline.json")}, exitOK, "3 of 7 methods reached", ""},
		{"own baseline", []string{"--report", report, "--triage", triage, "--baseline", baseline, "--fail-on-drop"}, exitOK, "coverage:", ""},
		{"no triage", []string{"--report", report}, exitUsage, "", "give --report and --triage"},
		{"negative allowance", []string{"--report", report, "--triage", triage, "--drop-allowance", "-1"}, exitUsage, "", "can't be negative"},
		// The baseline below reached endMeeting, which the run doesn't.
		{"drop", []string{"--report", report, "--triage", triage, "--baseline", dropped, "--fail-on-drop"}, exitFailed,
			"org.bigbluebutton.api.MeetingService#endMeeting", "more than the allowance of 0"},
		// The whole line, which CI's coverage step reads for its annotation.
		{"drop within the allowance", []string{"--report", report, "--triage", triage, "--baseline", dropped, "--fail-on-drop", "--drop-allowance", "1"}, exitOK,
			"\nwarning: 1 method(s) the baseline reached aren't reached now (the allowance is 1):\n", ""},
		{"drop, warning only", []string{"--report", report, "--triage", triage, "--baseline", dropped}, exitOK, "aren't reached now", ""},
		// The problems it gives are warnings, as in CI, but it loses what
		// the baseline reached.
		{"empty report", []string{"--report", emptyReport, "--triage", triage, "--baseline", baseline, "--fail-on-drop", "--warn-on-problems"}, exitFailed,
			"org.bigbluebutton.api.MeetingService#createMeeting", "more than the allowance of 0"},
		{"missing report", []string{"--report", filepath.Join(out, "nope.xml"), "--triage", triage}, exitUsage, "", "nope.xml"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(append([]string{"coverage"}, tt.args...), &stdout, &stderr)
			if code != tt.code || !strings.Contains(stdout.String(), tt.stdout) || !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
			}
		})
	}
	// A run that fails on a drop still writes its own baseline, which CI
	// puts in its artifact: here the same as the one written above.
	afterDrop := filepath.Join(out, "after-drop.json")
	var dropOut, dropErr bytes.Buffer
	if code := run([]string{"coverage", "--report", report, "--triage", triage, "--baseline", dropped, "--fail-on-drop", "--write-baseline", afterDrop}, &dropOut, &dropErr); code != exitFailed {
		t.Errorf("drop with --write-baseline: exit %d, stderr %q", code, dropErr.String())
	}
	if got, err := os.ReadFile(afterDrop); err != nil {
		t.Errorf("drop with --write-baseline: %v", err)
	} else if want, err := os.ReadFile(baseline); err != nil || !bytes.Equal(got, want) {
		t.Errorf("drop with --write-baseline: wrote %s, want the run's own baseline", got)
	}
	// A triage entry the report doesn't have fails the run, which leaves
	// the baseline as it was and still writes the summary.
	bad := filepath.Join(out, "bad.yaml")
	if err := os.WriteFile(bad, []byte("scope: [org.bigbluebutton.api]\nmethods:\n  - {class: org.bigbluebutton.api.Nope, method: x, outcome: excluded, reason: r}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	kept := filepath.Join(out, "kept-baseline.json")
	if err := os.WriteFile(kept, []byte("{}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	badMD := filepath.Join(out, "bad.md")
	var stdout, stderr bytes.Buffer
	if code := run([]string{"coverage", "--report", report, "--triage", bad, "--write-baseline", kept, "--md", badMD}, &stdout, &stderr); code != exitFailed ||
		!strings.Contains(stderr.String(), "no such method") || !strings.Contains(stderr.String(), "not written") {
		t.Errorf("bad triage: exit %d, stderr %q", code, stderr.String())
	}
	if data, err := os.ReadFile(kept); err != nil || string(data) != "{}\n" {
		t.Errorf("bad triage: the baseline is now %q (%v), want it unchanged", data, err)
	}
	if _, err := os.Stat(badMD); err != nil {
		t.Errorf("bad triage: no summary: %v", err)
	}
	// With --warn-on-problems it is a warning, in the summary too, and the
	// baseline still isn't written.
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"coverage", "--report", report, "--triage", bad, "--write-baseline", kept, "--md", badMD, "--warn-on-problems"}, &stdout, &stderr); code != exitOK ||
		!strings.Contains(stdout.String(), "warning: "+bad+": org.bigbluebutton.api.Nope#x: no such method") || !strings.Contains(stderr.String(), "not written") {
		t.Errorf("bad triage, warnings: exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
	}
	if data, err := os.ReadFile(kept); err != nil || string(data) != "{}\n" {
		t.Errorf("bad triage, warnings: the baseline is now %q (%v), want it unchanged", data, err)
	}
	if data, err := os.ReadFile(badMD); err != nil || !strings.Contains(string(data), "doesn't fit the report") {
		t.Errorf("bad triage, warnings: the summary doesn't say so (%v)", err)
	}
	// So does a ref to a file the suite doesn't have.
	badRef := filepath.Join(out, "bad-ref.yaml")
	if err := os.WriteFile(badRef, []byte("scope: [org.bigbluebutton.api]\nmethods:\n  - {class: org.bigbluebutton.api.MeetingService, method: endMeeting, outcome: case, ref: cases/end/nope.yaml}\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"coverage", "--report", report, "--triage", badRef}, &stdout, &stderr); code != exitFailed ||
		!strings.Contains(stderr.String(), "ref cases/end/nope.yaml: no such file in the suite") {
		t.Errorf("bad ref: exit %d, stderr %q", code, stderr.String())
	}
	// A scope the report has nothing in fails too, rather than claiming 100%.
	empty := filepath.Join(out, "empty.yaml")
	if err := os.WriteFile(empty, []byte("scope: [org.bigbluebutton.nope]\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	stdout.Reset()
	stderr.Reset()
	if code := run([]string{"coverage", "--report", report, "--triage", empty}, &stdout, &stderr); code != exitFailed ||
		!strings.Contains(stdout.String(), "no methods in scope") || strings.Contains(stdout.String(), "100.0%") ||
		!strings.Contains(stderr.String(), "check scope") {
		t.Errorf("empty scope: exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
	}
}
