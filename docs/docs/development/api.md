---
id: api
slug: /development/api
title: API Reference
sidebar_position: 4
description: BigBlueButton API Reference
keywords:
- api
---

import APITableComponent from '@site/src/components/APITableComponent';
import createEndpointTableData from '../data/create.tsx';
import deleteRecordingsEndpointTableData from '../data/deleteRecordings.tsx';
import endEndpointTableData from '../data/end.tsx';
import getMeetingInfoEndpointTableData from '../data/getMeetingInfo.tsx';
import getRecordingsEndpointTableData from '../data/getRecordings.tsx';
import getRecordingTextTracksEndpointTableData from '../data/getRecordingTextTracks.tsx';
import insertDocumentEndpointTableData from '../data/insertDocument.tsx';
import sendChatMessageEndpointTableData from '../data/sendChatMessage.tsx';
import getJoinUrlTableData from '../data/getJoinUrl.tsx';
import stunsTableData from '../data/stuns.tsx';
import signOutTableData from '../data/signOut.tsx';
import learningDashboardTableData from '../data/learningDashboard.tsx';
import isMeetingRunningEndpointTableData from '../data/isMeetingRunning.tsx';
import joinEndpointTableData from '../data/join.tsx';
import publishRecordingsEndpointTableData from '../data/publishRecordings.tsx';
import putRecordingTextTrackEndpointTableData from '../data/putRecordingTextTrack.tsx';
import updateRecordingsEndpointTableData from '../data/updateRecordings.tsx';

## Overview

This document describes the BigBlueButton application programming interface (API).

For developers, this API enables you to

- create meetings
- join meetings
- end meetings
- insert documents
- get recordings for past meetings (and delete them)
- upload closed caption files for meetings
- send a public chat message

