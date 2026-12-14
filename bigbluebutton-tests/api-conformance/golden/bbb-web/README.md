# Recorded bbb-web behaviour

These files are `bbb-conform record` output: one per case, holding the
normalized response of each step (see the main README, "Recording what a
server answers"). `bbb-conform run --golden` compares against them. The
response schemas in `fixtures/schemas/` are made from them: after
recording cases again, run `bbb-conform schemas` (main README, "Response
schemas").

## Provenance

These recordings come from the Tier 1 stack (`make -C env up`; see the
main README, "Tier 1"), the server CI runs the suite against, so a run
there compares like with like.

- **Server:** Tier 1, with bbb-web, akka-apps and the GraphQL side built
  from this tree's debs (`make -C env debs`).
- **Settings:** Tier 1's: a packaged server's, with the host, a test salt
  and a TURN server set as bbb-install sets them, except where a case names
  a profile (`env/bbb-web/profiles/`). The salt is never recorded.
- **Recorded:** 2026-10-23, from a reset stack, two passes per case with no
  unstable field. A developer server (the bbb40 container, bbb-web from the
  same tree) recorded the same files before. The join cases (`join/`, apart
  from the checksum and method ones) were added on 2026-10-28 the same way,
  from a stack built from this tree then. So were the cases of
  isMeetingRunning, getMeetingInfo, getMeetings, getSessions and end, from
  the same stack, apart from those endpoints' checksum and method ones.
  On 2026-10-30, after merging 4.0.2's v4.0.x-develop, a reset stack built
  from this tree answered every case as recorded except insertDocument's
  not-found answer, which #25786 gave a `messageKey`; those three cases
  (`insertDocument.checksum.accepted-*`, `insertDocument.method.allowed-post`)
  were re-recorded from it. The create cases (`create/`, apart from the
  checksum and method ones) were added the same day from that stack, some
  under the alt-defaults profile. So were the end callback cases
  (`end/end.callbacks.*`), from the same packages once the stack had its
  sink. On 2026-11-02 the rest of the end callback cases and the first
  expiry cases (`create/create.expiry.not-joined-*`,
  `create/create.expiry.duration`) were added the same way, from a stack
  built from this tree that day. On 2026-11-03 so were the expiry cases
  that need users in the meeting (`create/create.expiry.no-moderator*`,
  `create/create.expiry.last-user-left*`) and the usersTimeout ones
  (`join/join.max-participants.left-user*`, one of them under the
  short-users-timeout profile), from the same packages. So, later that
  day, were the cases that need users in the meeting: the join ones
  (`join/join.user-state.*`, one of them under the alt-defaults profile,
  `join.customdata.*`, `join.user-id.*`, `join.request-metadata.*`,
  `join.guest.policy-change` and the rest of `join.max-participants.*`)
  and the `*.users.*` ones of getMeetingInfo, isMeetingRunning,
  getMeetings and getSessions. On 2026-11-04 the removed-call cases
  (`enter/`, `feedback/`), `getMeetings.checksum.missing-message` and
  `end/end.callbacks.expired` were added, and `create.expiry.not-joined-*`
  and `end.callbacks.http-*`, whose steps changed, were re-recorded, from a
  stack started that day from packages whose build key still matched this
  tree. On 2026-11-06 the recording cases were added: getRecordings
  (`getRecordings/getRecordings.{filters,pagination,all,response}.*`, the
  `all` ones partly under the no-fetch-all-recordings profile),
  publishRecordings, deleteRecordings and updateRecordings (`*.errors.*`,
  `*.state.*`, `*.meta.*`), getRecordingTextTracks and putRecordingTextTrack
  (`*.errors.*`, `*.tracks.*`, `*.upload.*`) and the caption-file routes
  (`textTrack/`). They were recorded from a fresh stack (`make reset`)
  built from this tree that day, with the tap installing
  `fixtures/recordings/`. On 2026-11-09 the publish, delete and upload cases
  (`publishRecordings.state.*`, `deleteRecordings.state.*`,
  `putRecordingTextTrack.{upload,errors}.*`) were recorded again with their
  side effects: the directory moves, the `*RecordingSysMsg` announcements
  and the captions inbox. That stack was started fresh (`make reset`) from
  packages whose build key still matched this tree. The token-expiry case
  (`textTrack.authz.expiry`) was recorded the same day. On 2026-11-10 the
  auth hook cases (`connection/`, two of them under the alt-defaults profile
  and one under short-users-timeout) were added, recorded from a stack built
  that day from a tree without the recording cases. On 2026-11-12 the
  fixtures' links moved to the host `recordings.test`, and the 56 recordings
  that show them were re-recorded from a fresh stack running packages built
  from v4.0.x-develop of 2026-11-10; only the host changed in them. On
  2026-11-13 `getRecordings.all.fetch-all-off` was re-recorded without its
  limited listing, whose formats depend on the file system's order, from a
  stack running the same packages. On 2026-11-16 the getRecordingProcessingInfo
  cases (`getRecordingProcessingInfo/`, and their checksum and method cases)
  were added, recorded from a fresh stack (`make reset`) running a bbb-web
  built from this tree that day and the other packages of 2026-11-10. On
  2026-11-17 the session-token calls' cases (`getJoinUrl/`, `stuns/`,
  `signOut/`, `learningDashboard/`, `sendChatMessage/`,
  `join.session.ignored-params` and `create.breakouts.sequence`) were
  recorded from a stack running packages built from v4.0.x-develop of that
  day (3fc5b07e3d), and `getJoinUrl.signed-url.parameters` was recorded
  again for its new check step; its answers didn't change. On 2026-11-23
  the side-effect cases (`create/` redis, breakout-rooms, dashboard,
  plugins, client-settings, shared-notes and fetch; `end/` markers and
  dashboard) were recorded from a fresh stack (`make reset`) running
  packages built from v4.0.x-develop of that day (aca03d0651). On
  2026-11-24 `end.markers.none` was recorded again, from the same
  packages, for its new step; its answer didn't change. The same day
  `create.breakout-rooms.capture`, `create.fetch.two-requests` and the
  `download-error` variants of `create.client-settings.failed` and
  `create.shared-notes.failed` were added, and
  `create.breakout-rooms.redis` recorded again because its
  `meeting:breakout` step is now documented rather than compared; its
  answer didn't change.

  On 2026-11-23 the breakout room cases (`getMeetingInfo/`, `getMeetings/`
  and `end/` breakout-rooms) were recorded from a stack running packages
  built from v4.0.x-develop of that day (aca03d0651; the three commits
  since, to the HTML5 client and bbb-libreoffice, change none of them).
  On 2026-11-24 `getMeetingInfo.breakout-rooms.room` was recorded again,
  from the same packages, for its rooms' new 601-second duration; only
  the duration changed.

  On 2026-11-25 the presentation cases were added: insertDocument's
  (`insertDocument/insertDocument.{errors,success,compat}.*`), create's
  documents (`create/create.presentation.*`,
  `create/create.default-presentation.*`), the body modules of
  `create.client-settings.body*` (`body` and `body-and-url` under the
  client-settings-body profile, `body-strict` under
  client-settings-body-strict) and `create.shared-notes.body*`,
  and the slide routes (`presentation/presentation.slides.*`,
  `presentation/presentation.authz.*`). They were recorded from a stack
  running packages built from v4.0.x-develop of that day (c9a1df59ca).
  `presentation.slides.leftover-page-token-keys`, under the
  leftover-page-token-keys profile, was added on 2026-12-03, from packages
  built from the change that stops reading pageTokenSecret (#26889), on
  v4.0.x-develop 8fd253ad7b.

  On 2026-11-27 the presentation upload cases were added: the token
  requests (`presentation/presentation.upload-token.*`), checkPresentation
  (`presentation/presentation.check.*`) and the uploads
  (`presentation/presentation.upload.*`, `expiry` under the
  short-upload-start-timeout profile). They were recorded from a stack
  running packages built from v4.0.x-develop of that day (b40adcc3c8).

  On 2026-11-27 the presentation conversion cases were added
  (`presentation/presentation.conversion.*`; `blank-page` under the
  tight-limits profile, `office-precheck` under office-precheck, `pngs`
  under generate-pngs, `scan-failed-stored` under clamav-scan-unreachable,
  and the `virus-*` cases under clamav-scan, with ClamAV running), from
  the same packages. The `kinds` variants `odg` and `jpeg` and
  `unsupported-reported` were added on 2026-11-30, from packages built
  from v4.0.x-develop of that day (d23b070b75).

  On 2026-11-30 bbb-web started reporting a document it won't convert,
  given to create or insertDocument, as INVALID_MIME_TYPE, and akka-apps
  started making the presenter's row for that error, FILE_VIRUS and
  SCAN_FAILED (#26813, #26793). `unsupported-reported`, the new
  `unsupported-inline`, `scan-failed-stored` and `virus-insert` (with
  ClamAV running) were recorded again from packages built from that
  change, on v4.0.x-develop of that day (14be447fd5).

  `too-large-create` was recorded the same day, from packages built
  from the change that makes create report a document over
  maxFileSizeUpload as FILE_TOO_LARGE too, on top of the change above.

  On 2026-12-02 `join.breakout-rooms.moved-user` was added, from packages
  built from v4.0.x-develop of that day (70e387b19d).

  On 2026-12-02 the integrator cases were added (`*.greenlight.*`,
  `*.moodle.*`, `*.scalelite.*` and `*.api-php.*`), with
  `updateRecordings.meta.camel-case-key`, which took over the
  `camel-case-key` variant of `updateRecordings.meta.update` as a defect
  case. They were recorded from a stack running packages built from
  v4.0.x-develop of that day (70e387b19d).

  On 2026-12-04 the cases written with the coverage triage were added:
  the content negotiation cases (`*.format.accept-*`),
  `getRecordings.response.meeting-defaults` and
  `updateRecordings.meta.keeps-metadata` with their three new fixture
  recordings, `create.plugins.load-failure-malformed-placeholder`,
  `getJoinUrl.join-url.no-redirect`, `presentation.conversion.resize`,
  `big-page`, `cache-unconfigured`, `breakout-image` and `pod-full`, and
  the defect cases `create.duplicates.voice-bridge-json`,
  `putRecordingTextTrack.errors.no-file` and `not-multipart`.
  `getRecordings.all.fetch-all` was recorded again, for the new fixture
  recordings. They were recorded from packages built from v4.0.x-develop
  of that day (e48092f051).

  On 2026-12-07 the cases for the settings the settings table had none
  for were added: the rate windows (`insertDocument.errors.rate-window`,
  `presentation.conversion.rate-window`), `create.plugins.fetch-url-timeout`,
  `fetch-url-size`, `in-time`, `refresh` and `server-wide`,
  `create.plugins.load-failure-at-limit`,
  `create.default-presentation.configured`,
  `create.client-settings.unknown`,
  `presentation.conversion.resize-width`, `virus-unscanned` and
  `office-precheck-skipped`, `connection.graphql-authz.after-end-cleanup`
  and `system.keepalive.interval`. `create.plugins.cache` became the `on`
  variant of that case (`cache-on`), next to `cache-off`;
  `create.plugins.load-failure-too-large` (now a byte over the limit) and
  `end.dashboard.cleanup` (a step added) were recorded again. They were
  recorded from packages built from v4.0.x-develop of that day
  (f582ae3fb4).

## Reviewing

A recording becomes an expectation only after a person reviews it against the
case's intent. Re-recording needs the same review as a new recording. Never
edit a recording by hand except to add a mask. See the "Public-repo rule" in
the main README: no recording may contain the salt or an unmasked token.
