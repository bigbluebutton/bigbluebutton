package docref

import (
	"os"
	"path/filepath"
	"testing"
)

// The anchor rules are tested in full through coverage.CheckRefs; these are
// Check's own answers.
func TestCheck(t *testing.T) {
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "coverage"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "coverage", "notes.md"), []byte("# Notes\n\n## A section\n\n## A section\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	c := New(root)
	for _, tt := range []struct{ ref, want string }{
		{"coverage/notes.md", ""},
		{"coverage/notes.md#a-section", ""},
		{"coverage/notes.md#a-section-1", ""},
		{" coverage/notes.md#notes ", ""}, // spaces around it are trimmed
		{"coverage/notes.md#a-section-2", "no such heading"},
		{"coverage/missing.md", "no such file in the suite"},
		{"coverage/missing.md#a-section", "no such file in the suite"},
		{"coverage/", "a directory, not a file"},
		{"coverage/#notes", "a directory, not a file"},
		{"https://github.com/bigbluebutton/bigbluebutton/issues/1", ""},
		{"T04", ""}, // no slash: not a path
	} {
		if got := c.Check(tt.ref); got != tt.want {
			t.Errorf("Check(%q) = %q, want %q", tt.ref, got, tt.want)
		}
	}
}