To make an API call to your BigBlueButton server, your application makes HTTPS requests to the BigBlueButton server API endpoint (usually the server's hostname followed by `/bigbluebutton/api`). All API calls must include checksum computed with a secret shared with the BigBlueButton server.

The BigBlueButton server returns an XML response to all API calls.

### Updates to API in BigBlueButton

Updated in 0.9.0:

- **join** - `configToken` can now reference a file in `/var/bigbluebutton/configs`, such as `myconfig.xml`.
- **create** - Added three parameters: `moderatorOnlyMessage` to display message only visible to moderators and `autoStartRecording`/`allowStartStopRecording` to provide finer control over recordings.

Updated in 1.0:

- **getMeetings** - Added fields on the returned XML
- **getMeetingInfo** - Added fields on the returned XML and deprecated parameters
- **getRecordings** - Added meta parameter and state parameter to filter returned results

Updated in 1.1:

- **create** - Added fields on the returned XML
- **getMeetings** - Added fields on the returned XML
- **getMeetingInfo** - Added fields on the returned XML
- **getRecordings** - Returns an XML block with thumbnails from the slides as well as a `<participants>N</participants>` element with number of participants who attend the meeting.
- **updateRecordings** - Meta parameters can be edited

Updated in 2.0:

- **create** - Added `bannerText`, `bannerColor`, `logo`, `copyright`, and `muteOnStart`.
- **getMeetings** - Now returns all the fields in **getMeetingInfo**.
- **getMeetingInfo** - Added `<client>` field to return client type (FLASH, or HTML5).

Updated in 2.2:

- **create** - Added `endWhenNoModerator`, `meetingEndedURL`.
- **getRecordingTextTracks** - Get a list of the caption/subtitle files currently available for a recording.
- **putRecordingTextTrack** - Upload a caption or subtitle file to add it to the recording. If there is any existing track with the same values for kind and lang, it will be replaced.

Updated in 2.3:

- **create** - Renamed `keepEvents` to `meetingKeepEvents`, removed `joinViaHtml5`, added `endWhenNoModeratorDelayInMinutes`.
- **getDefaultConfigXML** obsolete, not used in HTML5 client.
- **setConfigXML** obsolete, not used in HTML5 client.

Updated in 2.4:

- **getDefaultConfigXML** Removed, not used in HTML5 client.
- **setConfigXML** Removed, not used in HTML5 client.
- **create**
   - Added `meetingLayout`, `learningDashboardEnabled`, `learningDashboardCleanupDelayInMinutes`, `allowModsToEjectCameras`, `virtualBackgroundsDisabled`, `allowRequestsWithoutSession`, `userCameraCap`.
   - `name`, `attendeePW`, and `moderatorPW` must be between 2 and 64 characters long
   - `meetingID` must be between 2 and 256 characters long and cannot contain commas
- **join** - Added `role`, `excludeFromDashboard`.

Updated in 2.5:

- **create** - **Added:** `meetingCameraCap`, `groups`, `disabledFeatures`, `meetingExpireIfNoUserJoinedInMinutes`, `meetingExpireWhenLastUserLeftInMinutes`, `preUploadedPresentationOverrideDefault`; **Deprecated:** `learningDashboardEnabled`, `breakoutRoomsEnabled`, `virtualBackgroundsDisabled`.

- **insertDocument** endpoint was first introduced

Updated in 2.6:

- **create** - **Added:** `notifyRecordingIsOn`, `presentationUploadExternalUrl`, `presentationUploadExternalDescription`, `recordFullDurationMedia` (v2.6.9); `disabledFeaturesExclude`(2.6.9); `maxPinnedCameras`, `breakoutRoomsCaptureSlides`, `breakoutRoomsCaptureSlidesFilename`, `breakoutRoomsCaptureNotes`, `breakoutRoomsCaptureNotesFilename`; Added `liveTranscription` and `presentation` as options for `disabledFeatures`.

- **getRecordings** - **Added:** Added support for pagination using `offset`, `limit`

- **join**: Added `userdata-bbb_hide_presentation_on_join`.

Updated in 2.7:

- **create** - **Added:** `preUploadedPresentation`, `preUploadedPresentationName`, `allowPromoteGuestToModerator` (2.7.9), `disabledFeatures` options`cameraAsContent`, `snapshotOfCurrentSlide`, `downloadPresentationOriginalFile`, `downloadPresentationConvertedToPdf`, `timer`, `learningDashboardDownloadSessionData` (2.7.5).
- **join** - **Added:** `errorRedirectUrl`, `userdata-bbb_fullaudio_bridge`
- **getRecordings** - **Updated:** Modified paginated response to remove excess pagination metadata and only return `totalElements` in addition to the normal response data.

Updated in 3.0:

- **create**
  - **Added parameters:** `loginURL`, `pluginManifests`, `pluginManifestsFetchUrl`, `presentationConversionCacheEnabled`, `maxNumPages`, `multiUserWhiteboardEnabled`, `clientSettingsOverrideJsonUrl`, `sharedNotesEditor`, `sharedNotesInitialContentJsonUrl` (3.0.25), `sharedNotesInitialContentMarkdown` (3.0.33), `sharedNotesInitialContentMarkdownUrl` (3.0.33), `cameraBridge`, `screenShareBridge`, `audioBridge`, `darklogo`.
  - **Added options:** Parameter `meetingLayout` supports a few new options: CAMERAS_ONLY, PARTICIPANTS_AND_CHAT_ONLY, PRESENTATION_ONLY, MEDIA_ONLY;
  - **Added options:** Parameter `disabledFeatures` supports a few new options: `infiniteWhiteboard`, `deleteChatMessage`, `editChatMessage`, `replyChatMessage`, `chatMessageReactions`, `raiseHand`, `userReactions`, `chatEmojiPicker`, `quizzes`;
  - **Added POST module:** `clientSettingsOverride` (gated by the server-side setting `allowOverrideClientSettingsOnCreateCall` in `bbb-web.properties`);
  - **Removed:** `breakoutRoomsEnabled`, `learningDashboardEnabled`, `virtualBackgroundsDisabled`. 
- **join**
  - **Added:** `bot`, `enforceLayout`, `logoutURL`, `firstName`, `lastName`, `userdata-bbb_default_layout`, `userdata-bbb_skip_echotest_if_previous_device`, `userdata-bbb_prefer_dark_theme`. `userdata-bbb_hide_notifications`, `userdata-bbb_hide_controls`, `userdata-bbb_initial_selected_tool`
  - **Removed:** `defaultLayout` (replaced by `userdata-bbb_default_layout`) and removed support for all HTTP request methods except GET, `userdata-bbb_ask_for_feedback_on_logout`.
- **sendChatMessage** endpoint was first introduced.
- **getJoinUrl** endpoint was first introduced.
- **enter** endpoint was removed. It was only used internally, never part of the api documentation.
- **html5client/check** endpoint was removed. It was used for checking the health of the server returning `{"html5clientStatus":"running"}`
- **html5client/feedback** endpoint was removed together with the built-in post-meeting feedback form. The `/api/feedback` endpoint that replaced it during the 3.0 release candidates was removed as well. Feedback is collected by the optional [custom-feedback](https://github.com/bigbluebutton/custom-feedback) application, which brings its own backend.

Updated in 4.0:

- **create**
  - **Added parameters:** `requireUserConsentBeforeUnmuting` (only relevant when `allowModsToUnmuteUsers=true`; when `true`, the user is shown a consent dialog before a moderator can unmute them), `lockSettingsPresenterPolicy` (controls the "Request to Present" policy; one of `moderatorOnly`, `requireApproval` (default), `freeForAll`), `notifyRecordingAppend` (appends optional plain text to the recording notification dialog when `notifyRecordingIsOn=true`), `extractPresentationSpeakerNotes` (added in 4.0.8; when `true`, extracts the speaker notes of the meeting's PowerPoint and OpenDocument presentations; defaults to the bbb-web property of the same name, `false`).
  - **Added options:** Parameter `disabledFeatures` supports new options: `multiFunctionalMode` (the auxiliary/dual sidebar panel), `pinChatMessage`, `webcamGrid`, and `lockSettings` (added in 4.0.5; no viewer restriction applies, and the `lockSettings*` and `webcamsOnlyForModerator` parameters are ignored).
  - **Removed parameter:** `lockSettingsDisableNote` (singular); use `lockSettingsDisableNotes` (plural) instead.
  - **Removed parameter:** `copyright` (it had no effect; the value was stored but never propagated to the client). To customize the copyright text per meeting, override `app.copyright` through the `clientSettingsOverride` POST module (requires `allowOverrideClientSettingsOnCreateCall=true`) or the `clientSettingsOverrideJsonUrl` parameter (no server-side setting needed).
  - **Removed parameter:** `logoutTimer` (it had no effect; the value was stored in bbb-web but never propagated to akka-apps or the HTML5 client).
  - **Removed parameter:** `webVoice` (obsolete; it selected a separate voice conference for the old Flash client and had no downstream effect after that client was removed in BBB 2.3, always falling back to `voiceBridge`).
  - **Changed:** Parameter `meetingLayout` default is now `UNIFIED_LAYOUT`. **Removed:** `meetingLayout` no longer supports `CUSTOM_LAYOUT`, `SMART_LAYOUT`, `PRESENTATION_FOCUS`, `VIDEO_FOCUS`. The remaining non-default options targeting hybrid/niche scenarios are `CAMERAS_ONLY`, `PARTICIPANTS_AND_CHAT_ONLY`, `PRESENTATION_ONLY`, `MEDIA_ONLY`.
  - **Removed parameter:** `sharedNotesEditor` (Etherpad support was removed; the parameter is now ignored and meetings always use BlockNote for shared notes).
  - **Changed:** Breakout rooms now always inherit the parent meeting's effective `meetingKeepEvents` value; an explicit `meetingKeepEvents` parameter and the server-wide `defaultKeepEvents` fallback only apply to top-level meetings (previously breakouts always fell back to `defaultKeepEvents`, even when the parent had an explicit override).
  - **Removed option:** `layouts` is no longer a valid `disabledFeatures` value (the layout selection UI was removed).
  - **Removed option:** `captions` is no longer a valid `disabledFeatures` value (it has had no effect since BBB 3.0, when typed captions moved to a plugin). Use `liveTranscription` to disable automatic transcription.
  - **Changed:** At most `maxPresentationsPerRequest` pre-uploaded documents (10 by default; the default presentation is not counted) are uploaded per call (added in 4.0.1). The meeting is still created, and the response carries the `messageKey` `documentsDropped`; see [Pre-upload Slides](#pre-upload-slides).
  - **Changed:** The `meetingEndedURL` callback carries the query parameters `recordingmarks` and `meetingID`, appended to the query of the URL (added in 4.0.1; 4.0.0 called the URL unchanged). See [Meeting Ended Callback URL](#meeting-ended-callback-url).
- **join**
  - **Added parameter:** `userdata-bbb_show_shortcuts_in_tooltips` (added in 4.0.5; `false` keeps the keyboard shortcut out of the button tooltips for that user, overriding `public.app.showShortcutsInTooltips`).
  - **Changed:** A `userdata-bbb_*` value of the wrong type is ignored and the default applies (changed in 4.0.8). Boolean parameters accept `true` or `false`, in any letter case, and `1` or `0`: other values such as `yes` or an empty value used to be read as true or false and no longer are. List parameters accept only a list of text values: a value without brackets (`draw,text`) or without quotes (`[draw,text]`) is no longer read. The client logs a warning naming each parameter it ignores. See [User metadata parameters](#user-metadata-parameters).
  - **Changed:** Parameter `enforceLayout` accepted values are now `UNIFIED_LAYOUT`, `CAMERAS_ONLY`, `PARTICIPANTS_AND_CHAT_ONLY`, `PRESENTATION_ONLY`, `MEDIA_ONLY` (the deprecated `CUSTOM_LAYOUT`, `SMART_LAYOUT`, `PRESENTATION_FOCUS`, `VIDEO_FOCUS` are no longer accepted).
  - **Changed:** Parameter `fullName` is now limited to 255 characters; a longer value is rejected with the `fullNameTooLong` message key (previously unbounded).
  - **Removed parameters:** `userdata-bbb_change_layout` (redundant with `userdata-bbb_default_layout`; its legacy `smart`/`videoFocus`/`presentationFocus`/`custom` values no longer exist), `userdata-enable-user-reaction` (redundant with the `userReactions` `disabledFeatures` option and `public.userReaction.enabled` in `settings.yml`) and `userdata-bbb_parent_room_moderator` (removed in 4.0.1; akka-apps no longer appends it to the breakout join URLs it generates; nothing has read it since 3.0.25, when breakout rooms started keeping the parent-room role, so the role itself tells who may remove users).
  - **Removed parameter:** `webVoiceConf` (obsolete; it set a custom Asterisk voice extension for the old Flash client and had no downstream effect, the value was never read).
- **insertDocument**
  - **Changed:** At most `maxPresentationsPerRequest` documents (10 by default) are uploaded per call (added in 4.0.1). The response is still `SUCCESS` and carries the `messageKey` `documentsDropped`.
  - **Changed:** Calls are rate limited per meeting, by default to 30 calls per 60 seconds (`insertDocumentMaxRequests`, `insertDocumentRateWindowSec`); a call over the limit fails with the `messageKey` `rateLimitExceeded` (added in 4.0.1).
  - **Changed:** Every `FAILED` response carries a `messageKey` (added in 4.0.1): an unknown meeting, an invalid filename, a disabled presentation feature and a request without documents now return `notFound`, `invalidFilename`, `presentationDisabled` and `noDocuments`, with the same messages as before. See [insertDocument](#post-insertdocument).
- **end**
  - **Changed:** Ending a meeting now also ends the breakout rooms created through `create` with `isBreakout=true` (previously only the rooms created from the client's breakout panel ended with their parent).
- **getRecordingProcessingInfo** endpoint was first introduced (added in 4.0.5). It tells whether the server still has recordings to process, so that it can be taken out of service without losing any. See [getRecordingProcessingInfo](#get-post-getrecordingprocessinginfo).
- **clientSettings** - The deprecated REST endpoint `/api/rest/clientSettings` was **removed**. Client settings are now served through the GraphQL stack.

Updated in 4.1:

- **create**
  - **Added parameters:** `allowModsToRequestCameraShare` (when `true`, moderators may ask a participant to share their webcam and the participant accepts or declines), `hideUsersWithoutCamera` (when `true`, the meeting starts with participants without a camera hidden from the webcam grid), `fileUploadMeetingQuotaMb` (meeting file quota in MB, default 100) and `fileUploadUserQuotaMb` (participant file quota in MB, default 25). File quotas require positive integers and zero does not disable them. Breakout rooms inherit the limits and keep separate usage.
  - **Added parameter:** `roomMode` marks the room with a room mode, applying nothing by itself. The room mode panel shows it picked, if the meeting offers it.
  - **Added options:** Parameter `disabledFeatures` supports `preFlight` and `roomModes`. With `preFlight`, nobody gets the pre-flight screen, nor the room modes that need it. With `roomModes`, moderators get neither the room mode panel nor the Room modes tab, and the server refuses to set a room mode. Both win over `userdata-bbb_pre_flight`, `userdata-bbb_pre_flight_room_modes` and the client settings.
  - **Added options:** Parameter `disabledFeatures` supports the new options `layoutView` (hides the "Layout view" button, so the hide-participants-without-camera option keeps its initial value) and `chatImageAttachments` (disables attaching, pasting, and dropping images in chat messages).

## API Data Types

There are three types in the API.

**String:**<br /> This data type indicates a (UTF-8) encoded string. When passing String values to BigBlueButton API calls, make sure that you use correctly URL-encoded UTF-8 values so international text will show up correctly. The string must not contain control characters (values 0x00 through 0x1F).

Some BigBlueButton API parameters put additional restrictions on which characters are allowed, or on the lengths of the string. These restrictions are described in the parameter documentation.

**Number:**<br /> This data type indicates a non-negative integer value. The parameter value must only contain the digits `0` through `9`. There should be no leading sign (`+` or `-`), and no comma or period characters.

**Boolean:**<br />A true/false value. The value must be specified as the literal string `true` or `false` (all lowercase), other values may be misinterpreted.

## API Security Model

The BigBlueButton API security model enables 3rd-party applications to make API calls (if they have the shared secret), but not allow other people (end users) to make API calls.

The BigBlueButton API calls are almost all made server-to-server. If you installed the package `bbb-demo` on your BigBlueButton server, you get a set of API examples, written in Java Server Pages (JSP), that demonstrate how to use the BigBlueButton API. These demos run as a web application in tomcat7. The web application makes HTTPS requests to the BigBlueButton server's API end point.

You can retrieve your BigBlueButton API parameters (API endpoint and shared secret) using the command

```bash
$ bbb-conf --secret
```

Here's a sample return

```
    URL: http://bbb.example.com/bigbluebutton/
    Secret: ECCJZNJWLPEA3YB6Y2LTQGQD3GJZ3F93
```

You should _not_ embed the shared secret within a web page and make BigBlueButton API calls within JavaScript running within a browser. The built-in debugging tools for modern browser would make this secret easily accessible to any user. Once someone has the shared secret for your BigBlueButton server, they could create their own API calls. The shared secret should only be accessible to the server-side components of your application (and thus not visible to end users).

### Configuration

The shared secret is located in the `/etc/bigbluebutton/bbb-web.properties` file.

Look for the parameter `securitySalt` (it's called `securitySalt` due to legacy naming of the string)

```properties
securitySalt=<your_salt>
```

We'll refer to this value as `sharedSecret`. When you first install BigBlueButton on a server, the packaging scripts create a random 32 character `sharedSecret`. You can also change the `sharedSecret` at anytime using the command `bbb-conf --setsecret`.

```bash
$ sudo bbb-conf --setsecret <new_shared_secret>
```

The following command will create a new 32 character shared secret for your server

```bash
$ sudo bbb-conf --setsecret \$(openssl rand -base64 32 | sed 's/=//g' | sed 's/+//g' | sed 's/\///g')
```

**IMPORTANT: DO NOT ALLOW END USERS TO KNOW YOUR SHARED SECRET OR ELSE YOUR SECURITY WILL BE COMPROMISED.**

There are other configuration values in bbb-web's configuration `bigbluebutton.properties` (overwritten by `/etc/bigbluebutton/bbb-web.properties` ) related to the lifecycle of a meeting. You don't need to understand all of these to start using the BigBlueButton API. For most BigBlueButton servers, you can leave the [default values](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties).

In BigBlueButton 2.5 support for additional hashing algorithms, besides sha1 and sha256, were added. These include sha384 and sha512. The `supportedChecksumAlgorithms` property in bbb-web defines which algorithms are supported. By default checksums can be validated with any of the supported algorithms. To remove support for one or more of these algorithms simply delete it from the configuration file.
If you drop support for sha256, (for example if you want to force only sha512 to be used) you will also need to update the `checkSumAlgorithmForBreakouts` property in akka-apps.

In `/etc/bigbluebutton/bbb-web.properties`:

```properties
supportedChecksumAlgorithms=sha512
```

In `/etc/bigbluebutton/bbb-apps-akka.conf`:

```properties
services {
  checkSumAlgorithmForBreakouts = "sha512"
  #...
}
```

And make sure to restart BigBlueButton.


### Usage

The implementation of BigBlueButton's security model lies in the controller `ApiController.groovy`. For each incoming API request, the controller computes a checksum out of the combination of the entire HTTPS query string and the server's shared secret. It then matches the incoming checksum against the computed checksum. If they match, the controller accepts the incoming request.

To use the security model, you must be able to create a SHA-1 checksum out of the call name _plus_ the query string _plus_ the shared secret that you configured on your server. To do so, follow these steps:

1. Create the entire query string for your API call without the checksum parameter.
   - Example for create meeting API call: `name=Test+Meeting&meetingID=abc123&attendeePW=111222&moderatorPW=333444`
2. Prepend the API call name to your string
   - Example for above query string:
     - API call name is `create`
     - String becomes: `createname=Test+Meeting&meetingID=abc123&attendeePW=111222&moderatorPW=333444`
3. Now, append the shared secret to your string
   - Example for above query string:
     - shared secret is `639259d4-9dd8-4b25-bf01-95f9567eaf4b`
     - String becomes: `createname=Test+Meeting&meetingID=abc123&attendeePW=111222&moderatorPW=333444639259d4-9dd8-4b25-bf01-95f9567eaf4b`
4. Now, find the SHA-1 sum for that string (implementation varies based on programming language).
   - the SHA-1 sum for the above string is: `1fcbb0c4fc1f039f73aa6d697d2db9ba7f803f17`
5. Add a checksum parameter to your query string that contains this checksum.
   - Above example becomes: `name=Test+Meeting&meetingID=abc123&attendeePW=111222&moderatorPW=333444&checksum=1fcbb0c4fc1f039f73aa6d697d2db9ba7f803f17`

You **MUST** send this checksum with **EVERY** API call. Since end users do not know your shared secret, they can not fake calls to the server, and they can not modify any API calls since changing a single parameter name or value by only one character will completely change the checksum required to validate the call.

**NOTE** Checksums for POST requests must be calculated using the URL query string as well. For example, if all request parameters are in the request body then the checksum will be calculated using an empty query string.

Implementations of the SHA-1 functionality exist in nearly all programming languages. Here are example methods or links to example implementations for various languages:

- [JavaScript](http://pajhome.org.uk/crypt/md5/)
  - describes MD5 also
- [Java](http://commons.apache.org/codec/)
  - You can use `org.apache.commons.codec.digest.DigestUtils` and call `DigestUtils.shaHex(string + sharedSecret)`
- [PHP](http://php.net/manual/en/function.sha1.php)
  - simply call `sha1(string . sharedSecret)`

### Error handling

In the case of an error, all API calls make a best-effort attempt to return a properly formatted XML that contains enough information for the caller to determine the source of the error.

Errors are returned with a `returncode` value of `FAILED` and a `message` and `messageKey` value. We will try very hard to keep the messageKey stable (unchanging) throughout the life of the API. However, the `message` value is a plain text (English) value that may change with time.

You can use the `messageKey` to determine the type of error and look up internationalized text within your own system if needed. For example, an invalid request may return an error message of "No conference with that meeting ID exists", but the messageKey is simple "invalidMeetingIdentifier".

## API Resources

### Administration

The following section describes the administration calls

| Resource            | Description                                                                                    |
| :------------------ | :--------------------------------------------------------------------------------------------- |
| create              | Creates a new meeting.                                                                         |
| join                | Join a new user to an existing meeting.                                                        |
| end                 | Ends meeting.                                                                                  |
| sendChatMessage     | Send a message to the public chat.                                                             |
| insertDocument      | Insert a batch of documents via API call                                                       |

### Monitoring

The following section describes the monitoring calls

| Resource         | Description                                       |
| :--------------- | :------------------------------------------------ |
| isMeetingRunning | Checks whether if a specified meeting is running. |
| getMeetings      | Get the list of Meetings.                         |
| getMeetingInfo   | Get the details of a Meeting.                     |

### Recording

| Resource               | Description                                                   |
| :--- | :--- |
| getRecordings          | Get a list of recordings.                                     |
| publishRecordings      | Enables publishing or unpublishing of a recording.            |
| deleteRecordings       | Deletes an existing recording                                 |
| updateRecordings       | Updates metadata in a recording.                              |
| getRecordingTextTracks | Get a list of the caption/subtitle.                           |
| putRecordingTextTrack  | Upload a caption or subtitle file to add it to the recording. |
| getRecordingProcessingInfo | Tell whether the server still has recordings to process.  |

## API Calls

The following response parameters are standard to every call and may be returned from any call.

**Parameters:**

| Param Name | Required / Optional | Type   | Description                                                                                                                                                                                                                                                                                                                          |
| :--- | :--- | :---- | :--- |
| checksum   | Varies              | String | See the [API Security ModelAnchor](#api-security-model) section for more details on the usage for this parameter.<br /> This is basically a SHA-1 hash of `callName + queryString + sharedSecret`. The security salt will be configured into the application at deploy time. All calls to the API must include the checksum parameter. |

**Response:**

| Param Name | When Returned | Type   | Description |
| :--- | :--- | :----- | :--- |
| returncode | Always | String | Indicates whether the intended function was successful or not. Always one of two values:<br /><br />`FAILED` – There was an error of some sort – look for the message and messageKey for more information. Note that if the `returncode` is FAILED, the call-specific response parameters marked as “always returned” will not be returned. They are only returned as part of successful responses.<br /><br />`SUCCESS` – The call succeeded – the other parameters that are normally associated with this call will be returned. |
| message    | Sometimes | String | A message that gives additional information about the status of the call. A message parameter will always be returned if the returncode was `FAILED`. A message may also be returned in some cases where returncode was `SUCCESS` if additional information would be helpful.|
| messageKey | Sometimes | String | Provides similar functionality to the message and follows the same rules. However, a message key will be much shorter and will generally remain the same for the life of the API whereas a message may change over time. If your third party application would like to internationalize or otherwise change the standard messages returned, you can look up your own custom messages based on this messageKey.|

### `GET` `POST` create

Creates a BigBlueButton meeting.

The create call is idempotent: you can call it multiple times with the same parameters without side effects. This simplifies the logic for joining a user into a session as your application can always call create before returning the join URL to the user. This way, regardless of the order in which users join, the meeting will always exist when the user tries to join (the first `create` call actually creates the meeting; subsequent calls to `create` simply return `SUCCESS`).

The BigBlueButton server will automatically remove empty meetings that were created but have never had any users after a number of minutes specified by `meetingExpireIfNoUserJoinedInMinutes` defined in bbb-web's properties.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/create?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={createEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/create?name=Test&meetingID=test01&checksum=1234
- http&#58;//yourserver.com/bigbluebutton/api/create?name=Test&meetingID=test01&moderatorPW=mp&attendeePW=ap&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/create?name=Test&meetingID=test01&moderatorPW=mp&attendeePW=ap&meta_presenter=joe&meta_category=education&checksum=abcd

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <meetingID>Test</meetingID>
  <internalMeetingID>640ab2bae07bedc4c163f679a746f7ab7fb5d1fa-1531155809613</internalMeetingID>
  <parentMeetingID>bbb-none</parentMeetingID>
  <attendeePW>ap</attendeePW>
  <moderatorPW>mp</moderatorPW>
  <createTime>1531155809613</createTime>
  <`voiceBridge`>70757</`voiceBridge`>
  <dialNumber>613-555-1234</dialNumber>
  <createDate>Mon Jul 09 17:03:29 UTC 2018</createDate>
  <hasUserJoined>false</hasUserJoined>
  <duration>0</duration>
  <hasBeenForciblyEnded>false</hasBeenForciblyEnded>
  <messageKey>duplicateWarning</messageKey>
  <message>This conference was already in existence and may currently be in progress.</message>
</response>
```

#### POST request
You can also include a payload in the request, it may be useful in cases where some of the query parameters are big enough to exceed the maximum number of characters in URLs. BigBlueButton supports a POST request where the parameters that usually would be passed in the URL, can be sent through the body, see example below:

```bash
curl --request POST \
  --url https://<your-host>/bigbluebutton/api/create \
  --header 'Content-Type: application/x-www-form-urlencoded' \
  --data welcome=Welcome \
  --data allowStartStopRecording=true \
  --data attendeePW=ap \
  --data autoStartRecording=false \
  --data meetingID=random-1730297 \
  --data moderatorPW=mp \
  --data name=random-1730297 \
  --data record=false \
  --data `voiceBridge`=71296 \
  --data checksum=1234;
```

It will be further explored in the next section the possibility of sending other data types in the payload as well.

One other think to pay attention is to not include any of the parameters in both the URL and the body, or else it will pop a `checksum does not match` error:

```xml
<response>
<returncode>FAILED</returncode>
<messageKey>checksumError</messageKey>
<message>Checksums do not match</message>
</response>
```

#### Shared Notes Initial Content

You can send initial content for the shared notes. It can be done with the create parameter `sharedNotesInitialContentJsonUrl` containing the URL from which the content will be fetched, or send the content directly via the `create` payload.

If you choose the second option (sending content directly), the POST request payload must be as follows:

```xml
<modules>
   <module name="sharedNotesInitialContentJson">
      <![CDATA[
        [
          {
            "id": "00000000-0000-0000-0000-000000000000",
            "type": "paragraph",
            "props": {
              "textAlignment": "left",
              "backgroundColor": "default",
              "textColor": "default"
            },
            "content": [
              {
                "type": "text",
                "text": "Welcome to BigBlueButton Shared Notes! Start collaborating here...",
                "styles": {}
              }
            ],
            "children": []
          }
        ]
      ]]>
   </module>
</modules>
```

Pay close attention: the initial content JSON structure must be as described in [BlockNote's documentation](https://www.blocknotejs.org/docs/foundations/document-structure?utm_source=chatgpt.com#block-properties). The same applies to the create parameter `sharedNotesInitialContentJsonUrl` (the content inside the URL must have the same structure).

Alternatively, the initial content can be provided as plain Markdown instead of the BlockNote JSON structure. The Markdown is carried untouched through the pipeline and converted to BlockNote blocks on the shared-notes server before seeding the empty document. There are three ways to provide it:

| Parameter | Type | Description |
| --- | --- | --- |
| `sharedNotesInitialContentMarkdown` | create parameter | Raw Markdown sent inline as a `create` parameter. Suitable for short content that fits within URL length limits. |
| `sharedNotesInitialContentMarkdownUrl` | create parameter | URL from which the raw Markdown will be fetched by the server. |
| `sharedNotesInitialContentMarkdown` | POST module | Raw Markdown sent in the POST body via an xml module, for content too large for a query string. |

The expected format is raw Markdown (headings, lists, emphasis, etc.), not the BlockNote JSON structure.

To send the Markdown in the POST body, use the same `<modules>` envelope as the JSON variant:

```xml
<modules>
   <module name="sharedNotesInitialContentMarkdown">
      <![CDATA[
# Welcome to BigBlueButton Shared Notes

Start collaborating here...

- First item
- Second item
      ]]>
   </module>
</modules>
```

**Precedence:** the BlockNote JSON initial content takes precedence over the Markdown. When both JSON and Markdown are supplied, the JSON is used to seed the document, and the Markdown is only used as a fallback when the JSON is absent, empty, or cannot be converted to a valid document. Within the Markdown options, the create parameter `sharedNotesInitialContentMarkdownUrl` is resolved first, then the inline `sharedNotesInitialContentMarkdown` create parameter, and finally the POST module.

**URL fetch constraints:** the two URL variants (`sharedNotesInitialContentJsonUrl` and `sharedNotesInitialContentMarkdownUrl`) are fetched by the server through the same DNS-pinned, hardened path used for plugin, presentation and callback URLs. Integrators must be aware of the following, since a URL that violates them yields empty initial content silently (the meeting is still created):

- **HTTPS only.** By default only `https` URLs are accepted (`fetchUrlSupportedProtocols=https`); an `http://` URL is rejected. Local, loopback, site-local and link-local addresses are always blocked. Use `fetchUrlBlockedExternalHosts` to block additional public hosts, or `fetchUrlAllowedLocalHosts` to allow specific internal hosts to resolve to private addresses.
- **Payload cap.** The fetched response must not exceed `maxSharedNotesInitialContentUrlPayloadSize` (default `1024` KiB). Larger responses are dropped.
- **Timeout.** The connect and socket timeout is 6000 ms; a slower endpoint is treated as a failed fetch.

#### Pre-upload Slides

You can upload slides within the create call. If you do this, the BigBlueButton server will immediately download and process the slides.

You can pass the slides as a URL or embed the slides in base64 as part of the POST request. For embedding the slides, you have to send a HTTPS POST request (by default, the total size of the POST request can't exceed 2MB, so embedding very large slides won't work). The URL Resource has to be the same as the previously described.

In the body part, you would append a simple XML like the example below:

```xml
<modules>
   <module name="presentation">
      <document url="http://www.sample-pdf.com/sample.pdf" filename="report.pdf"/>
      <document name="sample-presentation.pdf">JVBERi0xLjQKJ....
        [clipped here]
        ....0CiUlRU9GCg==
      </document>
   </module>
</modules>
```

When you need to provide a document using a URL, and the document URL does not contain an extension, you can use the `filename` parameter, such as `filename=test-results.pdf` to help the BigBlueButton server determine the file type (in this example it would be a PDF file).

**From `2.5.x` and on** there are also 3 optional parameters one can provide, those parameters are:

| Parameter      | Description                                                          | Default Value |
| -------------- | -------------------------------------------------------------------- | ------------- |
| `downloadable` | Dictates if the presentation can be downloaded                       | `false`       |
| `removable`    | Dictates if one can remove the presentation.                         | `true`        |
| `current`      | Dictates if the presentation should become the current presentation. | `false`       |

In the payload the variables are passed inside each `<document>` tag of the xml, as follows:

```xml
<document downloadable="false" removable="true" url="http://www.sample-pdf.com/sample.pdf" filename="report.pdf"/>
<document removable="false" current="true" name="sample-presentation.pdf">JVBERi0xLjQKJ....
  [clipped here]
  ....0CiUlRU9GCg==
</document>
```

The first file with current="true" will be loaded in the client. If no file has current="true", the first one will be loaded in the client.
The processing of the other documents will continue in the background and they will be available for display when the user select one of them from the client.

A request may carry at most `maxPresentationsPerRequest` documents (10 by default; the default presentation is not counted); see [Limit the number of presentations per API request](/administration/customize#limit-the-number-of-presentations-per-api-request). The document that is loaded first in the client is always kept, the remaining slots go to the other documents in the order they appear in the request, and the documents beyond that are not uploaded. The meeting is still created, and the response carries the `messageKey` `documentsDropped` with a `message` saying how many documents were accepted. All document URLs are checked before the limit is applied, so a malformed URL fails the call with the `messageKey` `invalidPresentationUrl` even when its document would not have been uploaded.

For more information about the pre-upload slides check the following [link](http://groups.google.com/group/bigbluebutton-dev/browse_thread/thread/d36ba6ff53e4aa79).

#### clientSettingsOverride

We support overriding the client settings (the entire set of options can be found in `/usr/share/bigbluebutton/html5-client/private/config/settings.yml`, the shipped defaults that `/etc/bigbluebutton/bbb-html5.yml` overrides) as part of the CREATE call.
Note that these values would have higher precedence over customizations made in `/etc/bigbluebutton/bbb-html5.yml`.

By default this overriding approach on CREATE is disabled. To enable it, set `allowOverrideClientSettingsOnCreateCall=true` in `/etc/bigbluebutton/bbb-web.properties` and restart bbb-web. This is a **server-side setting only** — it is not read from the create request, so passing `allowOverrideClientSettingsOnCreateCall` as a `/create` parameter has no effect.

Because the POST body is not covered by the `/create` [checksum](#api-security-model), only enable this on servers where the signed parameters of the create request are not visible to users. As an alternative that keeps the settings on a checksummed GET parameter, see [`clientSettingsOverrideJsonUrl`](#get-post-create), which does not require `allowOverrideClientSettingsOnCreateCall`.

You can construct the HTTPS POST request as follows:

```
curl -s -X POST "$URL/$CONTROLLER?$PARAMS&checksum=$CHECKSUM" --header "Content-Type: application/xml" --data '
<modules>
   <module name="clientSettingsOverride">
         <![CDATA[
         {
            "public": {
               "kurento": {
                  "wsUrl": "wss://test.bigbluebutton.org/bbb-webrtc-sfu"
               },
               "app": {
                    "clientTitle": "Test",
                    "helpLink": "https://www.bigbluebutton.org",
                    "autoJoin": false,
                    "askForConfirmationOnLeave": false,
                    "userSettingsStorage": "local",
                    "defaultSettings": {
                     "application": {
                        "overrideLocale": "en"
                     }
                    }
                }
            }
         }
         ]]>
   </module>
</modules>'
```

#### Upload slides from external application to a live BigBlueButton session

For external applications that integrate to BigBlueButton using the [insertDocument](/development/api#post-insertdocument) API call, `presentationUploadExternalUrl` and `presentationUploadExternalDescription` parameters can be used in the `create` API call in order to display a button and a message in the bottom of the presentation upload dialog.

Clicking this button will open the URL in a new tab that shows the file picker for the external application. The user can then select files in the external application and they will be sent to the live session.

#### Meeting Ended Callback URL

You can ask the BigBlueButton server to make a callback to your application when the meeting ends.
Upon receiving the callback your application could, for example, change the interface for the user to hide the 'join' button.

To specify the callback to BigBlueButton, pass a URL using the parameter `meetingEndedURL` on the `create` request.
When the BigBlueButton server ends the meeting, it will make an HTTP GET request to the passed URL.

BigBlueButton will add two query parameters to the URL:
`meetingID`, the meeting ID that was passed on the create API call,
and `recordingmarks=true|false`,
which provides a hint as to whether a recording will be generated for the meeting.
The value will be `true` if the meeting was set to be recorded
(`record=true` was passed on the create API call)
and recording was started during the live session
(a moderator clicked the Start/Stop Record button during the meeting,
or `autoStartRecording=true` was passed on the create call).

For example, to specify the callback URL as
```
https://myapp.example.com/meetingEndedCallback?token=a817dde5-0a18-43ad-9016-2d5d4c758a50
```
add the following parameter to the `create` API call:
```
&meetingEndedURL=https%3A%2F%2Fmyapp.example.com%2FmeetingEndedCallback%3Ftoken%3Da817dde5-0a18-43ad-9016-2d5d4c758a50
```
(note the callback URL needs to be URLEncoded).
The actual URL that the callback will be made to, for a meeting created with `meetingID=test01`, will look like
```
https://myapp.example.com/meetingEndedCallback?token=a817dde5-0a18-43ad-9016-2d5d4c758a50&recordingmarks=true&meetingID=test01
```
BigBlueButton appends the parameters to the query string that your URL already has
and does not replace a parameter of the same name:
if your URL already contains `meetingID` or `recordingmarks`, the callback carries both values, yours first.
Your existing parameters keep their values, but BigBlueButton may re-encode them
(for example, `redirect=https://x/a` is sent as `redirect=https%3A%2F%2Fx%2Fa`),
so do not rely on the raw query string, for example to verify a signature over it.

For security reasons, the callback URL that your application generates should be authenticated in some way,
to prevent malicious users from causing your application to think a meeting has ended while it is still running.
The recommended way to do this is to include an unguessable parameter on the URL,
and then verify this parameter when you receive the callback request.
For example, you could include a randomly generated one-time-use token,
or a signed claim in a [JWT](https://en.wikipedia.org/wiki/JSON_Web_Token).
We strongly recommend using `https` URLs.

This function was previously implemented using the parameter name `meta_endCallbackUrl`,
which applications should no longer use.
`meta_*` parameters may be exposed to users in the meeting,
leaking any secret token or signed parameters that the application included in the URL.


#### Learning Analytics Dashboard callback URL

You can ask the BigBlueButton server to make a callback to your application when the meeting ends. Upon receiving the callback, your application can retrieve and save the Learning Analytics Dashboard data for long-term storage, analysis, or integration with your own learning management system.

To specify the callback to BigBlueButton, pass a URL using the meta-parameter `meta_analytics-callback-url` on the `create` command. When the BigBlueButton server ends the meeting, it will check if `meta_analytics-callback-url` is set and, if so, make an HTTP POST request to the given URL.

For example, to specify the callback URL as

```
  https://myapp.example.com/analytics-callback?meetingID=test01
```

add the following parameter to the `create` API call: `&meta_analytics-callback-url=https%3A%2F%2Fmyapp.example.com%2Fanalytics-callback%3FmeetingID%3Dtest01` (note the analytics callback URL needs to be URLEncoded).

The callback will be a POST request with a JSON body containing the complete analytics data. The JSON structure includes:

**Top-level fields:**
- `version` - API version (e.g., "1.0")
- `meeting_id` - The meeting ID provided during meeting creation
- `internal_meeting_id` - The internal meeting ID used by BigBlueButton
- `data` - Object containing all analytics data (see below)

**Data object structure:**
- `metadata` - Meeting metadata including:
  - `analytics_callback_url` - The callback URL that was configured
  - `is_breakout` - Whether this was a breakout room ("true"/"false")
  - `meeting_name` - The name of the meeting
  - Additional custom metadata fields passed during meeting creation
- `duration` - Total meeting duration in seconds
- `start` - Meeting start timestamp (ISO 8601 format)
- `finish` - Meeting end timestamp (ISO 8601 format)
- `attendees` - Array of attendee objects, each containing:
  - `ext_user_id` - External user ID
  - `name` - User's display name
  - `moderator` - Boolean indicating if user was a moderator
  - `joins` - Array of join timestamps
  - `leaves` - Array of leave timestamps
  - `duration` - Total time user spent in meeting (seconds)
  - `recent_talking_time` - Recent talking activity
  - `engagement` - Object with engagement metrics:
    - `chats` - Number of chat messages sent
    - `talks` - Number of talk events
    - `raisehand` - Number of times hand was raised
    - `emojis` - Number of emoji reactions
    - `poll_votes` - Number of poll votes cast
    - `talk_time` - Total talk time in seconds
  - `sessions` - Array of session objects with detailed join/leave events
- `files` - Array of presentation files used during the meeting
- `polls` - Array of poll objects with poll data and results

**Example payload:**

```json
{
  "version": "1.0",
  "meeting_id": "random-1397955",
  "internal_meeting_id": "82de1f45d28e38b6ab1e304aa39bfece5700cb64-1769423218203",
  "data": {
    "metadata": {
      "analytics_callback_url": "https://myapp.example.com/analytics-callback",
      "is_breakout": "false",
      "meeting_name": "My Meeting"
    },
    "duration": 16,
    "start": "2026-01-26T11:26:58.000+01:00",
    "finish": "2026-01-26T11:27:14.000+01:00",
    "attendees": [
      {
        "ext_user_id": "w_vi6djg93icce",
        "name": "John Doe",
        "moderator": true,
        "joins": ["2026-01-26T11:27:02.000+01:00"],
        "leaves": ["2026-01-26T11:27:14.000+01:00"],
        "duration": 12,
        "engagement": {
          "chats": 1,
          "talks": 0,
          "raisehand": 0,
          "emojis": 0,
          "poll_votes": 0,
          "talk_time": 0
        }
      }
    ],
    "files": ["presentation.pdf"],
    "polls": []
  }
}
```

#### Recording ready callback URL

You can ask the BigBlueButton server to make a callback to your application when the recording for a meeting is ready for viewing. Upon receiving the callback your application could, for example, send the presenter an e-mail to notify them that their recording is ready.

To specify the callback to BigBlueButton, pass a URL using the meta-parameter `meta_bbb-recording-ready-url` on the `create` command. Later, when the BigBlueButton server finishes processing the recording, it will check if `meta_bbb-recording-ready-url` is set and, if so, make a HTTP POST request to the given URL.

For example, given the callback URL

```
https://example.com/api/v1/recording_status
```

to pass this to BigBlueButton add the following parameter to the `create` API call: `&meta_bbb-recording-ready-url=https%3A%2F%2Fexample.com%2Fapi%2Fv1%2Frecording_status` (note the callback URL needs to be URLEncoded).

Later, when the recording is ready, the BigBlueButton server will make an HTTPS POST request to this URL (https is supported and recommended).

The POST request body will be in the standard `application/x-www-form-urlencoded` format. The body will contain one parameter, named `signed_parameters`. The value of this parameter is a JWT (JSON Web Tokens) encoded string.

The JWT will be encoded using the "HS256" method. (i.e. the header should be `{ "typ": "JWT", "alg": "HS256" }` ). The payload will contain a the following JSON keys:

- `meeting_id` - The value will be the meeting_id (as provided on the BigBlueButton create API call).
- `record_id` - The identifier of the specific recording to which the notification applies. This corresponds to the IDs returned in the getRecordings api, and the `internalMeetingId` field on the getMeetingInfo request.

The secret used to sign the JWT message will be the shared secret of the BigBlueButton API endpoint that was used to create the original meeting.

The receiving endpoint should respond with one of the following HTTP codes to indicate status, as described below. Any response body provided will be ignored, although it may be logged as part of error handling.

| Response Code | Description                                                                                                                                                                                                                             |
| ------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 2XX           | All HTTP 2XX codes are treated the same way - the endpoint has received the notification, and the recording system will consider the callback completed. I suggest using the 200, 202, or 204 codes as appropriate to your application. |
| 3XX           | Redirections are not supported, and will be treated as an error.                                                                                                                                                                        |
| 401           | The shared secret does not match.                                                                                                                                                                                                       |
| 410           | The callback is for a meeting/session/recording that has been deleted in the application. This code may in the future trigger the recording system to cancel the recording processing or unpublish and delete the recording.            |

All other HTTP response codes will be treated as transient errors.

### `GET` join

Joins a user to the meeting specified in the meetingID parameter.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/join?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={joinEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/join?meetingID=test01&role=moderator&fullName=John&checksum=1234
- http&#58;//yourserver.com/bigbluebutton/api/join?meetingID=test01&role=viewer&fullName=Mark&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/join?meetingID=test01&role=viewer&fullName=Chris&createTime=273648&checksum=abcd

**Example Response:**

There is a XML response for this call only when the `redirect` parameter is set to `false`. You should simply redirect the user to the call URL, and they will be entered into the meeting.

```xml
<response>
  <returncode>SUCCESS</returncode>
  <messageKey>successfullyJoined</messageKey>
  <message>You have joined successfully.</message>
  <meeting_id>640ab2bae07bedc4c163f679a746f7ab7fb5d1fa-1531155809613</meeting_id>
  <user_id>w_euxnssffnsbs</user_id>
  <auth_token>14mm5y3eurjw</auth_token>
  <session_token>ai1wqj8wb6s7rnk0</session_token>
  <url>https://yourserver.com/client/BigBlueButton.html?sessionToken=ai1wqj8wb6s7rnk0</url>
</response>
```

#### User metadata parameters

Any `join` parameter whose name starts with `userdata-` is accepted and stored as metadata of that user, the per-user counterpart of the `meta_` parameters of [`create`](#get-post-create). The name after the prefix must not contain another `-`, or bbb-web drops the parameter; `getJoinUrl` additionally only forwards names made of letters, digits, `_` and `.`. The value is kept with the user for the lifetime of the meeting and is:

- delivered to that user's HTML5 client when it loads, where the `bbb_` parameters listed below change the look and default behaviour of the client for that user only;
- available to bbb-apps-akka, which enforces the recording parameters on the server side;
- written to the recording events (the `userdata` attribute of `ParticipantJoinEvent` in `events.xml`), where recording processing scripts can read it;
- inherited by the user's breakout room sessions: a `userdata-` parameter passed on the parent room join also applies in the breakout rooms, unless the breakout join URL sets the same parameter explicitly.

The `bbb_` prefix, that is every `userdata-bbb_*` parameter, is reserved for BigBlueButton. Integrations that attach their own per-user data must use their own prefix (for example `userdata-myapp_cohort=2026A`); such parameters are stored and passed along unchanged, and the client ignores them.

Values are URL encoded. The client parses each value as JSON where possible and otherwise keeps it as a string, so booleans are written `true` or `false`, and lists are JSON arrays with double quotes: `["draw","text"]` is passed as `userdata-bbb_presenter_tools=%5B%22draw%22%2C%22text%22%5D`.

A value of the wrong type is ignored and the default applies: a boolean parameter only accepts `true` or `false` (in any letter case) and `1` or `0`, so `yes` or an empty value fall back to the default, and a list parameter only accepts a list of text values, so `draw,text` and `[draw,text]` fall back as well. Lists written with single quotes (`['draw','text']`), as older versions of this documentation showed, are still read. The client logs a warning with the name of each parameter it ignores. This is how the client reads them: `userdata-bbb_record_permission` and `userdata-bbb_record_video` are also read by the server, which has no such fallback, so send only `true` or `false` in those; apart from `1` and `0`, the client reads any other value there as `false`.

Each parameter overrides one default of the client's `settings.yml`, named in the **Default** column; the same key can be changed for the whole server in `/etc/bigbluebutton/bbb-html5.yml` (see [Configuration Files](/administration/configuration-files)).

[`getJoinUrl`](#get-post-getjoinurl) forwards `userdata-` parameters into the new session it creates. Moderators can pass any of them, except inside a breakout room; for viewers, and for everyone in a breakout room, the parameters named in `getJoinUrlUserdataBlocklist` in `bbb-web.properties` are dropped (by default the recording, transparent listen-only and whiteboard tool parameters). Set the list to `all` to drop every `userdata-` parameter in those cases.

Tools for experimenting:

- [API Mate](https://bigbluebutton.github.io/api-mate/) builds `join` URLs with user metadata interactively; `sudo bbb-conf --secret` prints a link that opens it with your server and secret filled in.
- A URL encoder such as [this one](https://meyerweb.com/eric/tools/dencoder/) helps with values that need encoding, like CSS or JSON arrays.

##### Application parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_auto_join_audio` | If `false`, the audio prompt (microphone or listen only) does not open when the client loads; the user joins audio later from the actions bar. | `true` (`public.app.autoJoin`) |
| `userdata-bbb_pre_flight` | If `true`, the user sets up their devices in a screen shown before joining the session, in place of the audio modal and the video preview modal. A guest waits for approval in this screen too: the guest lobby is shown in it instead of on a page of its own. `bbb_auto_join_audio`, `bbb_skip_check_audio` and `bbb_skip_check_audio_on_first_join` no longer apply; `bbb_auto_share_webcam` still sets the camera toggle's initial state. Bots join without it. A meeting created with `disabledFeatures=preFlight` has no pre-flight, and so no room modes, whatever this parameter says. Added in 4.1. | `false` (`public.app.preFlight.enabled`) |
| `userdata-bbb_pre_flight_room_modes` | If `true`, a moderator entering a room that has no room mode yet also gets a room mode panel, beside the pre-flight's setup panel, or as a tab next to it on a phone or a tablet. It offers the modes of `public.app.preFlight.roomModes.modes`, class and meeting by default. Starting the room with a mode picked applies it right after the join, unless another moderator is already in the room or set a mode meanwhile; starting without one leaves the room as it was created, and the panel shows again to the next moderator. Inside the room, moderators also get a room modes tab in the settings window to change the mode: the new mode's settings are applied, and what no mode sets stays as it is. In a meeting that keeps its events (created with `record=true` or `meetingKeepEvents=true`), every apply, the current mode included, is recorded in them as a `RoomConfiguredEvent`, with the mode, the settings the room has once it is applied and who applied it, and so reaches the meeting's `events.xml`. Needs the pre-flight (`bbb_pre_flight`). A meeting created with `disabledFeatures=roomModes` or `disabledFeatures=preFlight` has neither the panel nor the tab, whatever this parameter says. The server refuses to set a room mode in it, and removes the user who tries when akka-apps has `ejectOnViolation` on, as for the other disabled features. Added in 4.1. | `false` (`public.app.preFlight.roomModes.enabled`) |
| `userdata-bbb_client_title` | Text used as the browser tab title. | `BigBlueButton` (`public.app.clientTitle`) |
| `userdata-bbb_force_listen_only` | If `true`, the user can only join audio in listen-only mode; the microphone option is hidden. Moderators are not affected. | `false` (`public.app.forceListenOnly`) |
| `userdata-bbb_listen_only_mode` | If `false`, the listen-only option is removed from the audio prompt, so the user must join with a microphone. Only read when the meeting's audio bridge (`audioBridge`, default `livekit`) is `bbb-webrtc-sfu`; with `livekit` the listen-only option is not offered anyway, unless `bbb_force_listen_only` forces it, because users join through a muted microphone connection instead. | `true` (`public.app.listenOnlyMode`) |
| `userdata-bbb_skip_check_audio` | If `true`, the echo test is skipped when the user joins with a microphone. | `false` (`public.app.skipCheck`) |
| `userdata-bbb_skip_check_audio_on_first_join` | If `true`, the echo test is skipped the first time the user joins with a microphone in a session; it is shown again if the user leaves and rejoins audio. No effect when `bbb_skip_check_audio` is `true`. Added in 2.3. | `false` (`public.app.skipCheckOnJoin`) |
| `userdata-bbb_skip_echotest_if_previous_device` | If `true`, the echo test is skipped when the browser has stored working input and output devices from an earlier session. Ignored on mobile devices. Added in 3.0. | `false` (`public.app.skipEchoTestIfPreviousDevice`) |
| `userdata-bbb_override_default_locale` | Locale code (for example `de`) to use instead of the browser's preferred language. Added in 2.3. | none |
| `userdata-bbb_direct_leave_button` | If `false`, the leave button is removed from the navigation bar and the user leaves through the options menu instead. Added in 2.7. | `true` (`public.app.defaultSettings.application.directLeaveButton`) |
| `userdata-bbb_show_session_details_on_join` | If `true`, the session details window opens when the user joins. Added in 3.0. | `false` (`public.layout.showSessionDetailsOnJoin`) |
| `userdata-bbb_show_animations_default` | If `false`, the animations setting (reactions, whiteboard toolbar fading and the like) starts turned off for the user. | `true` (`public.app.defaultSettings.application.animations`) |
| `userdata-bbb_record_permission` | `true` lets the user start and stop the recording whatever their role; `false` prevents it even for a moderator. Checked by the client and enforced by bbb-apps-akka; the meeting must allow it (`allowStartStopRecording`). Added in 3.0. | none: moderators may record |
| `userdata-bbb_record_permission_tooltip` | Text shown as the tooltip of the recording indicator for a user who is not allowed to record. Added in 3.0. | none |

##### Branding parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_display_branding_area` | If `false`, the branding area (the logo in the sidebar navigation) is hidden. | `true` (`public.app.branding.displayBrandingArea`) |

##### Shortcut parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_shortcuts` | JSON array of the keyboard shortcuts that stay enabled, by their name in `public.app.shortcuts`: `openOptions`, `toggleUserList`, `openLeaveMenu`, `toggleMute`, `joinAudio`, `leaveAudio`, `togglePublicChat`, `hidePrivateChat`, `closePrivateChat`, `raiseHand`, `openActions`, `openDebugWindow`. Shortcuts not listed are disabled; `%5B%5D` (an empty array) disables them all. | all shortcuts in `public.app.shortcuts` |
| `userdata-bbb_show_shortcuts_in_tooltips` | If `false`, the tooltips of the buttons that have a keyboard shortcut do not show it (e.g. "Mute (Alt + M)"). The shortcut is never shown on mobile devices, nor for shortcuts disabled through `bbb_shortcuts`. Added in 4.0.5. | `true` (`public.app.showShortcutsInTooltips`) |

##### Media parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_auto_share_webcam` | If `true`, the webcam sharing dialog opens automatically when the client loads, together with the audio prompt when that opens too. No effect when `bbb_enable_video` is `false`. | `false` (`public.kurento.autoShareWebcam`) |
| `userdata-bbb_preferred_camera_profile` | Id of the camera profile preselected in the webcam dialog, out of `public.kurento.cameraProfiles` (for example `low`, `medium`, `high`). | the profile marked `default` (`medium`) |
| `userdata-bbb_enable_video` | If `false`, the webcam sharing button is hidden and the user cannot share a webcam. | `true` (`public.kurento.enableVideo`) |
| `userdata-bbb_record_video` | If `false`, the user's webcam is not recorded. Enforced by bbb-apps-akka. | `true` |
| `userdata-bbb_skip_video_preview` | If `true`, the webcam preview dialog is skipped and sharing starts right away. | `false` (`public.kurento.skipVideoPreview`) |
| `userdata-bbb_skip_video_preview_on_first_join` | If `true`, the webcam preview dialog is skipped the first time the user shares a webcam in a session; it is shown again on later shares. Added in 2.3. | `false` (`public.kurento.skipVideoPreviewOnFirstJoin`) |
| `userdata-bbb_skip_video_preview_if_previous_device` | If `true`, the webcam preview dialog is skipped when the browser has a stored camera from an earlier session. Added in 3.0. | `false` (`public.kurento.skipVideoPreviewIfPreviousDevice`) |
| `userdata-bbb_mirror_own_webcam` | If `false`, the user sees their own webcam unmirrored. Does not change what other users see. | `true` (`public.app.mirrorOwnWebcam`) |
| `userdata-bbb_transparent_listen_only` | If `false`, listen-only users get a receive-only audio connection instead of a muted microphone connection that can be unmuted without rejoining. Only read when the meeting's audio bridge is `bbb-webrtc-sfu`; the `livekit` bridge always works this way. | `true` (`public.media.transparentListenOnly`) |
| `userdata-bbb_transcription_provider` | Speech-to-text provider for live captions: `webspeech` (speech recognition in the browser) or the name of the server-side provider the transcription service is set up for, such as `gladia` or `vosk` (see [Enable live captions](/administration/customize#enable-live-captions)). Added in 3.0. | `webspeech` (`public.app.audioCaptions.provider`) |

##### Presentation parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_force_restore_presentation_on_new_events` | If `false`, a presentation the user has minimized stays minimized when the presenter changes slide, zooms or draws; if `true`, it is restored on such events. | `true` (`public.presentation.restoreOnUpdate`) |

##### Whiteboard parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_multi_user_pen_only` | If `true`, a user who is neither moderator nor presenter only gets the pen tool (plus the hand tool when viewers may pan) when the whiteboard is in multi-user mode. | `false` (`public.whiteboard.toolbar.multiUserPenOnly`) |
| `userdata-bbb_presenter_tools` | JSON array of the toolbar items available to the user while they are presenter. The ids are the ones listed under `public.whiteboard.toolbar.presenterTools`: `select`, `hand`, `draw`, `eraser`, `arrow`, `text`, `note`, `rectangle`, `ellipse`, `diamond`, `triangle`, `trapezoid`, `rhombus`, `hexagon`, `cloud`, `star`, `oval`, `x-box`, `check-box`, `arrow-left`, `arrow-up`, `arrow-down`, `arrow-right`, `line`, `frame`, `highlight`, `delete-selected-items`, `more` and `actions`. | all (`public.whiteboard.toolbar.presenterTools`) |
| `userdata-bbb_multi_user_tools` | Same as `bbb_presenter_tools`, for a user who is neither moderator nor presenter while the whiteboard is in multi-user mode. | all (`public.whiteboard.toolbar.multiUserTools`) |
| `userdata-bbb_initial_selected_tool` | Id of the tool selected when the user's whiteboard first loads. Accepts the tool and geometric shape ids listed under `bbb_presenter_tools`, except `more`, `actions` and `delete-selected-items`. Invalid or unavailable values use the configured initial tool, then `draw`, then the first available selectable tool. If none is available, no drawing tool is selected. Tool restrictions still apply. A valid saved selection takes priority on reload; the user can pick another tool at any time. Added in 3.0. | `draw` (`public.whiteboard.toolbar.initialSelectedTool`) |

##### Theming and styling parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_custom_style` | URL-encoded CSS applied to the client for this user. See [Changing the background color of the HTML client](/administration/customize#changing-the-background-color-of-the-html-client) for an example. | none |
| `userdata-bbb_custom_style_url` | URL of a stylesheet loaded into the client for this user. | none (`public.app.customStyleUrl`) |
| `userdata-bbb_prefer_dark_theme` | `true` starts the client in dark mode, `false` in light mode. Takes precedence over the configured default and over the operating system preference that `public.app.darkTheme.autoDetectFromSystem` follows. Added in 3.0. | `false` (`public.app.defaultSettings.application.darkTheme`) |

##### Layout parameters

| Parameter | Description | Default |
| --- | --- | --- |
| `userdata-bbb_hide_presentation_on_join` | If `true`, the presentation area starts minimized; the user can restore it. Added in 2.6. | `false` (`public.layout.hidePresentationOnJoin`) |
| `userdata-bbb_show_participants_on_login` | If `true`, the user list panel is open when the user joins. Takes precedence over `bbb_show_public_chat_on_login`. | `false` (`public.layout.showParticipantsOnLogin`) |
| `userdata-bbb_show_public_chat_on_login` | If `false`, the public chat panel is closed when the user joins. This does not disable chat. | `true` (the opposite of `public.chat.startClosed`) |
| `userdata-bbb_hide_nav_bar` | If `true`, the navigation bar (the top of the client) is not shown. Added in 2.4. | `false` |
| `userdata-bbb_hide_actions_bar` | If `true`, the actions bar (the bottom of the client) is not shown. Added in 2.4. | `false` |
| `userdata-bbb_default_layout` | Layout the client starts in: `UNIFIED_LAYOUT`, `CAMERAS_ONLY`, `PRESENTATION_ONLY`, `PARTICIPANTS_AND_CHAT_ONLY` or `MEDIA_ONLY`. The `enforceLayout` join parameter takes precedence; without either, the meeting layout (`meetingLayout` on `create`, else `defaultMeetingLayout`) is used. Added in 3.0. | none |
| `userdata-bbb_hide_notifications` | If `true`, all notification toasts are suppressed. Added in 3.0. | `false` |
| `userdata-bbb_hide_controls` | If `true`, hides the actions bar and the top row of the navigation bar (sidebar toggle, meeting title, connection indicator, leave button) while keeping the row with the talking indicator and the timer. Added in 3.0. | `false` |
| `userdata-bbb_hide_sidebar_navigation` | If `true`, the sidebar navigation column and the sidebar content panel are closed when the user joins. Added in 4.0. | `false` |

### `POST` insertDocument

This endpoint insert one or more documents into a running meeting via API call.

The documents are downloaded and converted in the background: a `SUCCESS` response means the request was accepted, not that the documents are already available in the meeting. A document that is refused (for its type, for its size or by the virus scan) or that fails to convert is reported in the meeting, where the presenter sees why it is missing, and in the server log, not in the API response. A document that can't be downloaded, and, when the server is overloaded, one dropped because the background download pool is saturated, are only written to the server log. The same applies to presentations pre-uploaded through the `create` call (`preUploadedPresentation` or a request body with a `presentation` module).

**Resource URL:**

https&#58;//yourserver.com/bigbluebutton/api/insertDocument?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={insertDocumentEndpointTableData}/>
```

**Example Requests:**

You can do the request either via greenlight or `curl`, which I am going to demonstrate in the following paragraph.

First, it is necessary to have the xml string with the batch of the wanted presentations in hand. As an example, see the xml down below:

``` xml
<modules>
   <module name="presentation">
        <document current="true" downloadable="true" url="{link to download the presentation}" filename="sample.pdf"/>
        <document removable="false" name="sample.pdf">
          JVBERi0xLjQKJdPr6eEKMSAwIG9iago8PC9UaXRsZSAoT3RoZXJfc2FtcGxlKQovUHJvZHVjZXIgKFNraWEvUERGIG0xMDAgR29vZ2xlIERvY3MgUmVuZGVyZXIpPj4KZW5... {base64 encoded document}
        </document>
   </module>
</modules>
```

Now you need to write the `curl` command which will be:

``` bash
curl -s -X POST "https://{your-host}/bigbluebutton/api/insertDocument?meetingID=Test&checksum=6b76e90b9a20481806a7ef513bc81ef0299609ed" --header "Content-Type: application/xml" --data '{xml}'
```

Combining both together, we get:

``` bash
curl -s -X POST "https://{your-host}/bigbluebutton/api/insertDocument?meetingID=Test&checksum=6b76e90b9a20481806a7ef513bc81ef0299609ed" --header "Content-Type: application/xml" --data '<modules>
   <module name="presentation">
        <document current="true" downloadable="true" url="{link to download the presentation}" filename="sample.pdf"/>
        <document removable="false" name="sample.pdf">
        JVBERi0xLjQKJdPr6eEKMSAwIG9iago8PC9UaXRsZSAoT3RoZXJfc2FtcGxlKQovUHJvZHVjZXIgKFNraWEvUERGIG0xMDAgR29vZ2xlIERvY3MgUmVuZGVyZXIpPj4KZW5... {base64 encoded document}
        </document>
   </module>
</modules>'
```

There is also the possibility of passing the removable, downloadable and current variables inside the payload, they go in the `document` tag as already demonstrated. The way it works is exactly the same as in the [(POST) create endpoint](#pre-upload-slides)

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <message>Presentation is being uploaded</message>
</response>
```

When the request carries more than `maxPresentationsPerRequest` documents (10 by default), only that many are uploaded: the first document with `current="true"`, if there is one, and then the others in the order they appear in the request. The `returncode` is still `SUCCESS`, and the response adds the `messageKey` `documentsDropped`, with a `message` saying how many documents were accepted. All document URLs are checked before the limit is applied, so a malformed URL fails the call with `invalidPresentationUrl` even when its document would not have been uploaded.

**Errors:**

In addition to the standard BigBlueButton checksum and validation errors, this API call can return the following errors in `<messageKey>` when returncode is FAILED:

notFound
: No meeting with the given meeting ID was found.

malformedXml
: The request body is not well-formed XML.

invalidPresentationUrl
: A document URL is not valid URI syntax.

invalidFilename
: A document's filename is invalid, or no filename can be derived from its URL: the URL is not absolute (for example `url="notaurl"`), or the document has no `filename` and the URL path does not end in a name with an extension. No document from the request is uploaded.

presentationDisabled
: The presentation feature is disabled for the meeting.

noDocuments
: The request body has no `presentation` module, or the module has no document with a `url` or `name`.

rateLimitExceeded
: The meeting has made more `insertDocument` calls than `insertDocumentMaxRequests` allows within the window; see [Limit `insertDocument` API calls](/administration/customize#limit-insertdocument-api-calls). Only calls that pass the checks above count towards this limit, but once it is reached every call is refused with this error, before its body is read.

### `GET` `POST` isMeetingRunning

This call enables you to simply check on whether or not a meeting is running by looking it up with your meeting ID.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/isMeetingRunning?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={isMeetingRunningEndpointTableData}/>
```

**Example Requests:**

http&#58;//yourserver.com/bigbluebutton/api/isMeetingRunning?meetingID=test01&checksum=1234

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <running>true</running>
</response>
```

running can be “true” or “false” that signals whether a meeting with this ID is currently running.

### `GET` `POST` end

Use this to forcibly end a meeting and kick all participants out of the meeting. Ending a meeting also ends all of its breakout rooms, including the ones created through `create` with `isBreakout=true`.

**Resource URL:**

- http&#58;//yourserver.com/bigbluebutton/api/end?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={endEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/end?meetingID=1234567890&checksum=1234

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <messageKey>sentEndMeetingRequest</messageKey>
  <message>
    A request to end the meeting was sent.  Please wait a few seconds, and then use the getMeetingInfo or isMeetingRunning API calls to verify that it was ended
  </message>
</response>
```

#### POST request
Just like the [create request](#post-request), you can send a POST to end the meeting, the syntax is pretty much the same, see example below:

```bash
curl --request POST \
	--url https://<your-host>/bigbluebutton/api/end \
	--header 'Content-Type: application/x-www-form-urlencoded' \
	--data meetingID=Test+Meeting \
	--data checksum=1234
```

**IMPORTANT NOTE:** You should note that when you call end meeting, it is simply sending a request to the backend server that is handling all the conference traffic. That backend server will immediately attempt to send every connected client a logout event, kicking them from the meeting. It will then disconnect them, and the meeting will be ended. However, this may take several seconds, depending on network conditions. Therefore, the end meeting call will return a success as soon as the request is sent. But to be sure that it completed, you should then check back a few seconds later by using the `getMeetingInfo` or `isMeetingRunning` calls to verify that all participants have left the meeting and that it successfully ended.

### `GET` `POST` getMeetingInfo

This call will return all of a meeting's information, including the list of attendees as well as start and end times.

Resource URL:

- http&#58;//yourserver.com/bigbluebutton/api/getMeetingInfo?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={getMeetingInfoEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/getMeetingInfo?meetingID=test01&checksum=1234

**Example Response:**

```xml
<response>
	<returncode>SUCCESS</returncode>
	<meetingName>Anton G's Room</meetingName>
	<meetingID>gbesu6dht08uobpislzqxsizjzihn87cmewqyacs</meetingID>
	<internalMeetingID>a0715c95000a2bcb90604ecc7097dbc94592c690-1715261728123</internalMeetingID>
	<createTime>1715261728123</createTime>
	<createDate>Thu May 09 13:35:28 UTC 2024</createDate>
	<voiceBridge>66052</voiceBridge>
	<dialNumber>613-555-1234</dialNumber>
	<attendeePW>1umEM3ic</attendeePW>
	<moderatorPW>V91JirCa</moderatorPW>
	<running>true</running>
	<duration>0</duration>
	<hasUserJoined>true</hasUserJoined>
	<recording>true</recording>
	<hasBeenForciblyEnded>false</hasBeenForciblyEnded>
	<startTime>1715261728142</startTime>
	<endTime>0</endTime>
	<participantCount>1</participantCount>
	<listenerCount>0</listenerCount>
	<voiceParticipantCount>1</voiceParticipantCount>
	<videoCount>1</videoCount>
	<maxUsers>0</maxUsers>
	<moderatorCount>1</moderatorCount>
	<attendees>
		<attendee>
			<userID>w_ftcrsyuh44oj</userID>
			<fullName>Anton G</fullName>
			<role>MODERATOR</role>
			<isPresenter>true</isPresenter>
			<isListeningOnly>false</isListeningOnly>
			<hasJoinedVoice>true</hasJoinedVoice>
			<hasVideo>true</hasVideo>
			<clientType>HTML5</clientType>
			<customdata></customdata>
		</attendee>
	</attendees>
	<metadata>
		<bbb-origin-version>summit2024-6d8120x</bbb-origin-version>
		<bbb-origin-server-name>test30.bigbluebutton.org</bbb-origin-server-name>
		<bbb-recording-ready-url>https://test30.bigbluebutton.org/recording_ready</bbb-recording-ready-url>
		<bbb-origin>greenlight</bbb-origin>
		<endcallbackurl>https://test30.bigbluebutton.org/meeting_ended</endcallbackurl>
	</metadata>
	<isBreakout>false</isBreakout>
</response>
```

If a meeting has spawned breakout rooms, then `getMeetingInfo` will also a list of meetingIDs for the breakout rooms.

```
 <response>
  <returncode>success</returncode>
  ...
     <breakoutRooms>
        <breakout>breakout-room-id-1</breakout>
        <breakout>breakout-room-id-2</breakout>
        <breakout>breakout-room-id-3</breakout>
     </breakoutRooms>
 </response>
```

If a meeting is a breakout room itself, then `getMeetingInfo` will also return a link to the parent meetingID.

```
<response>
  <returncode>success</returncode>
  ...
    <breakout>
     <parentMeetingID>ParentMeetingId</parentMeetingID>
     <sequence>1</sequence>
     <freeJoin>false</freeJoin>
    </breakout>
 </response>
```

### `GET` `POST` getMeetings

This call will return a list of all the meetings found on this server.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/getMeetings?checksum=[checksum]

**Parameters:**

Since BigBlueButton 0.80, it is no more required to pass any parameter for this call.

**Example Requests:**

http&#58;//yourserver.com/bigbluebutton/api/getMeetings?checksum=1234

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <meetings>
    <meeting>
      <meetingName>Demo Meeting</meetingName>
      <meetingID>Demo Meeting</meetingID>
      <internalMeetingID>183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1531241258036</internalMeetingID>
      <createTime>1531241258036</createTime>
      <createDate>Tue Jul 10 16:47:38 UTC 2018</createDate>
      <`voiceBridge`>70066</`voiceBridge`>
      <dialNumber>613-555-1234</dialNumber>
      <attendeePW>ap</attendeePW>
      <moderatorPW>mp</moderatorPW>
      <running>false</running>
      <duration>0</duration>
      <hasUserJoined>false</hasUserJoined>
      <recording>false</recording>
      <hasBeenForciblyEnded>false</hasBeenForciblyEnded>
      <startTime>1531241258074</startTime>
      <endTime>0</endTime>
      <participantCount>0</participantCount>
      <listenerCount>0</listenerCount>
      <voiceParticipantCount>0</voiceParticipantCount>
      <videoCount>0</videoCount>
      <maxUsers>0</maxUsers>
      <moderatorCount>0</moderatorCount>
      <attendees />
      <metadata />
      <isBreakout>false</isBreakout>
    </meeting>
  </meetings>
</response>
```

### `GET` getRecordings

Retrieves the recordings that are available for playback for a given meetingID (or set of meeting IDs). Support for pagination was added in 2.6. As of 2.7 when pagination is enabled for the response, through the use of the limit and/or offset parameters, the total number of recordings that match the provided criteria will be returned via the `totalElements` tag.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/getRecordings?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={getRecordingsEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?checksum=1234
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?meetingID=CS101&checksum=abcd
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?meetingID=CS101,CS102&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?recordID=652c9eb4c07ad49283554c76301d68770326bd93-1462283509434&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?recordID=652c9eb4c07ad49283554c76301d68770326bd93-1462283509434,9e359d17635e163c4388281567601d7fecf29df8-1461882579628&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?recordID=652c9eb4c07ad49283554c76301d68770326bd93&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?recordID=652c9eb4c07ad49283554c76301d68770326bd93,9e359d17635e163c4388281567601d7fecf29df8&checksum=wxyz
- http&#58;//yourserver.com/bigbluebutton/api/getRecordings?state=published&offset=20&limit=10&checksum=abc123

**Example Response:**

Here the `getRecordings` API call returned back two recordings for the meetingID `c637ba21adcd0191f48f5c4bf23fab0f96ed5c18`. Each recording had two formats: `podcast` and `presentation`.

```xml
<response>
   <returncode>SUCCESS</returncode>
   <recordings>
      <recording>
         <recordID>ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124</recordID>
         <meetingID>c637ba21adcd0191f48f5c4bf23fab0f96ed5c18</meetingID>
         <internalMeetingID>ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124</internalMeetingID>
         <name>Fred's Room</name>
         <isBreakout>false</isBreakout>
         <published>true</published>
         <state>published</state>
         <startTime>1530718721124</startTime>
         <endTime>1530718810456</endTime>
         <participants>3</participants>
         <metadata>
            <isBreakout>false</isBreakout>
            <meetingName>Fred's Room</meetingName>
            <gl-listed>false</gl-listed>
            <meetingId>c637ba21adcd0191f48f5c4bf23fab0f96ed5c18</meetingId>
         </metadata>
         <playback>
            <format>
               <type>podcast</type>
               <url>https://demo.bigbluebutton.org/podcast/ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124/audio.ogg</url>
               <processingTime>0</processingTime>
               <length>0</length>
            </format>
            <format>
               <type>presentation</type>
               <url>https://demo.bigbluebutton.org/playback/presentation/2.0/playback.html?meetingId=ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124</url>
               <processingTime>7177</processingTime>
               <length>0</length>
               <preview>
                  <images>
                     <image alt="Welcome to" height="136" width="176">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530718721134/thumbnails/thumb-1.png</image>
                     <image alt="(this slide left blank for use as a whiteboard)" height="136" width="176">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530718721134/thumbnails/thumb-2.png</image>
                     <image alt="(this slide left blank for use as a whiteboard)" height="136" width="176">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530718721124/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530718721134/thumbnails/thumb-3.png</image>
                  </images>
               </preview>
            </format>
         </playback>
      </recording>
      <recording>
         <recordID>ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111</recordID>
         <meetingID>c637ba21adcd0191f48f5c4bf23fab0f96ed5c18</meetingID>
         <internalMeetingID>ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111</internalMeetingID>
         <name>Fred's Room</name>
         <isBreakout>false</isBreakout>
         <published>true</published>
         <state>published</state>
         <startTime>1530278898111</startTime>
         <endTime>1530281194326</endTime>
         <participants>7</participants>
         <metadata>
            <meetingName>Fred's Room</meetingName>
            <isBreakout>false</isBreakout>
            <gl-listed>true</gl-listed>
            <meetingId>c637ba21adcd0191f48f5c4bf23fab0f96ed5c18</meetingId>
         </metadata>
         <playback>
            <format>
               <type>podcast</type>
               <url>https://demo.bigbluebutton.org/podcast/ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111/audio.ogg</url>
               <processingTime>0</processingTime>
               <length>33</length>
            </format>
            <format>
               <type>presentation</type>
               <url>https://demo.bigbluebutton.org/playback/presentation/2.0/playback.html?meetingId=ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111</url>
               <processingTime>139458</processingTime>
               <length>33</length>
               <preview>
                  <images>
                     <image width="176" height="136" alt="Welcome to">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530278898120/thumbnails/thumb-1.png</image>
                     <image width="176" height="136" alt="(this slide left blank for use as a whiteboard)">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530278898120/thumbnails/thumb-2.png</image>
                     <image width="176" height="136" alt="(this slide left blank for use as a whiteboard)">https://demo.bigbluebutton.org/presentation/ffbfc4cc24428694e8b53a4e144f414052431693-1530278898111/presentation/d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1530278898120/thumbnails/thumb-3.png</image>
                  </images>
               </preview>
            </format>
         </playback>
      </recording>
   </recordings>
</response>
```

**Example Paginated Response:**

```xml
<response>
    <returncode>SUCCESS</returncode>
    <recordings>
        ...
    </recordings>
    <totalElements>3</totalElements>
</response>
```

### `GET` publishRecordings

Publish and unpublish recordings for a given recordID (or set of record IDs).

**Resource URL:**

- http&#58;//yourserver.com/bigbluebutton/api/publishRecordings?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={publishRecordingsEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/publishRecordings?recordID=record123&publish=true&checksum=1234
- http&#58;//yourserver.com/bigbluebutton/api/publishRecordings?recordID=record123,recordABC&publish=true&checksum=wxyz

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <published>true</published>
</response>
```

### `GET` deleteRecordings

Delete one or more recordings for a given recordID (or set of record IDs).

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/deleteRecordings?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={deleteRecordingsEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/deleteRecordings?recordID=record123&checksum=1234
- http&#58;//yourserver.com/bigbluebutton/api/deleteRecordings?recordID=record123,recordABC&checksum=wxyz

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <deleted>true</deleted>
</response>
```

### `GET` `POST` updateRecordings

Update metadata for a given recordID (or set of record IDs). Available since version 1.1

**Resource URL:**

- http&#58;//yourserver.com/bigbluebutton/api/updateRecordings?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={updateRecordingsEndpointTableData}/>
```

**Example Requests:**

- http&#58;//yourserver.com/bigbluebutton/api/updateRecordings?recordID=record123&meta_Presenter=Jane%20Doe,meta_category=FINANCE,meta_TERM=Fall2016&checksum=1234

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <updated>true</updated>
</response>
```

### `GET` `POST` getRecordingTextTracks

Get a list of the caption/subtitle files currently available for a recording. It will include information about the captions (language, etc.), as well as a download link. This may be useful to retrieve live or automatically transcribed subtitles from a recording for manual editing.

**Resource URL:**

`GET http://yourserver.com/bigbluebutton/api/getRecordingTextTracks?[parameters]&checksum=[checksum]`

**Parameters:**

```mdx-code-block
<APITableComponent data={getRecordingTextTracksEndpointTableData}/>
```

**Example Response:**

An example response looks like the following:

```json
{
  "response": {
    "returncode": "SUCCESS",
    "tracks": [
      {
        "href": "https://captions.example.com/textTrack/0ab39e419c9bcb63233168daefe390f232c71343/183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1554230749920/subtitles_en-US.vtt",
        "kind": "subtitles",
        "label": "English",
        "lang": "en-US",
        "source": "upload"
      },
      {
        "href": "https://captions.example.com/textTrack/95b62d1b762700b9d5366a9e71d5fcc5086f2723/183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1554230749920/subtitles_pt-BR.vtt",
        "kind": "subtitles",
        "label": "Brazil",
        "lang": "pt-BR",
        "source": "upload"
      }
    ]
  }
}
```

The track object has the following attributes:

kind

: Indicates the intended use of the text track. The value will be one of the following strings:
subtitles

captions

: The meaning of these values is defined by the HTML5 video element, see the MDN docs for details. Note that the HTML5 specification defines additional values which are not currently used here, but may be added at a later date.

lang
: The language of the text track, as a language tag. See RFC 5646 for details on the format, and the Language subtag lookup for assistance using them. It will usually consist of a 2 or 3 letter language code in lowercase, optionally followed by a dash and a 2-3 letter geographic region code (country code) in uppercase.

label
: A human-readable label for the text track. This is the string displayed in the subtitle selection list during recording playback.

source
: Indicates where the track came from. The value will be one of the following strings:

- live - A caption track derived from live captioning performed in a BigBlueButton.
- automatic - A caption track generated automatically via computer voice recognition.
- upload - A caption track uploaded by a 3rd party.

href
: A link to download this text track file. The format will always be WebVTT (text/vtt mime type), which is similar to the SRT format.

The timing of the track will match the current recording playback video and audio files. Note that if the recording is edited (adjusting in/out markers), tracks from live or automatic sources will be re-created with the new timing. Uploaded tracks will be edited, but this may result in data loss if sections of the recording are removed during edits.

Errors
: In addition to the standard BigBlueButton checksum error, this API call can return the following errors in `<messageKey>` when returncode is FAILED:

missingParameter
: A required parameter is missing.

noRecordings
: No recording was found matching the provided recording ID.

### `POST` putRecordingTextTrack

Upload a caption or subtitle file to add it to the recording. If there is any existing track with the same values for kind and lang, it will be replaced.

Note that this api requires using a POST request. The parameters listed as GET parameters must be included in the request URI, and the actual uploaded file must be included in the body of the request in the multipart/form-data format.

Note that the standard BigBlueButton checksum algorithm must be performed on the GET parameters, but that the body of the request (the subtitle file) is not checksummed.

This design is such that a web application could generate a form with a signed url, and display it in the browser with a file upload selection box. When the user submits the form, it will upload the track directly to the recording api. The API may be used programmatically as well, of course.

This API is asynchronous. It can take several minutes for the uploaded file to be incorporated into the published recording, and if an uploaded file contains unrecoverable errors, it may never appear.

**Resource URL:**

`POST http://yourserver.com/bigbluebutton/api/putRecordingTextTrack`

**Parameters:**

```mdx-code-block
<APITableComponent data={putRecordingTextTrackEndpointTableData}/>
```

**POST Body:** <br />If the request has a body, the Content-Type header must specify multipart/form-data. The following parameters may be encoded in the post body.

**file:** <br />(Type Binary Data, Optional) Contains the uploaded subtitle or caption file. If this parameter is missing, or if the POST request has no body, then any existing text track matching the kind and lang specified will be deleted. If known, the uploading application should set the `Content-Type` to a value appropriate to the file format. If Content-Type is unset, or does not match a known subtitle format, the uploaded file will be probed to automatically detect the type.

Multiple types of subtitles are accepted for upload, but they will be converted to the WebVTT format for display.

The size of the request is limited (TODO: determine the limit maybe 8MB?)

The following types of subtitle files are accepted:

- SRT (SubRip Text), including basic formatting.
- SRT does not have a standard mime type, but application/x-subrip is accepted.
- SSA or ASS (Sub Station Alpha, Advanced Sub Station). Most formatting will be discarded, but basic inline styles (bold, italic, etc.) may be preserved.
- SSA/ASS does not have a standard mime type.
- WebVTT. Uploaded WebVTT files will be used as-is, but note that browser support varies, so including REGION or STYLE blocks is not recommended.

The WebVTT mime type is `text/vtt`.

**Errors**

In addition to the standard BigBlueButton checksum error, this API call can return the following errors in `<messageKey>` when returncode is FAILED:

missingParameter
: A required parameter is missing.

noRecordings
: No recording was found matching the provided recording ID.

invalidKind
: The kind parameter is not set to a permitted value.

invalidLang
: The lang parameter is not a well-formed language tag.

The uploaded text track is not validated during upload. If it is invalid, it will be ignored and the existing subtitles will not be replaced.

Success

```json
{
  "response": {
    "messageKey": "upload_text_track_success",
    "message": "Text track uploaded successfully",
    "recordId": "baz",
    "returncode": "SUCCESS"
  }
}
```

Failed

```json
{
  "response": {
    "messageKey": "upload_text_track_failed",
    "message": "Text track upload failed.",
    "recordId": "baz",
    "returncode": "SUCCESS"
  }
}
```

Or

```json
{
  "response": {
    "message": "Empty uploaded text track.",
    "messageKey": "empty_uploaded_text_track",
    "returncode": "FAILED"
  }
}
```

Missing parameter error

```json
{
  "response": {
    "messageKey": "paramError",
    "message": "Missing param checksum.",
    "returncode": "FAILED"
  }
}
```


### `GET` `POST` getRecordingProcessingInfo

Tells whether this server still has recordings to process. Before a server is taken out of service (to scale in a load-balanced pool, to replace it, or for an OS upgrade), every recording on it has to finish processing: the raw data of a recording still in the pipeline is lost with the server. This call summarizes the recording pipeline, from a recorded meeting that has ended but hasn't been picked up yet to the last publish step.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/getRecordingProcessingInfo?checksum=[checksum]

**Parameters:**

None. The checksum is computed over the call name and an empty query string.

**Example Requests:**

http&#58;//yourserver.com/bigbluebutton/api/getRecordingProcessingInfo?checksum=1234

**Example Response:**

```xml
<response>
  <returncode>SUCCESS</returncode>
  <processing>true</processing>
  <queuedCount>2</queuedCount>
  <runningCount>1</runningCount>
  <failedCount>1</failedCount>
  <oldestQueuedTime>1763035200000</oldestQueuedTime>
  <oldestRunningTime>1763038800000</oldestRunningTime>
</response>
```

| Element | Meaning |
| :--- | :--- |
| `processing` | `true` while `queuedCount` or `runningCount` is above 0. Failed recordings don't keep it `true`. |
| `queuedCount` | Recordings with work waiting: a recorded meeting that has ended but hasn't been picked up for archiving yet, a job waiting in a queue for its next step, a caption track upload that hasn't been processed yet, or the events of an ended meeting created with `meetingKeepEvents=true` that are still to be kept. |
| `runningCount` | Recordings with a step running now (archive, sanity, events, captions, process or publish). This includes the post-archive, post-process and post-publish scripts, which run inside those steps. |
| `failedCount` | Recordings stopped at a failed step that haven't been rebuilt (`bbb-record --rebuild`) or removed (`bbb-record --delete`) since. They never finish on their own, and taking the server out of service loses their raw data. `deleteRecordings` doesn't remove the marker of a failed step, so a recording deleted through the API still counts. |
| `oldestQueuedTime` | When the oldest queued work was queued, in milliseconds since the epoch like `createTime`. Left out when `queuedCount` is 0. Only the recordings that `queuedCount` counts are included: a recording counted as running isn't, even when it also has older work queued. It helps tell a busy server from a stuck one, for example one where `bbb-rap-resque-worker` or `bbb-rap-archive-worker` is stopped: work that has waited much longer than processing normally takes is a reason to look at the server. A job queued by a BigBlueButton older than 4.0.5 doesn't record when it was queued; the recording's start time stands in for it, which is earlier. |
| `oldestRunningTime` | When the oldest running step started, in milliseconds since the epoch. Left out when `runningCount` is 0. A step that has run much longer than processing normally takes may be stuck, for example because its worker was killed (see below). If the time a step started can't be read, the recording's start time stands in for it. |

The counts are of recordings (record IDs), not jobs: a recording whose presentation and video formats are both queued counts once, and a recording with one step running and another one queued counts as running. A failed recording that has work queued or running again, after a rebuild for example, counts as queued or running.

If the server can't read the state of its recordings, for example because Redis can't be reached or the recording status directory (`/var/bigbluebutton/recording/status/recorded`) is missing, the call fails with the `messageKey` `recordingStatusUnavailable` rather than answer `processing=false`. When Redis can't be reached, that answer comes only after the Redis client's command timeout, about a minute. A caller that gives up sooner gets no answer, and should treat that as unknown too, never as `processing=false`.

To take a server out of service:

1. Stop sending new meetings to it, for example by disabling it in Scalelite.
2. Wait until `getMeetings` returns no meetings. bbb-web hands an ended recorded meeting to the recording pipeline before it drops the meeting from `getMeetings`, so this call sees the recording as soon as the meeting is gone, unless bbb-web couldn't write the marker that hands it over (see below).
3. Wait until `processing` is `false`, and confirm it with a second call a few seconds later: one call can miss a job that a worker is taking from its queue. No call sees that job if the worker stops at that moment (see below). If `oldestQueuedTime` or `oldestRunningTime` is older than processing normally takes, the pipeline may be stuck: look at the server rather than wait. Processing work queued behind a long recording, with a single processing worker, can also make it old.
4. If `failedCount` is above 0, decide for each failed recording whether to rebuild it (`bbb-record --rebuild`) or accept losing it. The call doesn't name them: `ls /var/bigbluebutton/recording/status/*/*.fail` lists the markers of the failed steps, each named after its record ID.

What the call doesn't cover:

- Post-script results. A failed post-script, such as the transfer to Scalelite, is only logged, so a recording whose transfer failed counts as done.
- A job interrupted because its worker (`bbb-rap-archive-worker` for archive steps, `bbb-rap-resque-worker` for the others) was stopped or killed while it ran, or as it took the job from its queue. When the worker is stopped or restarted, Resque moves the running job to its failed jobs without the marker of a failed step, and the recording then counts as neither running nor failed. When the worker is killed, the recording keeps counting as running, `processing` stays `true` and `oldestRunningTime` keeps getting older, until Resque removes the dead worker. Resque does that only once the dead worker's last heartbeat is more than 5 minutes old, and only when a worker starts or another recording step succeeds. On a server with nothing else to process, restart that worker once those 5 minutes have passed; the recording then counts as neither running nor failed too. A job lost as the worker took it from its queue counts nowhere either. Don't stop or restart either worker while a server drains.
- A failed events step, for a meeting created with `meetingKeepEvents=true`. Unlike the other steps, it leaves no marker of a failed step, so its meeting then counts as neither running nor failed.
- A recorded meeting whose marker bbb-web couldn't write when the meeting ended (it logs the error). Its recording is never handed to the pipeline, so it counts nowhere.
- Workers that use another Redis than bbb-web does (`redis_workers_host` in the recording configuration). The call reads the queues from the Redis that `bbb-web.properties` sets.
- Meetings that are still running: `getMeetings` lists them.

### `GET` sendChatMessage

This call enables you to send a message to the public chat of a running meeting. Messages are rendered as plain text: any special characters are escaped before the message is displayed, and HTML or Markdown formatting is not applied.

<i>Added:</i> 3.0

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/sendChatMessage?[parameters]&checksum=[checksum]

**Parameters:**

```mdx-code-block
<APITableComponent data={sendChatMessageEndpointTableData}/>
```

**Example Requests:**

http&#58;//yourserver.com/bigbluebutton/api/sendChatMessage?meetingID=test01&message=my+test&userName=System+Admin&checksum=1234

**Example Response:**

```xml
<response>
    <returncode>SUCCESS</returncode>
    <messageKey></messageKey>
    <message></message>
</response>
```

**Errors**

In addition to the standard BigBlueButton checksum error, this API call can return the following errors in `<messageKey>` when returncode is FAILED:

missingParamMeetingID
: The required `meetingID` parameter is missing or empty.

missingParamMessage
: The required `message` parameter is missing.

sizeError
: A parameter is outside its allowed length: `message` must be between 1 and 500 characters, `meetingID` between 2 and 256 characters, and `userName` at most 255 characters.

validationError
: The `meetingID` contains invalid characters (it must not contain a comma).

meetingNotFound
: No running meeting matches the provided `meetingID`. The meeting must be running (created and not yet ended) — the message cannot be queued for a future meeting.

## Internal API calls

Alongside the integration API described above, BigBlueButton exposes a small set of endpoints that exist **only to serve the BigBlueButton HTML5 client** while a user is inside a live meeting. They are documented here so their behaviour is discoverable, but they are **not part of the stable third-party integration contract**.

The most important difference is how they are authenticated. The integration API described in [API Security Model](#api-security-model) is authenticated with a `checksum` derived from the shared secret, and calls are made server-to-server. Internal calls are instead authenticated with a per-user **`sessionToken`**:

- A `sessionToken` is generated by the [`join`](#get-join) call. It is returned to (and only known by) the browser that joined the meeting.
- It identifies a single user session; the server resolves the meeting, user, and role from it. There is no `checksum`, and the shared secret is not involved.
- It is **not** available to front-ends (Greenlight, Moodle, …) or to load balancers (Scalelite, b3scale, …) that sit in front of BigBlueButton, because those components never see the session token — only the client does.

Because of this, you should treat these endpoints as implementation details of the client:

- Do not build integrations or load-balancing logic on top of them.
- Their parameters, responses, and existence may change between releases without notice and without a deprecation cycle.
- Requests without a valid, still-active session token are rejected.

:::note
This section was added in response to [issue #24212](https://github.com/bigbluebutton/bigbluebutton/issues/24212), which asked for `getJoinUrl` (and endpoints like it) to be clearly marked as internal rather than presented next to the integration API.
:::

The internal endpoints currently exposed by `bbb-web` are `getJoinUrl`, `stuns`, `signOut` and `learningDashboard`, described below. Note that a few other client-facing endpoints exist outside this controller (for example the presentation upload/download routes under `/bigbluebutton/presentation/...`) and are likewise not part of the integration API.

### `GET` `POST` getJoinUrl

The `getJoinUrl` endpoint generates a new `/join` URL that can be used to create a new session for an existing user. By associating the new session token with the same user ID, all sessions will appear as the same user in the user list, ensuring accurate user counts. Users can also customize the new session’s layout and user data parameters, allowing flexible control over the session’s environment and functionality.

This is particularly useful for hybrid environments where multiple screens in the same room each require a distinct session with different layouts.

It also facilitates seamless user session transfers to another device. For example, a mobile device can scan a QR code displayed on a computer, instantly migrating the user’s session from one device to another.

The caller must present the `sessionToken` of an existing, still-active session; the resulting `/join` URL carries a valid `checksum` and can then be opened directly by the browser. The checksum uses the strongest algorithm listed in `supportedChecksumAlgorithms`.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/getJoinUrl?[parameters]

**Parameters:**

```mdx-code-block
<APITableComponent data={getJoinUrlTableData}/>
```

**Example Requests:**

https://yourserver.com/bigbluebutton/api/getJoinUrl?sessionToken=xyn1fbqlrhug1j6z&enforceLayout=PRESENTATION_ONLY&sessionName=Presentation%20session&userdata-bbb_client_title=Presentation%20client

**Example Response:**

```json
{
    "response": {
        "returncode": "SUCCESS",
        "message": "Join URL provided successfully.",
        "url": "https://yourserver.com/bigbluebutton/api/join?&redirect=true&existingUserID=w_t18rn7uc1wjm&role=MODERATOR&userdata-bbb_client_title=Presentation+client&sessionName=Presentation+session&fullName=teacher%2B1&meetingID=random-7653737&enforceLayout=PRESENTATION_ONLY&checksum=135f230a2339b9485d91a3e87b1a22420ca57e8b"
    }
}
```

### `GET` `POST` stuns

The `stuns` endpoint returns the STUN/TURN server configuration and remote ICE candidates that the client needs to establish its WebRTC media connections (audio, webcam, screenshare). The meeting is resolved from the session, so no `meetingID` is passed.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/stuns?[parameters]

**Parameters:**

```mdx-code-block
<APITableComponent data={stunsTableData}/>
```

**Example Requests:**

https://yourserver.com/bigbluebutton/api/stuns?sessionToken=xyn1fbqlrhug1j6z

**Example Response:**

```json
{
    "stunServers": [
        { "url": "stun:stun.example.com:3478" }
    ],
    "turnServers": [
        {
            "username": "1699999999:bbb",
            "password": "somegeneratedcredential",
            "url": "turns:turn.example.com:443?transport=tcp",
            "ttl": 86400
        }
    ],
    "remoteIceCandidates": []
}
```

When the session token is missing or invalid the endpoint responds with a failure payload instead:

```json
{
    "returncode": "FAILED",
    "message": "Could not find conference.",
    "logoutURL": "https://yourserver.com/"
}
```

### `GET` `POST` signOut

The `signOut` endpoint invalidates a user session when the client leaves the meeting. It removes the server-side user session associated with the supplied `sessionToken`. It always responds with success, whether or not a matching session was found.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/signOut?[parameters]

**Parameters:**

```mdx-code-block
<APITableComponent data={signOutTableData}/>
```

**Example Requests:**

https://yourserver.com/bigbluebutton/api/signOut?sessionToken=xyn1fbqlrhug1j6z

**Example Response:**

```xml
<response>
    <returncode>SUCCESS</returncode>
</response>
```

### `GET` `POST` learningDashboard

The `learningDashboard` endpoint returns the [Learning Analytics Dashboard](#learning-analytics-dashboard-callback-url) data for the session's meeting. Access is restricted: the session must belong to a user with the `MODERATOR` role, the meeting must be running, and the `learningDashboard` feature must not be listed in the meeting's `disabledFeatures`. The `data` field contains the dashboard's JSON document serialized as a string.

**Resource URL:**

http&#58;//yourserver.com/bigbluebutton/api/learningDashboard?[parameters]

**Parameters:**

```mdx-code-block
<APITableComponent data={learningDashboardTableData}/>
```

**Example Requests:**

https://yourserver.com/bigbluebutton/api/learningDashboard?sessionToken=xyn1fbqlrhug1j6z

**Example Response:**

```json
{
    "response": {
        "returncode": "SUCCESS",
        "data": "{ ...learning dashboard data as a JSON-encoded string... }",
        "sessionToken": "xyn1fbqlrhug1j6z"
    }
}
```

## API Sample Code

BigBlueButton provides API Sample Codes so you can integrated easily with your application. Feel free to contribute and post your implementation of the API in other language code in the bigbluebutton-dev mailing list.

### PHP

There is stable PHP library in [BigBlueButton PHP API](https://github.com/bigbluebutton/bigbluebutton-api-php).

You need to enable the "allow_url_fopen" to "On" in your php.ini file so this example can work. Simply add/replace to your php.ini file:

<code>allow_url_fopen = On</code>

For more examples of using PHP, see the source for the [Moodle](https://github.com/blindsidenetworks/moodle-mod_bigbluebuttonbn) and [WordPress](https://github.com/blindsidenetworks/wordpress-plugin_bigbluebutton) integrations.

### Ruby

See the following [bigbluebutton-api-ruby](https://github.com/mconf/bigbluebutton-api-ruby) gem created by the good folks at [Mconf](http://mconf.org).

### Testing API Calls with API Mate

To help you create/test valid API calls against your BigBlueButton server, use the excellent [API Mate](https://bigbluebutton.github.io/api-mate/) to interactively create API calls. API Mate generates the checksums within the browser (no server component needed) so you can use it to test API calls against a local BigBlueButton server.

If you're developing new API calls or adding parameters on API calls, you can still use the API Mate to test them. Just scroll the page down or type "custom" in the parameter filter and you'll see the inputs where you can add custom API calls or user metadata. New API calls will appear in the list of API links and new parameters will be added to all the API links.

If your using API Mate to test recordings and want to query by `meetingID`, be sure to clear the `recordID` field first.  BigBlueButton's API supports querying for recordings by either value, but not both at the same time.


 ### Support for JSON/JSONP

- It would be very nice to optionally allow JSON responses, and to support JSONP. This might allow for simpler integrations, even within static or almost-static webpages using JavaScript as the primary integration language. It should not be assumed that all users will be running custom software on a server and be able to process XML responses, etc.
- This being said, even within JavaScript there are simple ways to make the API call and process the returned XML (using jQuery and $.xml2json, for example)

 ### Meeting event callbacks

This may actually even be called a “reverse API” - where we define an interface that the third- party application can implement to be notified of events. This would not be necessary for the first version of the API, but would be a nice feature for future enhancements. More details:

When major events happen within meetings, it would be very helpful to provide a way for third-party applications to be notified of these events. For instance, when a user joins a conference, they will presumably be joining through the third-party app. However, when they leave the conference, the app may have certain auditing that it needs to do to record their disconnect time, etc. If BigBlueButton could make some callback to the application, this would assist in such scenarios.

For example, the application may be able to register a URL that BigBlueButton would call with status updates. BigBlueButton would define an API that such an app would be required to implement at that URL. For example, BigBlueButton could call:

- http&#58;//third-party-app/bbb-integ.php?event=meetingEnded&meetingID=abcd
- http&#58;//third-party-app/bbb-integ.php?event=userLeft&userID=1234
- http&#58;//third-party-app/bbb-integ.php?event=meetingEnded&meetingID=abcd

## Other Topics

### Supported Document Types

#### PDF Documents

- PDF:
  - .pdf

#### Office Documents

- Microsoft Word:
  - .doc
  - .docx
- Microsoft Excel:
  - .xls
  - .xlsx
- Microsoft PowerPoint:
  - .ppt
  - .pptx
- OpenDocument Formats:
  - .odt (Text Document)
  - .ods (Spreadsheet)
  - .odp (Presentation)
  - .odg (Graphics)

#### Image Files

- Common Image Formats:
  - .jpg
  - .jpeg
  - .png
  - .webp

#### Text Files

- Rich Text Format:
  - .rtf
- Plain Text:
  - .txt

All these valid formats are also present in the `EXTENSIONS_MIME` map of the [back-end](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bbb-common-web/src/main/java/org/bigbluebutton/presentation/MimeTypeUtils.java) and under `uploadValidMimeTypes` in the [front-end](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-html5/private/config/settings.yml) if more details are needed.
