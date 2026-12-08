package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestSettings(t *testing.T) {
	dir := t.TempDir()
	write := func(name, data string) string {
		t.Helper()
		p := filepath.Join(dir, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(data), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
	table := write("catalogue/settings.yaml", `settings:
  - key: securitySalt
    default: ""
    reader: validationService.securitySalt
    outcome: plumbing
    reason: the shared secret
    tier1: Tier 1 makes one per stack
  - key: defaultMeetingId
    default: m
    reader: util.meetingId
    effect: the meeting ID create checks
    shipped: [create.validation.meeting-id, create.validation.meeting-id-missing]
    noOther: the examples have no profile
`)
	props := write("bigbluebutton.properties", "# shipped\nsecuritySalt=\ndefaultMeetingId=m\n")
	tier1 := write("env/tier1.properties.in", "securitySalt=@SALT@\n")
	write("env/profiles/alt.properties", "defaultMeetingId=n\n")
	args := func(extra ...string) []string {
		return append([]string{"settings", "--table", table, "--properties", props, "--tier1", tier1,
			"--profiles", filepath.Join(dir, "env", "profiles"),
			"--cases", "../../testdata/cases", "--fixtures", "../../testdata/fixtures"}, extra...)
	}
	md := filepath.Join(dir, "out", "settings.md")
	newKey := write("more.properties", "securitySalt=\ndefaultMeetingId=m\nnewKey=1\n")
	badProps := write("bad.properties", "securitySalt=a\\\n  b\n")
	for _, tt := range []struct {
		name   string
		args   []string
		code   int
		stdout string
		stderr string
	}{
		{"the table fits", args("--md", md), exitOK, "settings: 2 rows: 1 with cases (1 for the shipped value, 0 for another), 1 plumbing", ""},
		{"a key with no row", append(args(), "--properties", newKey), exitFailed, "settings: 2 rows", "newKey: no row"},
		{"no table", append(args(), "--table", filepath.Join(dir, "nope.yaml")), exitUsage, "", "nope.yaml"},
		{"a properties file it can't read", append(args(), "--properties", badProps), exitUsage, "", "continues the line"},
		{"cases that don't load", append(args(), "--cases", "../../internal/spec/testdata/invalid"), exitUsage, "", "problem(s) loading the cases in ../../internal/spec/testdata/invalid\n"},
		{"cases that don't load: their problems", append(args(), "--cases", "../../internal/spec/testdata/invalid"), exitUsage, "", "invalid/bad-class.yaml:5: class:"},
		{"an argument", append(args(), "extra"), exitUsage, "", "unexpected argument"},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			code := run(tt.args, &stdout, &stderr)
			if code != tt.code || !strings.Contains(stdout.String(), tt.stdout) || !strings.Contains(stderr.String(), tt.stderr) {
				t.Errorf("exit %d, stdout %q, stderr %q", code, stdout.String(), stderr.String())
			}
		})
	}
	data, err := os.ReadFile(md)
	if err != nil || !strings.Contains(string(data), "### bbb-web settings") {
		t.Errorf("summary: %q, %v", data, err)
	}
}
