package main

import (
	"bytes"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// copyDir copies a directory tree of small files.
func copyDir(t *testing.T, from, to string) {
	t.Helper()
	err := filepath.WalkDir(from, func(p string, d os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(from, p)
		if d.IsDir() {
			return os.MkdirAll(filepath.Join(to, rel), 0o755)
		}
		data, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(to, rel), data, 0o644)
	})
	if err != nil {
		t.Fatal(err)
	}
}

func runCmd(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var stdout, stderr bytes.Buffer
	code := run(args, &stdout, &stderr)
	return code, stdout.String(), stderr.String()
}

func TestSchemas(t *testing.T) {
	fixtures := t.TempDir()
	cases, recordings := "../../testdata/smoke", "testdata/recordings/smoke"
	schemas := filepath.Join(fixtures, "schemas")

	code, stdout, stderr := runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", recordings)
	if code != exitOK || !strings.Contains(stdout, "schemas: 6 shapes from 16 recorded answers: 6 written, 0 removed, 0 unchanged") {
		t.Fatalf("exit %d\n%s%s", code, stdout, stderr)
	}
	for _, f := range []string{"create.xml.json", "end.xml.json", "getMeetingInfo.json.json", "getMeetingInfo.xml.json", "getMeetings.xml.json", "version.xml.json"} {
		if _, err := os.Stat(filepath.Join(schemas, f)); err != nil {
			t.Error(err)
		}
	}
	code, stdout, stderr = runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", recordings)
	if code != exitOK || !strings.Contains(stdout, "ok: the 16 recorded answers fit the response schemas in "+schemas) {
		t.Fatalf("validate: exit %d\n%s%s", code, stdout, stderr)
	}

	// Again: nothing changes, and a file for no shape goes.
	if err := os.WriteFile(filepath.Join(schemas, "gone.xml.json"), []byte("{}"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(schemas, "notes.txt"), []byte("kept"), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, stdout, stderr := runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", recordings); code != exitFailed ||
		!strings.Contains(stdout, "gone.xml.json: no recorded answer has this shape") || !strings.Contains(stdout, "1 problem(s) with the response schemas") {
		t.Errorf("validate with a stray schema: exit %d\n%s%s", code, stdout, stderr)
	}
	code, stdout, stderr = runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", recordings)
	if code != exitOK || !strings.Contains(stdout, "removed "+filepath.Join(schemas, "gone.xml.json")) || !strings.Contains(stdout, "0 written, 1 removed, 6 unchanged") {
		t.Errorf("again: exit %d\n%s%s", code, stdout, stderr)
	}
	if _, err := os.Stat(filepath.Join(schemas, "notes.txt")); err != nil {
		t.Error("a file that isn't a schema was removed")
	}

	// A recording that no longer fits.
	golden := t.TempDir()
	copyDir(t, recordings, golden)
	name := filepath.Join(golden, "version", "version.smoke.fields.txt")
	data, err := os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, append(data, []byte("/response/newField \"x\"\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	code, stdout, _ = runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", golden)
	if code != exitFailed || !strings.Contains(stdout, "version.smoke.fields.txt: step 1: version.xml.json: /response: additional properties 'newField' not allowed") ||
		!strings.Contains(stdout, "is current") {
		t.Errorf("a new field: exit %d\n%s", code, stdout)
	}
	if code, stdout, _ := runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitOK || !strings.Contains(stdout, "wrote "+filepath.Join(schemas, "version.xml.json")) {
		t.Errorf("schemas after the change: exit %d\n%s", code, stdout)
	}

	// A recording that can't be read.
	if err := os.WriteFile(name, append(data, []byte("/response//x\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, _, stderr := runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitFailed || !strings.Contains(stderr, "1 recording(s) can't be read") {
		t.Errorf("an unreadable answer: exit %d\n%s", code, stderr)
	}
	if code, stdout, _ := runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitFailed || !strings.Contains(stdout, "can't read the answer") {
		t.Errorf("validate, an unreadable answer: exit %d\n%s", code, stdout)
	}

	// A recording cut short: its answer is left out, here the only one of
	// its shape, rather than stopping both commands.
	if err := os.WriteFile(name, append(data, []byte("body cut short\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, stdout, stderr := runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitOK ||
		!strings.Contains(stdout, "removed "+filepath.Join(schemas, "version.xml.json")) {
		t.Errorf("schemas, an answer cut short: exit %d\n%s%s", code, stdout, stderr)
	}
	if code, stdout, _ := runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitOK || !strings.Contains(stdout, "ok: the 15 recorded answers fit") {
		t.Errorf("validate, an answer cut short: exit %d\n%s", code, stdout)
	}

	// A JSON answer whose lines make an array with a member.
	if err := os.WriteFile(name, data, 0o644); err != nil {
		t.Fatal(err)
	}
	name = filepath.Join(golden, "getMeetingInfo", "getMeetingInfo.smoke.json-error.txt")
	data, err = os.ReadFile(name)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(name, append(data, []byte("$.response.list[] 1\n$.response.list.x 2\n")...), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, _, stderr := runCmd(t, "schemas", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitFailed || !strings.Contains(stderr, `an array with a member "x"`) {
		t.Errorf("a JSON answer that isn't a value: exit %d\n%s", code, stderr)
	}
	if code, stdout, _ := runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", golden); code != exitFailed || !strings.Contains(stdout, `an array with a member "x"`) {
		t.Errorf("validate, a JSON answer that isn't a value: exit %d\n%s", code, stdout)
	}
}

// TestValidateSchemasDir: no schemas directory has nothing to check, but
// one validate can't read is a problem.
func TestValidateSchemasDir(t *testing.T) {
	cases, recordings := "../../testdata/smoke", "testdata/recordings/smoke"
	fixtures := t.TempDir()
	code, stdout, _ := runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", recordings)
	if code != exitOK || !strings.Contains(stdout, "none checked") {
		t.Errorf("no schemas directory: exit %d\n%s", code, stdout)
	}
	if runtime.GOOS == "windows" {
		return
	}
	if err := os.WriteFile(filepath.Join(fixtures, "schemas"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	code, stdout, _ = runCmd(t, "validate", "--cases", cases, "--fixtures", fixtures, "--golden", recordings)
	if code != exitFailed || !strings.Contains(stdout, "1 problem(s) with the response schemas in "+filepath.Join(fixtures, "schemas")) {
		t.Errorf("a schemas directory that can't be read: exit %d\n%s", code, stdout)
	}
}

func TestSchemasUsage(t *testing.T) {
	empty := t.TempDir()
	notDir := filepath.Join(empty, "file")
	if err := os.WriteFile(notDir, []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	for _, tt := range []struct {
		args []string
		code int
		want string
	}{
		{[]string{"-h"}, exitOK, ""},
		{[]string{"--nope"}, exitUsage, ""},
		{[]string{"extra"}, exitUsage, `unexpected argument "extra"`},
		{nil, exitUsage, "--golden is required"},
		{[]string{"--golden", empty, "--cases", "no-such-dir"}, exitUsage, "not found"},
		{[]string{"--golden", empty, "--cases", "../../internal/spec/testdata/invalid", "--fixtures", "../../testdata/fixtures"}, exitUsage, "problem(s) in the cases: run bbb-conform validate"},
		{[]string{"--golden", empty, "--cases", "../../testdata/smoke"}, exitUsage, "no recorded answers in " + empty},
		{[]string{"--golden", "testdata/recordings/smoke", "--cases", "../../testdata/smoke", "--fixtures", notDir}, exitUsage, "not found"},
	} {
		code, _, stderr := runCmd(t, append([]string{"schemas"}, tt.args...)...)
		if code != tt.code || !strings.Contains(stderr, tt.want) {
			t.Errorf("schemas %q: exit %d, want %d\n%s", tt.args, code, tt.code, stderr)
		}
	}
	// A schemas directory it can't write into.
	fixtures := t.TempDir()
	if err := os.WriteFile(filepath.Join(fixtures, "schemas"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if code, _, stderr := runCmd(t, "schemas", "--golden", "testdata/recordings/smoke", "--cases", "../../testdata/smoke", "--fixtures", fixtures); code != exitUsage {
		t.Errorf("schemas is a file: exit %d\n%s", code, stderr)
	}
}
