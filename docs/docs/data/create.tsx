import Link from '@docusaurus/Link';
import React from 'react';

const createEndpointTableData = [
  {
    "name": "name",
    "required": true,
    "type": "String",
    "description": (
      <>
        <p>A name for the meeting.</p>
        <p><i>Added in 2.4:</i> This parameter is now required.</p>
      </>
    )
  },
  {
    "name": "meetingID",
    "required": true,
    "type": "String",
    "description": (<>A meeting ID that can be used to identify this meeting by the 3rd-party application. <br /><br /> This must be unique to the server that you are calling: different active meetings can not have the same meeting ID. <br /><br /> If you supply a non-unique meeting ID (a meeting is already in progress with the same meeting ID), then if the other parameters in the create call are identical, the create call will succeed (but will receive a warning message in the response). The create call is idempotent: calling multiple times does not have any side effect.  This enables a 3rd-party applications to avoid checking if the meeting is running and always call create before joining each user.<br /><br /> Meeting IDs should only contain upper/lower ASCII letters, numbers, dashes, or underscores.  A good choice for the meeting ID is to generate a <a href='https://en.wikipedia.org/wiki/Globally_unique_identifier'>GUID</a> value as this all but guarantees that different meetings will not have the same meetingID.</>)
  },
  {
    "name": "attendeePW",
    "type": "String",
    deprecated: true,
    "description": (
      <>
        <p>The password that the <a href="#join">join</a> URL can later provide as its <code className="language-plaintext highlighter-rouge">password</code> parameter to indicate the user will join as a viewer.  If no <code className="language-plaintext highlighter-rouge">attendeePW</code> is provided, the <code className="language-plaintext highlighter-rouge">create</code> call will return a randomly generated <code className="language-plaintext highlighter-rouge">attendeePW</code> password for the meeting.</p>
        <p><i>Deprecated:</i> If the <code>role</code> parameter is used on the join URL, the <code>attendeePW</code> is unused.</p>
      </>)
  },
  {
    "name": "moderatorPW",
    "type": "String",
    deprecated: true,
    "description": (
      <>
        <p>The password that will <a href="#join">join</a> URL can later provide as its <code className="language-plaintext highlighter-rouge">password</code> parameter to indicate the user will as a moderator.  if no <code className="language-plaintext highlighter-rouge">moderatorPW</code> is provided, <code className="language-plaintext highlighter-rouge">create</code> will return a randomly generated <code className="language-plaintext highlighter-rouge">moderatorPW</code> password for the meeting.</p>
        <p><i>Deprecated:</i> If the <code>role</code> parameter is used on the join URL, the <code>moderatorPW</code> is unused.</p>
      </>
    )
  },
  {
    "name": "welcome",
    "required": false,
    "type": "String",
    "description": (<>A welcome message that gets displayed in the Session Details area when the participant joins (check the value of `showSessionDetailsOnJoin` in bbb-html5 settings.yml to control the state of the pop-up on join). You can include keywords (<code className="language-plaintext highlighter-rouge">%%CONFNAME%%</code>, <code className="language-plaintext highlighter-rouge">%%DIALNUM%%</code>, <code className="language-plaintext highlighter-rouge">%%CONFNUM%%</code>) which will be substituted automatically.<br /><br /> This parameter overrides the default <code className="language-plaintext highlighter-rouge">defaultWelcomeMessage</code> in <code className="language-plaintext highlighter-rouge">bigbluebutton.properties</code>.<br /><br /> The welcome message has limited support for HTML formatting. Be careful about copy/pasted HTML from e.g. MS Word, as it can easily exceed the maximum supported URL length when used on a GET request.</>)
  },
  {
    "name": "dialNumber",
    "required": false,
    "type": "String",
    "description": (<>The dial access number that participants can call in using regular phone. You can set a default dial number via <code className="language-plaintext highlighter-rouge">defaultDialAccessNumber</code> in <a href="https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties">bigbluebutton.properties</a></>)
  },
  {
    "name": "voiceBridge",
    "required": false,
    "type": "String",
    "description": (<>Voice conference number for the FreeSWITCH voice conference associated with this meeting.  This must be a 5-digit numeric string in the range 00000 to 99999.  If you <a href="https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/docs/docs/administration/customize.md#add-a-phone-number-to-the-conference-bridge">add a phone number</a> to your BigBlueButton server, This parameter sets the personal identification number (PIN) that FreeSWITCH will prompt for a phone-only user to enter.  If you want to change this range, edit FreeSWITCH dialplan and <code className="language-plaintext highlighter-rouge">defaultNumDigitsForTelVoice</code> of <a href="https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties">bigbluebutton.properties</a>.<br /><br />The <code className="language-plaintext highlighter-rouge">voiceBridge</code> number must be different for every meeting.<br /><br />This parameter is optional. If you do not specify a <code className="language-plaintext highlighter-rouge">voiceBridge</code> number, then BigBlueButton will assign a random unused number for the meeting.<br /><br />If do you pass a <code className="language-plaintext highlighter-rouge">voiceBridge</code> number, then you must ensure that each meeting has a unique <code className="language-plaintext highlighter-rouge">voiceBridge</code> number; otherwise, reusing same <code className="language-plaintext highlighter-rouge">voiceBridge</code> number for two different meetings will cause users from one meeting to appear as phone users in the other, which will be very confusing to users in both meetings.</>)
  },
  {
    "name": "maxParticipants",
    "required": false,
    "type": "Number",
    "description": (<>Set the maximum number of users allowed to joined the conference at the same time.</>)
  },
  {
    "name": "loginURL",
    "required": false,
    "type": "String",
    "description": (<>Enables third-party applications to provide a URL that users can access during a meeting to join the session directly.</>)
  },
  {
    "name": "logoutURL",
    "required": false,
    "type": "String",
    "description": (<>The URL that the BigBlueButton client will go to after users click the OK button on the ‘You have been logged out message’.  This overrides the value for <code className="language-plaintext highlighter-rouge">bigbluebutton.web.logoutURL</code> in <a href="https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties">bigbluebutton.properties</a>.</>)
  },
  {
    "name": "meetingEndedURL",
    "required": false,
    "type": "String",
    "description": (<>Server-to-server callback URL that BigBlueButton will invoke when the meeting ends. Useful for third-party integrations that need to react to meeting termination. (added 2.2).<br></br>See <a href="#meeting-ended-callback-url">Meeting Ended Callback URL</a> for usage instructions.</>)
  },
  {
    "name": "record",
    "required": false,
    "type": "Boolean",
    "description": (<>Setting ‘record=true’ instructs the BigBlueButton server to record the media and events in the session for later playback. The default is false.<br /><br /> In order for a playback file to be generated, a moderator must click the Start/Stop Recording button at least once during the session; otherwise, in the absence of any recording marks, the record and playback scripts will not generate a playback file. See also the <code className="language-plaintext highlighter-rouge">autoStartRecording</code> and <code className="language-plaintext highlighter-rouge">allowStartStopRecording</code> parameters in <a href="https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties">bigbluebutton.properties</a>.</>)
  },
  {
    "name": "duration",
    "required": false,
    "type": "Number",
    "description": (<>The maximum length (in minutes) for the meeting.<br /><br /> Normally, the BigBlueButton server will end the meeting when either (a) the last person leaves (it takes a minute or two for the server to clear the meeting from memory) or when the server receives an <a href="#end">end</a> API request with the associated meetingID (everyone is kicked and the meeting is immediately cleared from memory).<br /><br /> BigBlueButton begins tracking the length of a meeting when it is created.  If duration contains a non-zero value, then when the length of the meeting exceeds the duration value the server will immediately end the meeting (equivalent to receiving an end API request at that moment).</>)
  },
  {
    "name": "isBreakout",
    "required": false,
    "type": "Boolean",
    "description": (<>Must be set to <code className="language-plaintext highlighter-rouge">true</code> to create a breakout room. A breakout room does not end when it is empty or has no moderator, only when its own <code className="language-plaintext highlighter-rouge">duration</code> runs out or its parent meeting ends; see <code className="language-plaintext highlighter-rouge">parentMeetingID</code>.</>)
  },
  {
    "name": "parentMeetingID",
    "required": false,
    "type": "String",
    "description": (<>The ID of the main room where the breakout was initiated. Must be provided when creating a breakout room, the parent room must be running. The breakout room ends when its parent meeting ends, whether the parent is ended through <code className="language-plaintext highlighter-rouge">end</code> or ends on its own (<code className="language-plaintext highlighter-rouge">duration</code>, <code className="language-plaintext highlighter-rouge">meetingExpireIfNoUserJoinedInMinutes</code>, <code className="language-plaintext highlighter-rouge">meetingExpireWhenLastUserLeftInMinutes</code>, <code className="language-plaintext highlighter-rouge">endWhenNoModerator</code>). Users who join only the breakout room do not count as users of the parent, so a parent that nobody joins ends after <code className="language-plaintext highlighter-rouge">meetingExpireIfNoUserJoinedInMinutes</code> (5 minutes by default) and takes its breakout rooms with it.</>)
  },
  {
    "name": "sequence",
    "required": false,
    "type": "Number",
    "description": (<>The sequence number of the breakout room. Must be provided when creating a breakout room, the parent room must be running.</>)
  },
  {
    "name": "freeJoin",
    "required": false,
    "type": "Boolean",
    "description": (<>If set to true, the client will give the user the choice to choose the breakout rooms they want to join. Must be provided when creating a breakout room, the parent room must be running.</>)
  },
  {
    "name": "breakoutRoomsPrivateChatEnabled",
    "required": false,
    "type": "Boolean",
    "default": true,
    "description": (<>If set to false, the private chat will be disabled in breakout rooms. As with <code>disabledFeatures=privateChat</code>, private chats that involve a moderator stay available.</>)
  },
  {
    "name": "breakoutRoomsRecord",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>If set to false, breakout rooms will not be recorded.</>)
  },
  {
    "name": "breakoutRoomsCaptureSlides",
    "required": false,
    "type": "Boolean",
    "description": (<>If set to <code className="language-plaintext highlighter-rouge">true</code>, the "Save whiteboard" option of the breakout rooms creation panel starts switched on, so the current slide (with annotations) from each breakout room is exported back to the parent meeting's presentation when the breakout ends. The moderator can still switch it off. It does not switch off the option when the client setting <code className="language-plaintext highlighter-rouge">public.app.breakouts.captureWhiteboardByDefault</code> is <code className="language-plaintext highlighter-rouge">true</code>. (added 2.6)</>)
  },
  {
    "name": "breakoutRoomsCaptureSlidesFilename",
    "required": false,
    "type": "String",
    "description": (<>Name of the file with the slides captured from the breakout rooms (<code className="language-plaintext highlighter-rouge">.pdf</code> is appended). When it is already taken, a number is added: <code className="language-plaintext highlighter-rouge">name(2)</code>, <code className="language-plaintext highlighter-rouge">name(3)</code>. Without it, the file is named after the room, e.g. <code className="language-plaintext highlighter-rouge">Room_1_Whiteboard</code>. (added 2.6)</>)
  },
  {
    "name": "breakoutRoomsCaptureNotes",
    "required": false,
    "type": "Boolean",
    "description": (<>If set to <code className="language-plaintext highlighter-rouge">true</code>, the "Save shared notes" option of the breakout rooms creation panel starts switched on, so the shared notes from each breakout room are exported back to the parent meeting's presentation when the breakout ends. The moderator can still switch it off. It does not switch off the option when the client setting <code className="language-plaintext highlighter-rouge">public.app.breakouts.captureSharedNotesByDefault</code> is <code className="language-plaintext highlighter-rouge">true</code>. (added 2.6)</>)
  },
  {
    "name": "breakoutRoomsCaptureNotesFilename",
    "required": false,
    "type": "String",
    "description": (<>Name of the file with the shared notes captured from the breakout rooms (<code className="language-plaintext highlighter-rouge">.pdf</code> is appended). When it is already taken, a number is added: <code className="language-plaintext highlighter-rouge">name(2)</code>, <code className="language-plaintext highlighter-rouge">name(3)</code>. Without it, the file is named after the room, e.g. <code className="language-plaintext highlighter-rouge">Room_1_Notes</code>. (added 2.6)</>)
  },
  {
    "name": "meta",
    "required": false,
    "type": "String",
    "description": (<>This is a special parameter type (there is no parameter named just <code className="language-plaintext highlighter-rouge">meta</code>).<br /><br /> You can pass one or more metadata values when creating a meeting. These will be stored by BigBlueButton can be retrieved later via the getMeetingInfo and getRecordings calls.<br /><br /> Examples of the use of the meta parameters are <code className="language-plaintext highlighter-rouge">meta_Presenter=Jane%20Doe</code>, <code className="language-plaintext highlighter-rouge">meta_category=FINANCE</code>, and <code className="language-plaintext highlighter-rouge">meta_TERM=Fall2016</code>.</>)
  },
  {
    "name": "meta_bbb-disable-recording-formats",
    "required": false,
    "type": "String",
    "description": (<>Comma-separated list of recording format names to skip for this meeting, such as <code className="language-plaintext highlighter-rouge">video,presentation</code> or <code className="language-plaintext highlighter-rouge">[video,presentation]</code>. Format names are case-insensitive and match the format part of recording steps such as <code className="language-plaintext highlighter-rouge">process:video</code>. Disabled formats are not processed or published.</>)
  },
  {
    "name": "meta_bbb-anonymize-chat",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Whether to anonymize the sender of chat messages in the processed recordings if the sender is viewer. Overrides the default config in <code className="language-plaintext highlighter-rouge">bigbluebutton.yml</code></>)
  },
  {
    "name": "meta_bbb-anonymize-chat-moderators",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Whether to anonymize the sender of chat messages in the processed recordings if the sender is moderator. Overrides the default config in <code className="language-plaintext highlighter-rouge">bigbluebutton.yml</code></>)
  },
  {
    "name": "moderatorOnlyMessage",
    "required": false,
    "type": "String",
    "description": (<>Display a message to all moderators in the public chat.<br /><br /> The value is interpreted in the same way as the <code className="language-plaintext highlighter-rouge">welcome</code> parameter.</>)
  },
  {
    "name": "autoStartRecording",
    "required": false,
    "type": "Boolean",
    "description": (<>Whether to automatically start recording when first user joins (default <code className="language-plaintext highlighter-rouge">false</code>).<br /><br /> When this parameter is <code className="language-plaintext highlighter-rouge">true</code>, the recording UI in BigBlueButton will be initially active. Moderators in the session can still pause and restart recording using the UI control.&lt;br/<br /> NOTE: Don’t pass <code className="language-plaintext highlighter-rouge">autoStartRecording=false</code> and <code className="language-plaintext highlighter-rouge">allowStartStopRecording=false</code> - the moderator won’t be able to start recording!</>)
  },
  {
    "name": "allowStartStopRecording",
    "required": false,
    "type": "Boolean",
    "description": (<>Allow the user to start/stop recording. (default true)<br /><br /> If you set both <code className="language-plaintext highlighter-rouge">allowStartStopRecording=false</code> and <code className="language-plaintext highlighter-rouge">autoStartRecording=true</code>, then the entire length of the session will be recorded, and the moderators in the session will not be able to pause/resume the recording.</>)
  },
  {
    "name": "webcamsOnlyForModerator",
    "required": false,
    "type": "Boolean",
    "description": (<>Setting <code className="language-plaintext highlighter-rouge">webcamsOnlyForModerator=true</code> will cause all webcams shared by viewers during this meeting to only appear for moderators (added 1.1)</>)
  },
  {
    "name": "multiUserWhiteboardEnabled",
    "required": false,
    "type": "Boolean",
    "description": (<>Setting <code className="language-plaintext highlighter-rouge">multiUserWhiteboardEnabled=true</code> automatically grants whiteboard drawing access to all users when they join (added 3.0)</>)
  },
  {
    "name": "bannerText",
    "required": false,
    "type": "String",
    "description": (<>Will set the banner text in the client. (added 2.0)</>)
  },
  {
    "name": "bannerColor",
    "required": false,
    "type": "String",
    "description": (<>Will set the banner background color in the client. The required format is color hex #FFFFFF. (added 2.0)</>)
  },
  {
    "name": "muteOnStart",
    "required": false,
    "type": "Boolean",
    "description": (<>Setting <code className="language-plaintext highlighter-rouge">true</code> will mute all users when the meeting starts. (added 2.0)</>)
  },
  {
    "name": "allowModsToUnmuteUsers",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will allow moderators to unmute other users in the meeting. (added 2.2)</>)
  },
  {
    "name": "requireUserConsentBeforeUnmuting",
    "required": false,
    "type": "Boolean",
    "default": "false",
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will allow participants to accept or decline when a moderator asks them to unmute. (added 4.0)</>)
  },
  {
    "name": "allowModsToRequestCameraShare",
    "required": false,
    "type": "Boolean",
    "default": "false",
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> lets moderators ask a participant to share their webcam. The participant is prompted and may accept or decline; the webcam is never started without their consent. (added 4.1)</>)
  },
  {
    "name": "lockSettingsDisableCam",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting <code className="language-plaintext highlighter-rouge">true</code> will prevent users from sharing their camera in the meeting. (added 2.2)</>)
  },
  {
    "name": "lockSettingsDisableMic",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will only allow user to join listen only. (added 2.2)</>)
  },
  {
    "name": "lockSettingsDisablePrivateChat",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will disable private chats in the meeting. (added 2.2)</>)
  },
  {
    "name": "lockSettingsDisablePublicChat",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will disable public chat in the meeting. (added 2.2)</>)
  },
  {
    "name": "lockSettingsDisableNotes",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will disable notes in the meeting. (added 2.2)<br /><br />The deprecated singular alias <code className="language-plaintext highlighter-rouge">lockSettingsDisableNote</code> was removed in 4.0.</>)
  },
  {
    "name": "lockSettingsHideUserList",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will prevent viewers from seeing other viewers in the user list. (added 2.2)</>)
  },
  {
    "name": "lockSettingsLockOnJoin",
    "required": false,
    "type": "Boolean",
    "default": true,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">false</code> will not apply lock setting to users when they join. (added 2.2)</>)
  },
  {
    "name": "lockSettingsLockOnJoinConfigurable",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will allow applying of <code className="language-plaintext highlighter-rouge">lockSettingsLockOnJoin</code>.</>)
  },
  {
    "name": "lockSettingsHideViewersCursor",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will prevent viewers to see other viewers cursor when multi-user whiteboard is on. (added 2.5)</>)
  },
  {
    "name": "lockSettingsHideViewersAnnotation",
    "required": false,
    "type": "Boolean",
    "default": "false",
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will prevent viewers from seeing other viewers' annotations when multi-user whiteboard is on. (added 2.7)</>)
  },
  {
    "name": "lockSettingsPresenterPolicy",
    "required": false,
    "type": "Enum",
    "default": "requireApproval",
    "description": (<>Controls how viewers can become presenter ("Request to Present" policy). Possible values are: <code className="language-plaintext highlighter-rouge">moderatorOnly</code> (only moderators assign the presenter), <code className="language-plaintext highlighter-rouge">requireApproval</code> (viewers can request to present and a moderator approves), and <code className="language-plaintext highlighter-rouge">freeForAll</code> (viewers can take the presenter role without approval). (added 4.0)</>)
  },
  {
    "name": "guestPolicy",
    "required": false,
    "type": "Enum",
    "default": "ALWAYS_ACCEPT",
    "description": (<>Will set the guest policy for the meeting. The guest policy determines whether or not users who send a join request with <code className="language-plaintext highlighter-rouge">guest=true</code> will be allowed to join the meeting. Possible values are ALWAYS_ACCEPT, ALWAYS_DENY, and ASK_MODERATOR.</>)
  },
  {
    "name": "meetingKeepEvents",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Defaults to the value of <code className="language-plaintext highlighter-rouge">defaultKeepEvents</code>. If <code className="language-plaintext highlighter-rouge">meetingKeepEvents</code> is true BigBlueButton saves meeting events even if the meeting is not recorded (added in 2.3)<p><i>Updated in 4.0:</i> breakout rooms always use the parent meeting's effective <code className="language-plaintext highlighter-rouge">meetingKeepEvents</code> value; an explicit parameter and the <code className="language-plaintext highlighter-rouge">defaultKeepEvents</code> fallback only apply to top-level meetings.</p></>)
  },
  {
    "name": "endWhenNoModerator",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Default <code className="language-plaintext highlighter-rouge">endWhenNoModerator=false</code>. If <code className="language-plaintext highlighter-rouge">endWhenNoModerator</code> is true the meeting will end automatically after a delay - see <code className="language-plaintext highlighter-rouge">endWhenNoModeratorDelayInMinutes</code> (added in 2.3)</>)
  },
  {
    "name": "endWhenNoModeratorDelayInMinutes",
    "required": false,
    "type": "Number",
    "default": 1,
    "description": (<>Defaults to the value of <code className="language-plaintext highlighter-rouge">endWhenNoModeratorDelayInMinutes=1</code>. If <code className="language-plaintext highlighter-rouge">endWhenNoModerator</code> is true, the meeting will be automatically ended after this many minutes (added in 2.2)</>)
  },
  {
    "name": "meetingLayout",
    "required": false,
    "type": "Enum",
    "default": "UNIFIED_LAYOUT",
    "description": (<>Will set the default layout for the meeting. Possible values are: UNIFIED_LAYOUT. (added 2.4) In version 3.0 a few more possible options were added: CAMERAS_ONLY, PRESENTATION_ONLY, PARTICIPANTS_AND_CHAT_ONLY, MEDIA_ONLY</>)
  },
  {
    "name": "hideUsersWithoutCamera",
    "required": false,
    "type": "Boolean",
    "default": "false",
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> starts the meeting with participants without a camera hidden from the webcam grid, for everyone. Moderators and the presenter can turn it off from the "Layout view" button in the actions bar. (added 4.1)</>)
  },
  {
    "name": "roomMode",
    "required": false,
    "type": "String",
    "default": "",
    "description": (<>The room mode the room is meant for, such as <code className="language-plaintext highlighter-rouge">class</code> or <code className="language-plaintext highlighter-rouge">meeting</code>. It only marks the room: while the room has no mode, the pre-flight's room mode panel comes up with that mode picked. The moderator still starts the room to apply it, and with the panel off (see <code className="language-plaintext highlighter-rouge">userdata-bbb_pre_flight_room_modes</code>) nothing applies it. A mode the client does not offer is kept on the room with nothing picked. Lowercase letters, digits and dashes, starting with a letter, up to 32 characters; any other value fails the create with <code className="language-plaintext highlighter-rouge">validationError</code>. Breakout rooms do not inherit it. (added 4.1)</>)
  },
  {
    "name": "learningDashboardCleanupDelayInMinutes",
    "required": false,
    "type": "Number",
    "default": 2,
    "description": (<>Default <code className="language-plaintext highlighter-rouge">learningDashboardCleanupDelayInMinutes=2</code>. This option set the delay (in minutes) before the Learning Dashboard become unavailable after the end of the meeting. If this value is zero, the Learning Dashboard will keep available permanently. (added 2.4)</>)
  },
  {
    "name": "allowModsToEjectCameras",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will allow moderators to close other users cameras in the meeting. (added 2.4)</>)
  },
  {
    "name": "allowRequestsWithoutSession",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">true</code> will allow users to join meetings without session cookie's validation. (added 2.4.3)</>)
  },
  {
    "name": "userCameraCap",
    "required": false,
    "type": "Number",
    "default": 3,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">0</code> will disable this threshold. Defines the max number of webcams a single user can share simultaneously. (added 2.4.5)</>)
  },
  {
    "name": "meetingCameraCap",
    "required": false,
    "type": "Number",
    "default": 0,
    "description": (<>Setting to <code className="language-plaintext highlighter-rouge">0</code> will disable this threshold. Defines the max number of webcams a meeting can have simultaneously. (added 2.5.0)</>)
  },
  {
    "name": "fileUploadMeetingQuotaMb",
    "required": false,
    "type": "Number",
    "default": 100,
    "description": (<>Maximum total size in MB of files stored for this meeting. The value must be a positive integer; zero does not disable the limit. Breakout rooms inherit the value and keep a separate total. (added 4.1)</>)
  },
  {
    "name": "fileUploadUserQuotaMb",
    "required": false,
    "type": "Number",
    "default": 25,
    "description": (<>Maximum total size in MB stored by one participant in this meeting. The participant is identified by the <code className="language-plaintext highlighter-rouge">userID</code> supplied to <code>join</code>. In a breakout room the parent meeting identity is used when its session is available. The value must be a positive integer. (added 4.1)</>)
  },
  {
    "name": "maxPinnedCameras",
    "required": false,
    "type": "Number",
    "description": (<>Per-meeting override of the <code className="language-plaintext highlighter-rouge">maxPinnedCameras</code> property in <code className="language-plaintext highlighter-rouge">bigbluebutton.properties</code>. Caps how many cameras can be pinned simultaneously in this meeting. Only positive values are applied. (added 2.6)</>)
  },
  {
    "name": "cameraBridge",
    "required": false,
    "type": "String",
    "description": (<>Per-meeting override of the <code className="language-plaintext highlighter-rouge">cameraBridge</code> property. Selects the media bridge used for camera streams. Valid values: <code className="language-plaintext highlighter-rouge">bbb-webrtc-sfu</code>, <code className="language-plaintext highlighter-rouge">livekit</code>. (added 3.0)</>)
  },
  {
    "name": "screenShareBridge",
    "required": false,
    "type": "String",
    "description": (<>Per-meeting override of the <code className="language-plaintext highlighter-rouge">screenShareBridge</code> property. Selects the media bridge used for screen share streams. Valid values: <code className="language-plaintext highlighter-rouge">bbb-webrtc-sfu</code>, <code className="language-plaintext highlighter-rouge">livekit</code>. (added 3.0)</>)
  },
  {
    "name": "audioBridge",
    "required": false,
    "type": "String",
    "description": (<>Per-meeting override of the <code className="language-plaintext highlighter-rouge">audioBridge</code> property. Selects the media bridge used for audio streams. Valid values: <code className="language-plaintext highlighter-rouge">bbb-webrtc-sfu</code>, <code className="language-plaintext highlighter-rouge">livekit</code>. (added 3.0)</>)
  },
  {
    "name": "meetingExpireIfNoUserJoinedInMinutes",
    "required": false,
    "type": "Number",
    "default": 5,
    "description": (<>Automatically end meeting if no user joined within a period of time after meeting created. (added 2.5)</>)
  },
  {
    "name": "meetingExpireWhenLastUserLeftInMinutes",
    "required": false,
    "type": "Number",
    "default": 1,
    "description": (<>Number of minutes to automatically end meeting after last user left. (added 2.5)<br />Setting to <code className="language-plaintext highlighter-rouge">0</code> ends the meeting as soon as the last user has left, so a meeting whose only user reloads the page or loses the connection can end.</>)
  },
  {
    "name": "groups",
    "required": false,
    "type": "String",
    "description": (<>Pre-defined groups to automatically assign the students to a given breakout room. (added 2.5)<br /><br /><b>Expected value:</b> Json with Array of groups.<br /><b>Group properties:</b><br /><ul><li><code className="language-plaintext highlighter-rouge">id</code> - String with group unique id.</li><li><code className="language-plaintext highlighter-rouge">name</code> - String with name of the group <i>(optional)</i>.</li><li><code className="language-plaintext highlighter-rouge">roster</code> - Array with IDs of the users.</li></ul><br />E.g:<br /><code className="language-json highlighter-rouge">[<br />{"{\"id\":'1',name:'GroupA',roster:['1235']}"}, <br />{"{\"id\":'2',name:'GroupB',roster:['2333','2335']}"},<br />{"{\"id\":'3',roster:[]}"}<br />]</code></>)
  },
  {
    "name": "logo",
    "required": false,
    "type": "String",
    "description": (<>Pass a URL to an image which will then be visible in the area above the participants list if <code>displayBrandingArea</code> is set to <code>true</code> in bbb-html5's configuration</>)
  },
  {
    "name": "darklogo",
    "required": false,
    "type": "String",
    "description": (<>Like <code className="language-plaintext highlighter-rouge">logo</code>, but used when the client is in dark mode. If only <code className="language-plaintext highlighter-rouge">logo</code> is provided, it is used in both light and dark modes. (added 3.0)</>)
  },
  {
    "name": "sharedNotesInitialContentJsonUrl",
    "required": false,
    "type": "String",
    "description": (<>Url from which the shared-notes will fetch the initial content. The URL must be `https` (`fetchUrlSupportedProtocols`), is capped by `maxSharedNotesInitialContentUrlPayloadSize` (default 1024 KiB) and has a 6000 ms timeout; a URL that violates these yields empty initial content silently.</>)
  },
  {
    "name": "sharedNotesInitialContentMarkdown",
    "required": false,
    "type": "String",
    "description": (<>Raw markdown used as the shared-notes initial content. When `sharedNotesInitialContentMarkdownUrl` is also provided, the URL takes precedence over this inline value; this inline parameter in turn takes precedence over the `sharedNotesInitialContentMarkdown` POST module. (added 3.0.33)</>)
  },
  {
    "name": "sharedNotesInitialContentMarkdownUrl",
    "required": false,
    "type": "String",
    "description": (<>Url from which the shared-notes will fetch the initial content as markdown. When provided, it takes precedence over the inline `sharedNotesInitialContentMarkdown` create parameter and POST module. The URL must be `https` (`fetchUrlSupportedProtocols`), is capped by `maxSharedNotesInitialContentUrlPayloadSize` (default 1024 KiB) and has a 6000 ms timeout; a URL that violates these yields empty initial content silently. (added 3.0.33)</>)
  },
  {
    "name": "disabledFeatures",
    "required": false,
    "type": "String",
    "description": (
        <>
          List (comma-separated) of features to disable in a particular meeting.
          <br />
          <br />
          Available options to disable:
          <br />
          <ul>
            <li>
              <b>Chat</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">chat</code> - <b>Chat (Public and Private)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">privateChat</code> - <b>Private Chat</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">deleteChatMessage</code> - <b>Delete a Chat Message (moderators or author)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">editChatMessage</code> - <b>Edit a Chat Message (only author)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">replyChatMessage</code> - <b>Reply to a Chat Message</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">chatMessageReactions</code> - <b>Send Reactions to a chat message</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">chatEmojiPicker</code> - <b>Chat emoji picker (added in BigBlueButton 3.0)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">pinChatMessage</code> - <b>Pin a Chat Message (moderators) (added in BigBlueButton 4.0)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">chatImageAttachments</code> - <b>Attach, paste, or drop images in chat messages (added in BigBlueButton 4.1)</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Presentation &amp; Whiteboard</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">presentation</code> - <b>Presentation</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">downloadPresentationWithAnnotations</code> - <b>Annotated presentation download</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">downloadPresentationConvertedToPdf</code> - <b>Converted presentation download (if BigBlueButton had to convert to PDF)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">downloadPresentationOriginalFile</code> - <b>Original presentation download</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">snapshotOfCurrentSlide</code> - <b>Snapshot of the current slide</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">infiniteWhiteboard</code> - <b>Infinite Whiteboard (added in BigBlueButton 3.0)</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Breakout Rooms</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">breakoutRooms</code> - <b>Breakout Rooms</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">importPresentationWithAnnotationsFromBreakoutRooms</code> - <b>Capture breakout presentation</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">importSharedNotesFromBreakoutRooms</code> - <b>Capture breakout shared notes</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Video &amp; Audio</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">screenshare</code> - <b>Screen Sharing</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">cameraAsContent</code> - <b>Camera as Content</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">virtualBackgrounds</code> - <b>Virtual Backgrounds</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">customVirtualBackgrounds</code> - <b>Virtual Backgrounds Upload</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">liveTranscription</code> - <b>Live Transcription</b>
                </li>
              </ul>
            </li>
            <li>
              <b>User Engagement</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">polls</code> - <b>Polls</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">quizzes</code> - <b>Quizzes (added in BigBlueButton 3.0)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">raiseHand</code> - <b>Raise Hand (added in BigBlueButton 3.0)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">userReactions</code> - <b>User Reactions button in actions bar (added in BigBlueButton 3.0)</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">externalVideos</code> - <b>Share an External Video</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">timer</code> - <b>Timer</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Shared Notes</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">sharedNotes</code> - <b>Shared Notes</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Learning Analytics</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">learningDashboard</code> - <b>Learning Analytics Dashboard</b>
                </li>
                <li>
                  <code className="language-plaintext highlighter-rouge">learningDashboardDownloadSessionData</code> - <b>Learning Analytics Dashboard Download Session Data (prevents the option to download)</b>
                </li>
              </ul>
            </li>
            <li>
              <b>Plugins</b>
              <ul>
                <li>
                  <code className="language-plaintext highlighter-rouge">plugins</code> - <b>Plugins (added in BigBlueButton 3.0)</b>
                </li>
              </ul>
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">multiFunctionalMode</code> - <b>Multi-Functional Mode - multiple sidebars</b>
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">webcamGrid</code> - <b>Enable/Disable the webcam grid, ie. the avatar tiles rendered for camera-less users while the presentation is minimized (added in BigBlueButton 4.0)</b>
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">layoutView</code> - <b>Enable/Disable the "Layout view" button in the actions bar, which lets moderators and the presenter hide participants without camera. While disabled, the option keeps the value it was created with (see <code className="language-plaintext highlighter-rouge">hideUsersWithoutCamera</code>). Can also be disabled for the whole server with <code className="language-plaintext highlighter-rouge">public.layout.layoutViewEnabled: false</code> (added in BigBlueButton 4.1)</b>
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">lockSettings</code> - <b>Lock settings (added in BigBlueButton 4.0.5)</b> - no viewer restriction applies in the meeting or in its breakout rooms. The <code className="language-plaintext highlighter-rouge">lockSettings*</code> create parameters, <code className="language-plaintext highlighter-rouge">webcamsOnlyForModerator</code> and their server defaults are ignored (<code className="language-plaintext highlighter-rouge">lockSettingsPresenterPolicy</code> stays at <code className="language-plaintext highlighter-rouge">requireApproval</code>), and moderators cannot lock viewers during the meeting: the "Permissions and Policies" dialog keeps only its "Guest Policy" tab. Locking the public chat for a single user from the user list is still possible
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">preFlight</code> - <b>Pre-flight screen (added in BigBlueButton 4.1)</b> - nobody gets the screen to set up devices before joining, whatever <code className="language-plaintext highlighter-rouge">userdata-bbb_pre_flight</code> or <code className="language-plaintext highlighter-rouge">public.app.preFlight.enabled</code> say. Room modes go with it: moderators get neither the room mode panel nor the Room modes tab, and the server refuses to set a room mode, as with <code className="language-plaintext highlighter-rouge">roomModes</code>
            </li>
            <li>
              <code className="language-plaintext highlighter-rouge">roomModes</code> - <b>Room modes (added in BigBlueButton 4.1)</b> - moderators get neither the room mode panel nor the Room modes tab, whatever <code className="language-plaintext highlighter-rouge">userdata-bbb_pre_flight_room_modes</code> says. The server refuses to set a room mode, and removes the user who tries when akka-apps has <code className="language-plaintext highlighter-rouge">ejectOnViolation</code> on
            </li>
          </ul>
        </>
    ),
  },
  {
    "name":"disabledFeaturesExclude",
    "required":false,
    "type":"String",
    "description": (<>List (comma-separated) of features to no longer disable in a particular meeting. This is particularly useful if you disabled a list of features on a per-server basis but want to allow one of two of these features for a specific meeting. (added 2.6.9)<br/><br/>The available options to exclude are exactly the same as for <code className="language-plaintext highlighter-rouge">disabledFeatures</code></>)
  },
  {
    "name":"preUploadedPresentationOverrideDefault",
    "required": false,
    "type": "Boolean",
    "default": true,
    "description": (<>If it is true, the <code>default.pdf</code> document is not sent along with the other presentations in the /create endpoint, on the other hand, if that's false, the <code>default.pdf</code> is sent with the other documents. By default it is true.</>)
  },
  {
    "name": "notifyRecordingIsOn",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>If it is true, a modal will be displayed to collect recording consent from users when meeting recording starts (only if <code className="language-plaintext highlighter-rouge">notifyRecordingIsOn=true</code>). By default it is false. (added 2.6)</>)
  },
  {
    "name": "notifyRecordingAppend",
    "required": false,
    "type": "String",
    "description": (<>Optional plain-text message appended after the standard recording notification description. It is shown only when recording notifications are enabled with <code className="language-plaintext highlighter-rouge">notifyRecordingIsOn=true</code>. If omitted or empty, the dialog is unchanged. HTML is displayed as text. (added 4.0)</>)
  },
  {
    "name": "extractPresentationSpeakerNotes",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>If it is true, the speaker notes of PowerPoint (<code>.ppt</code>, <code>.pptx</code>) and OpenDocument (<code>.odp</code>) presentations uploaded to the meeting are extracted during conversion and made available through GraphQL to the current presenter and the moderators (the bundled client does not display them). Extraction adds load to the server on every such conversion. Breakout rooms inherit the value of the parent meeting. The default value is taken from the <code className="language-plaintext highlighter-rouge">extractPresentationSpeakerNotes</code> property in <code>bbb-web.properties</code> (false). (added 4.0.8)</>)
  },
  {
    "name": "presentationUploadExternalUrl",
    "required": false,
    "type": "String",
    "description": (<>Pass a URL to a specific page in external application to select files for inserting documents into a live presentation. Only works if <code className="language-plaintext highlighter-rouge">presentationUploadExternalDescription</code> is also set. (added 2.6)</>)
  },
  {
    "name": "presentationUploadExternalDescription",
    "required": false,
    "type": "String",
    "description": (<>Message to be displayed in presentation uploader modal describing how to use an external application to upload presentation files. Only works if <code className="language-plaintext highlighter-rouge">presentationUploadExternalUrl</code> is also set. (added 2.6)</>)
  },
  {
    "name": "presentationConversionCacheEnabled",
    "required": false,
    "type": "Boolean",
    "description": (<>Parameter to decide whether to use the caching system in a S3-based storage system for presentation assets per meeting. If this parameter is true, the other settings related to the caching feature must be configured properly (see section <Link to="/administration/customize/#configure-s3-based-cache-for-presentation-assets">Configure S3-based cache for presentation assets</Link>).</>)
  },
  {
    "name": "recordFullDurationMedia",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<>Controls whether media (audio, cameras and screen sharing) should be captured on their full duration if the meeting's recorded property is true (<code className="language-plaintext highlighter-rouge">recorded=true</code>). Default is false: only captures media while recording is running in the meeting. (added 2.6.9)</>)
  },
  {
    "name": "preUploadedPresentation",
    "required": false,
    "type": "String",
    "description": (<>If passed with a valid presentation file url, this presentation will override the default presentation. To only upload but not set as default, also pass <code className="language-plaintext highlighter-rouge">preUploadedPresentationOverrideDefault=false</code> (added 2.7.2). The file is downloaded and processed in the background: the create response does not wait for it, and download or conversion failures are reported to meeting clients rather than in the create response.</>)
  },
  {
    "name": "preUploadedPresentationName",
    "required": false,
    "type": "String",
    "description": (<>If passed it will use this string as the name of the presentation uploaded via <code className="language-plaintext highlighter-rouge">preUploadedPresentation</code> (added 2.7.2)</>)
  },
  {
    "name": "clientSettingsOverride",
    "required": false,
    "type": "JSON",
    "description": (
      <>
        <p>A data structure containing settings which override values from the HTML5 client's <code>settings.yml</code> file. It is not read from the query string or from form fields: send it as an XML module, <code>&lt;module name="clientSettingsOverride"&gt;</code>, in an <code>application/xml</code> POST body (see <a href='#clientsettingsoverride'>clientSettingsOverride</a>). The module is applied only when <code>allowOverrideClientSettingsOnCreateCall=true</code> is set in <code>/etc/bigbluebutton/bbb-web.properties</code> (default <code>false</code>). Integrations that can only send GET parameters can use <code>clientSettingsOverrideJsonUrl</code>, which takes precedence when both are present.</p>
        <p><i>Added:</i> 3.0.0-alpha.1</p>
      </>
    )
  },
  {
    "name": "clientSettingsOverrideJsonUrl",
    "required": false,
    "type": "String",
    "description": (
      <>
        <p>A URL pointing to a JSON file whose content overrides values from the HTML5 client's <code>settings.yml</code> file. The JSON structure is identical to <a href='#clientsettingsoverride'>clientSettingsOverride</a> but is provided as a direct JSON file (no XML wrapper). This parameter takes precedence over <code>clientSettingsOverride</code> when both are present. Unlike <code>clientSettingsOverride</code>, it does not require <code>allowOverrideClientSettingsOnCreateCall</code> to be enabled.</p>
        <p><i>Added:</i> 3.0.25</p>
      </>
    )
  },
  {
    "name": "allowPromoteGuestToModerator",
    "required": false,
    "type": "Boolean",
    "default": false,
    "description": (<> If passed as true, we allow moderators to promote guests to moderators even if the authenticatedGuest config is enabled. The defaultAllowPromoteGuestToModerator configuration sets this behaviour globally for all meetings if no api parameter is passed (added in BBB 2.7.9)</>)
  },
  {
    "name": "pluginManifests",
    "required": false,
    "type": "JSON",
    "description": (
      <>
        A list of the BigBlueButton client plugins you want included for the
        specific session (merged with the list in <code>/etc/bigbluebutton/bbb-web.properties</code> and duplicates dropped){" "}.
        It is possible to add a placeholder in the URL for the plugin-sdk version being used in the server.
        For more information see section of placeholders in <Link to="/plugins#using-placeholders-in-plugin-urls">Plugins</Link>.
        <br/>
        <code className="language-plaintext highlighter-rouge">
          {`pluginManifests=[{"url":"https://someserver.com/plugins/bbb-plugin-pick-random-user/manifest.json", "checksum": "abc123"}]`}
        </code>
      </>
    )
  },
  {
    "name": "pluginManifestsFetchUrl",
    "required": false,
    "type": "String",
    "description": (
      <>
        URL that points to a JSON file containing an array of multiple plugin manifest URLs (optionally including file checksums). This is mainly used to simplify and minimize the size of the <code>create</code> request.
        The expected content is a json array with the exact same structure as the parameter <code>pluginManifests</code>,
        see example in the parameter above.
        It is possible to add a placeholder in the URL for the plugin-sdk version being used in the server.
        For more information see section of placeholders in <Link to="/plugins#using-placeholders-in-plugin-urls">Plugins</Link>.
      </>
    )
  },
  {
    "name": "maxNumPages",
    "required": false,
    "type": "Number",
    "default": 200,
    "description": (<>Maximum number of pages allowed for an uploaded presentation.</>)
  }
]

export default createEndpointTableData
