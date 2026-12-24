# BBB API conformance suite

Black-box tests that pin down how the BigBlueButton HTTP API behaves, so that
bbb-web and its Go replacement, bbb-api, can be checked against the same
cases. Cases are declarative YAML; `bbb-conform` (in `runner/`) runs them.

**Status:** `bbb-conform` validates cases, runs HTTP steps (`call`, `route`,
`url` and `wait`), joins headless users to meetings (`presence`) and runs
GraphQL as them (`graphql`), checks what the server did on the redis bus, in
redis and on disk (`bus`, `redis` and `fs`, through a [tap](#the-tap-tap)),
checks the callbacks and fetches it sent (`sink`, through a
[sink](#the-sink-sink)), and records what a server answers. Cases that use
`env` steps or a `schema` check are skipped until those are implemented.
bbb-api isn't in this tree yet; `targets/bbb-api.yaml` and
`expectations/bbb-api.yaml` are ready for it.

```
runner/                  the bbb-conform Go module
  schema/case.schema.json  the case format, as JSON Schema
  testdata/cases/          worked examples of every feature
  testdata/smoke/          a quick check of a live server
cases/<area>/<group>/    the suite's cases, e.g. cases/common/checksum/, cases/join/guest/,
                           cases/connection/authz/ (the nginx auth hooks) or
                           cases/system/keepalive/ (what bbb-web does unasked)
fixtures/                files cases refer to or the sink serves (bodies, presentations, plugins),
                           and the response schemas (fixtures/schemas/)
golden/<target>/         reviewed recordings of what a server answered
catalogue/               the tables of bbb-web's settings (settings.yaml) and of its routes,
                           documented params and messageKeys (endpoints.yaml)
masks.yaml               extra normalization rules for diff and recordings
masks.d/                 more of them, for a server that answers more than the suite records
env/                     the Tier 1 stack (make -C env up) and config profiles
```

## Running cases

```sh
cd runner
go run ./cmd/bbb-conform run --target my-server.yaml --cases ../cases \
    --tags ci --junit ../out/junit.xml --json ../out/results.json
```

| Option | Meaning |
|---|---|
| `--target FILE` | The server to test (required). |
| `--cases DIR` | Default `cases`. `--fixtures DIR` defaults to `fixtures` next to it. |
| `--tags a,b` | Only cases with one of these tags. `--exclude-tags` drops cases with any of them. |
| `--requires a,b` | Only cases that need one of these [capabilities](#a-case), counting those their steps add, e.g. `--requires clamav`. |
| `--id glob,...` | Only cases whose ID matches, e.g. `--id 'create.*'`. |
| `--parallel N` | Cases at once (default 4). Cases tagged `serial` run alone afterwards. |
| `--golden DIR` | Compare each step with the reviewed recordings in DIR, e.g. `golden/bbb-web` (see [record](#recording-what-a-server-answers-record)). `--masks FILE` as for `diff`. |
| `--junit FILE`, `--json FILE` | Write reports. The JSON report has every request, response and check. |
| `-v` | List every failed check and warning on the console. |
| `--fail-on-skip` | Fail the run if any case is skipped: for CI, where every case selected should run. |

Each case ends as one of:
- **PASS**;
- **FAIL**: the server's behaviour didn't match, which includes a response
  that doesn't parse, one whose body the connection cut short, and a
  capture that finds nothing;
- **ERROR**: the runner couldn't do what the case asked, e.g. the server is
  unreachable or a template didn't expand;
- **SKIP**, with the reason: a capability the target lacks, a URL the case
  uses that the target doesn't set (`not-configured: sinkUrl`,
  `sinkHttpUrl`, `sinkLocalUrl` or `fixtureUrl`), something the runner can't do yet, or an interrupt before
  the case started.

The exit status is 0 when nothing failed or errored, 1 when something did
or the run was interrupted (or, with `--fail-on-skip`, a case was skipped),
and 2 for a bad command line, target or case file, or for filters that
select no case. Ctrl-C stops the run: cases that haven't started are skipped, and
those running stop and run their teardowns. A second Ctrl-C skips the
teardowns too. Restoring the default profile after a switch always
finishes, so the server isn't left on another profile. The salt and secret target
vars are replaced with `[salt]` and `[secret:name]` in everything the runner
writes. Nothing else is: the JSON and JUnit reports hold the live
`JSESSIONID` and session tokens the server handed out, so treat them like
the server's logs on a shared server. Recordings mask those.

### Target files

```yaml
name: bbb-web
baseUrl: https://bbb.example.com     # scheme and host only
apiPrefix: /bigbluebutton/api/       # the default; bbb-api uses /meeting-api/
saltEnv: BBB_SECRET                  # or salt: ...
tls: {caFile: dev-ca.crt}            # relative to this file; or insecureSkipVerify: true
capabilities: [akka, presence]       # names a case can require; a misspelt one is an error
defaultSign: sha256
sinkUrl: https://sink.test:8444      # the sink as the server reaches it, for ${sinkUrl}
sinkReadUrl: https://localhost:8444  # where the runner reads it, when that differs; both scheme and host only
sinkHttpUrl: http://sink.test:8445     # the sink's plain-HTTP listener, for ${sinkHttpUrl}; scheme and host only
sinkLocalUrl: https://127.0.0.1:8444  # the sink at a local IP address the server reaches it by, for ${sinkLocalUrl}; scheme and host only
fixtureUrl: https://sink.test:8444/fixtures   # for ${fixtureUrl}
graphqlUrl: wss://bbb.example.com/graphql  # the default: baseUrl's host at /graphql; keep that host, for the join's cookie
tapUrl: http://10.0.0.5:8099         # the server's tap, for bus, fs and redis steps
mediaUrl: http://127.0.0.1:8098      # the media service, for media steps
vars:
  turnSecret: {env: TURN_SECRET, secret: true, capability: turn}   # ${target.turnSecret}
```

Blank fields fall back to the variables the Playwright suite uses: `BBB_URL`
(e.g. `https://bbb-ci.test/bigbluebutton/`) and `BBB_SECRET`; to
`BBB_TAP_URL` for `tapUrl`; to `BBB_MEDIA_URL` for `mediaUrl`; and to
`BBB_SINK_URL`, `BBB_SINK_READ_URL`, `BBB_SINK_HTTP_URL`,
`BBB_SINK_LOCAL_URL` and `BBB_FIXTURE_URL` for the sink's.
`targets/bbb-web.yaml` and `targets/bbb-api.yaml` are set up that way. The
tokens of the tap, the sink and the media service come only from
`BBB_TAP_TOKEN`, `BBB_SINK_TOKEN` and `BBB_MEDIA_TOKEN`, never a target
file; like the salt, they are redacted from what the runner writes.

A var's `capability` is a capability the target has while the var has a
value, so the cases that need the value are skipped, not failed, on a
server that doesn't give it: `targets/bbb-web.yaml` has the `turn`
capability, for the stuns cases that check TURN credentials, while
`TURN_SECRET` holds the TURN servers' shared secret. Listing the capability
without the var's value is an error.

Two of its vars say how the server differs from a full install, and only
Tier 1 sets them. `BBB_SHIPPED_SETTINGS` grants `shipped-settings`: bbb-web
runs the shipped value of each setting no profile switches, apart from the
host, the salt and `fetchUrlAllowedLocalHosts`. A full install made for
testing may change a few; `.github/actions/install-bbb` turns
`allowOverrideClientSettingsOnCreateCall` on for the Playwright suite. A
case that checks the shipped value of such a setting requires
`shipped-settings`. `BBB_RECORDINGS_UNPROCESSED` grants
`recordings-unprocessed`: nothing archives a recorded meeting. Leave both
unset on a full install, and those cases are skipped there.

`sinkLocalUrl` is for the cases that check the server won't fetch from a
local address its settings don't list (`fetchUrlAllowedLocalHosts`). Set
it only where the server reaches the sink at that address and the
certificate the sink serves names the address, as an IP subject
alternative name, from a CA the server's JVM trusts. Tier 1 is such a
place: its services share one network, and its certificate names
127.0.0.1. Otherwise a fetch that can't connect, or that fails the TLS
handshake, would pass those cases too, so a target without
`sinkLocalUrl` skips them.

`ownPluginManifest` (`BBB_OWN_PLUGIN_MANIFEST`) is the URL of a plugin
manifest the server serves under its own serverURL's `/plugins/`, and
grants `own-plugin-manifest`. bbb-web takes a manifest from there even at
a local address, and `create.plugins.own-server` checks it does. Tier 1's
nginx serves one; on a server that serves none, leave it unset and the
case is skipped.

A target with a tap has the `bus`, `fs` and `redis` capabilities, and one
with a sink the `callbacks` capability. Listing them without one is an
error. The runner trusts the sink as it trusts the target (`tls`).

**Routes** map the route names of `route` steps to this target's paths:

```yaml
routes:
  presentation-download: {path: "/bigbluebutton/presentation/download/{meetingId}/{presId}"}
  connection-authz:      {path: "/bigbluebutton/connection/checkAuthorization", baseEnv: BBB_WEB_DIRECT_URL, subrequest: true}
```

- `{name}` is filled from the step's `pathParams`, path-escaped. A missing
  param is an error; params the path doesn't use are ignored.
- `base` (or the variable `baseEnv` names) replaces `baseUrl`, for routes such
  as the nginx-internal hooks that cases call on bbb-web directly.
- With `subrequest: true`, a step on the route is sent as nginx sends an
  `auth_request` subrequest, which carries the browser's cookies:
  - it carries the cookies its `client` holds under `baseUrl`, such as the
    JSESSIONID a `join` set. They are the cookies for the path in the
    step's `X-Original-URI` header, without its query (nginx sets that
    header to the browser's request), or for the route's own path when
    the header is missing or isn't a path;
  - the cookies the answer sets aren't kept, because a subrequest's answer
    never reaches the browser (the recording still shows them);
  - a `Cookie` in the step's `headers` replaces the client's cookies, and
    an empty one sends none. A fresh `client` sends none either.
- A route with `base` but not `subrequest` keeps and sends cookies as any
  request does.
- A case is skipped as `not-routed` if the target doesn't map one of its
  routes, or if the route's `baseEnv` is unset.
- A route may name a path the server no longer serves, so that a case can
  check it stays gone.

**Profiles** are the config profiles cases can ask for with `profile:`:

```yaml
profiles:
  short-timeouts: {command: "make -C ../env profile NAME=short-timeouts"}
  default:        {command: "make -C ../env profile NAME=default"}
```

- Cases with a profile run after the others, one profile at a time.
- The profile's command (`sh -c`, from the target file's directory) runs
  before its cases.
- `default` runs at the end, even if the run is interrupted.
- A case whose profile the target doesn't list is skipped as `no-profile`, and
  a failing command makes its cases ERROR. A command that exits 77 says it
  can't switch this server, e.g. because it isn't told how to reach it: its
  cases are skipped as `profile-unavailable`.

**Profiles on a full install.** `targets/bbb-web.yaml` lists the suite's
profiles with `env/full-install/profile.sh` as their command. Each profile
is an overlay, `env/bbb-web/profiles/<name>.properties`, and some also have
akka-apps settings, `<name>.akka.conf` (HOCON; `chapter-breaks` and
`pod-limit` do):

```sh
export BBB_EXEC="docker exec -i bbb40"     # or local, or "ssh root@host"
env/full-install/profile.sh reveal-version # apply one
env/full-install/profile.sh status         # the one in force
env/full-install/profile.sh default        # restore the server's own file
```

- **How it applies a profile:**
  - it keeps the server's `/etc/bigbluebutton/bbb-web.properties` aside;
  - it writes that file plus the overlay (bbb-web takes the last value of a
    key) and restarts bbb-web;
  - with akka-apps settings, it does the same to
    `/etc/bigbluebutton/bbb-apps-akka.conf` and restarts bbb-apps-akka
    first, as it also does when the switch changes
    `clientSettingsOverrideStrictValidation`, which akka-apps reads too;
  - it waits until the API answers again, about 15 seconds, and after an
    akka-apps restart until its `/healthz` does.
- **Applying the profile already in force** restarts nothing.
- **Safety:** it refuses to touch a profiled file that was edited by hand,
  and it takes a lock, so two switches never overlap.
- **Without `BBB_EXEC`** it exits 77, so the profile's cases are skipped
  rather than failed: a server is never restarted by accident.
- **`disruptive` tag:** a case with a profile must have it (`validate`
  says so), so `--exclude-tags disruptive` leaves the server alone.
- **Another switcher:** set `BBB_PROFILE_CMD` to a command that takes the
  same arguments. The Tier 1 stack's is `env/tier1/profile.sh` (see below).
- **Picking a profile:** each overlay's header says what it changes.
  `alt-defaults` sets `allowRequestsWithoutSession=true`, so under it a
  session token alone passes every session check: a case about the join's
  HTTP session doesn't belong there.

To smoke-test a server, point a target at it and run `--cases testdata/smoke`.

### Expected failures

`run --expect expectations/<target>.yaml` applies a target's list of known
failures:

```yaml
target: bbb-api
expected:
  - id: "join.*"            # a case ID, the base ID of a case with variants, or a glob
    reason: join isn't implemented
    issue: https://github.com/bigbluebutton/bigbluebutton/issues/NNN
```

| A listed case that... | is reported as | and the run |
|---|---|---|
| fails | XFAIL, with the entry's reason | passes |
| passes, listed by its ID | XPASS | fails, so the stale entry gets removed |
| passes, listed by its base ID | XPASS if every variant ran and passed, else PASS | fails on XPASS, as above |
| passes, covered only by a glob | PASS | passes: a glob stands for a whole missing endpoint, some of whose cases pass anyway |
| errors or is skipped | unchanged | as usual |

The file's `target` must match the target's `name`. An entry that matches no
case is reported as a warning. `expectations/bbb-api.yaml` is the bbb-api gap
backlog; `expectations/bbb-web.yaml` lists the `defect` cases bbb-web fails.

## Tier 1: a stack to run against

`env/` brings up bbb-web and what it needs as a Docker Compose stack, built
from this tree: the server CI runs the suite against, and that recordings
come from.

```sh
make -C env debs              # build the packages (see below)
make -C env up                # build the images, start, wait until healthy
eval "$(make -s -C env env)"  # BBB_URL, BBB_SECRET, BBB_TAP_URL, BBB_SINK_URL, ...
cd runner
go run ./cmd/bbb-conform run --target ../targets/bbb-web.yaml --cases ../cases --golden ../golden/bbb-web
```

| Target | Does |
|---|---|
| `debs` | Builds the five packages the stack runs (bbb-web, bbb-apps-akka, bbb-graphql-server, bbb-graphql-middleware, bbb-graphql-actions) with their own build scripts, in the image CI builds them in. `PKGS=bbb-web` builds one. About 20 minutes cold. |
| `up` | Renders the configuration, builds what changed and starts the stack, then waits until every service is healthy (about a minute). `CLAMAV=1` adds a ClamAV daemon. `COVERAGE=1` starts bbb-web with JaCoCo's agent (see [Coverage](#coverage-coverage)). |
| `env` | Prints the variables the runner reads: `BBB_URL`, `BBB_SECRET`, `BBB_TAP_URL`, `BBB_TAP_TOKEN`, `BBB_SINK_URL`, `BBB_SINK_READ_URL`, `BBB_SINK_HTTP_URL`, `BBB_SINK_LOCAL_URL`, `BBB_SINK_TOKEN`, `BBB_FIXTURE_URL`, `BBB_WEB_DIRECT_URL`, `TURN_SECRET` (read from `env/bbb-web/turn-stun-servers.xml`), `BBB_PROFILE_CMD`, `BBB_SHIPPED_SETTINGS`, `BBB_RECORDINGS_UNPROCESSED`, `BBB_OWN_PLUGIN_MANIFEST` and `SSL_CERT_FILE`. The tokens are made once, in `env/.state/tokens.env`. |
| `profile` | `NAME=reveal-version` switches bbb-web to a profile in `env/bbb-web/profiles/`, `NAME=default` back; without `NAME`, prints the one in force. Cases use it through `BBB_PROFILE_CMD`. |
| `reset` | Starts again from nothing: no meetings, an empty data directory, the default profile. A profile switch waits until it is done. |
| `check-copies` | Warns about the package files Tier 1 mirrors by hand that changed since it last followed them (see below). |
| `coverage` | Stops bbb-web so its coverage agent writes what it recorded, builds JaCoCo's reports into `out/coverage/` (or `COVERAGE_OUT`), and starts bbb-web again. |
| `coverage-clean` | Forgets the coverage data, to measure from here on. |
| `logs`, `ps`, `down` | `SERVICE=bbb-web` for one service's log; `TAIL=all` for all of it, not the last 200 lines. |

It needs Linux on amd64, Docker with Compose 2.24 or later, and network
access for the first build.

- **The packages.** `make debs` builds from a snapshot of the tree: the
  tracked files, with their uncommitted changes, so nothing gitignored gets
  in. Rebuild after changing bbb-web, akka-apps or the GraphQL side; a
  change to the suite or `env/` needs only `make up`. `DEBS_DIR` points at
  debs built elsewhere, such as CI's.
- **The stack.** Each image unpacks its package rather than installing it,
  and does what the package's install script would have. All the services
  share one network namespace, so they reach each other on 127.0.0.1 as on
  a single-server install:
  - bbb-web and akka-apps; redis; Postgres with the GraphQL schema; Hasura,
    the GraphQL middleware and the actions server; nginx; the tap; the sink;
  - nginx serves `https://localhost:8443`, with a certificate from a CA
    `make up` creates in `env/.state/` (`SSL_CERT_FILE` trusts it); bbb-web
    itself answers on `http://localhost:8090` (`BBB_WEB_DIRECT_URL`), the
    tap on `http://localhost:8099`, and the sink on `https://localhost:8444`
    (`BBB_SINK_READ_URL`). All four are bound to the host's loopback only;
  - the tap installs the [fixture recordings](#fixture-recordings) when it
    starts, so they are there after every `make up` and `make reset`;
  - bbb-web reaches the sink as `https://sink.test:8444` (`BBB_SINK_URL`),
    a name the stack's hosts file gives it and nginx's certificate names.
    The sink serves `fixtures/` (`BBB_FIXTURE_URL`), and plain HTTP on
    `http://sink.test:8445` (`BBB_SINK_HTTP_URL`), which only the stack
    reaches. The stack's services share one network, so bbb-web also
    reaches it at `https://127.0.0.1:8444` (`BBB_SINK_LOCAL_URL`), a local
    address it isn't allowed to fetch from, which that certificate names
    too.
- **Its configuration** is a packaged server's, with what bbb-install sets:
  the host and a test salt (`env/tier1/tier1.env`, published on purpose),
  and a TURN server (`env/bbb-web/turn-stun-servers.xml`). Timeouts are the
  stock ones. One setting is the suite's: `fetchUrlAllowedLocalHosts`
  lists `sink.test`, since bbb-web fetches from and calls back to a private
  address only for a host listed there. Every other setting has its
  shipped value, so `make env` sets `BBB_SHIPPED_SETTINGS`.
- **Where it differs from a packaged server:**
  - converters run without systemd's memory limit and sandbox, and
    LibreOffice (the build the packages use) runs in bbb-web's container,
    without its own container's limits, through `env/images/bbb-web/convert.sh`,
    which stands in for bbb-libreoffice-docker's `convert-local.sh` (that
    one starts a container through `sudo docker`);
  - nginx terminates TLS itself, on port 8443, and serves a fixed plugin
    manifest under `/plugins/conform/`, so `make env` sets
    `BBB_OWN_PLUGIN_MANIFEST`;
  - there is no FreeSWITCH, LiveKit, shared notes or recording processing:
    messages for them go unanswered, and recording markers stay where
    bbb-web writes them, so `make env` sets `BBB_RECORDINGS_UNPROCESSED`;
  - bbb-api isn't part of it yet.
- **What it mirrors by hand.** Parts of the packages are copied rather
  than run: bbb-web's Depends and the edits its install script makes,
  the units' command lines and environment, the GraphQL server's
  database setup, akka-apps' preinst, the data directory bbb-config
  creates, the LibreOffice converter; and the `tight-limits` and
  `office-precheck` profiles are the presentation conversion suite's.
  `env/tier1/check-copies.sh`
  (`make check-copies`) warns about each of those sources that changed
  since Tier 1 last followed it, from the hashes in
  `env/tier1/copies.sha256`; CI shows the warnings as annotations. Once
  the stack follows the change, `--update` records the sources as they
  are. nginx's site is bbb-install's, which isn't in this repository, so
  nothing checks it.
- **Restarts.** Services are restarted when they exit, as the packages'
  units restart theirs; the GraphQL middleware exits when it loses its
  redis subscription. A profile switch restarts bbb-web, and akka-apps too
  when it changes akka-apps' settings (`<name>.akka.conf`, appended to the
  stack's `bbb-apps-akka.conf`) or `clientSettingsOverrideStrictValidation`,
  the one bbb-web setting akka-apps reads.
- **ClamAV.** `make up CLAMAV=1` runs the daemon where bbb-web looks for
  it; the `clamav-scan` profile turns scanning on. While the daemon runs,
  `make env` also sets `BBB_CLAMAV`, which gives the target the `clamav`
  capability the scanning cases need (they are `full-stack`, so the PR job
  skips them; the nightly `api-conformance-slow` job runs them, with the
  daemon, as `--requires clamav`), and unsets it once the daemon stops.
  `clamav-scan-unreachable` turns scanning on with no daemon, so every
  scan fails; it won't switch while the daemon runs.
- **In CI.** The `api-conformance` job of `.github/workflows/automated-tests.yml`
  starts the stack, without ClamAV, from the debs that workflow's
  `build-package` job made for the same change, so nothing is built twice.
  It runs for every pull request and every push to a base branch that
  touches the suite or what Tier 1 is built from or mirrors (the job
  lists the paths), and skips its steps otherwise. It runs every case
  Tier 1 can (all but `full-stack` and `slow`) against the recordings and
  `expectations/bbb-web.yaml`, with `--fail-on-skip`: a case that needs
  something CI lacks, such as ClamAV, must be tagged `full-stack`. A
  change to an answer fails it until the PR re-records the cases it
  changes (`record`, then review the diff). The reports, the gap matrix
  and, when the job fails, the services' logs are uploaded as
  `api-conformance-bbb-web`, and the matrix is the job's summary;
  `check-copies.sh`'s warnings are annotations on the run. The `slow`
  cases, about 85 minutes (one waits an hour for a text-track token to
  expire), run every night instead: the
  `api-conformance-slow` job of `.github/workflows/nightly-tests.yml`
  starts the stack, with ClamAV, from the packages of the newest Automated
  tests build of v4.0.x-develop, at the commit that build is of, runs them
  and then the cases that need ClamAV, and uploads
  `api-conformance-bbb-web-slow`. A manual run of that workflow can name
  another branch or build. The same workflow's
  `api-conformance-full-install` job runs everything else but `slow`,
  `full-stack` included, against a server `.github/actions/install-bbb`
  installs from the same packages, with the tap, the sink and the
  [media service](#browser-users-media) on the runner next to it and
  profiles switched by `env/full-install/profile.sh`. The cases that need
  what only Tier 1 has are skipped there. It uploads
  `api-conformance-full-install`; a manual run with `record-full-stack`
  also records the `full-stack` cases there, which Tier 1 can't. Both
  jobs measure bbb-web's coverage, and `api-conformance-coverage` merges
  the two ([Coverage](#coverage-coverage)). `build-debs.sh --key`, a hash
  of what the debs are built from, is for local caches.

## The tap: `tap`

`bus`, `fs` and `redis` steps see what a server did outside its answers
through a tap: `bbb-conform tap`, running on the server itself. The tap:
- follows the redis channels that bbb-web and akka-apps talk over;
- reads redis keys;
- reads files in the data directory;
- with `--recordings`, installs the suite's fixture recordings and puts
  them back for `restore` steps (see [Fixture recordings](#fixture-recordings)).

It serves all of this over HTTP to the runner, which can run on another
host.

```sh
# A static binary for the server:
CGO_ENABLED=0 GOOS=linux go build -o bbb-conform ./cmd/bbb-conform
# On the server, as a user that can read the data directory:
./bbb-conform tap
# Or, for a runner on another host, with a token the runner sends too:
BBB_TAP_TOKEN=$(openssl rand -hex 16) ./bbb-conform tap --listen 10.0.0.5:8099
```

| Option | Default |
|---|---|
| `--listen ADDR` | `127.0.0.1:8099`. An address other hosts reach needs `BBB_TAP_TOKEN` set. |
| `--hosts a,b` | None: host names the runner reaches it by, such as a compose service name. It always answers requests sent to an IP address or `localhost`. |
| `--redis URL` | `redis://127.0.0.1:6379`. `--redis-password-env NAME` names the variable that holds the password. |
| `--data-dir DIR` | `/var/bigbluebutton`. `""` serves no files. |
| `--watch a,b` | `recording/status,learning-dashboard`: directories under the data directory that are watched for files that come and go. |
| `--channels a,b` | The to-akka-apps, from-akka-apps, from-akka-apps-pres and from-bbb-web redis channels. |
| `--redis-keys a,b` | `meeting:*,recording:*,captions:*`: globs of the only keys it reads. |
| `--max-mb N`, `--max-age D` | 128 MiB and 2h: how much of what it saw it keeps. Both must be positive. |
| `--recordings DIR` | None. A tree of fixture recordings, e.g. `fixtures/recordings`, to write into the data directory at start and restore on request. Needs `--data-dir`, and can't be the data directory itself. |

- **Test servers only.** What the tap serves includes the session tokens
  and passwords on the bus. With `BBB_TAP_TOKEN` set in its environment,
  every endpoint but `/info` needs that token as a bearer token, which the
  runner sends when its own `BBB_TAP_TOKEN` is set; without one, anyone who
  reaches its port can read whatever it can read. It listens on 127.0.0.1
  unless told otherwise, and won't listen anywhere else without a token.
  To reach it from another host, listen on a private interface with a
  token, or use an SSH tunnel (`ssh -L 8099:127.0.0.1:8099 server`). Never
  expose it on a public interface. It never writes to redis, and writes
  files only with `--recordings`, and only the fixture recordings and
  their status markers.
  It answers only requests addressed to an IP address, `localhost` or one
  of its `--hosts`; any other host name gets HTTP 421.
- **What it keeps:**
  - every message on its channels, indexed by name and meeting;
  - every file created under the watched directories, even one deleted at
    once. On a full install, record-and-playback's rap-starter removes
    recording markers as soon as they appear.

  Each entry gets a sequence number, and a case looks only at what came
  after its mark.
- **Trouble:**
  - a restarted tap is a new instance, so a case that took its mark before
    the restart ERRORs;
  - when the tap loses redis, it reconnects and notes the gap. A step that
    passes by not seeing something then ERRORs instead;
  - a watched directory that is removed is a gap too. The tap looks for it
    every second and watches it again once it is back, as it does for a
    directory that doesn't exist yet;
  - a directory it can't watch (no permission, or the system's inotify
    watch limit reached) is a gap, and `/info` lists it as a `watchError`.
    It tries a directory asked for with `--watch` again every second. An
    `fs` step that looks there and rests on not finding a file ERRORs
    meanwhile, since a file that came and went would be missed.
- **Files** are read from the data directory, never outside it: regular
  files only, up to 1 MiB of each, and up to 100 files and 16 MiB in all
  per query. Watching them
  needs Linux (inotify); elsewhere the tap sees only files that still
  exist.

`GET /info` on the tap shows the channels it follows, whether it is
subscribed, its redis connection, the directories it watches and why it
can't watch any others, and how many fixture recordings it has. Before a
run, the runner checks that the tap answers; if it doesn't, the cases that
use it ERROR at once.

### Fixture recordings

getRecordings and the calls that change recordings need recordings to
work on. `fixtures/recordings/` (see its README) is a tree laid out like
`/var/bigbluebutton`, with recordings in every state, caption tracks and
the status markers record-and-playback leaves for a recording
(`recording/status/<step>/<record ID>[-<format>].done` or `.fail`, for the
archived, sanity, processed and published steps).
A tap started with `--recordings fixtures/recordings`:
- writes every recording in the tree into the data directory when it
  starts, replacing any copy of it there, in whatever state;
- puts recordings back on `POST /recordings/restore?id=<record ID>&id=...`,
  which `restore` steps send: every copy of each recording goes, in any
  state and format, with its status markers, its caption files, anything
  uploaded for it to the captions inbox and record-and-playback's work
  directory for such an upload (`recording/caption/inbox/<record ID>`),
  and the tree's copy goes in. A record ID that isn't in the tree is
  refused. A marker in the tree must belong to one of its recordings.
  `?all=1` puts every recording back: the runner asks for that before a
  run with cases that need the recordings, so each run starts from the
  tree whatever an earlier one left. A restore of several recordings that
  fails partway says which one it stopped at and how many it had put back;
- writes as the data directory's owner when it runs as root, so bbb-web
  can move what it wrote.

A target whose tap reports fixture recordings has the `recordings-fs`
capability; the cases that need them are skipped elsewhere, and ERROR when
the tap doesn't answer. Run it on a test server only: the recordings show
up in that server's getRecordings, and the cases that list every recording
expect only them. On a full install, record-and-playback's caption watcher
(`rap-caption-inbox.rb`) can pick up a track a case uploaded after the case
has put the recording back. What it writes for a fixture recording is
under the paths a restore clears, so the next run undoes it.

## The sink: `sink`

`sink` steps see what a server sends out, callbacks and fetches, through a
sink: `bbb-conform sink`, running where the server under test can reach it.
It also serves the fixtures cases have the server fetch.

```sh
./bbb-conform sink --cert server.crt --key server.key --fixtures ../fixtures
```

| Option | Default |
|---|---|
| `--listen ADDR` | `127.0.0.1:8444`. An address other hosts reach needs `BBB_SINK_TOKEN` set, as does `--listen-http` on one. |
| `--hosts a,b` | None: host names the runner reads it by. `/_received` always answers requests sent to an IP address, `localhost` or a name `--cert` covers, the name the server reaches it by. |
| `--cert FILE`, `--key FILE` | None, for plain HTTP. bbb-web fetches and calls back over https only (`fetchUrlSupportedProtocols`), so give the sink a certificate for a name the server resolves to it, from a CA the server's JVM trusts. A name that resolves to a private address must also be in the server's `fetchUrlAllowedLocalHosts`. With `sinkLocalUrl`, the certificate must also name that address, as an IP subject alternative name. |
| `--listen-http ADDR` | None. With `--cert`, also serve plain HTTP there, for cases that check the server won't call an `http://` URL (`${sinkHttpUrl}`). Both listeners record into one log. |
| `--fixtures DIR` | None: the directory served under `fixtures/`. |
| `--repo DIR` | None: the repository, for the presentation conversion suite's fixtures, served by ID under `conversion/`. Only its manifests' directory and the two they take files from (`bigbluebutton-tests/playwright/core/media`, `bigbluebutton-web/test/resources`) need be there, at their places in it; on Tier 1 those three are mounted, from the checkout that ran `make up`: a fixture added in another worktree is a 404 there. |
| `--max-mb N`, `--max-age D` | 64 MiB and 2h: how much of what it recorded it keeps. Both must be positive. |

**Paths.** The first segment of a request's path is its key:

| Path | Answer |
|---|---|
| `/<key>`, `/<key>/...` | Recorded under the key; 200 with no body. |
| `/<key>/fixtures/<path>` | Recorded; the regular file at `<path>` in the fixtures directory, or 404. |
| `/<key>/fixtures/generated/<name>?_size=N` | Recorded; a file of exactly N bytes (up to 64 MiB) computed as it is sent: a valid one-page PDF for a `.pdf` name, a JSON document for `.json`, lines of text otherwise. A file over an upload limit needs no commit. |
| `/<key>/conversion/<id>` | Recorded; the presentation conversion suite's fixture `<id>`: the file its manifest (`bigbluebutton-tests/presentation-conversion/fixtures/*/<id>.yaml`) names, or, for a `padded-pdf` runtime fixture, a PDF of its size, generated. The sink makes no other kind. An ID no manifest has is a 404. `validate` checks the IDs cases use. |
| `/fixtures/...`, `/conversion/<id>` | The same files, not recorded. |
| `/_received?key=K` | The requests recorded under K, as JSON: what `sink` steps read. |
| `/_info` | The sink's instance, the number of its last request, and where it serves plain HTTP, if it does. |

**Answers.** Query params that start with `_` change the answer. The
server's own params never do: bbb-web adds `meetingID` and `recordingmarks`
to an end callback.

| Param | Answer |
|---|---|
| `_status=N` | Status N (200 to 599). |
| `_delay=D` | After D, up to 2m. The request is recorded when it arrives, so a server that gives up still counts as having sent it. |
| `_redirect=URL` | 302, or `_status`, with that Location. `_redirect=self` sends the request's own path and query back, so with `_first=N` it is a chain of N redirects that then ends in the answer. |
| `_type=T` | Content-Type T. |
| `_first=N` | The params above apply to the first N requests to the path that it still holds; later ones get a plain answer. `_status=500&_first=1` fails once, then succeeds. Only under a key. |
| `_after=N` | The params above apply only after the first N requests to the path that it still holds, which get a plain answer; with `_first=M`, to the M requests after those. `_status=500&_after=1` succeeds once, then fails: a fetch whose URL is checked with one request and downloaded with another fails the download only. bbb-web fetches that way, so a case that relies on it is `compat` (`create.fetch.two-requests`); other cases allow one request or two for each URL. Only under a key. |
| `_expand=1` | A fixture file with each `{{origin}}` replaced by the scheme and host the request reached the sink at, such as `https://sink.test:8444`: a fixture that lists other fixtures' URLs, such as a plugin manifest list, then names the sink the way the server reaches it. Not for generated files. |
| `_size=N` | A generated file's length. On another fixture, the length it is padded to with spaces at its end, after `_expand`: a JSON or XML fixture exactly as long as a server's limit, or a byte longer; a fixture already longer than N is a 400. Only for `fixtures/`. |

`_expand` and `_redirect=self` build URLs from the scheme, host and path the
sink itself sees, so the server must reach the sink directly, not through a
proxy that changes them.

An unknown or misplaced `_` param gets a 400, so a misspelt one isn't
ignored. Every request to a key is recorded, with why the sink couldn't
answer it as asked when it couldn't (that 400, or a 404 for a fixture that
isn't there): a `sink` step that sees such a request ERRORs, since the
server got an error from the sink rather than the answer the case meant.

- **Test servers only.** With `BBB_SINK_TOKEN` set in its environment,
  `/_received` needs that token as a bearer token, which the runner sends
  when its own `BBB_SINK_TOKEN` is set; without one, anyone who reaches
  its port can read what it recorded. `/_received` answers only requests
  addressed to an IP address, `localhost`, a name its certificate covers
  or one of its `--hosts` (HTTP 421 otherwise). Recording and fixtures need neither, since the server
  under test sends no token. It serves files from the fixtures directory
  only, never outside it.
- **What it keeps:** each request's method, path (as sent, encoded),
  query, headers and the first 64 KiB of its body, numbered in order. A
  restarted sink is a new instance, so a case that took its mark before
  the restart ERRORs.

Before a run, the runner checks that the sink answers; if it doesn't, the
cases that use it ERROR at once. So do the cases that use `${sinkHttpUrl}`
when the sink serves no plain HTTP, or serves it on another port than
`sinkHttpUrl` names: their check that nothing came would pass whatever the
server did.

## Checking cases

```sh
cd runner
go run ./cmd/bbb-conform validate --cases ../cases            # fixtures: ../fixtures
go run ./cmd/bbb-conform validate --cases testdata/cases      # the examples
```

`validate` prints `file:line: problem` for everything it finds and exits 1
if there is anything. It checks each case against the JSON Schema, then
checks templates, variable references, capture expressions, XPath, JSONPath
and regex syntax, fixture files, known tags and capabilities, and that case
IDs are unique. A fixture a case names must exist in the fixtures
directory, which needn't exist until one does.

With `--golden DIR` (e.g. `--golden ../golden/bbb-web`) it also checks the
recordings: every case with something to record has one, none is stale or
holds a secret, all come from one target, and none records a case that no
longer exists. It then checks the [response schemas](#response-schemas-schemas)
in the fixtures directory's `schemas/` against the recordings, if it has
any. `go test ./...` runs this on the suite's `cases/` and
`golden/bbb-web/`, and checks that every profile a case asks for is listed
in `targets/bbb-web.yaml`; it skips that test when `cases/` is missing,
unless `BBB_CONFORM_SUITE=1`. CI runs gofmt, `go vet` and these tests on
every pull request that touches the suite
(`.github/workflows/api-conformance-runner.yml`).

Editors with the YAML language server can check against the schema as you
type. Put this first in a case file under `cases/<area>/<group>/`:

```yaml
# yaml-language-server: $schema=../../../runner/schema/case.schema.json
```

The schema describes a case *after* variant expansion. If you put `${var}`
in a field that needs a number or one of a fixed set of values, the editor
may flag it even though `validate` accepts it.

## Comparing two targets: `diff`

```sh
go run ./cmd/bbb-conform diff --a ../targets/bbb-web.yaml --b ../targets/bbb-api.yaml \
    --cases ../cases --md ../out/diff.md --json ../out/diff.json
```

`diff` runs the cases on A, then on B, and compares every response step by
step, after normalizing both. It shows differences no check was written for:
missing or extra elements, tag casing, element order, status codes,
Content-Type, error formats.

- **Running:** each side gets its own `${uid}`s, since both targets may share
  one akka-apps. getMeetings and getSessions list every meeting on the
  server, but normalization keeps only the case's own (see below).
- **Checks don't stop a case** in diff mode, so later steps still run;
  captures still feed them. A capture that finds nothing does stop it.
- **What isn't compared:** teardown steps, and any step with `golden: off`.
- **Meeting props:** when both targets have a tap, the props in each
  create's `MeetingCreatedEvtMsg` are compared too, i.e. what akka-apps made
  of the create params. The report shows them as e.g. `step 1 (line 7),
  MeetingCreatedEvtMsg props`. This catches a param that one API drops or
  defaults differently. When only one target has a tap, there is a warning.
- **Errored cases:** a case that ERRORs on a side before anything differs is
  reported as errored, not identical: what came after wasn't compared.
- **Checks that disagree:** a case that passes on one side and fails on the
  other differs, even when the normalized answers match: the difference is
  in a value normalization hides, or a header.
- **Exit status:** 0, unless `--fail-on-diff` is given and a case differs,
  is one-sided or errored, or the run is interrupted.
- **Comparing two releases:** give two bbb-web targets, e.g. 3.0 and 4.0. The
  report lists what an integration written for one would see change on the
  other.

## The gap matrix: `gap`

```sh
go run ./cmd/bbb-conform run --target ../targets/bbb-web.yaml --expect ../expectations/bbb-web.yaml --json ../out/web.json
go run ./cmd/bbb-conform run --target ../targets/bbb-api.yaml --expect ../expectations/bbb-api.yaml --json ../out/api.json
go run ./cmd/bbb-conform gap --results ../out/web.json --results ../out/api.json \
    --md ../out/gap-matrix.md --html ../out/gap-matrix.html
```

Cases tagged `triage` only record what bbb-web answers, so they pass on every
target. Add `--exclude-tags triage` to these runs, or the matrix counts them
as passes.

`gap` combines `run` reports, one per target, into one grid:
- a summary of passes per endpoint and target;
- a table per endpoint with each case's outcome per target, with links to
  expected-failure issues;
- the reasons for every outcome other than PASS.

The HTML is one self-contained page.

### Normalized responses

A response becomes ordered lines: `status`, the headers that matter
(Content-Type, Cache-Control, Access-Control-*, Set-Cookie with its value
masked, plus any listed in `masks.yaml` or `masks.d`), `location`, then one
`path "value"` line per XML element, attribute or JSON value. JSON numbers,
booleans and null aren't quoted.

Values that change from run to run are masked:

| Field (any depth, also as a query param inside URLs) | Becomes |
|---|---|
| createTime, startTime, endTime, GraphQL's registeredOn and registeredAt, and the bus's timestamp and createdTime | `<time>`, for digits or an ISO-8601 time; 0 too, since startTime turns from 0 to a time a moment after create |
| createDate, and the bus's createdDate | `<date>` in Java's `Date.toString()` format, otherwise its shape (digits as 9) |
| internalMeetingID, meeting_id, parentMeetingID, recordID, GraphQL's meetingId and parentMeetingId, and the bus's intId, parentId, internalId and breakoutMeetingId | `<sha1(meetingID)>-<time>`, naming the sent param whose SHA-1 it is, or `<sha1(?)>` |
| userID, user_id, internalUserID, existingUserID, and GraphQL's userId and extId | `w_<id>` |
| attendeePW, moderatorPW, voiceBridge, and the bus's moderatorPass, viewerPass, voiceConf and telVoice | `<random>`, unless the case sent that value |
| session and auth tokens, checksum, JSESSIONID, and the token in a learning-dashboard file's path | `<token>` |
| stuns TURN username and password | `<expiry>:<user ID>` and `<token>` |
| a redis key's `ttl`, when it has one | `<set>` (-1, no expiry, and -2, missing, stay) |

After masking:
- the case's `${uid}`, the target's base URLs and its API prefix are replaced
  by placeholders, and so is the websocket form of a base URL
  (`wss://host` for `https://host`), as `${wsBaseUrl}`. `record` warns when a
  recording still names the server's host anywhere, since it would then hold
  only on that server;
- internal meeting IDs inside other strings, such as redis key names and
  file paths, become `<sha1(meetingID)>-<time>` too;
- getMeetings entries of other cases are dropped, and a list left with none
  reads like an empty one. getMeetings' `noMeetings` messageKey and message
  are dropped too, since they depend on whether any other case has a meeting:
  check them with `expect`, which sees the raw response;
- getSessions likewise: it names a session's meeting by its internal ID, so
  a session is the case's own when that ID is the SHA-1 of a meetingID the
  case sent. Its `noSessions` messageKey and message are dropped;
- lists whose order isn't defined are sorted: meetings, sessions,
  recordings, metadata, attendees, STUN and TURN servers, and any
  `disabledFeatures` list, such as the one in akka-apps' meeting props.

What a `presence`, `graphql`, `bus`, `fs` or `redis` step returns is a JSON
document, not a response: it becomes the document's lines alone, normalized
the same way.

`masks.yaml`, next to the cases directory, adds rules to the built-in ones:
`masks`, `unordered`, `scope`, `drop` (removes the lines a path names, only
those with `value` if it is given) and `headers`. Only a mask can override a
built-in rule, for the same field; the others only add, so the built-in
`noMeetings` drop can't be turned off. The first mask for a node takes all
its values, unless it is a regex mask with `onlyMatching: true`: that one
takes only the values its regex matches, and leaves the others to the next
mask, such as a built-in one for the same field. The suite's `masks.yaml`
masks the missing-checksum message bbb-web picks at random,
learningDashboard's data, and the version endpoint's `bbbVersion` and
`html5PluginSdkVersion`, which change with each release.

The `*.yaml` files in `masks.d`, next to `masks.yaml`, add rules the same
way, in name order and ahead of `masks.yaml`, so their masks win over its.
They are for a server that answers more than the suite records, such as a
fork's own response fields (e.g. `drop: [{path: response/myField}]`): the
fork keeps them in its own file, and the suite's files stay as they are.
The suite ships none. `--masks FILE` replaces both `masks.yaml` and
`masks.d`.

## Recording what a server answers: `record`

Most cases need no hand-written `expect`: each step is compared with a
reviewed recording of what bbb-web answered. `record` makes the recordings.

```sh
go run ./cmd/bbb-conform record --target ../targets/bbb-web.yaml --cases ../cases
```

- **Where:** `--out DIR`, by default `golden/<target name>` next to the cases
  directory, one file per case: `<endpoint>/<case ID>.txt`. Cases are chosen
  with `run`'s options.
- **Twice:** every case runs `--passes` times (default 2), each time with its
  own `${uid}`. A step whose normalized answer differs between passes is
  UNSTABLE and isn't written: add a mask to `masks.yaml` and record again.
  Copies of a case may run at the same time, so a case that other cases
  disturb is UNSTABLE too: tag it `serial`.
  Hand-written checks don't stop a case, so every step is recorded.
- **Outcomes,** one per case:

  | Outcome | Written | When |
  |---|---|---|
  | NEW, CHANGED, UNCHANGED | yes; an unchanged file isn't touched | every pass answered alike |
  | UNSTABLE | no | the answers or the outcome differ between passes |
  | INCOMPLETE | no | a step wasn't reached, e.g. after a capture found nothing |
  | SECRET | no | an answer holds the salt or a secret var: report it privately |
  | ERROR, SKIP | no | as in `run` |

  When a hand-written `expect` fails, the recording is still written and the
  failure is shown: decide whether the case or the server is wrong. In a
  `defect` case that is expected; a defect case that passes is flagged.
- **Leftovers:** recordings whose case no longer exists are listed, never
  deleted.
- **Exit status:** 1 if a case is UNSTABLE, INCOMPLETE, SECRET or ERROR, or
  an `expect` outside a defect case failed; otherwise 0.

**Checking against recordings:** `run --golden golden/bbb-web` compares each
`compare` step's normalized answer with its recording, before the step's
`expect`. Each line that differs fails the step, e.g.
`recording /response/returncode: expected "SUCCESS", got "FAILED"`. bbb-api
runs against bbb-web's recordings, so its gaps show up the same way. A case
with something to compare and no recording, or with a stale one, is an ERROR,
and sends nothing.

**Reviewing:** `review --golden golden/bbb-web` shows each recording beside
its case: ID, title, class, file and the case itself. `--since REV` (a git
revision, e.g. `HEAD` before committing or the target branch of a pull
request) shows only the recordings added, changed or removed since then,
changed ones as a diff, section by section. `--id` narrows it down, and
`--html FILE` also writes it as one page.

Record from the server CI runs against, so recordings hold its
configuration rather than a developer's. A recording is reviewed like code
before it is committed, and never edited by hand: change the case or
`masks.yaml` and record again.

### Recording files

```
# Recorded by bbb-conform record. Review it with bbb-conform review before committing.
case create.side-effects.recorded
target bbb-web

== step 1: call create
status 200
header Cache-Control no-cache
header Content-Type text/xml;charset=utf-8
body xml
/response/returncode "SUCCESS"
/response/meetingID "${uid}"
...

== step 3: redis meeting:info:${intId}
$.key "meeting:info:<sha1(meetingID)>-<time>"
$.ttl -1
$.type "hash"
$.value.color "blue"
...
```

- **Sections:** one per step that takes `golden` and isn't `off`, numbered
  like the steps in reports (`wait` steps count) and named after what the
  step does, e.g. `call create`, `presence join as ann`, `graphql query
  Me as ann`, `bus MeetingCreatedEvtMsg` (with `select <paths>` when it has
  one), `fs <path>` or `sink <key>`. `(document)` marks a step that is
  recorded but not compared.
- **The lines** are the normalized response (see
  [Normalized responses](#normalized-responses)), or for a bus step with
  `select`, the lines of the selected parts.
- **Stale:** a case's sections follow from the case alone. When the case
  changes so that they no longer match, record it again.

## Response schemas: `schemas`

`fixtures/schemas/` holds a JSON Schema for each call or route the
recordings hold answers of, in each body format: `getMeetingInfo.xml.json`,
`getJoinUrl.json.json`, `version.xml.json` for the API's root call,
`route-connection-graphql-authz.json.json` for a route of the target. Each
has, under `$defs`, an `error` schema for the answers whose returncode is
FAILED and a `success` schema for the others, as far as the recordings have
them. They describe the fields and values bbb-web answers with, for bbb-api
and for integrators, as the recordings hold them: normalized, so a masked
value reads `<time>` or `<random>` rather than what bbb-web sent.

`schemas` makes them from the recordings, and removes the schema files no
recorded answer is for:

```sh
go run ./cmd/bbb-conform schemas --cases ../cases --golden ../golden/bbb-web
```

It reads each recorded answer with a whole XML or JSON body (not one
ending `body cut short`), from a step that calls the API or a route and is
compared (not `golden: document`), and folds its lines back into a tree:
- **XML:** the document element is the one member of an object. An element
  with no attributes or kids is its text; another is an object, with its
  attributes as `@name`, its text beside them as `#text`, and its kids. An
  element that occurs twice under one parent in any answer is an array in
  all of them.
- **JSON** is as it was.
- **Lines don't mark where a repeated element ends:** a path that comes
  round again starts the next one, and a repeat goes as deep as it can.
  `<a><b>1</b></a><a><b>2</b></a>` reads as `<a><b>1</b><b>2</b></a>`, and
  a JSON list's `$.x[].b 1` then `$.x[].c 2` reads as one item
  `{"b":1,"c":2}`. In the answers the suite records, an element that
  repeats is an item of one list (`<image>` in `<images>`) or has several
  kids, and a JSON list's items have the same fields, so this doesn't
  arise.

Then each schema says:
- **Fields:** every field an answer of the shape has, and no other. A field
  every answer has is required. `metadata` and `customdata` take any member,
  since the request names them (`meta_*`, `userdata-*`).
- **Values,** as normalized: a `returncode` one of the values seen; a field
  whose values were all `true` or `false`, either; all integers, an integer;
  all masks (`<time>`, `<sha1(meetingID)>-<time>`), one of those seen; else
  any string. An empty value seen beside them stays allowed. A value the
  case chose, such as `${uid}`, is any string.

`validate --golden` checks them against the recordings, so a recording that
changes shape fails until the schema follows:
- each answer fits its shape's schema for its outcome;
- each field a schema names is in some answer, and each outcome it has
  is some answer's;
- each shape has a schema file, and each file a shape;
- each file is, byte for byte, what `schemas` would write. That covers the
  checks above, which say what is wrong, and also fails a schema wider than
  the recordings: one that still allows a value, an array or an outcome
  after its last answer went.

After a deliberate change, record the cases, run `schemas`, and review the
schemas' diff with the recordings'. A schema file is never edited by hand.

A case's own `schema` check (`expect: {schema: schemas/x.json}`) isn't run
yet: the recordings already compare every answer, so checking a schema at
run time adds something only for a target whose steps aren't recorded.

## Case format

Keys, step types and their meanings are stable: they won't change
incompatibly. Template functions, matchers, capture forms and target
variables may still be added.

### A case

```yaml
id: create.duplicate.same-passwords
title: Re-creating with identical passwords returns duplicateWarning
endpoint: create
class: compat
tags: [ci]
requires: [akka]
steps:
  - call: create
    params: {meetingID: "${uid}", name: Dup test, attendeePW: ap, moderatorPW: mp}
    expect: {returncode: SUCCESS}
    capture: {createTime: /response/createTime}
  - call: create
    params: {meetingID: "${uid}", name: Dup test, attendeePW: ap, moderatorPW: mp}
    expect:
      messageKey: duplicateWarning
      xpath:
        /response/createTime: "${createTime}"
teardown:
  - call: end
    params: {meetingID: "${uid}"}
    ignoreResult: true
    eventually: {within: 2s, every: 100ms, until: {messageKey: notFound}}
```

One case per file. A case that creates a meeting ends it in its teardown,
like this. bbb-web answers an `end` that reaches akka-apps before the
meeting's create with SUCCESS, but the meeting goes on running (seen
about once in ten when the two are sent back to back). So the teardown
sends `end` until bbb-web no longer knows the meeting, which takes one or
two tries. On a target with no `end`, such as bbb-api today, it gives up
after 2s with a warning.

| Key | Meaning |
|---|---|
| `id` | `<endpoint>.<area>.<scenario>`, and it must start with `endpoint`. Unique and stable: reports and the gap matrix key on it. |
| `title` | One line saying what the case shows. |
| `endpoint` | The endpoint the case is about. |
| `class` | `contract` (documented or relied-on behaviour), `compat` (a bbb-web quirk clients may depend on) or `defect` (asserts the *correct* behaviour that bbb-web gets wrong). |
| `tags` | Any of `ci`, `slow`, `disruptive`, `full-stack`, `presence`, `conversion`, `serial`, `triage`. `triage` marks behaviour still to be classified as contract, compat or defect: until then each of its steps (outside teardown) must say `golden: document` or `off`, which `validate` checks. |
| `requires` | Capabilities the target must declare, or the case is skipped: `akka`, `presence`, `recordings-fs`, `callbacks`, `presentation-conversion`, `bus`, `fs`, `redis`, `clamav`, `full-stack`, `turn`, `shipped-settings`, `recordings-unprocessed`, `own-plugin-manifest`, `media`. A target var can grant one while it has a value, as `turnSecret` grants `turn`, `clamav` (`BBB_CLAMAV`) grants `clamav`, `shippedSettings` (`BBB_SHIPPED_SETTINGS`) grants `shipped-settings`, `recordingsUnprocessed` (`BBB_RECORDINGS_UNPROCESSED`) grants `recordings-unprocessed` and `ownPluginManifest` (`BBB_OWN_PLUGIN_MANIFEST`) grants `own-plugin-manifest`. Step types add their own: `presence` and `graphql` add `presence`; `bus`, `fs` and `redis` add themselves; `sink` adds `callbacks`; `restore` adds `recordings-fs`, which a target also has when its tap has [fixture recordings](#fixture-recordings). |
| `profile` | A named config overlay the target must run with, e.g. one with short timeouts. |
| `variants` | See below. |
| `defs` | Ignored. A place to define YAML anchors. |
| `steps` | Run in order; the case stops at the first failure. |
| `teardown` | Always runs, even after a failure. Its failures are reported as warnings. |

### Variants

A variant turns one file into several cases, each with one change from the
baseline. Its ID is appended to the case's: `create.validation.name-length-257`.

```yaml
id: create.validation.name-length
...
variants:
  - {id: "1", vars: {len: 1, returncode: FAILED}}
  - {id: "256", vars: {len: 256, returncode: SUCCESS}}
  - {id: missing, vars: {len: null}}       # null removes what holds it
steps:
  - call: create
    params:
      meetingID: "${uid}"
      name: '${repeat("n", len)}'
    expect:
      returncode: ${returncode}
```

- `vars` are substituted when the file loads, before the case is checked,
  so a variant can set any field, including `method` or a number.
- An unquoted `${var}` takes the YAML type of its value (`count: ${n}`
  becomes a number); a quoted one stays a string.
- A var whose value is `null` removes the mapping entry or list item that is
  exactly `${var}`. That's how a variant leaves a param out. Using a null var
  anywhere else is an error.
- A var's value is used as written: a template in it isn't expanded. So
  write `"${sinkUrl}/${uid}/${rest}"` in the step and give the var only
  `rest`; `validate` refuses a var that refers to a built-in variable.
- A variant can also set `profile` and `class` (replacing the case's) and
  `requires` and `tags` (added to the case's).

### Anchors

YAML anchors and merge keys work within a file. Keys written next to a `<<`
win over merged ones, and merged keys land where the `<<` is:

```yaml
defs:
  meeting: &meeting {meetingID: "${uid}", name: Meta}
steps:
  - call: create
    params:
      <<: *meeting
      meta_Color: blue        # sent as meetingID, name, meta_Color
```

### Steps

Each step has exactly one step-type key.

| Step type | Shape | Runs |
|---|---|---|
| `call`, `route`, `url` | An HTTP request; see below. | yes |
| `wait` | A duration: `wait: 500ms`. | yes |
| `presence` | `{action: join\|leave\|disconnect\|reconnect, as: <user>, args\|joinUrl\|sessionToken, timeout}`: a headless user; see [Users](#users-presence-and-graphql). `expect: {jsonpath}`. | yes |
| `graphql` | `{as: <user>, query, variables, timeout}`, run as a user `presence` joined. `expect: {jsonpath, errors}`, `eventually`. | yes |
| `media` | `{action: join\|audio\|leave, as: <user>, args\|joinUrl, audio, timeout}`: a user in a browser, with a fake microphone, for state only real media sets; see [Browser users](#browser-users-media). `expect: {jsonpath}`. | yes |
| `bus` | `{name, channel, meetingId, within}`: a message on the redis bus. `expect: {jsonpath, absent, count}`; `select` limits what is recorded. See [Side effects](#side-effects-bus-fs-and-redis). | yes |
| `fs` | `{path, within}`: a file under the server's data directory; `path` may be a glob. `expect: {exists, absent, contents, jsonpath}`. | yes |
| `redis` | `{key, within}`: a redis key. `expect: {exists, absent, hash, members, ttl}`. | yes |
| `sink` | `{key, within}`: the requests the target's sink recorded under a key. `expect: {method, path, query, headers, absent, count}`. See [Callbacks and fetches](#callbacks-and-fetches-sink). | yes |
| `env` | `{action: stop\|start\|restart\|reset, service}`. | not yet |
| `check` | `[{value, expect}, ...]`: compares values the case already has, typically earlier steps' captures run through template functions, with no request: `value` is a template and `expect` a [matcher](#checking-responses-expect) other than `exists`, `absent` and `count`. For what a server derives from its own answer, such as a TURN credential's HMAC or a URL's checksum. Takes no `capture` or `golden`, and records nothing. | yes |
| `restore` | `{recordings: [<record ID>, ...]}`: puts [fixture recordings](#fixture-recordings) back as the tree has them, through the tap. Record IDs are written out (a variant var works; a template doesn't). Takes no `expect`, `capture` or `golden`. A case that changes recordings restores them in its first step and in `teardown`. A case with a `restore` step must be tagged `serial` (`validate` checks), so the cases that list recordings never see it half done. | yes |

- A case that uses a step type that isn't implemented yet is skipped as
  `unimplemented:<type>`. This is decided before any step runs.
- Every step that observes something takes `expect`, `capture` and `golden`;
  `wait` and `restore` observe nothing.

#### Users: `presence` and `graphql`

A `presence` user joins a meeting the way the HTML5 client does: over
bbb-graphql-middleware's websocket (the target's `graphqlUrl`), with the
JSESSIONID the join set. Targets that can do this declare the `presence`
capability; `presence` and `graphql` steps need it.

```yaml
- presence: {action: join, as: ann, args: {meetingID: "${uid}", fullName: Ann, role: MODERATOR}}
  capture: {annId: $.userId}
- presence: {action: join, as: bob, joinUrl: "${joinUrl}"}         # e.g. from getJoinUrl
- call: join                                                       # a join with its own headers
  client: eve
  params: {meetingID: "${uid}", fullName: Eve, redirect: "false"}
  headers: {User-Agent: Integration/1.0}
  capture: {eveToken: /response/session_token}
- presence: {action: join, as: eve, sessionToken: "${eveToken}"}
```

- **Joining:** a user's first `join` takes exactly one of `args` (join
  params, signed like a call step's), `joinUrl`, or `sessionToken` (the
  session a `call` step with `client: <as>` began: they share cookies).
  The user then joins the meeting, and `join` waits until their in-meeting
  queries are answered. `timeout` defaults to 30s.
- **Guests:** a guest who must wait for approval is left waiting: the step
  passes and shows `guestStatus: WAIT`. A later `join` on the same user,
  with no source, waits for the approval and joins.
- **Other actions:** `leave` logs the user out, like the client's Leave
  button; for a user who isn't in the meeting, such as a guest still
  waiting, it only closes the connection, since the server ignores their
  leave. `disconnect` drops the connection, like a closed tab: the user is
  removed about 10 to 20 seconds later, unless they `reconnect`.
- **The result** is the user's state from `user_current`: `userId`, `extId`,
  `name`, `role`, `isModerator`, `guest`, `guestStatus`, `joined`,
  `loggedOut`, `ejected`, `ejectReasonCode`, `joinErrorCode`,
  `joinErrorMessage`, and the `sessionToken`. A failed join stops the case,
  unless the step expects it: when `expect` checks `$.joinErrorCode`, a join
  akka-apps turns down on entry, with a join error code, passes or fails on
  those checks, and the case goes on without that user (a later step as
  them starts afresh). A refusal by bbb-web's join call, or a guest denied
  or a user ejected, still stops the case.

  ```yaml
  - presence: {action: join, as: bob, sessionToken: "${bobToken}"}
    expect: {jsonpath: {$.joinErrorCode: max_participants_reason}}
  ```
- **Connections close** when the case ends, whatever happened in it.

A `graphql` step runs one operation as a user who joined:

```yaml
- graphql:
    as: ann
    query: "mutation SetPresenter($id: String!) { userSetPresenter(userId: $id) }"
    variables: {id: "${bobId}"}
- graphql: {as: bob, query: "query Me { user_current { presenter } }"}
  eventually: {within: 10s, until: {jsonpath: {$.data.user_current[0].presenter: "true"}}}
```

- **The query** holds one named operation (the name is sent with it), and
  takes values from `variables`, never from templates in the query.
- **Mutations** must have the shape `mutation Name($a: T!) { action(arg:
  $a) }`, with every argument a variable that `variables` gives: that is
  what bbb-graphql-middleware routes correctly. It takes an alias for the
  action's name, and passes a literal argument on as text. A mutation's `true` only means it
  was sent on: check what it did with a later query, with `eventually`
  (every 500ms by default, at least 300ms).
- **While a user isn't in the meeting** (before they join, or after they
  leave, are removed or are denied), the middleware answers only a few
  queries (`userCurrentSubscription`, `getGuestLobbyInfo`, ...) and drops
  the rest without an answer; the runner refuses to send them, with an
  ERROR. To join again after `leave`, join as a new user (another `as`).
- **The result** is GraphQL's `{data, errors}`. Errors fail the step unless
  `expect.errors` is given; it is matched against each error's message.
  When the server closes the connection or doesn't answer, the result holds
  that as an error.
- **A subscription** is read as a query: its first answer.

The actions other cases need, with their signatures (from
`bbb-graphql-server/metadata/actions.graphql`); most need a moderator, and
`presentationRequestUploadToken` the presenter. `presence` steps send
`userJoinMeeting` and `userLeaveMeeting` themselves.

| Action | Arguments |
|---|---|
| `userSetPresenter` | `userId: String!` |
| `userSetRole` | `userId: String!, role: String!` (MODERATOR or VIEWER) |
| `userSetLocked` | `userId: String!, locked: Boolean!` |
| `userEjectFromMeeting` | `userId: String!, banUser: Boolean!` |
| `guestUsersSubmitApprovalStatus` | `guests: [GuestUserApprovalStatus]!`, each `{guest: <userId>, status: ALLOW\|DENY}` |
| `guestUsersSetPolicy` | `guestPolicy: String!` |
| `meetingLockSettingsSetProps` | `disableCam, disableMic, disablePrivChat, disablePubChat, disableNotes, hideUserList, lockOnJoin, lockOnJoinConfigurable, hideViewersCursor, hideViewersAnnotation: Boolean!, presenterPolicy: String!`, all of them every time |
| `meetingRecordingSetStatus` | `recording: Boolean!` |
| `breakoutRoomCreate` | `record, captureNotes, captureSlides, sendInviteToModerators, inheritLockSettings: Boolean!, durationInSeconds: Int!, rooms: [BreakoutRoom]!` |
| `presentationRequestUploadToken` | `podId: String!` (DEFAULT_PRESENTATION_POD), `filename: String!, uploadTemporaryId: String!` |
| `chatSendMessage` | `chatId: String!` (MAIN-PUBLIC-GROUP-CHAT), `chatMessageInMarkdownFormat: String!`; optional `replyToMessageId: String`, `metadata: json` |

**Uploading a presentation** (`cases/presentation/upload/`) takes four
steps:
1. `graphql` as the presenter: `presentationRequestUploadToken`, as the
   HTML5 client sends it.
2. `bus` `PresentationUploadTokenSysPubMsg`, filtered on the filename:
   capture `$.core.body.authzToken`. The client reads the same token from
   its `pres_presentation_uploadToken` row.
3. A CORS preflight: `route: presentation-upload` with `method: OPTIONS`
   and the `Origin` and `Access-Control-Request-Method` headers,
   `eventually` until 200. bbb-web learns the token from its own message
   queue a moment after akka-apps sends it (#26788), and until then nginx's
   check refuses it. The preflight is refused the same way, and doesn't use
   the token up.
4. `route: presentation-upload` with `method: POST`, `pathParams:
   {authzToken}` and a `multipart` body: the file as `fileUpload`, the
   internal meeting ID as `conference`, and `temporaryPresentationId`.

The token isn't recorded. Bus steps `select` everything they record but
the token, and steps whose answer holds it are `golden: off`.

**Following a conversion** (`cases/presentation/conversion/`): the meeting
starts from a one-page image, and `insertDocument` gives the document by
URL, as one of the presentation conversion suite's fixtures the sink
serves by ID (`${sinkUrl}/${uid}/conversion/<id>`). Then:
- `bus` steps on what bbb-web sends (`…SysPubMsg`, `…SysMsg`) and what
  akka-apps passes on (`…EvtMsg`), filtered on the document's name (the
  `filename` it was given) or on the presentation ID captured from a first
  one. akka-apps lists a presentation's pages in
  the order they were converted, so a case counts them (`{count: N}` on
  `pages[*]`) rather than recording the list;
- a `graphql` read of `pres_presentation` as the presenter, `eventually`
  until it shows the outcome: akka-apps writes the row a moment after it
  passes the message on;
- `fs` steps on the files under `<meetingId>/<meetingId>/<presentationId>/`,
  `golden: off` for SVGs, thumbnails and page text, whose content is the
  conversion suite's to compare (a blank page's SVG, which is the point of
  `blank-page`, is recorded).

#### Browser users: `media`

Some state only real media sets: a user's `hasJoinedVoice` and
`isListeningOnly` in getMeetingInfo and getMeetings, and the meeting's
`voiceParticipantCount` and `listenerCount`. bbb-web learns of a voice
user from akka-apps, which learns of it from the media server, so a
headless user can't make one. A `media` step has a browser join through
the HTML5 client instead, with a fake microphone, through the target's
media service (`mediaUrl` or `BBB_MEDIA_URL`, and `BBB_MEDIA_TOKEN`),
which gives it the `media` capability:

```yaml
  - media: {action: join, as: vic, args: {meetingID: "${uid}", fullName: Vic, role: viewer, userID: vic}, audio: microphone}
  - media: {action: audio, as: vic, audio: none}       # leaves the audio, in the client
  - media: {action: leave, as: vic}                    # closes the browser
```

- **`join`** opens a join URL, from `args` (signed like a call step's) or
  `joinUrl`; the browser sends the join, so the session's cookies are its
  own. `audio` says how it joins the audio: `microphone`, `listen-only` or
  `none`.
- **`audio`** moves a user who joined to `microphone`, `listen-only` or
  `none`. On LiveKit, leaving the audio deafens the user's voice user,
  which lasts until they leave the meeting: a case that checks a voice
  user going closes the browser
  (`cases/getMeetingInfo/users/voice-microphone.yaml`).
- **`leave`** closes the browser. The runner closes those still open
  after the teardown, a browser whose `leave` failed among them.
- The step's document is the audio the user is in, `{"audio": "microphone"}`.
  A client that doesn't get there within the step's `timeout` (90s by
  default) fails the step; a media service that can't be reached errors it.
- A media user's handle is their own: a `presence` or `graphql` step can't
  use it, nor a `media` step a presence user's.
- LiveKit, the default media bridge, has no listen-only audio: a case
  that listens only creates its meeting with `audioBridge: bbb-webrtc-sfu`.
  To be counted as a listener (`listenerCount`, `isListeningOnly`), the
  user also joins with `userdata-bbb_transparent_listen_only: "false"`:
  transparent listen-only, 4.0's default, joins as a voice user, which
  bbb-web doesn't count as one
  (`cases/getMeetingInfo/users/voice-listen-only.yaml`).
- Camera state needs no media: akka-apps takes a camera's start from the
  client (`cameraBroadcastStart`), so `cases/getMeetingInfo/users/camera.yaml`
  starts one with a `graphql` step, and runs on Tier 1.

**The media service** is `env/full-install/media`, a Node service that
drives Chromium with Playwright, run next to the server under test:

```sh
cd env/full-install/media
npm ci && npx playwright install --with-deps chromium
BBB_MEDIA_TOKEN=... node server.mjs --listen 127.0.0.1:8098
```

The runner needs the same `BBB_MEDIA_TOKEN` in its environment, however
it gets the service's URL: a target file never holds it.

Its API is in `server.mjs` and `runner/internal/media`. Each session is a
browser context of its own; one left open longer than `--max-age` (15
minutes) is closed. Tier 1 runs no media server, so the cases with
`media` steps are tagged `full-stack` and run on a full install, as the
nightly `api-conformance-full-install` job does (**In CI** under
[Tier 1](#tier-1-a-stack-to-run-against)).

#### Side effects: `bus`, `fs` and `redis`

These steps check what a call did outside its answer, through the target's
[tap](#the-tap-tap):
- `bus`: what bbb-web and akka-apps said on the redis bus;
- `redis`: the keys bbb-web wrote for the recording scripts;
- `fs`: the files written under the data directory.

```yaml
- call: create
  params: {meetingID: "${uid}", name: Props, record: "true", muteOnStart: "true", meta_Color: blue}
  capture: {intId: /response/internalMeetingID}
- bus: {name: MeetingCreatedEvtMsg, meetingId: "${intId}", within: 5s}
  expect:
    jsonpath: {$.core.body.props.voiceProp.muteOnStart: "true"}
  capture: {voiceConf: $.core.body.props.voiceProp.voiceConf}
- redis: {key: "meeting:info:${intId}", within: 5s}
  expect: {hash: {color: blue}, ttl: "-1"}
- call: end
  params: {meetingID: "${uid}"}
- fs: {path: "recording/status/recorded/${intId}.done", within: 5s}
- bus: {name: MeetingCreatedEvtMsg, meetingId: "${intId}", within: 500ms}
  expect: {count: 1}                     # the meeting was created once
```

- **The window:** a case with a `bus` or `fs` step takes a mark from the tap
  before its first step. Each such step looks at everything since that mark,
  for up to `within` after the step starts. So it sees what an earlier step
  caused, even if that happened before the step began.
  - `within` is required for `bus`, and for any `absent` step. Without
    it, an `fs` or `redis` step looks once.
  - `fs` and `redis` steps look every 250ms, and a last time at the end of
    the window. A `redis` step reads the key as it is then.
- **What matches:** these keys narrow what counts as a match:
  - `jsonpath`, for `bus` and `fs`, on the step's document;
  - `contents`, for `fs`;
  - `hash`, `members` (the exact set) and `ttl`, for `redis`.

  How the step uses the matches:
  - by default, it passes at the first match;
  - with `absent: true`, it passes if nothing matches during the whole
    window, so it always takes the whole window;
  - with `count` (bus), it checks how many messages matched by the end of
    the window;
  - with `exists: false` (fs, redis), it passes once the file or key is
    gone.
- **`meetingId`** is an internal meeting ID: capture it from create's
  `internalMeetingID`.
  - A bus step needs one unless the case is tagged `serial`, so that other
    cases' messages can't match. For the same reason, an `fs` path needs a
    template, normally the meeting's internal ID, unless the case is
    tagged `serial`.
  - An `fs` step considers the files that match now, whenever they were
    written, as well as those that appeared since the mark.
  - The tap finds a message's meeting wherever the message keeps it: its
    header, its routing, or its body (`meetingId`, `props.meetingProp.intId`,
    `meetingInfo.internalId`, `recordId` or `room.breakoutMeetingId`).
- **The documents** that `jsonpath`, `capture` and recordings see:
  - bus: the message as published, plus `channel`, or `null` when none
    matched. `select: [$.core.body.props.usersProp, ...]` records only those
    parts of it, given as `$`-rooted dotted paths, with `[]` after a list's
    name to go through its items (`$.core.body.props.groups[].groupId`;
    quote such a path in a `[...]` list). A part the message lacks is
    recorded as `<path> (absent)`. `jsonpath` and `capture` still see the
    whole message, so a case can pin the props a parameter reaches without
    recording every other prop;
  - fs: `{path, found, contents}`, with contents parsed when they are JSON.
    A file that appeared and is gone again counts as found, without
    contents, unless the step checks its contents;
  - redis: `{key, type, ttl, value}`. `ttl` is -1 for no expiry and -2 for a
    missing key. `value` is an object for a hash, a sorted list for a set, a
    list, or a string.
- **Errors:**
  - When the tap may have missed something during the window (it lost redis
    or file events), a step whose outcome rests on not seeing something
    ERRORs. So does an `fs` step like that whose path is under a directory
    the tap was asked to watch but can't. Elsewhere the tap doesn't watch,
    so only the files there now count.
  - So does a step whose window the tap no longer holds (raise `--max-mb`),
    or whose tap was restarted during the case.
- **Paths** are relative to the data directory and can't contain `..`.

#### Callbacks and fetches: `sink`

A `sink` step checks what the server sent to the target's
[sink](#the-sink-sink): a callback, or a fetch of a fixture. The case gives
the server a URL under `${sinkUrl}` (or `${sinkHttpUrl}`, `${sinkLocalUrl}`) whose first path segment is a key,
normally made from `${uid}`, and the step looks at the requests under that
key. A key is one path segment: no `/`, and neither `fixtures`,
`conversion` nor a name starting with `_`, which the sink keeps for itself.

```yaml
- call: create
  params: {meetingID: "${uid}", name: Callback, meta_endCallbackUrl: "${sinkUrl}/${uid}"}
- call: end
  params: {meetingID: "${uid}"}
- sink: {key: "${uid}", within: 10s}
  expect:
    method: GET
    query: {meetingID: "${uid}", recordingmarks: "false"}
    headers: {accept-language: {regex: "^en-US"}}
  capture: {marks: $.query.recordingmarks}
- sink: {key: "${uid}", within: 1s}
  expect: {absent: true, method: POST}
```

- **The window:** a case with a `sink` step takes a mark from the sink
  before its first step. Each step looks at the requests to its key since
  then, for up to `within` (required) after it starts. As for `bus`, it
  passes at the first match; `absent: true` takes the whole window, and
  `count` checks how many matched by its end. A step that expects nothing
  (`absent`, or `count: 0`) needs a `within` longer than 0 and a key some
  URL in the case uses, written the same way (`${sinkUrl}/${uid}-to/...`
  for the key `${uid}-to`): either way it could never fail. `validate`
  checks both, and the `within` of an absent `bus`, `fs` or `redis` step
  too.
- **What matches:** `method`, `path` (as sent, percent-encoding kept),
  `query` (by name), `body` (as recorded, so base64 for one that isn't
  UTF-8; `{absent: true}` for none) and `headers` (by name, in any case,
  so not a template) narrow what counts.
- **The document** that `capture` and recordings see is
  `{method, path, query, body}`: `query` holds each name's value, or a list
  when the name repeats, as when bbb-web adds a param the URL already had
  (match a list with `contains` or `regex`), and `body` is there when the
  request had one, in
  base64 with `bodyEncoding` when it isn't UTF-8. Headers can be matched
  but aren't recorded or captured: the User-Agent and the like change with
  the server's libraries. The document is `null` when nothing matched.
- **How the sink answers** follows the URL: see [the sink](#the-sink-sink).
- **Errors:** a step ERRORs when the sink restarted during the case, no
  longer holds its window (raise its `--max-mb`), or couldn't answer a
  request to the key as its URL asked, e.g. for a fixture that isn't there.

#### HTTP requests

```yaml
- call: join                         # or route: + pathParams:, or url:
  method: GET                        # GET (default), POST, PUT, DELETE, HEAD, OPTIONS
  sign: sha256                       # see Signing
  params: {meetingID: "${uid}", fullName: Ann, role: moderator}
  headers: {Accept: null, X-Forwarded-For: 203.0.113.7}
  client: ann
  expect: {status: 302}
  capture: {sessionToken: location:query.sessionToken}
```

| Key | Meaning |
|---|---|
| `call` | An API call name, sent to the target's API prefix. `""` is the version endpoint. |
| `route`, `pathParams` | A non-API route (presentation, connection, textTrack) or the API prefix itself (`api-root`, with its trailing slash), mapped per target. A `subrequest` route sends the client's `baseUrl` cookies and keeps none; any other route keeps and sends cookies as an API call does ([routes](#target-files)). |
| `url` | An absolute URL sent as it is, e.g. a link getJoinUrl returned. |
| `method` | A HEAD response has no body, so a HEAD step can only check `status`, `headers` and `redirect`, and capture headers. |
| `params` | Query parameters, in the order written. |
| `raw_query` | The query string exactly as written, instead of `params`. |
| `headers` | Extra request headers. `null` removes a default header: the runner sends `Accept: */*` and `User-Agent: bbb-conform/<version>`. It speaks HTTP/1.1 and never asks for compression. |
| `body` | See Bodies. |
| `client` | A named cookie jar, for cases with several users. Each case starts with fresh jars. |
| `followRedirects` | Default `false`: a redirect is the response. |
| `timeout` | Per-request timeout; default 30s. |
| `ignoreResult` | Don't fail on this step, typically in teardown. |
| `eventually` | `{within, every, until}`: repeat the request every `every` (default 1s) until `until` passes, or fail after `within`. `every` must be shorter than `within`. An answer whose body is cut short doesn't meet `until`. Each attempt gets the step's `timeout`, cut to what is left of `within` (at least 250ms), so a server too slow for that ERRORs. `expect` then checks the final response. |

#### Signing

The checksum is `hash(callName + query + salt)` over the exact query string
sent, without the checksum itself. Body params are never signed, as in
bbb-web.

- `sign` is a scalar (`sha1`, `sha256`, `sha384`, `sha512`, or a mode other
  than `valid`, which is the default anyway) or a map `{alg, mode, position,
  call}`:
  - `mode`:
    - `valid`;
    - `uppercase`;
    - `bad`: the right length, but the wrong digest;
    - `duplicate`: the checksum is sent twice;
    - `wrong-length`: the valid checksum minus its last hex digit, a length
      no algorithm has;
    - `reencode`: signed over the query with each `+` (an encoded space)
      written as `%20`, then sent with `+`. The params are the same; the
      string isn't. The query needs a param value with a space;
    - `none`.
  - `position`: `last` (default), `first` or `middle`. `middle` needs at
  least two other params, or the step ERRORs; with no params at all, the
  checksum is the whole query whatever the position.
  - `call`: sign as this call name instead of the step's own, e.g. a
    getMeetingInfo request carrying isMeetingRunning's checksum.
- The default is the target's `defaultSign` (sha256) for API calls. It's
  `none` for `url` and `route` steps, the version endpoint and the session-token
  calls (stuns, signOut, getJoinUrl, learningDashboard).
- With `raw_query`, the checksum is added to the string as written. For
  anything stranger, use `sign: none` and build the checksum with
  `${checksum(...)}`.

#### Bodies

Exactly one of:

| Key | Sent as |
|---|---|
| `xml` | The string, as `application/xml`. |
| `xmlFile` | A file under `fixtures/`; its contents are templated. |
| `form` | `application/x-www-form-urlencoded`. |
| `json` | Any YAML value as JSON, with its strings templated. |
| `raw` | The string, with no Content-Type unless `contentType` sets one. |
| `multipart` | `{fields, files: [{field, path \| content \| size, filename, contentType}]}`; `path` is under `fixtures/`; `size: N` sends N filler bytes, for a size no fixture should have (up to 64 MiB). |

Plus `contentType` (overrides the default) and `chunked: true` (no
Content-Length). Set Content-Type either here or in `headers`, not both.

### Checking responses: `expect`

| Key | Checks |
|---|---|
| `status` | The HTTP status: a number, or a matcher. |
| `headers` | Header name (any case) → matcher. A header sent several times passes if any value matches. |
| `format` | `xml`, `json` or `text`. A response that doesn't parse as its format fails. |
| `returncode`, `messageKey`, `message` | From `/response/*` in XML, `$.response.*` in JSON, or the top level of JSON that has no `response` object (stuns). |
| `xpath` | XPath 1.0 → matcher. |
| `jsonpath` | JSONPath (RFC 9535) → matcher. |
| `body` | The whole body as text. |
| `redirect` | `{host, path, query: {name: matcher}}`, from the parsed Location header. |
| `schema` | A response schema under `fixtures/`, such as `schemas/getMeetingInfo.xml.json` (not run yet: see [Response schemas](#response-schemas-schemas)). |

A response whose body ends before it should (short of its
Content-Length, or of its last chunk) fails its step with a `body` check,
whatever the step expects: the server's answer is broken. Its recording
ends with `body cut short`.

**Matchers.** A plain value means "equals", compared as text (a JSON
`null` is the text `null`), and the path must select exactly one node. Anything else is a map with one key:

```yaml
/response/returncode: SUCCESS
/response/createTime: {type: int}            # int or bool
/response/moderatorPW: {exists: true}
/response/parentMeetingID: {absent: true}
/response/voiceBridge: {regex: '^[0-9]{5}$'}  # RE2 syntax
/response/attendees/attendee: {count: 2}
/response/message: {contains: unknown}
/response/messageKey: {oneOf: [idNotUnique, duplicateWarning]}
$.data.pres_presentation[0].uploadErrorMsgKey: {noneOf: [INVALID_MIME_TYPE, "null", ""]}  # there, and none of these
$.turnServers[0].ttl: {between: [1, 604800]} # an integer, bounds included; bounds may be templates
```

### Capturing values: `capture`

`name: expression` stores a value for later steps as `${name}`.

| Expression | Value |
|---|---|
| `/xpath`, `$.jsonpath` | The selected node's text (the first, if several). |
| `header:<Name>` | A response header. |
| `cookie:<name>` | A cookie the response set. |
| `location:host`, `location:path`, `location:query.<key>` | Parts of the Location header. |
| `status` | The HTTP status. |

Steps other than HTTP requests capture with JSONPath. A capture that finds
nothing fails the step.

### Templates

Any string can contain `${...}`.

- **Variables:**
  - `${uid}`: unique per case per run, valid as a meetingID;
  - `${salt}`: redacted from reports;
  - `${baseUrl}`, `${sinkUrl}`, `${sinkHttpUrl}`, `${sinkLocalUrl}`, `${fixtureUrl}`;
  - `${target.<name>}`: from the target file's `vars`, where an entry marked
    `secret` is redacted;
  - captures from earlier steps and variant vars.

  A reference to anything else is an error.
- **Functions:**
  - `repeat(s, n)`;
  - `urlencode(s)`;
  - `base64File(path)`, a file under `fixtures/`;
  - `checksum(alg, call, query)`, a lowercase hex digest of call + query + salt;
  - `match(s, regex)`, the first group of regex's first match in s, or the
    whole match when regex has no group; no match, or a first group that
    took no part in it, is an error. For a part of a captured value, e.g.
    the token in a URL;
  - `hmac(alg, key, data)`, the Base64 of an HMAC (alg sha1, sha256, sha384
    or sha512), as a TURN credential's password;
  - `now()`, the current Unix time in seconds;
  - `add(a, b)`, the sum of two integers, e.g. `add(now(), ttl)`.

  Arguments are `"strings"`, integers, variables or nested calls.
- **Escaping:** `$${` is a literal `${`.

In YAML flow style (`{...}` and `[...]`), quote any value that contains
`${...}`: there the braces are YAML syntax.

### Record mode: `golden`

`golden` on a step says how record mode treats its output:
- `compare`: recorded, and compared with the recording;
- `document`: recorded, but not compared. A `defect` case asserts the
  correct behaviour with `expect`; its recording shows what the server does
  today. It also suits a step whose body is incidental, such as the error page
  of a 404, with `expect` pinning what matters;
- `off`: neither.

Defaults: `off` in teardown and in steps with `ignoreResult`, whose answers
may vary by design; `document` in `defect` cases; otherwise `compare`.

Case files are YAML 1.2, as the runner and the schema read them: there,
`golden: off` is the string `off`. A YAML 1.1 tool (PyYAML, for one) reads
an unquoted `off` as false; quote it for such a tool.

## Coverage: `coverage`

How much of bbb-web's code the suite reaches, measured while the suite runs
unchanged: bbb-web runs with [JaCoCo](https://www.jacoco.org/)'s agent, and
the report is built from the class files of the build that ran. The suite
adds no unit tests for this; it is the coverage of these black-box cases.
Which settings the cases check is in [Settings](#settings-settings), and
which routes, params and keys in [Endpoints](#endpoints-endpoints):
coverage can't show either.

```sh
make -C env up COVERAGE=1     # bbb-web with the agent
cd runner
go run ./cmd/bbb-conform run --target ../targets/bbb-web.yaml --cases ../cases ...
make -C ../env coverage       # ../out/coverage/: jacoco.xml, jacoco.csv, html/index.html, bbb-web.exec
w=../../../bigbluebutton-web
go run ./cmd/bbb-conform coverage --report ../out/coverage/jacoco.xml \
    --triage ../coverage/triage.yaml --md ../out/coverage/summary.md \
    --sources $w/grails-app/controllers --sources $w/grails-app/services \
    --sources $w/grails-app/init --sources $w/src/main/groovy
```

- **What's recorded.** Every bbb-web session adds to one data file
  (`/var/bigbluebutton/coverage/bbb-web.exec` on the data volume): bbb-web
  stops cleanly, so the agent writes at every profile switch and at
  `make coverage`. A later `make up` without `COVERAGE=1` recreates bbb-web
  without the agent. `make reset` and `make coverage-clean` start again.
- **Class files.** `make coverage` reports on `WEB-INF/classes` (the Groovy
  controllers, services and filters) and the bbb-common-web jar, from the
  image that ran, with links to the repo's sources. Run `coverage-clean`
  after rebuilding bbb-web: JaCoCo refuses another build's data only for a
  class that has none from this build, and otherwise keeps it without a
  word, so a report over two builds can count what the old one reached.
- **Closures and lambdas.** The compilers number some code per class, so
  the numbers change whenever such code is added elsewhere in the class:
  - a Grails action is a Groovy closure (`def create = {...}`), and each
    closure is a class of its own (`ApiController$_closure2`);
  - Java lambdas (`lambda$start$2`) and Scala anonymous functions
    (`$anonfun$build$1`) are numbered methods.

  `bbb-conform coverage` names them after the member they are in instead:
  `ApiController#create{}`, `MeetingService#start->` and
  `MsgBuilder#build=>`. It numbers a member's ones in line order, so
  `desc: "{2}"` is the member's second. For a closure in a field, it needs
  `--sources`, the Groovy source roots, to find the member from the
  closure's first line.
- **`bbb-conform coverage`** reads JaCoCo's XML report through the triage
  file and prints what the suite reached. `--md` writes a per-package table,
  `--untriaged` lists the methods it doesn't reach that the triage file
  doesn't account for, and `--write-baseline` writes the numbers as a
  baseline. With `--baseline`, a method the baseline reached that the run
  doesn't is a warning. A method gone from the code isn't one, but a
  package in scope that the report has no method in is lost whole: the run
  measured less. A member's closures and lambdas, and a class's anonymous
  classes, which adding one renumbers, count by how many of them are
  reached, so one lost while another is gained there goes unseen.
  `--fail-on-drop` fails the run when there are more such methods than
  `--drop-allowance` (0): runs differ by a few methods, which wait on
  timing. A package with no method in scope shows
  `n/a`. A triage file that doesn't fit the report fails (exit 1), or with
  `--warn-on-problems` is a warning; either way `--md` lists its problems
  and `--write-baseline` writes nothing.
- **When CI fails on a drop.** After a passing suite, the PR job compares
  the run with `coverage/baseline.json` and fails when it reaches fewer of
  the baseline's methods than the allowance lets go. A triage file that
  doesn't fit the report, and a report that can't be made, are only
  warnings. The job summary names the methods, and any such loss, even
  within the allowance, is an annotation on the run. For each method, add
  a case that reaches it, or, if the change made it unreachable, give it a
  triage entry and commit the run's own baseline: the job writes it with
  `--write-baseline` whenever the triage file fits the report, as
  `coverage/baseline.json` in the `api-conformance-bbb-web` artifact.
  Take it only from a run whose list holds just the methods the change
  meant to leave: the new baseline also drops any method that run missed
  by chance. A change that reaches more needs nothing: the baseline is a
  floor, and moving it up is for whoever wants to (the artifact has a
  baseline to take).
- **On a full install, and every night.** `env/full-install/coverage.sh`
  does the same on a packaged server, as root: `fetch /opt/jacoco` gets
  JaCoCo, at the version and sums Tier 1's image uses; `enable` restarts
  bbb-web with the agent through a systemd drop-in, which profile switches
  keep; `save DIR` stops bbb-web so the agent writes, and copies the data
  to `DIR/bbb-web.exec`; `disable` takes the drop-in away. `report DIR WEB
  EXEC...` merges data files and reports on them, from the class files
  under `WEB`, a `/usr/share/bbb-web` of the build that ran. `make
  coverage` puts Tier 1's data in `bbb-web.exec` too. The nightly
  `api-conformance-coverage` job merges Tier 1's (the slow and ClamAV
  cases) with the full install's (all the others it can run), using the
  build's bbb-web package for the class files, and puts the table and the
  untriaged methods in its summary and its artifact. It compares nothing:
  the PR job's baseline is for the PR job's selection. Triage entries whose
  `case` outcome is a slow or `full-stack` case are warnings there, as
  claiming no unreached method: those cases reached them.
- **Methods, branches and lines.** The triage file and the baseline
  comparison work on methods. Methods and branches leave out the methods an
  ignore rule names (a branch belongs to one method). Lines are JaCoCo's
  count per package, as its HTML report shows it: a line two methods share
  (a lambda's, a Scala case class's) counts once, and it can't be split
  between them, so generated code's lines are in it.

**`coverage/triage.yaml`:**

```yaml
scope:                       # the packages measured; each takes in its subpackages
  - org.bigbluebutton.web
ignore:                      # methods left out of the method numbers
  - classes: "org.bigbluebutton.api2.**"      # * within a name segment, ** across, {a,b} either
    methods: "copy|copy\\$default\\$\\d+"     # a regular expression for the whole name
    reason: Scala case-class members
  - classes: "org.bigbluebutton.api2.**"
    forwarders: true                          # only C's static forwarders to C$
    reason: Scala static forwarders
  - classes: "org.bigbluebutton.api2.**"
    companions: true                          # only a case class's companion apply
    reason: the companion's apply
methods:                     # one entry per method in scope the suite doesn't reach
  - class: org.bigbluebutton.api.MeetingService
    method: log
    desc: "(Ljava/lang/String;)V"             # only for an overloaded name
    outcome: excluded                         # case, leftover or excluded
    reason: logging only                      # excluded: why
  - class: org.bigbluebutton.web.controllers.ApiController
    method: legacy
    outcome: leftover                         # code with no effect
    # ref, for case: the case or ticket to cover it in; for leftover: the
    # issue, or the list in this repository, that has it
    ref: "https://github.com/bigbluebutton/bigbluebutton/issues/<n>"
  - classes: "org.bigbluebutton.api2.domain.{User2,Users}{,$}"   # a group
    methods: "remove|save"                    # optional: all of their methods
    outcome: leftover
    ref: coverage/leftovers.md#<section>
```

An ignore rule leaves out methods compilers generate, and methods no run
measures the same way twice: bbb-web's shutdown hooks run as it stops,
when the coverage agent writes its data. A group (`classes`, and
optionally `methods`, instead of `class` and `method`) takes each
unreached method it matches that no entry for one method names and no
earlier group took. A group that takes none is a warning. A `forwarders`
rule leaves out the methods of a class `C` that have no line and whose
name and descriptor `C$`, the Scala companion object, has too: the
object's method does the work. A `companions` rule leaves out an `apply`
of `C$` that takes what a constructor of `C` takes and returns a `C`, the
one the Scala compiler writes for a case class (and a hand-written one
with that signature). `coverage/leftovers.md` describes the code with no
effect that `leftover` entries point to.

An entry for a method outside the scope, one an ignore rule already leaves
out, an overloaded name without `desc`, or a method the report doesn't have
is an error, and so is a group that matches no method in scope, a scope
entry the report has no package in, a scope in which the report has no
method the ignore rules leave in, and a ref to a file the suite doesn't
have: a ref with a slash is a path from the suite directory (the one
`coverage/` is in), and its `#` part, in a Markdown file, must be one of
the file's headings as GitHub links them (a link, inline HTML or
`_emphasis_` in a heading isn't followed, nor is a heading underlined with
`===` or `---`). An entry for a method the suite
now reaches is a warning: the entry can go. Like everything public here, a
note describes behaviour, never a weakness (see
[Public-repo rule](#public-repo-rule)).

**`coverage/baseline.json`** holds the numbers to compare with: the tool,
the scope, and per package (and in total) the covered and missed methods,
lines and branches, and the methods reached, as `--write-baseline` writes
them.

## Settings: `settings`

Coverage can't show whether a setting is tested: a setting that bbb-web
only passes on to akka-apps runs the same code whatever its value.
`catalogue/settings.yaml` has a row for each key of
`bigbluebutton-web/grails-app/conf/bigbluebutton.properties`, in the file's
order, with the cases that check what it changes, or why none does.
`bbb-conform settings` checks the table against the file and the suite:

```sh
cd runner
go run ./cmd/bbb-conform settings --md ../out/settings.md
```

It prints the rows counted by kind, and `--md` writes them, the problems and
the gap rows as Markdown. It exits 1 when the table doesn't fit the file or
the suite. The runner's CI runs it (`TestSuiteSettings`), also for a PR that
only changes `bigbluebutton.properties`: a PR that adds a setting, removes
one or changes its value updates the table too.

A row:

```yaml
- key: defaultMaxUsers
  default: "0"
  reader: paramsProcessorUtil.defaultMaxUsers
  effect: the participant limit when create has no valid maxParticipants (usersProp.maxUsers)
  shipped: [create.response.defaults-shipped]
  other: [create.response.defaults-alt-defaults]
```

| Field | Meaning |
|---|---|
| `key` | The key. |
| `default` | Its value in the properties file, as Java reads it; quote it, so the text is exact. When the file's value changes, the check fails until the row is updated, so that what the new value changes gets looked at. |
| `reader` | The bean property the Spring XML (`grails-app/conf/spring/`) sets from it, as `bean.property`, or the code that reads it. |
| `effect` | What it changes that a client can see. |
| `shipped` | Cases that check the effect of the shipped value, so they run under no profile that sets the key. |
| `noShipped` | Instead of `shipped`: why no case does, such as a timeout too long to wait for. |
| `other` | Cases that run under a profile (`env/bbb-web/profiles/`) that sets another value. |
| `noOther` | Instead of `other`: why no case does. |
| `tier1` | Only, and always, for the keys `env/bbb-web/tier1.properties.in` sets: why Tier 1 runs its own value. Their `shipped` cases run under Tier 1's value, and their `other` cases under neither that nor the shipped one. |
| `outcome` | Instead of cases: `plumbing` (a directory, a connection, a thread pool, a test mock: give `reason`), `no-effect` (nothing reads it, or what reads it changes nothing: give `ref`, such as a section of `coverage/leftovers.md`), `conversion-suite` (the presentation conversion suite, `bigbluebutton-tests/presentation-conversion`, has a profile and a fixture that trip it: give `note`) or `gap` (an effect no case checks yet: give `effect`, and the issue for its cases as `ref`). |
| `reason`, `ref`, `note` | As above. `ref` and `note` fit any row, e.g. the issue for a missing kind of case. |

A case is named by its ID and variant, as `create.response.defaults-shipped`,
or by its ID alone, which names its variants: then at least one of them
must fit. The check fails on:
- a key with no row, a row for a key the file doesn't have, two rows for one
  key, or a row out of the file's order;
- a row without `default` or `reader`, or one whose `default` isn't the
  file's value; `tier1` missing on a key Tier 1 sets, or given on another;
- a row with both cases and an outcome, or with neither; an outcome without
  what it needs (above);
- a row with cases but without `effect`; with only `noShipped` and
  `noOther`; with neither `shipped` nor `noShipped`, or both; with neither
  `other` nor `noOther`, or both;
- a case the suite doesn't have; a `shipped` case under a profile that sets
  the key; an `other` case under no profile, under one that doesn't set the
  key, or under one that sets the shipped value (or Tier 1's); a `shipped`
  or `other` case under a profile with no `<name>.properties`, which Tier 1
  can't switch to (`default`, the server's own file, needs none). Values are
  compared as written: `${...}` in them isn't filled in;
- a `ref` with a slash that names a file the suite doesn't have, or a
  heading the file doesn't have, as for the coverage triage's refs. The
  path is from the suite directory, the one `catalogue/` is in.

**A new setting** gets its row where the key is in the file: find what
reads it, what a client would see change, and the cases that check that;
or give it an outcome. Like everything public here, a row describes
behaviour, never a weakness (see [Public-repo rule](#public-repo-rule)).

## Endpoints: `endpoints`

`catalogue/endpoints.yaml` lists what a client can ask bbb-web for, and
the keys it can answer with: a row for each route of
`bigbluebutton-web/grails-app/controllers/org/bigbluebutton/web/UrlMappings.groovy`,
a row for each param the API docs' tables list
(`docs/docs/data/<call>.tsx`), with the cases that check what it does, and
a row for each messageKey bbb-web's code writes, with the cases that check
a response carries it. `bbb-conform endpoints` checks the table against
those sources and the suite:

```sh
cd runner
go run ./cmd/bbb-conform endpoints --md ../out/endpoints.md
```

It prints the rows counted by kind, and `--md` writes them, the problems,
the gap rows and the unreachable keys as Markdown. It exits 1 when the
table doesn't fit its sources or the suite. The runner's CI runs it
(`TestSuiteEndpoints`), also for a PR that only changes bbb-web's
controllers, bbb-common-web's API code or the docs' tables: a PR that adds
a route, a documented param or a key updates the table too.

A route row:

```yaml
- path: "/bigbluebutton/api/getMeetingInfo"
  controller: api
  methods: {GET: getMeetingInfo, POST: getMeetingInfo}
  about: "the getMeetingInfo call"
```

| Field | Meaning |
|---|---|
| `path` | The mapping's path, as UrlMappings.groovy writes it. The rows follow its order; after them come the paths that only its catch-all mapping (`/bigbluebutton/$controller/$action?/$id?`) reaches and that cases reach, such as the API prefix itself. |
| `via` | Only on those: `catch-all`. |
| `controller` | The controller the mapping names, or, for a `via` row, the one the path names. |
| `methods` | Each method the mapping takes, and the action it goes to; for a `via` row, the methods the suite relies on, each to the action the path names (`index` when it names none). |
| `about` | What the route is for. |
| `outcome` | For a method no case sends: `gap` (give the issue for its cases as `ref`) or `held` (see below). |

The check finds the cases that reach a route by itself: a call step names
an API path, a `route:` step a path of `targets/bbb-web.yaml`, and a `url:`
step that starts with `${baseUrl}` its own path. A route row doesn't list
them. A URL a case captures, such as a slide's address from a conversion
event, can point anywhere, so it doesn't count: a case that relies on one
adds a `route:` step to the route. Each path under `/bigbluebutton/` that
a case reaches needs a row, but those of the cases in
`cases/common/removed`, which check that a removed call or route stays
gone.

A param row:

```yaml
- call: getRecordings
  name: "state"
  effect: "lists the recordings in these states; published and unpublished without it"
  cases: [getRecordings.filters.state]
```

| Field | Meaning |
|---|---|
| `call`, `name` | The docs' table (its file name) and the param's name there. The rows follow the tables, a table at a time, in file name order, and each param in its table's order. |
| `pattern` | What the cases send for it, when that isn't its name: `meta_*` for `meta`, which stands for the `meta_<name>` params. It can only be the name followed by `_*`. A name with a `*`, such as `userdata-*`, is its own pattern. |
| `effect` | What it changes that a client can see. |
| `cases` | Cases that check that, each of which sends the param (its pattern) to the call: in the query, the raw query, a form or multipart body, an inline XML body's `<module name=...>`, or, for `join`, a presence step's join params. A `url:` step to `${baseUrl}/bigbluebutton/api/<call>` sends them too, and those in the URL's own query (a `?` after a `#` starts none: the runner drops the fragment). |
| `outcome` | Instead of cases: `gap` (an effect no case checks yet: give `effect`, and the issue for its cases as `ref`), `no-effect` (it changes nothing: give `ref`) or `held` (see below). |
| `ref`, `note` | As above. They fit any row but a held one. |

A key row:

```yaml
- key: "duplicateWarning"
  about: "create was called again for a meeting that exists, with the same passwords or none: SUCCESS, with the existing meeting"
  cases: [create.duplicates.warning]
```

| Field | Meaning |
|---|---|
| `key` | The key, as the code writes it. The rows are in alphabetical order, case ignored. |
| `about` | What it tells a client: which calls answer with it, and when. |
| `cases` | Cases that check a response carries it: a step expects it as the `messageKey` (or an `xpath` to `/response/messageKey`, a `jsonpath` to `$.response.messageKey`), as `/response/errors/error/key`, or in a join redirect's `errors` (`"key":"..."`, with `eq` or `contains`), or the compared recording of one of the case's steps holds it there (for a redirect, in its `errors` parameter). A `regex` that accepts it among others doesn't count, nor does a `golden: document` recording or a stale one, nor a step in `teardown` or one with `ignoreResult`, expected or recorded: when such a step doesn't get what it expects, the run only warns. |
| `outcome` | Instead of cases: `gap` (a key bbb-web answers with that no case checks yet: give `about`, and the issue for its cases as `ref`), `unreachable` (the code writes it, but no response carries it, or only in a race no case can time: give `note`, where the code writes it and why) or `held` (see below). |
| `ref`, `note` | As above. They fit any row but a held one. |

The check finds the keys in
`bigbluebutton-web/grails-app/controllers`,
`bbb-common-web/src/main/java/org/bigbluebutton/api` and
`bbb-common-web/src/main/scala/org/bigbluebutton/api2/{domain,util}`,
written as a literal in double or single quotes:
- a constraint's `key = "k"` or `key() default "k"`;
- `msgKey = "k"` or `messageKey = "k"`, or a JSON builder's
  `messageKey "k"`;
- an errors list's entry, `.add(new String[] {"k", ...})`;
- an inline `<messageKey>k</messageKey>`;
- the key argument of a response helper (`invalid`, `respondWithError`,
  `respondWithJSONError`, `buildError`, `buildMeeting`,
  `respondWithConference` and the others the check lists), called with
  parentheses or, at the start of a line, without (`invalid "k", "m"`):
  a literal, or a `static final` constant of the same file.

Comments, `//` and `/* */`, are left out. A key written another way isn't
found: a new helper that takes a key, or a key that reaches a helper
through a variable or another file's constant. Add the helper or the form
to the check (`runner/internal/endpoints/keys.go`).
The presentation code's keys, and those of api2's bus code
(`MsgBuilder.scala`, `bus/`, `meeting/`), go to akka-apps over the bus,
not in a response, and aren't scanned.

**`held`** marks a row the suite doesn't cover in public for now. A held
row has no `ref` or `note`, nor a param's `effect` or a key's `about`, and
the summary doesn't list it: the table says no more about it.

A case is named by its ID and variant, as `getRecordings.filters.state-any`,
or by its ID alone, which names its variants: then at least one of them
must send the param, or check the key. The check fails on:
- a route or documented param with no row, a row for a path UrlMappings.groovy
  doesn't map (without `via`) or a param the docs don't list, two rows for
  one, or a row out of its source's order;
- a route row whose `controller` or `methods` aren't the mapping's; a `via`
  row for a path the file maps, or one the catch-all can't reach, or whose
  `controller` or actions aren't the path's;
- a route row without `about`; a method that no case sends, without an
  outcome; an outcome where the check finds cases for every method;
- a path under `/bigbluebutton/` that cases reach but no row covers (the
  problem lists them), such as a controller only the catch-all reaches;
- a param row whose call has no route row; a `pattern` other than its
  name followed by `_*`; a row with both cases and an
  outcome, or with neither (the problem lists cases that send the param);
  cases without `effect`; a case the suite doesn't have, or one that doesn't
  send the param to the call; an outcome without what it needs (above);
- a key the code writes with no row, a row for a key it doesn't write, two
  rows for one, or a row out of order;
- a key row with both cases and an outcome, or with neither (the problem
  lists cases that check the key); cases without `about`; a case the suite
  doesn't have, or one that doesn't check the key; a `gap` or `unreachable`
  row for a key a case checks; an outcome without what it needs (above);
- a `ref` with a slash that names a file the suite doesn't have, or a
  heading the file doesn't have, as for the settings table.

It stops, exiting 2, at what it can't read rather than miss a route, a
param or a key: in UrlMappings.groovy, a line that holds a quoted string
starting with `/` but isn't `"path"(controller: "name") {` (such as
`get "/x"(...)`, `'/x'(...)`, `name x: "/x"(...)` or a `group`), or a
quoted string followed by `(` or `{` (such as a whole mapping on one line,
`"${prefix}/x"(...) { ... }`), a mapping's path that is neither a literal
starting with `/` nor a status code, or a catch-all other than
`/bigbluebutton/$controller/$action?/$id?(.${format})?`; another file
under `grails-app/controllers` whose name ends in `UrlMappings`, whose
routes Grails maps too (the check reads only `UrlMappings.groovy`); in a
docs table, an entry whose `name` isn't on a line of its own; a directory
of code it scans for keys that isn't there, or no key in any of them.
Comments, `//` and `/* */`, are left out of UrlMappings.groovy and the
docs' tables: a mapping or an entry in one isn't read.

Comments are found past strings in quotes, but not past a slashy string
or regex (`~/a\/*b/`), or a quoted string inside a GString's `${}`
(`"m ${a ? "x/*" : "y"}"`): a `/*` in one is read as a comment's start,
and the code up to the next `*/` is left out, so a mapping, docs entry or
key there isn't found. The files the check reads have neither today.

**A new route, documented param or key** gets its row in its source's
order: say what it does, and name the cases that check it, or give it an
outcome.
A row describes behaviour, never a weakness (see
[Public-repo rule](#public-repo-rule)).

## Public-repo rule

Anything found while writing cases that could be exploited must not appear
in case names, comments, expectations, recordings or PRs. Report it through
the repository's private security advisory (see `CLAUDE.md` at the repository
root), and keep the case neutral: state the invariant only.
