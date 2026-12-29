
![BigBlueButton 4.0 runs on Ubuntu 24.04](/img/40_BBB_header.png)

## Overview

BigBlueButton 4.0 offers users improved usability and increased engagement.

- **Usability** - making common functions (such as raising a hand) easier
- **Engagement** - giving the instructor more ways to engage students

The most visible change in 4.0 is a redesigned client interface built around a new navigation sidebar and an Apps Gallery. Under the hood, 4.0 moves to Ubuntu 24.04 and continues the modernization of the codebase that began in 3.0.

Here's a breakdown of what's new in 4.0.

### Usability

#### Redesigned navigation sidebar and Apps Gallery

The client's left-hand navigation has been redesigned into a dedicated navigation sidebar with a cleaner set of buttons (user list, chat, shared notes, timer, settings, and more), notification indicators, and a participant-count badge on the user list button.

Alongside it, a new **Apps Gallery** brings together apps such as Polls, Breakout Rooms, Timer, and Audio Captions — as well as plugins. Frequently used apps can be **pinned**, and pinned apps are persisted and cached across sessions. Recently added apps can be highlighted with a "new" ribbon. The gallery can be **searched**, switched between **list and grid views** (the choice is remembered, and mobile defaults to the list view), and pinned apps can be managed directly from the gallery.

<!-- TODO add screenshot of the new navigation sidebar and Apps Gallery -->

The number of apps that can be pinned is controlled by `public.app.appsGallery.maxPinnedApps` (default `3`), and which apps show the "new" label is controlled by `public.sidebarNavigation.appsToLabelAsNew` in `settings.yml`. Which built-in buttons appear in the sidebar, in which section, and in what order is controlled by `public.sidebarNavigation.buttons` (see the client-settings changes below). The sidebar navigation can be hidden per user with the join parameter `userdata-bbb_hide_sidebar_navigation`.

#### Search the user list

Moderators and viewers can now search the user list in real time. The search supports full-text and reverse matching and includes the current user in the results, and it also filters the **raised-hands** and **waiting-guest** sections. It can be toggled with `public.userList.searchBar.enabled` (default `true`), and the page size of the user list is configurable via `public.layout.usersPerUserListPage` (default `50`).

<!-- TODO add screenshot of the user list search -->

#### Redesigned timer

The timer received a new design and an improved input experience, including one-click **presets** and **quick-add buttons**. The available values are configurable in `settings.yml` (`public.timer.presets`, `public.timer.quickAddButtons`, `public.timer.maxHours`).

When timer music is enabled (`public.timer.music.enabled`, off by default), each participant can mute it for themselves with the speaker button next to the timer indicator, while the timer keeps running. The moderator can also turn the music on or off, or change the track, while the timer runs.

#### Redesigned guest management panel

Guest management now lives in a dedicated panel integrated with the user list. Moderators approving or denying guests in the waiting panel can use a new **"Remember Choice"** option to apply the same decision to subsequent join requests. The input for messaging the waiting room now gives visual send-state feedback so moderators can tell their message was delivered.

<!-- TODO add screenshot of the guest management panel -->

#### Redesigned permissions (lock viewers) modal

