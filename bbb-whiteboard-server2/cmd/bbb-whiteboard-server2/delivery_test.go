package main

// The delivery files: the debian package bbb-whiteboard-server (build/packages-template/
// bbb-whiteboard-server: its build.sh, systemd unit and nginx location) ships this binary under the
// Node server's names, and build-binary.sh builds it. Checked as text.

import (
	"os"
	"os/exec"
	"regexp"
	"strings"
	"testing"

	"bbb-whiteboard-server2/internal/config"
)

const (
	packageDir       = "../../../build/packages-template/bbb-whiteboard-server/"
	unitPath         = packageDir + "bbb-whiteboard-server.service"
	packageBuildPath = packageDir + "build.sh"
	nginxPath        = packageDir + "bbb-whiteboard-server.nginx"
	buildPath        = "../../build-binary.sh"
)

func readFile(t *testing.T, path string) string {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatalf("%s: %v", path, err)
	}
	return string(data)
}

// unit is a parsed systemd unit: section to its key=value lines in order (a key may repeat).
type unit map[string][][2]string

func parseUnit(t *testing.T, text string) unit {
	t.Helper()
	u := unit{}
	section := ""
	for n, raw := range strings.Split(text, "\n") {
		line := strings.TrimSpace(raw)
		if line == "" || strings.HasPrefix(line, "#") || strings.HasPrefix(line, ";") {
			continue
		}
		if strings.HasPrefix(line, "[") && strings.HasSuffix(line, "]") {
			section = line[1 : len(line)-1]
			continue
		}
		k, v, ok := strings.Cut(line, "=")
		if !ok || section == "" {
			t.Fatalf("%s:%d: %q is not key=value in a section", unitPath, n+1, line)
		}
		u[section] = append(u[section], [2]string{strings.TrimSpace(k), strings.TrimSpace(v)})
	}
	return u
}

func (u unit) values(section, key string) []string {
	var out []string
	for _, kv := range u[section] {
		if kv[0] == key {
			out = append(out, kv[1])
		}
	}
	return out
}

func (u unit) single(t *testing.T, section, key string) string {
	t.Helper()
	v := u.values(section, key)
	if len(v) != 1 {
		t.Errorf("[%s] %s: %d values %v, want 1", section, key, len(v), v)
		return ""
	}
	return v[0]
}

func TestTheSystemdUnit(t *testing.T) {
	u := parseUnit(t, readFile(t, unitPath))
	if len(u["Unit"]) == 0 || len(u["Service"]) == 0 || len(u["Install"]) == 0 {
		t.Fatalf("sections %v, want Unit, Service and Install", func() []string {
			var s []string
			for k := range u {
				s = append(s, k)
			}
			return s
		}())
	}
	if got := u.single(t, "Service", "User"); got != "bigbluebutton" {
		t.Errorf("User=%s, want bigbluebutton", got)
	}
	if g := u.values("Service", "Group"); len(g) == 1 && g[0] != "bigbluebutton" {
		t.Errorf("Group=%s, want bigbluebutton", g[0])
	}
	if got := u.single(t, "Service", "LimitNOFILE"); got != "65536" {
		t.Errorf("LimitNOFILE=%s, want 65536", got)
	}
	if got := u.single(t, "Service", "TimeoutStopSec"); got != "20" {
		t.Errorf("TimeoutStopSec=%s, want 20 (the Postgres queue drained, the sockets closed with 1012)", got)
	}
	// A cluster's children are in the unit's group: SIGTERM reaches each, and a stop kills them all.
	if k := u.values("Service", "KillMode"); len(k) > 1 || len(k) == 1 && k[0] != "control-group" {
		t.Errorf("KillMode=%v, want control-group (the default)", k)
	}
	if got := u.single(t, "Service", "Restart"); got != "on-failure" {
		t.Errorf("Restart=%s, want on-failure", got)
	}
	memLimit := ""
	for _, env := range u.values("Service", "Environment") {
		for _, assignment := range strings.Fields(env) {
			assignment = strings.Trim(assignment, `"`)
			if v, ok := strings.CutPrefix(assignment, "GOMEMLIMIT="); ok {
				memLimit = v
			}
		}
	}
	if memLimit == "" {
		t.Error("no Environment=GOMEMLIMIT=... line")
	} else if !regexp.MustCompile(`^[0-9]+(B|KiB|MiB|GiB|TiB)?$`).MatchString(memLimit) {
		t.Errorf("GOMEMLIMIT=%q is not a size the runtime accepts (bytes with an optional B, KiB, MiB, GiB or TiB suffix)", memLimit)
	}
	exec := u.single(t, "Service", "ExecStart")
	if exec == "" {
		t.Fatal("no ExecStart")
	}
	binary := strings.Fields(exec)[0]
	if binary != "/usr/share/bbb-whiteboard-server/bbb-whiteboard-server" {
		t.Errorf("ExecStart runs %q, want /usr/share/bbb-whiteboard-server/bbb-whiteboard-server (the package's binary)", binary)
	}
	if got := u.single(t, "Service", "SyslogIdentifier"); got != "bbb-whiteboard-server" {
		t.Errorf("SyslogIdentifier=%s, want bbb-whiteboard-server", got)
	}
	// The default config path: on the ExecStart line, or as the override variable the binary reads.
	configured := strings.Contains(exec, config.DefaultOverridePath)
	for _, env := range u.values("Service", "Environment") {
		if strings.Contains(env, config.EnvOverridePath+"="+config.DefaultOverridePath) {
			configured = true
		}
	}
	if !configured {
		t.Errorf("neither ExecStart nor an Environment line names the default config path %s", config.DefaultOverridePath)
	}
	if config.DefaultOverridePath != "/etc/bigbluebutton/bbb-whiteboard-server.yml" {
		t.Errorf("DefaultOverridePath %s", config.DefaultOverridePath)
	}
	if w := strings.Join(u.values("Install", "WantedBy"), " "); !strings.Contains(w, "multi-user.target") {
		t.Errorf("WantedBy=%q, want multi-user.target", w)
	}
}

