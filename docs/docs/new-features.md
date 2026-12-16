![BigBlueButton 4.1 runs on Ubuntu 24.04](/img/41_BBB_header.png)

## Overview

BigBlueButton 4.1 is in pre-release. 4.1.0-alpha.1 is its first pre-release, for testing; for production use we still recommend the latest release of BigBlueButton 4.0.

BigBlueButton 4.1 builds directly on BigBlueButton 4.0 and, like 4.0, runs on Ubuntu 24.04. This page lists only what is new in 4.1. For everything that changed in 4.0 — the redesigned navigation sidebar and Apps Gallery, LiveKit as the default media framework, the move to Ubuntu 24.04, and the full list of API, `bigbluebutton.properties` and `settings.yml` changes — see [What's new in BigBlueButton 4.0](https://docs.bigbluebutton.org/4.0/new-features/).

- **Usability** - users set up their devices before they join, and moderators can keep the webcam area to the cameras that are on
- **Engagement** - mentions in the chat, asking a participant to share their camera, and inserting pages into a presentation
- **Recording** - caption tracks name the speaker, and participants speaking the same language at once no longer garble them
- **Installation** - BigBlueButton can also run on one server with Docker Compose

Here's a breakdown of what's new in 4.1.

### Usability

#### Set up devices before joining

A new pre-flight screen lets users set up their devices before they join the session, in place of the audio modal and the video preview. Guests wait for approval in it too: the guest lobby is shown in this screen instead of on a page of its own. The left column holds the device setup: the camera preview and its toggle, the microphone, speaker and camera selectors, and the camera's brightness, quality and virtual background. The camera is opened only when the user turns its toggle on. A *Settings* button opens the client settings, and what the user picks there, such as the language or the font size, carries into the session. The right column shows the session name and the *Join session* button, or, for a guest, the guest lobby until a moderator lets them in. The user joins audio with the microphone or listen-only choice made here, and the camera is shared on join when its toggle is on.

The screen also covers what can go wrong before the join:

- A guest who is denied gets a screen that says so, with a button to leave.
- A lost connection, or a join that takes too long, brings up a connection screen with *Try again*.
- A microphone or camera the browser refuses holds the join. The user can continue in listen only (where the meeting offers it) or without the microphone, continue without the camera, or ask the browser again.

The screen is off by default. Turn it on for every user with `public.app.preFlight.enabled: true` in `/etc/bigbluebutton/bbb-html5.yml`, or for one user with the join parameter `userdata-bbb_pre_flight=true`. While it is on, `skipCheck`, `skipCheckOnJoin` and `autoJoin` no longer apply, and neither do their join parameters `userdata-bbb_skip_check_audio`, `userdata-bbb_skip_check_audio_on_first_join` and `userdata-bbb_auto_join_audio`. `autoShareWebcam` still sets the camera toggle's initial state. Bots join directly, as before.

![The pre-flight screen: device setup on the left, the Join session button on the right](/img/41/41-pre-flight-screen.png)

A guest who has to wait for a moderator's approval sees the *Guest waiting room* in the right column instead of the *Join session* button. It shows their place in the queue, the waiting message, and the moderator's message when one is set. The device setup on the left stays open while they wait. When a moderator accepts them, the right column changes to the session name and the *Join session* button. Approval does not move the guest into the session: they join when they press the button, with the devices they set up.

![A guest in the pre-flight screen: the Guest waiting room in place of the Join session button](/img/41/41-pre-flight-guest-waiting.png)

#### Device test in the Audio settings tab

The **Audio** tab of the Settings modal gets a device test next to the audio processing modes, with a switch between the two: a microphone and a speaker selector, a "hear myself" button and an input level meter. The picks wait for *Save*, like the rest of the modal. In a call, the new device takes over right away, as in the in-call device selector; outside of a call it is kept for the next audio join. With `public.app.enableDynamicAudioDeviceSelection: false`, a call keeps its devices and the pick waits for the next join. With `public.app.showAudioFilters: false`, the tab keeps only the device test.

![The device test in the Audio settings tab, with the input level meter](/img/41/41-audio-device-test.png)

#### Hide participants without camera

In a large meeting where only a few people share a camera, the webcam grid fills with avatar tiles for everyone else. Moderators and the presenter now get a **Layout view** button in the actions bar, with a *Hide participants without camera* toggle. It applies to everyone in the meeting: only the camera streams remain.

- The create parameter `hideUsersWithoutCamera` starts the meeting with the option on; its server default is the new bbb-web property `defaultHideUsersWithoutCamera` (`false`). Moderators and the presenter can still turn it off in the meeting.
- The button is not shown when the webcam grid is disabled (`public.kurento.pagination.gridEnabled: false` or `disabledFeatures=webcamGrid`), since there is nothing to hide then.
- To remove the button, use `disabledFeatures=layoutView` for a meeting or `public.layout.layoutViewEnabled: false` for the whole server. The option then keeps the value the meeting was created with.

![The Layout view popover with the Hide participants without camera toggle](/img/41/41-layout-view.png)

#### Native dark theme

The dark theme is now a stylesheet of its own instead of DarkReader, which recolored the rendered page in the browser on every repaint. The dark colors are chosen per element rather than computed, nothing is recolored at run time, and the user's choice is applied before the first paint. The slide canvas deliberately stays light. A custom stylesheet can set the dark color of a palette color on its own; see [Custom styles in the dark theme](/administration/customize#custom-styles-in-the-dark-theme). Plugins still get the `darkmodechange` event when the theme changes.

### Engagement

#### Ask a participant to share their camera

BigBlueButton 4.1 lets a moderator **ask a participant to turn on their webcam**. With the new `allowModsToRequestCameraShare` option set to `true`, moderators get an *Ask to share camera* entry in the user list; the participant is prompted and may accept or decline. Accepting takes them through the regular camera sharing flow, so the webcam is never started without their consent — a moderator cannot turn on someone's camera remotely. The default (`false`) hides the option entirely. This can be set server-wide in bbb-web's properties or per meeting on the `create` call.

#### Attach images to chat messages

Participants can attach, paste, or drop PNG, JPEG, GIF, and WebP images into public and private chat
messages. A message can contain text and multiple images: one image appears as a card and several images
appear in a responsive gallery. Replies and pinned-message previews show the first attachment, and the
message toolbar can download every attachment with its display name.

The feature is off by default. Set `public.chat.imageAttachments.enabled` to `true` in the HTML5 client
configuration and use `public.chat.maxAttachmentsPerMessage` to set the per-message limit (default
`10`). A meeting can turn it off with `disabledFeatures=chatImageAttachments`.

Integrations receive attachment-only chat messages even though `messageAsHtml` is empty. Webhooks and
xAPI consumers must therefore not use an empty message as a reason to discard the event. Plugins and
other GraphQL consumers can read `messageMetadata.attachments`, which is always a list when present; each
image has a meeting-scoped URL, display name, size, and MIME type.

#### Mention participants in the chat

Typing `@` in the public chat opens a list of participants to mention, with the same avatars as the user list. When two participants have the same name, the list adds a short identifier to tell them apart. The mentioned participant's chat alerts (the sound and the *You were mentioned in a message* notification, as enabled in their settings) go off even while the chat is open, and the chat shows an unread-mention badge when they are not looking at it. The server checks every mention against the participant list: a name typed by hand mentions someone only when exactly one participant has that name. Mentions are kept when the message is edited. Mentions are not offered in private chats.

The `public.chat.mentions` settings tune the list: `pickerLimit` (default `5`) is the number of participants it shows, `pickerDebounceMs` (default `500`) the delay before a refined name is looked up on the server, and `maxWords` (default `3`) how many words after the `@` still count as a name.

![The mention list in the public chat](/img/41/41-chat-mention-list.png)

#### Insert pages into a presentation

The presenter can insert pages into the open presentation: a blank page, or the pages of a PDF or an office document, at a position. The existing pages keep their annotations, and the presenter is notified of the outcome. Pages can only be inserted into a presentation made from a PDF or an office document, and an image cannot be inserted.

- The client setting `public.presentation.insertPagesEnabled` enables or blocks, on the server, any insert of pages (default `true`; absent counts as `false`). Like any client setting, it can be changed per meeting on the `create` call (`clientSettingsOverride`).
- `maxNumPages` (bbb-web) also limits the number of pages of a presentation after an insert.
- Plugins can insert pages with the command `presentation.insertPages` of the plugin SDK (`1.0.0-beta.3`); see [the plugin server commands](/plugins#server-commands).
- The GraphQL action `presentationRequestUploadToken` takes the optional arguments `insertIntoPresentationId`, `insertAtPosition`, `insertSeenTotalPages` and `insertNavigate`, which turn the upload into an insert into that presentation. The new action `presentationInsertBlankPage(presentationId, position, seenTotalPages, navigate)` inserts a blank page the size of the page before the position. `seenTotalPages` is the total number of pages the client saw when it read the position. The server applies the inserts of a meeting one at a time, in the order of the requests.
- Each stage of an insert has a deadline in bbb-apps-akka; see [the configuration](/administration/customize#limit-the-time-an-insert-of-pages-may-take).
- The PDF of each page of a presentation made from a PDF or an office document is kept, as `pages/page-<pageId>.pdf` in the directory of the presentation, and the conversion cache stores it. The annotated export and a breakout room with the current slide read the page from it; for a big page that is the downscaled version made at conversion.

### Recording

#### Caption tracks name the speaker

Live captions (automatic transcription and typed captions) are recorded per utterance: every caption segment is stored with its speaker, language and text, and the caption track of a recording names the speaker (`Alice: ...`) whenever the speaker changes. Several participants speaking the same language at the same time no longer garble the track; earlier versions kept one shared text per language and appended the other speaker's words again at every turn. Typed captions, for example from caption plugins, are now part of the recording too.

Speaker names follow the chat anonymization settings of the recording (`anonymize_chat` and `anonymize_chat_moderators` in `bigbluebutton.yml`, or the `meta_bbb-anonymize-chat` and `meta_bbb-anonymize-chat-moderators` create parameters).

In `events.xml`, the captions are recorded with a new event; recordings made before this change are still processed as before. See [Changes to events.xml](#live-captions).

### Installation

#### Docker Compose

BigBlueButton 4.1 can run on one server with Docker Compose, from container images built in the BigBlueButton repository, as an alternative to the package install. See [Install with Docker Compose](/administration/docker-compose).

The installation now includes the `bbb-file-upload` package and the Docker Compose setup includes the `file-upload` service. It stores meeting-scoped resources in `/var/bigbluebutton` and is reached through nginx rather than a published port.

#### Environment variables

bbb-graphql-middleware, bbb-shared-notes-server, bbb-export-annotations and the recording processing read their addresses, ports and passwords also from environment variables, which win over their configuration files. Recording processing uses `FILE_UPLOAD_ENDPOINT` to retrieve meeting uploads referenced by events. On a package install they are unset and nothing changes; the variables are listed in [docker/README.md](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-develop/docker/README.md#environment-variables).

### Uploaded files in recordings

The archive step copies meeting uploads referenced anywhere in `events.xml` into the raw recording's
`file-uploads/` directory. Presentation processing copies that directory into its process directory.
Presentation and video recordings include image attachments that appear in public chat during
playback. The shared client settings
`public.fileUpload.maxFileSizeKb` and `public.fileUpload.maxConcurrentUploads` control the per-file size
shown by the client and the number of simultaneous browser uploads.
`public.fileUpload.uploadTimeoutMs` sets the deadline for each active upload POST, including reading its response.

Recent releases:

- [4.1.0-alpha.1](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.1.0-alpha.1)

### Other notable changes

#### Presentation pages have a fixed id

Each presentation page now has an id that never changes: a UUID, given to the page when it is converted. The page number only says where the page is in the presentation. Nothing changes for presenters and viewers, but integrations that read or build page ids need to be adjusted:

- The links to a slide's image, thumbnail, png and text use the page id instead of the page number, for example `.../svg/3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e`. Links with a page number answer 404, and the page token is computed with the page id.
- Every request that names a page (changing the current page, annotating, zooming, the cursor) uses the page id. A page id built as `<presentationId>/<pageNumber>`, as before, is no longer recognized and the request has no effect.
- The new GraphQL action `presentationSetPageByNum(presentationId, pageNum, seenTotalPages)` changes to the page at a position. `seenTotalPages` is the total number of pages the client saw when it read that position (`0` when unknown).
- In recordings, `events.xml` identifies pages by their id, and the published slide images and text files are named by it. Recordings made before this change are still processed as before. See [Changes to events.xml](#changes-to-eventsxml).
- The presentation conversion cache is stored in a new form (`<hash>.v2.tar.gz`), so after the upgrade it starts empty.

Removed: the bbb-web endpoints that counted the files of a presentation, `/bigbluebutton/presentation/{conference}/{room}/{presentationName}/slides`, `/thumbnails`, `/svgs` and `/textfiles`.

#### nginx proxies to named upstreams

The nginx location files of bbb-web, bbb-graphql-middleware, LiveKit, bbb-webrtc-sfu, bbb-shared-notes-server and bbb-webhooks proxy to named upstreams instead of fixed `127.0.0.1` addresses. `bbb-config` installs the addresses, unchanged, in one file, `/etc/nginx/conf.d/bbb-upstreams.conf`, so moving a service to another host changes one line there instead of a copy of its location file. `bbb-conf` reads the proxied ports from it. If you replaced `include_default.nginx` with copies of the component files, as described in [nginx](/administration/configuration-files#nginx), compare your copies with the new ones after the upgrade.

#### Removal of old raw recordings

On a package install, the daily cleanup (`/etc/cron.daily/bigbluebutton`) removes the raw files of a recording after `published_days` once every format in the recording `steps` is published. Before, it waited for every installed format, so a playback format that was installed but not in the steps kept every raw recording. A server that has such a format now removes the raw files of recordings published only in the formats of the steps; to keep them, add the format to the steps or raise `published_days`.

#### bbb-graphql-server unit

The unit `bbb-graphql-server@.service` now sets `HASURA_GRAPHQL_BBB_DATABASE_URL`, the database of the BigBlueButton source in Hasura's metadata. If you keep a copy of the unit in `/etc/systemd/system`, it hides the packaged one and the metadata is inconsistent after the upgrade: remove the copy, or set the variable in `/etc/bigbluebutton/bbb-graphql-server.env`. `bbb-conf --check` warns about it.

### Changes to events.xml

Recordings made with BigBlueButton 4.1 identify presentation pages by their page id. They are marked with `bbb_version="4.1.0"` on the `<recording>` element. The recording processing scripts read both forms, so recordings made with earlier versions are processed as before.

- `ConversionCompletedEvent`: new `pageIds` element, the comma-separated list of the page id of each page of the presentation, in page order.
- `PresentationPagesInsertedEvent` (new): recorded when pages are inserted into a presentation; its `pageIds` element lists every page of the presentation after the insert, in page order.
- `GotoSlideEvent`: the `id` element contains the page id; it was `<presentationName>/<pageNumber>`. The `slide` element is unchanged (0-based page number).
- `ResizeAndMoveSlideEvent`: the `id` element contains the page id; it was `<presentationName>/<pageNumber>`.
- `PublicChatEvent`: when the message has validated attachments, the new `attachments` element contains a JSON array of attachment metadata objects, each with `url` and `name` fields.
- Whiteboard events (`module="WHITEBOARD"`, for example `AddTldrawShapeEvent`, `DeleteTldrawShapeEvent` and `WhiteboardCursorMoveEvent`): the `whiteboardId` element contains the page id; it was `<presentationName>/<pageNumber>`. The `pageNumber` element is unchanged (0-based page number).

The presentation files of a recording are named by the page id instead of the 1-based page number:

| File | BigBlueButton 4.1 | Before |
| ---- | ----------------- | ------ |
| Slide image | `presentation/{presentationName}/svgs/slide{pageId}.svg` | `presentation/{presentationName}/svgs/slide{pageNumber}.svg` |
| Slide text | `presentation/{presentationName}/textfiles/slide-{pageId}.txt` | `presentation/{presentationName}/textfiles/slide-{pageNumber}.txt` |
| Thumbnail | `presentation/{presentationName}/thumbnails/thumb-{pageId}.png` | `presentation/{presentationName}/thumbnails/thumb-{pageNumber}.png` |

The keys of `presentation_text.json` follow the text file names (`slide-{pageId}`). See [Page ids in recordings](/development/recording#page-ids-in-recordings) for the details of each event.

#### Live captions

Recordings made with BigBlueButton 4.1 record live captions per caption segment, as the live captions store them. A segment is one utterance of a speaker, or one typed caption. [Captions in the events outline](/development/recording#captions) describes each attribute and how to rebuild the captions of a recording from the events.

- `CaptionUpdatedEvent` (new, module `CAPTION`): recorded for every update of a caption segment, with `captionId`, `userId`, `locale`, `captionType`, `text` and `isFinal`. `captionId` and `userId` together identify the segment. `text` holds the whole text of the segment at that update and replaces the text of the segment's previous update.
- Typed captions (`captionType` `TYPED`, for example from a caption plugin) are recorded too, as one `CaptionUpdatedEvent` per caption with `isFinal` `true`. They were not recorded before.
- `EditCaptionHistoryEvent` (module `CAPTION`) is no longer recorded. It held one shared text per language, edited by character position, without the speaker. Recordings made with earlier versions contain it and are processed as before.

### bbb-web properties changes

#### Value changed

- `disabledFeatures` accepts a new value: `layoutView` (removes the Layout view button; see [Hide participants without camera](#hide-participants-without-camera)).

#### Added

- `allowModsToRequestCameraShare` added (default `false`). When `true`, moderators may ask a participant to share their webcam; the participant accepts or declines.
- `defaultHideUsersWithoutCamera` added (default `false`). When `true`, meetings start with participants without a camera hidden from the webcam grid; per meeting it is the `hideUsersWithoutCamera` create parameter. See [Hide participants without camera](#hide-participants-without-camera).
- `fileUploadMeetingQuotaMb` added (default `100`). It sets the meeting file quota in MB and must be a positive integer.
- `fileUploadUserQuotaMb` added (default `25`). It sets the participant file quota in MB and must be a positive integer.

### bbb-apps-akka settings changes

- `apps.presentationInsertRequestTimeoutSec`, `apps.presentationInsertTransferTimeoutSec` and `apps.presentationInsertIdleTimeoutSec` added (default `30`, `300` and `180` seconds). The deadlines of the three stages of an insert of pages: from the upload token to the start of the file upload, from the start of the upload to the file accepted, and during the conversion without any progress. See [Limit the time an insert of pages may take](/administration/customize#limit-the-time-an-insert-of-pages-may-take).
- `transcript.words` and `transcript.lines` removed; nothing read them.

### Client settings (settings.yml) changes

These changes apply to the client configuration file (`/etc/bigbluebutton/bbb-html5.yml`, overriding the defaults in `settings.yml`).

#### Added

- `public.app.preFlight.enabled` (default `false`) - shows the pre-flight screen, where users set up their devices before they join. While enabled it supersedes `skipCheck`, `skipCheckOnJoin` and `autoJoin`. Per user: `userdata-bbb_pre_flight`. See [Set up devices before joining](#set-up-devices-before-joining).
- `public.chat.mentions.pickerLimit` (default `5`), `public.chat.mentions.pickerDebounceMs` (default `500`) and `public.chat.mentions.maxWords` (default `3`) - the mention list in the chat: how many participants it shows, the delay before a refined name is looked up, and how many words after the `@` still count as a name. See [Mention participants in the chat](#mention-participants-in-the-chat).
- `public.layout.layoutViewEnabled` (default `true`) - whether moderators and the presenter get the Layout view button to hide participants without camera. Per meeting: `disabledFeatures=layoutView`. See [Hide participants without camera](#hide-participants-without-camera).
- `public.presentation.insertPagesEnabled` (default `true`; absent counts as `false`) - allows the presenter to insert pages into the open presentation; bbb-apps-akka checks it on every request. See [Insert pages into a presentation](#insert-pages-into-a-presentation).
- `public.fileUpload.maxFileSizeKb` (default `5120`) - the maximum file size the client accepts before upload, in kilobytes.
- `public.fileUpload.maxConcurrentUploads` (default `2`) - the maximum number of uploads the client starts at the same time.
- `public.fileUpload.uploadTimeoutMs` (default `120000`) - the deadline in milliseconds for an active upload POST and its response body.
- `public.app.smartTriggers` (default `enabled: true`) - contextual hints driven by in-meeting activity; a hint only suggests an action. `enabled: false` turns all of them off, and each one has its own block:
  - `talkingWhileMuted` (default `enabled: true`) - tells users that they are talking while muted. Configurable via `speechThresholdDb` (dB) and `hideAfterMs` (ms the alert stays after the user stops speaking). Replaces `public.app.mutedAlert` (see [Deprecated](#deprecated)).
  - `speechNotTranscribed` (default `enabled: true`) - shows a warning when WebSpeech live captions are on and the user holds the floor but nothing is being transcribed (a likely wrong-microphone / noisy-environment signal). Configurable via `speechThresholdDb` (dB), `afterSpeakingSeconds` (s), `hideAfterMs` (ms; `0` = manual dismiss) and `helpLink` (empty hides the link). Replaces `public.app.audioCaptions.microphoneAlert` (see [Deprecated](#deprecated)).
- `public.media.audio.micActivitySampleInterval` (default `200`) - how often (ms) the microphone level is sampled for the features that listen to it, such as the smart triggers.

#### Deprecated

- `public.app.mutedAlert` and `public.app.audioCaptions.microphoneAlert`, replaced by `public.app.smartTriggers.talkingWhileMuted` and `public.app.smartTriggers.speechNotTranscribed`. The client still honors an override of the old keys, with a deprecation warning in its log, and it wins over the new keys while it is there: `enabled` keeps its name, `threshold` becomes `speechThresholdDb`, `duration` becomes `hideAfterMs`, `speakingThreshold` (ms) becomes `afterSpeakingSeconds` (s) and `helpLink` keeps its name. `interval` is not carried over: use `public.media.audio.micActivitySampleInterval`. Until moved, the old keys are reported as unknown keys: a warning by default, and a refused `bbb-apps-akka` start with `clientSettingsOverrideStrictValidation=true`. See [Validating client settings overrides](/administration/customize#validating-client-settings-overrides).

### Override file location changes

- bbb-export-annotations now reads its settings from `config/default.json`, then the override `/etc/bigbluebutton/bbb-export-annotations/production.json`, then environment variables. In 4.0 there was no override file: a change made in `/usr/local/bigbluebutton/bbb-export-annotations/config/settings.json` is replaced on the upgrade to 4.1, so make it again in `/etc/bigbluebutton/bbb-export-annotations/production.json`. (Development builds of 4.1 had the override at `/etc/bigbluebutton/bbb-export-annotations.json`; the package moves it.)

## Development

For information on developing in BigBlueButton, see [setting up a development environment for 4.1](/development/guide).

The build scripts for packaging 4.1 (using fpm) are located in the GitHub repository [here](https://github.com/bigbluebutton/bigbluebutton/tree/v4.1.x-release/build).

## Contribution

We welcome contributors to BigBlueButton 4.1!  The best ways to contribute at the current time are:

- Help localize BigBlueButton on the [Transifex project for BigBlueButton](https://www.transifex.com/bigbluebutton/)
- Try out [installing BigBlueButton 4.1](/administration/install) and see if you spot any issues.
- Help test a [4.1 pull request](https://github.com/bigbluebutton/bigbluebutton/pulls?q=is%3Aopen+is%3Apr+milestone%3A%22Release+4.1%22) in your development environment.
  <!-- TODO create a GitHub label for contributions-welcome and link here -->