The "Lock viewers" / permissions modal was redesigned with a tabbed layout, and the toggle switches were replaced with checkboxes to make the "restrict" action clearer. The modal now warns about unsaved changes before closing. It also surfaces the new presenter policy described under [Request to Present](#request-to-present).

#### Mobile layout overhaul

The mobile experience received a major overhaul. Webcams on mobile are now paginated, with swipe gestures and a dots indicator to move between pages, and the default mobile camera grid was reduced to 6 visible cameras (`public.kurento.pagination.mobileGridSizes`). The navigation bar uses circular buttons with an aligned sidebar toggle, the actions bar was made more compact with a unified audio control, and the chat and meeting options menus render as compact popovers. Dialogs such as the request-unmute modal were adapted to small screens. On phones in landscape orientation, cameras and the presentation are arranged side by side.

<!-- TODO add screenshot of the mobile layout (portrait and landscape) -->

#### Automatic light/dark theme

The client now follows the operating system's light/dark preference (`prefers-color-scheme`) as the initial theme, and keeps following it while the user has not chosen a theme manually. The per-user "Dark mode" toggle and the `userdata-bbb_prefer_dark_theme` join parameter always take precedence over the detected system theme. The behavior is controlled by `public.app.darkTheme.autoDetectFromSystem` (default `true`).

#### Dedicated Audio settings tab

Audio settings moved into a dedicated **Audio** tab in the Settings modal, where each user picks how their microphone signal is processed before it is sent to other participants:

- **Advanced Filtering** - an optional WASM-based audio processor that runs on top of the microphone stream, isolating the foreground voice while retaining a minimal ambience. Two interchangeable backends are available, selected by the administrator via `public.media.audio.audioWasmProcessing.provider`: `bbba` (the default) and `workadventureDtln` (DTLN noise suppression as used by WorkAdventure). It is disabled by default and has to be made available by the administrator; see [Advanced Filtering (WASM audio processing)](/administration/customize#advanced-filtering-wasm-audio-processing) for configuration details.
- **Voice Isolation** (added in BigBlueButton 4.0.2) - the `bbba` backend of Advanced Filtering at full filtering intensity, which isolates the foreground voice and reduces background noise to the maximum extent. Ideal for extremely noisy environments. It is offered wherever Advanced Filtering is, as long as `bbba` is the selected backend.
- **Standard Filtering** (default) - the browser's built-in filters: auto gain control, echo cancellation, and noise suppression.
- **Original Audio** - no processing at all; the raw microphone signal is transmitted. Ideal for sharing music, singing, or instruments.

The mode pre-selected for a new user is controlled by `public.app.defaultSettings.audio.processingMode` (default `standard`). If it is set to `advanced` or `voiceIsolation` while WASM processing is unsupported by the browser or disabled server-side, the client falls back to `standard`, and `voiceIsolation` falls back to `advanced` with a backend other than `bbba`. The browser-level constraints applied in the standard mode are configurable under `public.media.audio.microphoneConstraints`. Since BigBlueButton 4.0.2 the administrator can set how strongly Advanced Filtering filters with `public.media.audio.audioWasmProcessing.intensity`; Voice Isolation always runs at full intensity.

Since BigBlueButton 4.0.1 a user's own pick is kept for the browser session and the current meeting only, so a new meeting or browser session starts again from the configured default (Advanced Filtering and Voice Isolation are still experimental, and are labelled as such in the tab). Set `public.app.audioFilterStorage` to `local` to have the pick follow `public.app.userSettingsStorage` like the other settings.

<!-- TODO add screenshot of the Audio settings tab -->

#### Wrong-microphone alert for live captions

When browser-based (WebSpeech) live captions are enabled and a user holds the audio floor but no transcription is produced for a short while, BigBlueButton now shows a toast suggesting the wrong microphone may be selected or the environment is too noisy. The alert can optionally link to a knowledge-base article and is configurable via `public.app.audioCaptions.microphoneAlert` in `settings.yml`.

<!-- TODO add screenshot of the wrong-microphone caption alert -->

#### Live captions transcribed on the user's device

With browser-based (WebSpeech) live captions, where the speech is transcribed is up to the browser: Chrome sends the audio to Google's speech recognition servers unless the language pack is already installed on the computer. Since BigBlueButton 4.0.1, `public.app.audioCaptions.speechProcessing` lets the administrator decide instead:

- `cloud` (default) - the browser decides, as before.
- `local` - the browser always transcribes on the user's device and never sends the audio to a speech recognition service. The language pack (a few hundred MB) is downloaded when the user confirms joining audio with that transcription language, and the audio settings stay open until it finishes. Only the languages the browser can transcribe on the device are offered, and browsers without on-device speech recognition (Chrome has it from version 139, on desktop) show live captions as unsupported.
- `auto` - as `local`, but a language the browser cannot transcribe on the device is still offered and transcribed as with `cloud`; a line under the transcription language tells the user that the audio may be sent to the browser's speech recognition service.

Only the transcribed text reaches BigBlueButton, whatever the setting. See [Where the speech is transcribed](/administration/customize#where-the-speech-is-transcribed).

#### Whiteboard: scroll to pan, Ctrl+scroll to zoom

Scrolling the mouse wheel over the whiteboard now pans the presentation, and holding `Ctrl` (`Cmd` on macOS) while scrolling zooms in and out - matching the navigation model of most design tools.

This is configurable: set `public.whiteboard.wheelZoomRequiresCtrl` to `false` to restore the BigBlueButton 3.0 behavior, where the wheel zooms directly and no modifier key is involved.

#### Keyboard shortcuts in button tooltips

Added in BigBlueButton 4.0.5. The tooltip of a button that has a keyboard shortcut now shows it, for example "Mute (Alt + M)", so users can find the shortcuts without opening the shortcuts list in Settings. This covers the mute, join audio, leave audio, media area, raise hand, leave meeting and options buttons, and the user list and public chat buttons of the navigation sidebar. The modifier keys shown are the ones the user's browser and operating system use: `Alt` in Chrome and Edge, `Alt + Shift` in Firefox, `Control + Option` on macOS (shown as `⌃ ⌥`) and `Control + Alt` on iOS. With push-to-talk enabled, the mute button's tooltip also shows the `M` hint on a second line. Screen readers get the shortcut from the button's `aria-keyshortcuts` attribute; a tooltip that only repeats the button's name and shortcut is not announced as its description.

The shortcut is not shown on mobile devices, for a shortcut disabled through `userdata-bbb_shortcuts`, or in a browser whose modifier keys are not known. Set `public.app.showShortcutsInTooltips` to `false` to turn the hints off for every user, or pass `userdata-bbb_show_shortcuts_in_tooltips=false` on the join URL to turn them off for one user.

#### Visible countdown before leaving an ended session

Added in BigBlueButton 4.0.9. The screen shown when a session ends for a user, and the message shown to a guest a moderator denied, used to send the user to the home page (or close an ended breakout room's tab) after 20 and 15 seconds without saying so. Both screens now show the countdown and a "Stay on this page" button that stops it for good, so users who read slowly, use a screen reader or move the pointer slowly do not lose the message. After stopping it, the meeting ended screen keeps the reason the session ended, the Learning Analytics Dashboard button for moderators and the OK button, and the guest denied screen keeps a "Go to the home screen" button. In a breakout room, the OK button that closes the tab is now offered even when the logout URL is not. The stay button gets the keyboard focus when the screen opens, and screen readers read the countdown with it.

The delays did not change: `public.app.timeoutBeforeRedirectOnMeetingEnd` still defaults to `20000` milliseconds, and setting it to `null` still turns the automatic redirect off. The 15 seconds of the guest denied screen are fixed.

### Engagement

#### Request to Present

Viewers can now actively **request the presenter role** instead of waiting for a moderator to assign it. When a viewer requests to present, moderators see the request and can approve or deny it; the requesting viewer sees a waiting state and a notification if the request is denied.

This behavior is governed by a new presenter policy, configurable per meeting via the `lockSettingsPresenterPolicy` create parameter and the server default `lockSettingsPresenterPolicy` in bbb-web's properties. The accepted values are:

- `moderatorOnly` - only moderators can assign the presenter.
- `requireApproval` (default) - viewers can request to present, and a moderator must approve.
- `freeForAll` - viewers can take the presenter role without approval.

<!-- TODO add screenshot of the Request to Present flow -->

#### Pinned chat messages

Moderators can now **pin a chat message** so it stays prominently visible to everyone in the meeting. Pinning is exposed through the chat message toolbar (the new `pin` option in `public.chat.toolbar`) and can be disabled per meeting with the `pinChatMessage` value of `disabledFeatures`.

<!-- TODO add screenshot of a pinned chat message -->

#### Ask for consent before unmuting

When `allowModsToUnmuteUsers` is enabled, BigBlueButton 4.0 can optionally ask the participant for **consent before a moderator unmutes them**. With the new `requireUserConsentBeforeUnmuting` option set to `true`, a consent dialog is shown to the user instead of the microphone being unmuted directly. The default (`false`) preserves the legacy behavior. This can be set server-wide in bbb-web's properties or per meeting on the `create` call.

#### Multi-Functional Mode (auxiliary sidebar)

A new **Multi-Functional Mode** adds an auxiliary sidebar content panel, allowing a second panel to be open alongside the primary one (for example, chat and the user list at the same time). It is disabled by default and enabled with `public.multiFunctionalMode.enabled` in `settings.yml`, and it can be disabled per meeting with the `multiFunctionalMode` value of `disabledFeatures`.

#### Disable lock settings per meeting

Added in BigBlueButton 4.0.5. Lock settings can be turned off for a meeting with the new `lockSettings` value of `disabledFeatures`. No viewer restriction then applies in the meeting or in its breakout rooms:

- The `lockSettings*` create parameters, `webcamsOnlyForModerator` and their defaults in `bbb-web.properties` are ignored. Viewers join unlocked, `webcamsOnlyForModerator` is off and `lockSettingsPresenterPolicy` stays at `requireApproval`.
- The "Permissions and Policies" dialog keeps only its "Guest Policy" tab. The "Participant Permissions" and "Presentation Policy" tabs are removed, and so is the "Propagate the current lock settings" option for breakout rooms.
- The server ignores requests to change the lock settings, to lock or unlock a user and to switch `webcamsOnlyForModerator`.

Moderators can still lock the public chat for a single user from the user list.

#### Larger emoji-only chat messages (jumbomoji)

A chat message that contains only emoji (up to three emoji, whitespace ignored) is now rendered at a larger font size — matching the "jumbomoji" behavior familiar from popular messengers. Messages with any accompanying text keep the normal size.

<!-- TODO add screenshot of a jumbomoji chat message -->

#### Learning Dashboard for breakout rooms

The Learning Dashboard is no longer disabled in breakout rooms: each breakout gets its own dashboard, tracking activity the same way the parent meeting does (an inherited `disabledFeatures=learningDashboard` still turns it off). A breakout's dashboard data is also kept until the *parent* meeting ends - previously cleanup was anchored to the breakout's own end - so instructors can review breakout activity for as long as the main room is running (plus `learningDashboardCleanupDelayInMinutes`).

#### Equations and diagrams in shared notes

Added in BigBlueButton 4.0.2. Shared notes can now hold **LaTeX equations** and **Mermaid diagrams**. Type `/` and pick *Block Equation*, *Inline Equation* or *Diagram* (or convert a block from the block type menu), then edit the source in the popup that opens; equations are typeset with KaTeX and diagrams drawn with Mermaid, live for every participant.

In the exports and in the recording's notes, equations keep their LaTeX source: they are rendered in the HTML and PDF exports and written as `$...$` and `$$...$$` in the Markdown export. Diagrams are exported as their Mermaid source in a code block. Markdown imported into the notes, or passed in `sharedNotesInitialContentMarkdown`, turns ` ```mermaid ` fences into diagrams; `$$` blocks stay as text.

<!-- ### Analytics -->

### Behind the scenes

#### Client re-architecture and TypeScript migration

The client UI continued its migration to TypeScript, and large parts of the navigation, sidebar, and actions bar were rebuilt. The old "Action Button Dropdown" was replaced by a new **Media Area** component in the actions bar, and a new icon library was introduced.

#### Bot user support

The client now has first-class handling for **bot users** (joined with `bot=true`). Bots are excluded from the grid layout and screenshare UI, can be given a dedicated user-list label, and skip the logout-URL redirection when the meeting ends.

#### Server messages internationalized on the frontend

Strings that were previously emitted as English constants from the server (Akka) — for example some chat/notification messages — are now resolved to i18n keys on the frontend, improving localization coverage.

### Media

:::warning[Breaking change in 4.0.0: dial-in callers bypass the guest lobby]
Since BigBlueButton 4.0.0, phone dial-in callers on the LiveKit audio bridge (the
default) do not go through the guest lobby. This is true even when the guest policy is
`ASK_MODERATOR`: the caller joins the meeting right after entering the conference PIN,
and moderators cannot approve or deny them first. The FreeSWITCH audio bridge, the
default in 3.0 and earlier, holds dial-in callers in the lobby, like web guests.

If your deployment relies on the guest lobby to control who joins by phone, use the
FreeSWITCH audio bridge for those meetings. Set `audioBridge=bbb-webrtc-sfu` as a
`/create` parameter, or server-wide in `/etc/bigbluebutton/bbb-web.properties`, and set
up dial-in with the [FreeSWITCH steps](/administration/customize#add-a-phone-number-to-the-conference-bridge),
as in 3.0. See [issue 26282](https://github.com/bigbluebutton/bigbluebutton/issues/26282)
for guest lobby support on the LiveKit bridge.
:::

#### LiveKit is the default media framework

BigBlueButton 4.0 uses [LiveKit](https://livekit.io/) as the default media framework
for audio, camera video, and screen sharing. The previous mediasoup/bbb-webrtc-sfu
stack (and FreeSWITCH for audio) stays installed and fully supported as an
alternative bridge. For an in-depth overview of this initiative, please refer to
[issue 21059](https://github.com/bigbluebutton/bigbluebutton/issues/21059).

The bbb-livekit package (livekit-server and livekit-sip) is installed by default and
the LiveKit module in bbb-webrtc-sfu is enabled out of the box.

When using BigBlueButton via the [cluster proxy](/administration/cluster-proxy)
configuration, set the LiveKit endpoint URL in bbb-html5.yml's
`public.media.livekit.url`. See the
[cluster proxy docs](/administration/cluster-proxy.md#bigbluebutton-servers) for details.

We also *strongly recommend* setting up network interface filtering in LiveKit.
While optional, this speeds up negotation times and works around an issue with the latest
LiveKit versions that might cause CPU spikes if there's no filtering in place.
To set up network interface filtering:
1. Gather relevant network interfaces names to be used for media communication.
For most setups, the default network interface is enough. See the `route` command
to find it (`Destination: default`). If any other network interfaces are needed,
make note of them.
2. Set the following in `/etc/bigbluebutton/livekit.yaml`:
```yaml
rtc:
  interfaces:
    includes:
      - <network_interface_name_1>
      - <any_other_network_interface_name>
```
3. Restart livekit-server: `$ sudo systemctl restart livekit-server`

Each media type defaults to `livekit` and can be pointed at the legacy stack
instead, per meeting or server-wide:
- Per meeting: set any of the following meeting `/create` parameters
  - `audioBridge=bbb-webrtc-sfu`
  - `cameraBridge=bbb-webrtc-sfu`
  - `screenShareBridge=bbb-webrtc-sfu`
- Server-wide: set any of the following properties in `/etc/bigbluebutton/bbb-web.properties`
  - `audioBridge=bbb-webrtc-sfu`
  - `cameraBridge=bbb-webrtc-sfu`
  - `screenShareBridge=bbb-webrtc-sfu`

Those parameters do *not* need to be set concurrently. The legacy framework can be
used for audio only, for example, while keeping LiveKit for camera and screen
sharing by setting just `audioBridge=bbb-webrtc-sfu`.

As of BigBlueButton v3.0.7, recording is enabled by default for LiveKit sessions
via the bbb-webrtc-recorder application. If `livekit/egress` was previously
installed in a server, any steps done to enable it should be reverted. Refer to
the [previous installations steps](https://github.com/bigbluebutton/bigbluebutton/blob/6eab874ffa8d0e82453dad3b06621dea16e15e6d/docs/docs/new-features.md?plain=1#L209-L237).

Listening into a breakout room from the parent meeting is now supported on the
LiveKit bridge, at feature parity with the FreeSWITCH/mediasoup transfer flow.
A moderator using the breakout panel's listen action is switched into the
breakout's audio - mute/unmute applies to the breakout while listening - and gets
a persistent toast naming the room, with a "Return to main room" button. Under
the hood this is built on a new membership-based LiveKit token model, which also
brings automatic token refresh for long-running sessions.

We encourage users to provide feedback via our GitHub issue tracker or the mailing
lists.

#### Last-N audio for the LiveKit bridge (experimental)

Added in BigBlueButton 4.0.1 and off by default. On the LiveKit audio bridge every client receives the microphone of every unmuted user, so a meeting with many open microphones means as many audio tracks per client and a renegotiation for each one. With `public.media.livekit.selectiveSubscription.lastN.enabled: true`, each client instead ranks the microphones by who is speaking, the presenter, pinned users, recent speech and moderators, plays at most `audibleSize` of them (default `3`) and keeps `standbySize` (default `12`) subscribed but paused, so a new speaker is switched in without a renegotiation. A microphone that has just been unmuted counts as speaking, so its first words are not lost, but it gives way to a user heard talking. Viewers who cannot see the user list because of the lock settings are not told about other users' voice activity, so their client keeps every microphone subscribed. When enabled, Last-N replaces `audioSubscriptionPoolSize`.

#### LiveKit checks in bbb-conf

Added in BigBlueButton 4.0.5. `bbb-conf --check` now checks LiveKit, and so do `bbb-conf --restart` and `bbb-conf --clean` once BigBlueButton has started. It reports when livekit-server fails its health check, when LiveKit's address settings in `/etc/bigbluebutton/livekit.yaml` keep other components or outside clients from reaching it (for example on a server behind NAT), when its interface filter (`rtc.interfaces.includes`) leaves out the interface the server reaches the internet through or the one that holds the address mediasoup and FreeSWITCH announce, and when the copy of the LiveKit API key held by bbb-webrtc-sfu, bbb-webrtc-recorder or livekit-sip differs from `livekit.yaml`. bbb-webrtc-recorder now also checks its own connection to LiveKit when it starts and every 5 minutes. See [LiveKit](/support/troubleshooting#livekit) in the troubleshooting guide for what each warning means and how to fix it.


### Upgraded components

Under the hood, BigBlueButton 4.0 installs on Ubuntu 24.04 64-bit, and the following key components have been upgraded
- Java 21 (OpenJDK)
- Grails 8.0.0
- Gradle 9.8.1
- Groovy 5.1.3
- Spring Framework 7.0.11
- Spring Boot 4.1.1
- Tomcat (embedded) 11.0.29

For full details on what is new in BigBlueButton 4.0, see the release notes.


Recent releases:

- [4.0.8](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.8)
- [4.0.7](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.7)
- [4.0.6](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.6)
- [4.0.5](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.5)
- [4.0.4](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.4)
- [4.0.3](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.3)
- [4.0.2](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.2)
- [4.0.1](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.1)
- [4.0.0](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0)
- [4.0.0-rc.5](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-rc.5)
- [4.0.0-rc.4](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-rc.4)
- [4.0.0-rc.3](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-rc.3)
- [4.0.0-rc.2](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-rc.2)
- [4.0.0-rc.1](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-rc.1)
- [4.0.0-beta.5](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-beta.5)
- [4.0.0-beta.4](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-beta.4)
- [4.0.0-beta.3](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v4.0.0-beta.3)
- [3.1.0-beta.2](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v3.1.0-beta.2)
- [3.1.0-beta.1](https://github.com/bigbluebutton/bigbluebutton/releases/tag/v3.1.0-beta.1)

### Other notable changes

#### Node.js 24 runtime

BigBlueButton 4.0 runs its Node.js components (`bbb-html5` build, `bbb-graphql-actions`, `bbb-shared-notes-server`, `bbb-export-annotations`, `bbb-webhooks`, `bbb-webrtc-sfu`, `bbb-transcription-controller`) on Node.js 24, the Active LTS line maintained until April 2028. `bbb-install.sh` installs it from NodeSource, and the packages declare a dependency on `nodejs (>= 24) (<< 25)`.

#### Security response headers from bbb-web

With the move to Grails 8, bbb-web adds four browser security headers to every response it sends:

- `X-Frame-Options: SAMEORIGIN`
- `X-Content-Type-Options: nosniff`
- `Referrer-Policy: strict-origin-when-cross-origin`
- `X-XSS-Protection: 0`

Joining a meeting is not affected, including from an LMS or any other site that embeds BigBlueButton in a frame: the `join` call answers with a redirect, and the client, slides and recordings are served by nginx, which does not add these headers. What changes is that a page rendered by bbb-web itself, such as an API response, is no longer displayed inside a frame on another site.

To turn a header off, set its `enabled` property to `false` in `/etc/bigbluebutton/bbb-web.properties` and restart bbb-web (`sudo systemctl restart bbb-web`). For example, to allow bbb-web's own pages in frames on other sites again:

```properties
grails.security.headers.frame-options.enabled=false
```

The other three headers are controlled by `grails.security.headers.content-type-options.enabled`, `grails.security.headers.referrer-policy.enabled` and `grails.security.headers.xss-protection.enabled`. `grails.security.headers.enabled=false` turns all four off.

#### Other bbb-web response changes on Grails 8

- A request for a URL under `/bigbluebutton/` that no API call handles is still answered with 404, but the body is JSON instead of the XML `<Map>` document Grails 7 produced.
- Without a CORS configuration (the default; the cluster-proxy setup configures one), a cross-origin preflight request is answered with 200 and no `Access-Control-*` headers instead of 403, and responses no longer carry `Vary: Origin`. Neither version grants cross-origin access.
- A request with more than 10000 parameters is answered with an HTTP 500 page by the embedded Tomcat; Tomcat 10.1 ignored the parameters beyond the limit.
- Sent directly to port 8090 (nginx answers 413 for bodies above 1 MB before that), a form POST larger than Tomcat's 2 MB limit is answered with an HTTP 500 page instead of an API error.
- If a `systemd` override of `bbb-web.service` replaces `ExecStart`, update it to launch with `-cp .` as the packaged unit does. With the previous classpath (`-cp WEB-INF/lib/*:/:WEB-INF/classes/:.`) bbb-web on Grails 8 never finishes starting and nginx answers 502.

#### Promoted BlockNote shared notes as default

In BigBlueButton 4.0.0-beta.4 we replaced the default choice for Shared Notes component from `bbb-etherpad` (i.e. Etherpad) to `bbb-shared-notes-server` (i.e. BlockNote). `bbb-shared-notes-server` is a required package, installed by default.

Etherpad (`bbb-etherpad` and `bbb-pads` packages) is not part of the default installation of BigBlueButton 4.0, and its support was dropped within the 4.0 lifecycle; see [Removed Etherpad](#removed-etherpad).

#### Removed Etherpad

BigBlueButton 4.0 removes Etherpad entirely. Shared notes always use BlockNote (`bbb-shared-notes-server`).

- The `bbb-etherpad` and `bbb-pads` packages are no longer built or published.
- Upgrading a 4.0 pre-release server (beta or release candidate) that had them installed removes both packages and cleans up what they left behind: the Etherpad files and generated API key, the `etherpad` system user, the `/etc/bigbluebutton/etherpad.json` and `/etc/bigbluebutton/bbb-pads.json` overrides, the `public.pads` entry in `/etc/bigbluebutton/bbb-html5.yml`, and the pads and authors Etherpad stored in Redis (keys starting with `pad:`, `sessionstorage:`, `globalAuthor:`, `token2author:`, `pad2readonly:`, `readonly2pad:` and `ueberDB:`). Pads stored in Etherpad are not migrated.
  - Etherpad's group and session keys are left in Redis (`groups`, `group:*`, `group2sessions:*`, `author2sessions:*`, `session:*`, `mapper2group:*` and `mapper2author:*`): these prefixes are too generic to delete safely on a Redis instance that other applications may share. Nothing reads them anymore; remove them by hand if you need to.
  - Use `apt full-upgrade` (or `dist-upgrade`). `apt upgrade` never removes packages, and because the `bigbluebutton` package depends on the exact version of every BigBlueButton package, it then holds back the whole BigBlueButton upgrade, not only the Etherpad removal. To remove Etherpad before upgrading, run `$ sudo apt purge bbb-etherpad bbb-pads`.
- The `sharedNotesEditor` `/create` parameter and the `sharedNotesEditor` property in `bbb-web.properties` are ignored; every meeting gets BlockNote shared notes. If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, remove its `<property name="sharedNotesEditor" .../>` entry; see [bbb-web properties changes](#bbb-web-properties-changes).
- The Etherpad-only parts of the GraphQL API were removed: the `sharedNotesEditor` field of `sharedNotes`, the `isEtherpadSharedNotes` field of `meeting.componentsFlags`, the `sharedNotesSession` field of `user_current`, the `sharedNotes_session` and `sharedNotes_diff` types (with their queries and subscriptions) and the `sharedNotesCreateSession` mutation. Plugins or integrations that still request any of them get a GraphQL validation error and should drop them.
- The recording scripts no longer read `notes_endpoint` (the Etherpad export endpoint) from `bigbluebutton.yml`, and `etherpad` is no longer a valid entry in `notes_formats`. Remove both from `/etc/bigbluebutton/recording/recording.yml` if you set them there. The notes are exported from `bn_notes_endpoint`, which now defaults to `http://127.0.0.1:8787/loopback/api/documents`. If you override `bn_notes_endpoint` in `recording.yml`, change its path to `/loopback/api/documents`. The previous `/api/documents` path no longer answers the recording scripts, so recordings would be archived without their shared notes.
- Recordings made with Etherpad keep the notes they already archived, including when they are rebuilt with `bbb-record --rebuild` (a rebuild reprocesses the archived raw files and does not archive again). Only running the archive step again for such a recording would fail to fetch its notes: the step logs a warning, writes the `notes/export_failed` marker and continues without shared notes.


#### New optional package: bbb-coturn

BigBlueButton 4.0 adds `bbb-coturn`, a BigBlueButton build of the [coturn](https://github.com/coturn/coturn) TURN/STUN server. Ubuntu 24.04 only ships coturn 4.6.1; `bbb-coturn` packages coturn 4.16.0.

It is an **optional** package — it is not a dependency of the `bigbluebutton` meta-package and is not installed by default. Install it with

`$ sudo apt install bbb-coturn`

`bbb-coturn` is a drop-in replacement for the distro `coturn` package: it declares `Provides`/`Conflicts`/`Replaces` on `coturn` (so apt swaps one for the other) and keeps the same paths — `/usr/bin/turnserver`, the `/etc/turnserver.conf` config file, and a `coturn.service` systemd unit. Existing systemd drop-ins under `/etc/systemd/system/coturn.service.d/` continue to apply.

Unlike the distro package, `bbb-coturn` does **not** enable or start the service on install. The shipped `/etc/turnserver.conf` is the stock upstream example with every option commented out, and coturn's default in that state is anonymous access — starting it before a real configuration is written would expose an open relay. Once you have configured `/etc/turnserver.conf`, start it with

`$ sudo systemctl enable --now coturn`

See [Turn Server Configuration](/administration/turn-server) for the full configuration.


#### New optional package: bbb-playback-presentation-legacy

The players for recordings made with BigBlueButton 0.81 and 0.9 (served under `/playback/presentation/0.81/` and `/playback/presentation/0.9.0/`) moved out of `bbb-playback-presentation` into the new `bbb-playback-presentation-legacy` package, together with the redirect from the unversioned `/playback/presentation/playback.html` link. Recordings made by any current version use the 2.3 player from `bbb-playback`, so a default install no longer ships the old players, and links to them answer 404.

It is an **optional** package, not a dependency of the `bigbluebutton` meta-package. If you migrated recordings from those versions and still need to play them, install it with

`$ sudo apt install bbb-playback-presentation-legacy`

See [Play recordings made with BigBlueButton 0.81 or 0.9](/administration/customize#play-recordings-made-with-bigbluebutton-081-or-09) for details.


#### New API call: getRecordingProcessingInfo

Added in BigBlueButton 4.0.5. A server can be taken out of service only once every recording on it has finished processing, or the raw data of the rest is lost. The new [getRecordingProcessingInfo](/development/api#get-post-getrecordingprocessinginfo) API call tells whether the server still has recordings queued, running or failed in the recording pipeline, how long the oldest queued work has waited and how long the oldest running step has run, so that a script can drain a server, for example one taken out of a Scalelite pool, without a shell on it.

#### Rebuild a single recording format

Added in BigBlueButton 4.0.5. `bbb-record` takes a new `--format` option that limits an action to one playback format and leaves every other format's output alone. With `--rebuild` or `--rebuildall` it processes and publishes only that format, which saves a full rebuild when a single format failed or when testing changes to one format's scripts. With `--republish` it only publishes the format again from its existing processed files; the processing scripts do not run, so a change to them needs `--rebuild`:

```bash
$ sudo bbb-record --rebuild <recording_id> --format video
```

The format has to be enabled in the recording steps, not only installed; `bbb-record --list-workflows` shows both. See [Rebuild a single recording format](/development/recording#rebuild-a-single-recording-format).

#### Recordings archived by their own worker

Added in BigBlueButton 4.0.5. Archiving a meeting's recording moved from `bbb-rap-resque-worker` to a new `bbb-rap-archive-worker` service, so a meeting is archived as soon as it ends instead of waiting for the recordings already being processed. `bbb-rap-resque-worker` still processes and publishes the recordings and keeps meeting events. The upgrade enables the new service and starts it if `bbb-rap-resque-worker` is running; `bbb-conf --status` and `bbb-record --list` show both.

Two things follow for servers with customized recording workers:

- A cron job that stops `bbb-rap-resque-worker` to [restrict the processing hours](/administration/customize#change-processing-time) no longer holds back archiving.
- Raise `COUNT` on `bbb-rap-resque-worker` only, as described in [Increase the number of recording workers](/administration/customize#increase-the-number-of-recording-workers). `bbb-rap-archive-worker` must keep a single worker, because two archives of the same meeting must not run at the same time.

#### Prometheus metrics from bbb-graphql-server

Added in BigBlueButton 4.0.5. bbb-graphql-server (Hasura) now serves Prometheus metrics at `GET /v1/metrics`. The endpoint requires the header `Authorization: Bearer <secret>`, with the secret the package generates on install in `/etc/default/bbb-graphql-server-metrics-secret` (readable by root only, as `HASURA_GRAPHQL_METRICS_SECRET`). Without that file every request is refused. Each `bbb-graphql-server@` instance serves its own metrics on its port, `8085` by default, so query it from the server itself, for example:

```bash
$ SECRET=$(sudo sed -n 's/^HASURA_GRAPHQL_METRICS_SECRET=//p' /etc/default/bbb-graphql-server-metrics-secret)
$ curl -s -H "Authorization: Bearer $SECRET" http://127.0.0.1:8085/v1/metrics
```

The secret can be changed at any time in that file; restart BigBlueButton afterwards.

#### Speaker notes of uploaded presentations

Added in BigBlueButton 4.0.8 and off by default. In a meeting created with `extractPresentationSpeakerNotes=true`, the LibreOffice run that converts an uploaded PowerPoint (`.ppt`, `.pptx`) or OpenDocument (`.odp`) presentation to PDF also saves the speaker notes of each visible slide, as plain text and with their formatting (lists, bold, italic, underline, strikethrough, superscript, subscript, text color and highlight), and the title of the slide. The current presenter and the moderators of the meeting can read them through the new GraphQL type `pres_page_speakerNotes` (fields `speakerNotes`, `speakerNotesJson` and `slideTitle`). The bundled client does not display the notes; they are there for plugins and other integrations.

The `create` parameter takes its default from the new bbb-web property of the same name (`false`), which can be overridden in `/etc/bigbluebutton/bbb-web.properties`, and breakout rooms inherit the value of their parent meeting. The notes are saved by the default local conversion (`convert-local.sh`) only, and they never hold back the slides: when they cannot be read, or reading them takes longer than half of `officeToPdfConversionTimeout`, the presentation is converted without them. In a meeting with extraction on, bbb-web calls the conversion script (`presOfficeConversionExec`) with a fifth argument for these file types, the directory to save the notes in. A script that only creates the PDF, such as `convert-remote.sh`, ignores it; if you use a conversion script of your own, make sure it accepts the extra argument. See [Enable the extraction of presentation speaker notes](/administration/customize#enable-the-extraction-of-presentation-speaker-notes).

#### New administration tool: bbbctl

The `bbb-config` package now ships [bbbctl](https://github.com/defnull/bbbctl) (v0.5.1), a community-maintained command-line tool by [@defnull](https://github.com/defnull) for interacting with a BigBlueButton server from the shell. Installed as `/usr/bin/bbbctl`, it talks to the server's own API and lets administrators list, inspect, and end meetings and work with recordings without crafting signed API calls by hand. Thank you for developing it, defnull!


#### Configurable whiteboard annotation types

BigBlueButton 4.0.2 adds a new configuration property for the bbb-apps-akka package under `whiteboard` called `allowedAnnotationTypes`. It lists the whiteboard shape types the server accepts, stores and broadcasts; annotations of any other type are discarded. The default covers the shape types the bundled client can produce, so no action is needed unless you run a customized client or a plugin that contributes its own shape type — in which case add that type to the list in `/etc/bigbluebutton/bbb-apps-akka.conf` and restart BigBlueButton. A configured list replaces the default rather than extending it. See [Change which whiteboard shape types the server accepts](/administration/customize#change-which-whiteboard-shape-types-the-server-accepts).

Two related behaviour changes ship with it. The server now rejects the `video` shape type, which the HTML5 client still permits, so a video inserted on the whiteboard is drawn for its author but not shared or recorded. And annotations carrying a link that is not an `http://` or `https://` URL are rejected; the whiteboard's own link editor only ever produces `https://` URLs, so this does not affect normal use.


#### Plugin SDK 1.0 pre-release

The HTML5 client now uses `bigbluebutton-html-plugin-sdk` `1.0.0-beta.4` (`1.0.0-beta.3` until BigBlueButton 4.0.7), and `html5PluginSdkVersion` defaults to the same value. This is a breaking change for plugins: a pre-release SDK only satisfies a `requiredSdkVersion` range that names a `1.0.0` pre-release, so manifests declaring `0.x` ranges such as `^0.1.26` or `~0.0.77` are rejected and each meeting records a plugin load failure in `bbb-apps-akka`.

Plugin authors should publish manifests with a range that names the pre-release, for example `^1.0.0-beta.1`, which also accepts the final `1.0.0` and later `1.x` releases. To keep one manifest loading on 4.0 pre-releases up to 4.0.0-rc.4, which run the `0.1.x` SDK, add the `0.1.x` range: `^0.1.5 || ^1.0.0-beta.1`. Update the manifests of the plugins you deploy before, or together with, the upgrade. See [SDK version compatibility](/plugins#sdk-version-compatibility).

If you set `html5PluginSdkVersion` in `/etc/bigbluebutton/bbb-web.properties`, remove it or update it to `1.0.0-beta.4`. An override keeps manifests being validated against an SDK version different from the one the client actually runs.

BigBlueButton 4.0.8 moved the SDK from `1.0.0-beta.3` to `1.0.0-beta.4`. A manifest range that names an earlier `1.0.0` pre-release, such as `^1.0.0-beta.1`, accepts it, so such manifests need no change. A manifest that requires exactly `1.0.0-beta.3` has to be updated, and one that requires `^1.0.0-beta.4` does not load on BigBlueButton 4.0.7 or earlier.

#### Static CSS classes for custom styles

Added in BigBlueButton 4.0.1. The class names the client generates for its components change from build to build, so a custom stylesheet or a theme plugin had to find elements by their `data-test` attributes and their position in the page. Key components now also carry fixed class names with a `bbb-` prefix: `bbb-<block>` for a component (`bbb-navigation`, `bbb-avatar`), `bbb-<block>__<element>` for a part of it (`bbb-navigation__item`, `bbb-chat-message__time`) and `bbb-<block>--<state>` for a state (`bbb-avatar--presenter`, `bbb-mute-toggle--muted`). They cover the navigation sidebar, the sidebar panels, chat, the user list, buttons, the actions bar and nav bar, the talking indicator, the presentation and webcams. BigBlueButton 4.0.5 adds classes for the raised hands list, action buttons, menus and their items, the modal close button, the media sharing panel and presentation uploader, the pinned chat message, chat message reactions, the chat reply preview, the camera page controls, the auxiliary sidebar panel of Multi-Functional Mode, and the poll panel. See [Static CSS classes for client elements](/administration/customize#static-css-classes-for-client-elements). Since BigBlueButton 4.0.8 the client also exposes its theme: the document element carries `data-bbb-theme` (`light` or `dark`), and an element marked with `data-ignore-dark-theme-inline` keeps its inline styles in the dark theme. See [Following the client theme](/plugins#following-the-client-theme).

#### Removing deprecated layout options

The layout system has been simplified to use a single unified layout. The following layouts have been removed: `CUSTOM_LAYOUT`, `SMART_LAYOUT`, `PRESENTATION_FOCUS`, and `VIDEO_FOCUS`. The default layout is now `UNIFIED_LAYOUT`.

The layout selection modal and the push layout button have also been removed. The `showPushLayoutButton`, `showPushLayoutToggle`, and `enableDeprecatedLayoutSelection` settings are no longer available.

The `layouts` option has been removed from `disabledFeatures`.

#### Removed REST endpoint

The deprecated REST endpoint `/api/rest/clientSettings` has been removed. Client settings are now served through the GraphQL stack. Any integration that fetched client settings from that endpoint should be updated.

#### Other removed configuration

- `public.stats.log` was removed and replaced by `public.stats.logMediaStats` (see [Client settings (settings.yml) changes](#client-settings-settingsyml-changes)).
- `captions` is no longer a valid `disabledFeatures` value. It has had no effect since BBB 3.0, when typed captions moved to a plugin. Use `liveTranscription` to disable automatic transcription.

### Changes to events.xml


### bbb-web properties changes

#### Removed

- `allowDuplicateExtUserid` is no longer recognized. Use `maxUserConcurrentAccesses` instead.
- `lockSettingsDisableNote` is no longer recognized; use `lockSettingsDisableNotes` instead. The singular property was renamed in BBB 2.5.
- `clientLogoutTimerInMinutes` was removed. It was never consumed by the HTML5 client; its last reader, the `/enter` endpoint, was removed before BBB 4.0.
  - If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, also remove the `<property name="clientLogoutTimerInMinutes" .../>` entry - bbb-web will fail to start (`NotWritablePropertyException`) otherwise. The `bbb-conf --check` retired-property warning only scans `/etc/bigbluebutton/bbb-web.properties`, not `resources.xml`.
- `enteredUsersTimeout` was removed. It set how long bbb-web tracked users who had called the `/enter` endpoint without joining; that endpoint was removed in BBB 3.0, so nothing has been tracked since. A leftover value in `/etc/bigbluebutton/bbb-web.properties` is ignored, and `bbb-conf --check` lists it for removal.
  - If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, also remove the `enteredUserCleanupTimerTask` bean and the `<property name="enteredUserCleanupTimerTask" .../>` and `<property name="enteredUsersTimeout" .../>` entries - bbb-web will fail to start otherwise.
- `serviceEnabled` was removed in BBB 4.0.1. It was documented as switching the API off, but its only reader was a Grails 2 controller interceptor that has not run since bbb-web moved to Grails 3 in BBB 2.2, so `serviceEnabled=false` has not disabled the API on any supported release. A leftover value in `/etc/bigbluebutton/bbb-web.properties` is ignored, and `bbb-conf --check` lists it for removal.
  - If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, also remove the `<property name="serviceEnabled" .../>` entry - bbb-web will fail to start otherwise.
- `sharedNotesEditor` was removed: BlockNote is the only shared-notes editor (it first became the default in 4.0.0-beta.4; see [Promoted BlockNote shared notes as default](#promoted-blocknote-shared-notes-as-default) and [Removed Etherpad](#removed-etherpad)). A leftover value in `/etc/bigbluebutton/bbb-web.properties` is ignored.
  - If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, also remove the `<property name="sharedNotesEditor" .../>` entry - bbb-web will fail to start (`NotWritablePropertyException`) otherwise.
- `pageTokenSecret` and its `beans.presentationService.pageTokenSecret` override were removed in BBB 4.0.6. bbb-web now makes a new key for the presentation page tokens each time it starts, so there is nothing to configure, and servers started from the same image no longer share one. A page token is only checked for a session of the bbb-web that issued it, and sessions end when bbb-web restarts, so a fixed key kept nothing working. The upgrade removes both from `/etc/bigbluebutton/bbb-web.properties`. If either is written there again, for example by a configuration-management template, bbb-web ignores it and logs a warning at start, and `bbb-conf --check` lists it for removal.
  - If you customized `/usr/share/bbb-web/WEB-INF/classes/spring/resources.xml` in place, take the packaged file's `pageTokenKey` bean and its two `ref="pageTokenKey"` references in place of the `${pageTokenSecret}` values.
- `accessControlAllowOrigin` was removed in BBB 4.0.1. It was meant to set the `Access-Control-Allow-Origin` header on presentation uploads, but the Grails 2 filter that read it has not run since bbb-web moved to Grails 3 in BBB 2.2, so it had no effect. Cross-origin access to bbb-web is configured with the `grails.cors.*` options, as the [cluster proxy guide](/administration/cluster-proxy#bigbluebutton-servers) shows. A leftover value in `/etc/bigbluebutton/bbb-web.properties` is ignored, and `bbb-conf --check` lists it for removal.

#### Value changed

- `defaultMeetingLayout` default changed from `CUSTOM_LAYOUT` to `UNIFIED_LAYOUT`. Accepted values are now `UNIFIED_LAYOUT` (default), plus the hybrid/niche options `CAMERAS_ONLY`, `PARTICIPANTS_AND_CHAT_ONLY`, `PRESENTATION_ONLY`, and `MEDIA_ONLY`. The previous values `CUSTOM_LAYOUT`, `SMART_LAYOUT`, `PRESENTATION_FOCUS`, and `VIDEO_FOCUS` are no longer accepted.
- `html5PluginSdkVersion` bumped from `0.1.17` to `1.0.0-beta.3`, and to `1.0.0-beta.4` in BBB 4.0.8. Plugins whose `requiredSdkVersion` only covers the `0.x` SDK no longer load; see [Plugin SDK 1.0 pre-release](#plugin-sdk-10-pre-release).
- `disabledFeatures` accepts a new value: `pinChatMessage` (alongside the existing chat-related options).
- `disabledFeatures` no longer lists `captions` as an option. It has had no effect since BBB 3.0, when typed captions moved to a plugin. A server that still sets it in `bbb-web.properties` keeps working: the value is accepted and ignored. Use `liveTranscription` to disable automatic transcription.
- `disabledFeatures` accepts a new value: `lockSettings`, added in BBB 4.0.5 (no viewer restriction applies; see [Disable lock settings per meeting](#disable-lock-settings-per-meeting)).
- `cameraBridge`, `screenShareBridge`, and `audioBridge` default changed from `bbb-webrtc-sfu` to `livekit` (see [LiveKit is the default media framework](#livekit-is-the-default-media-framework)).
- `getJoinUrlUserdataBlocklist` no longer lists `bbb_fullaudio_bridge`, in BBB 4.0.2. The client has not read that parameter since BBB 3.0 (the audio bridge comes from the `audioBridge` `/create` parameter), so nothing changes in practice.

#### Added

- `lockSettingsPresenterPolicy` added (default `requireApproval`). Controls whether viewers can request the presenter role; see [Request to Present](#request-to-present).
- `requireUserConsentBeforeUnmuting` added (default `false`). Only relevant when `allowModsToUnmuteUsers=true`; when `true`, a consent dialog is shown before a moderator can unmute a participant.
- `maskTagThreshold` added (default `0` = disabled). When set to `N`, any slide whose generated SVG contains `N` or more `<mask>` tags falls back to full-slide rasterization during conversion; see [Rasterize slides whose SVG contains mask tags](/administration/customize#rasterize-slides-whose-svg-contains-mask-tags).
- `maxPresentationsPerRequest` added in BBB 4.0.1 (default `10`). Maximum number of documents processed per `create`/`insertDocument` call; see [Limit the number of presentations per API request](/administration/customize#limit-the-number-of-presentations-per-api-request).
- `insertDocumentMaxRequests` and `insertDocumentRateWindowSec` added in BBB 4.0.1 (default `30` per `60` seconds; `0` = disabled). Per-meeting rate limit on `insertDocument` calls; see [Limit `insertDocument` API calls](/administration/customize#limit-insertdocument-api-calls).
- `presentationConversionMaxRequests` and `presentationConversionRateWindowSec` added in BBB 4.0.1 (default `20` per `60` seconds; `0` = disabled). Per-meeting cap on presentations entering the conversion pipeline from participant and API uploads; breakout-room captures are exempt. See [Rate limit presentation uploads](/administration/customize#rate-limit-presentation-uploads).
- `presentationUploadStartTimeout` added in BBB 4.0.5 (default `300` seconds; `0` = disabled). Time a client has to start sending a presentation once it was given the upload token. An upload that has not started by then is shown to its uploader as failed at the next check (bbb-web checks every 15 seconds), instead of as uploading until the meeting ends ([#26518](https://github.com/bigbluebutton/bigbluebutton/issues/26518)). An upload that has started is not limited by this. See [Change how long a presentation upload may take to start](/administration/customize#change-how-long-a-presentation-upload-may-take-to-start).
- `filterTagThreshold` added (default `1`; `0` = disabled). Slides whose generated SVG contains `N` or more `<filter>` tags (which `pdftocairo` emits for soft masks) are rendered with both `pdftocairo` and `pdftoppm`, and are rasterized only when the two renders noticeably differ. This fixes slides that showed up blank or with missing images ([#23953](https://github.com/bigbluebutton/bigbluebutton/issues/23953)); see [Verify slides with soft masks](/administration/customize#verify-slides-with-soft-masks).
- `extractPresentationSpeakerNotes` added in BBB 4.0.8 (default `false`). The default of the `create` parameter of the same name: in a meeting with it set to `true`, the conversion of an uploaded `.ppt`, `.pptx` or `.odp` presentation also saves the speaker notes of its slides, which the current presenter and the moderators can read through GraphQL. See [Enable the extraction of presentation speaker notes](/administration/customize#enable-the-extraction-of-presentation-speaker-notes).

### bbb-apps-akka settings changes

- `apps.presentationUploadTokenMaxRequests` and `apps.presentationUploadTokenWindowSec` added in BBB 4.0.1 (default `20` per `60` seconds; `0` = disabled). Per-user rate limit on presentation upload-token requests from the client. See [Rate limit presentation uploads](/administration/customize#rate-limit-presentation-uploads).
- `apps.presentationMaxPerPod` added in BBB 4.0.1 (default `50`; `0` = disabled). Caps how many presentations a presentation pod holds. See [Rate limit presentation uploads](/administration/customize#rate-limit-presentation-uploads).
- `whiteboard.allowedAnnotationTypes` added in BBB 4.0.2 (default `["draw", "geo", "arrow", "line", "text", "note", "highlight", "frame", "group", "poll"]`). The whiteboard shape types the server accepts, stores and broadcasts. See [Configurable whiteboard annotation types](#configurable-whiteboard-annotation-types).

### Client settings (settings.yml) changes

These changes apply to the client configuration file (`/etc/bigbluebutton/bbb-html5.yml`, overriding the defaults in `settings.yml`).

#### Added

- `public.poll.quiz.answerConfirmationStep` (default `true`) - requires participants in single-choice quizzes to choose an option and confirm it with Submit. Participants can change their choice until they submit it. Set it to `false` to restore the earlier one-tap behavior.
- `public.kurento.pagination.gridEnabled` (default `true`) - whether the camera-less avatar grid (the "webcam grid") is shown while the presentation is minimized. The grid can also be disabled per meeting with `disabledFeatures=webcamGrid`.
- `public.kurento.pagination.paginationToggleModeratorOnly` (default `false`) - lets only moderators change the "Video pagination" switch in Settings. Viewers still see the switch, disabled, and always get the default from `public.app.defaultSettings.application.paginationEnabled`, as does every user when `paginationToggleEnabled: false` hides the switch. See [Limit overall media streams](/administration/customize#limit-overall-media-streams). Added in BBB 4.0.1; until BBB 4.0.5 the switch was hidden from viewers instead of shown disabled.
- `public.app.audioCaptions.speechProcessing` (default `cloud`) - where the browser transcribes the speaker's audio for WebSpeech live captions: `cloud` leaves it to the browser, `local` always transcribes on the user's device (the language pack is downloaded on the user's confirmation) and `auto` transcribes on the device when the browser can and as `cloud` otherwise. See [Live captions transcribed on the user's device](#live-captions-transcribed-on-the-users-device). Added in BBB 4.0.1.
- `public.app.audioFilterStorage` (default `session`) - where the user's audio-processing pick in Settings > Audio is kept: `session` scopes it to the browser session and the current meeting, `local` makes it follow `public.app.userSettingsStorage` like the other settings. Added in BBB 4.0.1.
- `public.chat.announceUserAwayStatusInChat` (default `true`) - whether bbb-apps-akka posts a system message in the public chat when a user sets or clears the away status. Set it to `false` to keep these changes out of the chat; the away status itself is unchanged. Added in BBB 4.0.1.
- `public.chat.clearPublicChatConfirmationStep` (default `true`) - asks the moderator to confirm before Chat options > Clear deletes the public chat history for everyone. Set it to `false` to clear with a single click, without the dialog. Added in BBB 4.0.9.
- `public.media.livekit.selectiveSubscription.lastN` (default `enabled: false`) - plays only the most relevant microphones on the LiveKit audio bridge: `audibleSize` (default `3`) microphones are heard at once, `standbySize` (default `12`) stay subscribed but paused, `speechHoldMs` (default `1500`) is the silence after which an audible speaker can be replaced, `minAudibleMs` (default `2000`) the minimum time a microphone stays audible and `standbyGraceMs` (default `5000`) the delay before a standby track is unsubscribed. When enabled it replaces `audioSubscriptionPoolSize`. See [Last-N audio for the LiveKit bridge](#last-n-audio-for-the-livekit-bridge-experimental). Added in BBB 4.0.1.
- `public.kurento.userProfileEagerCameraPrompt` (default `true`) - whether the Profile panel opens the camera, prompting for camera access, as soon as it's opened. When `false` and the browser hasn't granted camera access yet, the panel shows an "Enable webcam" button instead. The camera is opened, and access requested, only after the user clicks it. Added in BBB 4.0.5.
- `public.multiFunctionalMode.enabled` (default `false`) - enables the auxiliary/dual sidebar content panel.
- `public.userList.searchBar.enabled` (default `true`) - enables the user list search field.
- `public.app.useUserColorForAvatars` (default `false`) - colors user avatars with each user's own color, as in BBB 3.0, instead of the role colors (moderator, viewer and you). The palette can be changed with `users.colors` in `/etc/bigbluebutton/bbb-apps-akka.conf`. See [Use a different color for each user avatar](/administration/customize#use-a-different-color-for-each-user-avatar).
- `public.app.appsGallery.maxPinnedApps` (default `3`) - maximum number of apps a user can pin in the Apps Gallery.
- `public.app.remainingTimeThresholdInMinutes` (default `6`) - how many minutes before the end of a meeting with a set `duration` the remaining time banner appears. Previously this was hard-coded to 30 minutes; set it to `30` to restore that behavior. See [Configure when the remaining time banner appears](/administration/customize#configure-when-the-remaining-time-banner-appears).
- `public.sidebarNavigation.appsToLabelAsNew` (default `[]`) - apps to highlight with a "new" label (e.g. `poll`, `breakoutroom`, `timer`, `audio-captions`).
- `public.media.audio.audioWasmProcessing` - configuration block for the "Advanced Filtering" (WASM) audio-processing option; `provider` selects the backend (`bbba` default, or `workadventureDtln`) and a provider may override values set in `constraints`; see [Dedicated Audio settings tab](#dedicated-audio-settings-tab).
- `public.media.audio.audioWasmProcessing.intensity` (default `95`) - how strongly the `bbba` provider filters in Advanced Filtering, from `0` to `100`. There is no user control for it, `workadventureDtln` ignores it and Voice Isolation always runs at `100`. See [Advanced Filtering (WASM audio processing)](/administration/customize#advanced-filtering-wasm-audio-processing). Added in BBB 4.0.2.
- `public.app.defaultSettings.audio.processingMode` (default `standard`) - which of the audio-processing modes (`voiceIsolation`, `advanced`, `standard`, `original`) comes pre-selected for a new user in Settings > Audio. `voiceIsolation` (added in BBB 4.0.2) and `advanced` fall back to `standard` when WASM processing is unsupported by the browser or disabled server-side, and `voiceIsolation` falls back to `advanced` with a provider other than `bbba`.
- `public.app.defaultSettings.application.recordingIndicatorAutoCollapse` (default `false`) - collapses the recording indicator in the navigation bar to an icon-only button that reveals its label on hover or keyboard focus. Users can change it in Settings > Application ("Collapse recording button"); phones and the read-only indicator never collapse.
- `public.app.defaultSettings.application.selfViewDisable` (default `false`) - hides a user's own webcam tiles; everyone else still receives the stream. Users can change it in Settings > Application ("Disable self-view (all cameras)"). The client has read the key for a long time, but it was missing from `settings.yml`, so an override of it was reported as an unknown key. Added in BBB 4.0.5, together with a fix: sharing a webcam no longer turns the setting off (the webcam preview switched it off while open and never switched it back).
- `public.media.audio.microphoneConstraints` - browser-level audio constraints (auto gain control, echo cancellation, noise suppression) applied when the user selects the `standard` audio-processing mode (moved from `public.app.defaultSettings.application.microphoneConstraints`).
- `public.timer.presets`, `public.timer.quickAddButtons`, `public.timer.maxHours`, `public.timer.serverSyncTimeInterval` - timer presets and behavior.
- `public.app.breakouts.breakoutRoomMinimum` (default `2`) - minimum number of breakout rooms.
- `public.app.breakouts.inheritLockSettingsByDefault` (default `false`) - pre-checks the "Propagate the current lock settings" option when a moderator creates breakout rooms, like `captureSharedNotesByDefault` and `sendInvitationToAssignedModeratorsByDefault` do for their options.
- `public.app.audioCaptions.showInSidebarNavigation` and `public.app.audioCaptions.terms` - show captions in the sidebar navigation and configure terms-of-service URLs per locale.
- `public.app.darkTheme.autoDetectFromSystem` (default `true`) - uses the operating system's `prefers-color-scheme` preference as the initial theme and keeps following it while the user has not chosen a theme manually. The per-user "Dark mode" toggle and the `bbb_prefer_dark_theme` parameter always take precedence over the detected system theme.
- `public.stats.logMediaStats` and `public.stats.probes` - client-side WebRTC stats logging.
- `public.layout.showLeaveSessionLabel` (default `false`) and `public.layout.usersPerUserListPage` (default `50`).
- `public.sidebarNavigation.buttons` - controls which built-in sidebar navigation buttons render, in which section (`top`/`center`/`bottom`) and in what order. It is a full replacement list (omit an id to hide that button; ids introduced by future upstream versions must be added back manually). Defaults: `top: [profile, user-list, chat, notes]`, `center: [apps-gallery, pinned-apps]`, `bottom: [audio-captions, learning-dashboard, settings]`.
- `public.app.audioCaptions.microphoneAlert` (default `enabled: true`) - shows a warning when WebSpeech live captions are on and the user holds the floor but nothing is being transcribed (a likely wrong-microphone / noisy-environment signal). Configurable via `helpLink` (empty hides the link), `threshold` (dB), `speakingThreshold` (ms), `duration` (ms; `0` = manual dismiss) and `interval` (ms).
- `public.plugins[].settings.pin` / `.isNew` - a plugin can default-pin the items it injects into the Apps Gallery (`pin: true` pins all injected items; `pin: ["id-a", "id-b"]` pins only those ids; user pin/unpin choices are persisted and respected), and `isNew: true` shows the "new" ribbon on the plugin's gallery item.
- `public.whiteboard.wheelZoomRequiresCtrl` (default `true`) - whether zooming the presentation with the mouse wheel requires holding `Ctrl` (`Cmd` on macOS). With the default, a bare wheel scroll pans the slide; set to `false` for the BigBlueButton 3.0 behavior where the wheel zooms directly. See [Whiteboard: scroll to pan, Ctrl+scroll to zoom](#whiteboard-scroll-to-pan-ctrlscroll-to-zoom).
- `public.media.livekit.sdkLogBridge` (default `true`) - forwards livekit-client's own logs through the BigBlueButton client logger, so SDK-level media errors reach the usual client log destination.
- `public.media.livekit.negotiationProbe` (default `false`) - debug instrumentation that logs how long a subscriber offer takes to be answered, from receive to socket dispatch. Off by default; enable only when diagnosing media negotiation latency.
- `public.media.screenshare.enableOnMobile` (default `false`) - experimentally enables screen sharing on mobile browsers that expose the screen capture API. Added in BBB 4.0.5.
- `public.app.showShortcutsInTooltips` (default `true`) - appends a button's keyboard shortcut to its tooltip, e.g. "Mute (Alt + M)". The `userdata-bbb_show_shortcuts_in_tooltips` join parameter overrides it per user. See [Keyboard shortcuts in button tooltips](#keyboard-shortcuts-in-button-tooltips). Added in BBB 4.0.5.

#### Value changed

- `public.chat.toolbar` now includes a `pin` option (for pinning chat messages).
- `public.layout.showParticipantsOnLogin` default changed from `true` to `false`.
- `public.layout.syncCameraDockSizeAndPosition` default changed from `false` to `true`.
- `public.user.label` gained `presenter` and `bot` entries (both default `true`), and `moderator` default changed from `false` to `true`.
- `public.media.audio.defaultFullAudioBridge` and `public.media.audio.defaultListenOnlyBridge` defaults changed from `fullaudio` to `livekit`, aligning the client fallbacks with LiveKit as the default media framework. (`defaultFullAudioBridge` is superseded by the `audioBridge` create/property setting; both keys are marked deprecated.)
- `public.app.defaultSettings.application.pushToTalkEnabled` default changed from `false` to `true` - push-to-talk (hold `M` to stay unmuted, added in BBB 3.0) is now enabled by default.
- `public.layout.showSessionDetailsOnJoin` default changed from `true` to `false` - the Session Details dialog is no longer opened automatically when joining.
- `public.kurento.pagination.mobileGridSizes` (`moderator` and `viewer`) defaults changed from `14` to `6`, as part of the [mobile layout overhaul](#mobile-layout-overhaul).
- `public.app.showConnectionErrors` now includes the new error code `3007`. The client shows it when bbb-graphql-middleware refuses a subscription because the connection reached `max_connection_concurrent_subscriptions`, and asks the user to refresh. Remove `3007` from the list to fall back to the generic `3006` handling. See [Common Client Errors](/support/troubleshooting#common-client-errors).
- `public.presentation.mirroredFromBBBCore.uploadSizeMax` is enforced by the client since BBB 4.0.2: a file over the limit is refused before it is uploaded. A server that raised `maxFileSizeUpload` in `/etc/bigbluebutton/bbb-web.properties` without raising `uploadSizeMax` now refuses the files between the two, so raise them together. See [Increase the file size for an uploaded presentation](/administration/customize#increase-the-file-size-for-an-uploaded-presentation).

#### Removed

- `public.layout.showPushLayoutButton`, `public.layout.showPushLayoutToggle`, and `public.layout.enableDeprecatedLayoutSelection`.
- `public.app.defaultSettings.layout.selectedLayout` and `public.app.defaultSettings.layout.pushLayout` (in BBB 3.0: `public.app.defaultSettings.application.selectedLayout` / `pushLayout`), removed in BBB 4.0.5. Neither had an effect: the layout a client starts in is the meeting's - `defaultMeetingLayout` in `/etc/bigbluebutton/bbb-web.properties`, `meetingLayout` on `/create`, `userdata-bbb_default_layout` or `enforceLayout` on `/join` - and the "Update to everyone" toggle that `pushLayout` defaulted went with the layout selection modal. An `/etc/bigbluebutton/bbb-html5.yml` that still sets them gets an unknown-key warning from bbb-apps-akka (an error with `clientSettingsOverrideStrictValidation=true`).
- `public.stats.log` (replaced by `public.stats.logMediaStats`).
- `public.app.defaultSettings.application.audioWasmProcessing` and the commented-out `public.app.defaultSettings.application.microphoneConstraints` example - superseded by `public.app.defaultSettings.audio.processingMode` and `public.media.audio.microphoneConstraints` (see [Dedicated Audio settings tab](#dedicated-audio-settings-tab)).
- The SIP.js / legacy-audio client settings, removed together with the SIP.js audio bridge now that LiveKit is the default audio path. Under `public.media`: `callTransferTimeout`, `callHangupTimeout`, `callHangupMaximumRetries`, `iceGatheringTimeout`, `audioConnectionTimeout`, `audioReconnectionDelay`, `audioReconnectionAttempts`, `sipjsHackViaWs`, `sipjsAllowMdns`, `sip_ws_host`, `websocketKeepAliveInterval`, `websocketKeepAliveDebounce`, `traceSip`, `sdpSemantics`; plus `public.app.ipv4FallbackDomain`. Any of these still set in `bbb-html5.yml` are now silently ignored.
- `public.pads.url` (the Etherpad URL), removed together with Etherpad. Earlier 4.0 pre-releases wrote it into `bbb-html5.yml`; the upgrade removes the `public.pads` entry from that file (see [Removed Etherpad](#removed-etherpad)).
- `public.app.dynamicGuestPolicy`, `public.app.guestPolicyExtraAllowOptions`, `public.app.alwaysShowWaitingRoomUI`, `public.app.emojiRain.intervalEmojis` and `public.stats.help`, removed in BBB 4.0.2. None of them had any effect: the first three lost their last reader with the [redesigned guest management panel](#redesigned-guest-management-panel), and the other two had been unused for years. A leftover value in `/etc/bigbluebutton/bbb-html5.yml` is reported as an unknown key: a warning by default, and a refused `bbb-apps-akka` start with `clientSettingsOverrideStrictValidation=true`. See [Validating client settings overrides](/administration/customize#validating-client-settings-overrides).
- `public.presentation.panZoomThrottle`, removed in BBB 4.0.5. Nothing ever read it: zoom and pan changes are sent by the whiteboard and the presentation toolbar, neither of which used it. A leftover value in `/etc/bigbluebutton/bbb-html5.yml` is reported as an unknown key: a warning by default, and a refused `bbb-apps-akka` start with `clientSettingsOverrideStrictValidation=true`. See [Validating client settings overrides](/administration/customize#validating-client-settings-overrides).
- The `descId` field of each `public.app.shortcuts` entry, removed in BBB 4.0.5. The client takes a shortcut's name from its entry key (`openOptions`, `toggleMute`, ...), which is also the name `userdata-bbb_shortcuts` lists; only `accesskey` is read. A leftover `descId` in `/etc/bigbluebutton/bbb-html5.yml` is reported as an unknown key: a warning by default, and a refused `bbb-apps-akka` start with `clientSettingsOverrideStrictValidation=true`.


## Development

For information on developing in BigBlueButton, see [setting up a development environment for 4.0](/development/guide).

The build scripts for packaging 4.0 (using fpm) are located in the GitHub repository [here](https://github.com/bigbluebutton/bigbluebutton/tree/v4.0.x-release/build).

## Contribution

We welcome contributors to BigBlueButton 4.0!  The best ways to contribute at the current time are:

- Help localize BigBlueButton 4.0 on [Transifex project for BBB 4.0](https://www.transifex.com/bigbluebutton/bigbluebutton-v40-html5-client/dashboard/)
- Try out [installing BigBlueButton 4.0](/administration/install) and see if you spot any issues.
- Help test a [4.0 pull request](https://github.com/bigbluebutton/bigbluebutton/pulls?q=is%3Aopen+is%3Apr+milestone%3A%22Release+4.0%22) in your development environment.
  <!-- TODO create a GitHub label for contributions-welcome and link here -->