func TestBuildScripts(t *testing.T) {
	for _, path := range []string{buildPath, packageBuildPath} {
		info, err := os.Stat(path)
		if err != nil {
			t.Fatal(err)
		}
		if info.Mode()&0o100 == 0 {
			t.Errorf("%s mode %v is not executable by its owner", path, info.Mode())
		}
		text := readFile(t, path)
		first, _, _ := strings.Cut(text, "\n")
		if !strings.HasPrefix(first, "#!") || !strings.Contains(first, "bash") {
			t.Errorf("%s: first line %q, want a bash shebang", path, first)
		}
		if out, err := exec.Command("bash", "-n", path).CombinedOutput(); err != nil {
			t.Errorf("bash -n %s: %v\n%s", path, err, out)
		}
		var buildLine string
		for _, raw := range strings.Split(text, "\n") {
			line := strings.TrimSpace(raw)
			if strings.HasPrefix(line, "#") {
				continue
			}
			if strings.Contains(line, "go build") {
				buildLine = line
			}
		}
		if buildLine == "" {
			t.Fatalf("%s: no go build line", path)
		}
		// The static, reproducible build: CGO off and -trimpath on the build line itself.
		for _, want := range []string{"CGO_ENABLED=0", "-trimpath", "./cmd/bbb-whiteboard-server2"} {
			if !strings.Contains(buildLine, want) {
				t.Errorf("%s: the build line has no %s: %q", path, want, buildLine)
			}
		}
	}
	// build/setup.sh copies the source folder over the package template: a build.sh here would
	// replace the package's.
	if _, err := os.Stat("../../build.sh"); err == nil {
		t.Error("bbb-whiteboard-server2/build.sh exists; it would replace the package's build.sh")
	}
	pkg := readFile(t, packageBuildPath)
	for _, want := range []string{"staging/usr/share/bbb-whiteboard-server/bbb-whiteboard-server", "bbb-whiteboard-server.service", "bbb-whiteboard-server.nginx"} {
		if !strings.Contains(pkg, want) {
			t.Errorf("the package's build.sh does not install %s", want)
		}
	}
}

func TestNginxLocationExposesOnlyTheSocket(t *testing.T) {
	text := readFile(t, nginxPath)
	if !strings.Contains(text, "location /whiteboard/ws") || !strings.Contains(text, "proxy_pass http://127.0.0.1:8788/ws") {
		t.Error("the websocket location /whiteboard/ws to 127.0.0.1:8788/ws is missing")
	}
	// The six identity headers of the auth request, the only identity the server trusts.
	for _, h := range []string{"Meeting-Id", "User-Id", "User-Name", "User-Is-Moderator", "User-Is-Presenter", "User-Currently-Online"} {
		if !strings.Contains(text, "proxy_set_header "+h+" ") {
			t.Errorf("the socket location does not set %s", h)
		}
	}
	if !strings.Contains(text, "location = /bigbluebutton/connection/checkWhiteboardAuthorization") {
		t.Error("the auth location is not declared")
	}
	// Everything else of the Go server (metrics, pprof, loopback routes) is for local services.
	for _, reject := range []string{"pprof", "/metrics", "/loopback", "/health"} {
		if strings.Contains(text, reject) {
			t.Errorf("the nginx file mentions %s; those routes stay on loopback", reject)
		}
	}
	if !regexp.MustCompile(`location /whiteboard/ \{\s*return 404;`).MatchString(text) {
		t.Error("location /whiteboard/ must return 404 for everything but the socket")
	}
}
