
## Overview

BigBlueButton 4.1 is under development. This page will list what is new in 4.1 as
features land on the `v4.1.x-develop` branch — it is intentionally sparse for now.

BigBlueButton 4.1 builds directly on BigBlueButton 4.0 and, like 4.0, runs on
Ubuntu 24.04. For everything that changed in 4.0 — the redesigned navigation
sidebar and Apps Gallery, LiveKit as the default media framework, the move to
Ubuntu 24.04, and the full list of API, `bigbluebutton.properties` and
`settings.yml` changes — see
[What's new in BigBlueButton 4.0](https://docs.bigbluebutton.org/4.0/new-features/).

Here's a breakdown of what's new in 4.1 so far.

### Engagement

#### Ask a participant to share their camera

BigBlueButton 4.1 lets a moderator **ask a participant to turn on their webcam**. With the new `allowModsToRequestCameraShare` option set to `true`, moderators get an *Ask to share camera* entry in the user list; the participant is prompted and may accept or decline. Accepting takes them through the regular camera sharing flow, so the webcam is never started without their consent — a moderator cannot turn on someone's camera remotely. The default (`false`) hides the option entirely. This can be set server-wide in bbb-web's properties or per meeting on the `create` call.

### Whiteboard

#### Excalidraw is the whiteboard

BigBlueButton 4.1 has one whiteboard, built on [Excalidraw](https://excalidraw.com/). The tldraw whiteboard is gone from the client and the server, together with the `whiteboardEngine` choice of 4.0. Drawings sync through `bbb-whiteboard-server`, which is now a required package. Recordings made with the tldraw whiteboard keep playing, and can still be reprocessed.

#### The whiteboard server is written in Go

`bbb-whiteboard-server` is a Go service. It keeps the names, port, socket path and configuration file of the earlier Node service, and runs by default with the options its load tests used: a server tick, receiver tiers, shared compression and the protocol capabilities the client asks for (batched frames, incremental previews, per-receiver views, compressed frames).

#### Toolbar and behaviour

The whiteboard toolbar is placed as in BigBlueButton 4.0: a column at the right of the board when there is room for it, a row at the bottom otherwise, with a "more" button for the tools that do not fit. A page surface is drawn under the slide, so slides with a transparent background stay readable. Keyboard shortcuts of the actions the whiteboard does not offer (lock, flip, copy as PNG, view modes and similar) are ignored.

### settings.yml changes

#### Removed

- Under `public.whiteboard`, the keys only the tldraw whiteboard read: `annotationsQueueProcessInterval`, `pointerDiameter`, `maxStickyNoteLength`, `maxHistoryStackSize`, `lockToolbarTools`, `annotations`, `styles`, `toolbar` and `locales`. The whiteboard toolbar is configured under `public.excalidrawWhiteboard.toolbar`; the keys shared with it (`cursorInterval`, the infinite whiteboard keys, `maxNumberOfAnnotations`, `maxNumberOfActiveUsers`, `slideSwapDecodeTimeoutMs`, `wheelZoomRequiresCtrl`) stay under `public.whiteboard`.

### bbb-web properties changes

#### Added

- `allowModsToRequestCameraShare` added (default `false`). When `true`, moderators may ask a participant to share their webcam; the participant accepts or declines.

#### Removed

- `defaultWhiteboardEngine` and `allowedWhiteboardEngines`: there is no whiteboard engine to choose.

### API changes

- **create**: the `whiteboardEngine` parameter is removed. A `create` call that still sends it works as before and the parameter is ignored.

### Override file location changes

- The override file for bbb-export-annotations was moved from `/etc/bigbluebutton/bbb-export-annotations.json` to `/etc/bigbluebutton/bbb-export-annotations/production.json`

## Development

For information on developing in BigBlueButton, see [setting up a development environment for 4.1](/development/guide).

The build scripts for packaging 4.1 (using fpm) are located in the GitHub repository [here](https://github.com/bigbluebutton/bigbluebutton/tree/v4.1.x-release/build).

## Contribution

We welcome contributors to BigBlueButton 4.1!  The best ways to contribute at the current time are:

- Help localize BigBlueButton on the [Transifex project for BigBlueButton](https://www.transifex.com/bigbluebutton/)
- Try out [installing BigBlueButton 4.1](/administration/install) and see if you spot any issues.
- Help test a [4.1 pull request](https://github.com/bigbluebutton/bigbluebutton/pulls?q=is%3Aopen+is%3Apr+milestone%3A%22Release+4.1%22) in your development environment.
  <!-- TODO create a GitHub label for contributions-welcome and link here -->
