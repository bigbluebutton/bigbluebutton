package main

import (
	"bytes"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"go.yaml.in/yaml/v3"

	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/endpoints"
	"github.com/bigbluebutton/bigbluebutton/bigbluebutton-tests/api-conformance/runner/internal/spec"
)

// The suite's own cases must load, have a current recording each, and ask
// only for profiles the bbb-web target lists: a case whose profile isn't
// listed is skipped, so it would never be recorded. CI sets
// BBB_CONFORM_SUITE=1, so that a moved cases directory fails instead of
// skipping.
func TestSuiteCases(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	cases := filepath.Join(root, "cases")
	if _, err := os.Stat(cases); err != nil {
		if os.Getenv("BBB_CONFORM_SUITE") == "1" {
			t.Fatalf("BBB_CONFORM_SUITE is set, but %s is missing: %v", cases, err)
		}
		t.Skip("no cases directory")
	}
	var stdout, stderr bytes.Buffer
	if code := run([]string{"validate", "--cases", cases, "--golden", filepath.Join(root, "golden", "bbb-web")}, &stdout, &stderr); code != exitOK {
		t.Fatalf("validate: exit %d\n%s%s", code, stdout.String(), stderr.String())
	}
	// The response schemas were checked, not skipped.
	if !strings.Contains(stdout.String(), "recorded answers fit the response schemas in "+filepath.Join(root, "fixtures", "schemas")) {
		t.Errorf("validate didn't check the response schemas:\n%s", stdout.String())
	}

	data, err := os.ReadFile(filepath.Join(root, "targets", "bbb-web.yaml"))
	if err != nil {
		t.Fatal(err)
	}
	var tg struct {
		Profiles map[string]any `yaml:"profiles"`
	}
	if err := yaml.Unmarshal(data, &tg); err != nil {
		t.Fatal(err)
	}
	res, err := spec.LoadDir(cases, spec.Options{FixturesDir: filepath.Join(root, "fixtures")})
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range res.Cases {
		if _, ok := tg.Profiles[c.Profile]; c.Profile != "" && !ok {
			t.Errorf("%s asks for profile %q, which targets/bbb-web.yaml doesn't list", c.ID, c.Profile)
		}
	}
	if _, ok := tg.Profiles["default"]; len(tg.Profiles) > 0 && !ok {
		t.Error("targets/bbb-web.yaml lists profiles but no default, so nothing restores the server")
	}
}

// The settings table must fit bigbluebutton.properties, and the cases and
// profiles it names (README, "Settings"): a setting added upstream fails
// here until it has a row.
func TestSuiteSettings(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	props := filepath.Join(root, "..", "..", "bigbluebutton-web", "grails-app", "conf", "bigbluebutton.properties")
	if _, err := os.Stat(props); err != nil {
		if os.Getenv("BBB_CONFORM_SUITE") == "1" {
			t.Fatalf("BBB_CONFORM_SUITE is set, but %s is missing: %v", props, err)
		}
		t.Skip("no bigbluebutton.properties")
	}
	var stdout, stderr bytes.Buffer
	if code := run([]string{"settings",
		"--table", filepath.Join(root, "catalogue", "settings.yaml"),
		"--properties", props,
		"--cases", filepath.Join(root, "cases"),
		"--profiles", filepath.Join(root, "env", "bbb-web", "profiles"),
		"--tier1", filepath.Join(root, "env", "bbb-web", "tier1.properties.in"),
	}, &stdout, &stderr); code != exitOK {
		t.Fatalf("settings: exit %d\n%s%s", code, stdout.String(), stderr.String())
	}
}

// The endpoints table must fit UrlMappings.groovy, the API docs' param
// tables, the keys bbb-web's code writes and the cases it names (README,
// "Endpoints"): a route, a documented param or a key added upstream fails
// here until it has a row.
func TestSuiteEndpoints(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	repo := filepath.Join(root, "..", "..")
	mappings := filepath.Join(repo, "bigbluebutton-web", "grails-app", "controllers", "org", "bigbluebutton", "web", "UrlMappings.groovy")
	docs := filepath.Join(repo, "docs", "docs", "data")
	need := []string{mappings, docs}
	for _, d := range endpoints.KeyDirs {
		need = append(need, filepath.Join(repo, filepath.FromSlash(d)))
	}
	for _, p := range need {
		if _, err := os.Stat(p); err != nil {
			if os.Getenv("BBB_CONFORM_SUITE") == "1" {
				t.Fatalf("BBB_CONFORM_SUITE is set, but %s is missing: %v", p, err)
			}
			t.Skip("no UrlMappings.groovy, API docs or bbb-web code")
		}
	}
	var stdout, stderr bytes.Buffer
	if code := run([]string{"endpoints",
		"--table", filepath.Join(root, "catalogue", "endpoints.yaml"),
		"--mappings", mappings,
		"--docs", docs,
		"--source", repo,
		"--cases", filepath.Join(root, "cases"),
		"--golden", filepath.Join(root, "golden", "bbb-web"),
		"--target", filepath.Join(root, "targets", "bbb-web.yaml"),
	}, &stdout, &stderr); code != exitOK {
		t.Fatalf("endpoints: exit %d\n%s%s", code, stdout.String(), stderr.String())
	}
}
