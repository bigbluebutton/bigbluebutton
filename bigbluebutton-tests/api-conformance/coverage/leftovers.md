# bbb-web code with no effect

The code in bbb-web's scope that no request can reach, or that runs and
changes nothing. `coverage/triage.yaml` points each such method here with
`outcome: leftover`. Each section says what the code is and why nothing
reaches it. All of it can be removed or wired up. Nothing here is a defect
that a caller sees: those have cases and issues of their own.

Package names are relative to `org.bigbluebutton`.

## Unused classes

Classes nothing creates (or, for an exception, throws):

- `api.domain`: `Breakout`, `BreakoutRoom`, `CaptionTrack`, `Config`,
  `MeetingInfo` and `Poll`;
- `api.messaging.converters.messages`: `CreateMeetingMessage` and
  `KeepAliveMessage`; `api.messaging.messages`: `EndBreakoutRoom` and
  `StunTurnInfoRequested`;
- `api2.domain`: `CaptionsDirPaths` and `RecMetaImage`;
- `presentation.messages.PdfConversionInvalid`, and so
  `MsgBuilder.buildPdfConversionInvalidErrorSysPubMsg`, which only
  `BbbWebApiGWApp` calls, for that message;
- `presentation.Page`, `presentation.imp.BigPdfException`, and
  `presentation.imp.OfficeDocumentValidator`, which
  `OfficeDocumentValidator2` replaced;
- `web.services.SvgFilter`.

## RecMeta XML writer

`RecMeta.toXml` and the `toXml` of `RecMetaMeeting`, `RecMetaPlayback` and
`RecMetaDataMetrics`, with `RecMeta`'s helpers `getMeetingId`,
`getInternalId` and `getMeetingName`: getRecordings builds its answer from
`RecMetaResponse`, and the recording API writes `metadata.xml` with
`toMetadataXml`.

## Old recording model

`api.domain`'s `Recording`, `Recordings`, `Playback`, `Extension`,
`Extensions`, `Preview`, `Image`, `Metadata` and
`RecordingMetadataPlayback`, with `RecordingServiceHelperImp`, which reads
and writes them, and `ResponseBuilder.buildGetRecordingsResponse`, which
renders them with the `get-recordings.ftlx` and `include-recording.ftlx`
templates. No bean is a `RecordingServiceHelperImp` (the
`recordingServiceHelper` bean is a `RecordingMetadataReaderHelper`), nothing
calls `buildGetRecordingsResponse`, and the recording API uses
`RecordingMetadata` and `RecMeta`. Only `Recording`'s state names are read.

## API errors

`api.ApiErrors` helpers that never run:

- `invalidMeetingIdError`, `invalidPasswordError`,
  `meetingForciblyEndedError`, `noConfigFound`, `noConfigFoundForToken`
  and `recordingNotFound`: nothing calls them;
- `checksumError`: nothing calls it; the checksum checks answer through the
  request validation and `invalid`;
- `addError` and `missingParamError`: only
  `ParamsProcessorUtil.processRequiredCreateParams` calls them, and nothing
  calls that;
- `guestDeniedAccess`, `maxParticipantsReached`, `mismatchCreateTimeParam`
  and `nonUniqueMeetingIdError`: `ApiController` calls them only after a
  `return` (see [Unreachable statements](#unreachable-statements)).

## Unused constraints

`api.model.validator.GuestPolicyValidator`, behind the `guestDeny` key's
`GuestPolicyConstraint`, and `api.model.constraint.Pattern`'s `Flag`: no
request class uses either constraint.

## Request accessors

The getters and setters of `api.model.request`'s request classes and of
`api.model.shared`'s `Checksum` and `GetChecksum`, and
`SimpleRequest.Params`: the validator reads the annotated fields, and the
controllers read the request parameters, so nothing calls them.

## Unreachable statements

Code after a `return`, which Groovy compiles but never runs:

- `ApiController.join`: each "backward compatibility" block answers with
  `invalid` and returns, so the `ApiErrors` calls and
  `respondWithErrors(errors, REDIRECT_RESPONSE)` after it never run, and
  `respondWithErrors`'s redirect branch (`respondWithErrors{}{1}`) with them;
- `RecordingController`: the same, so its `respondWithErrors` and
  `respondWithRedirect` never run;
- `ApiController.join`'s answer for a meeting without passwords
  (`join{}{5}` to `{7}`): create always sets both passwords
  (`ParamsProcessorUtil.processPassword` makes up one that isn't given).

## Unread members

Methods nothing calls, left behind as the code changed (bean property
getters Spring never reads, setters no bean definition sets, helpers whose
callers went away):

- `api.ParamsProcessorUtil`: `decodeFilters`, `hasChecksumAndQueryString`,
  `isPostChecksumSame`, `processRequiredCreateParams`, `setChecksumHash`, the
  `presentationUploadExternal*` setters, and the getters of settings that
  `Meeting` carries (`getAudioBridge`, `getMuteOnStart` and others);
- `api.MeetingService`: `getCaptionsDir`, `getMeetingsWithId`,
  `kickOffProcessingOfRecording` and `setWaitingGuestUsersTimeout` (the bean
  definition sets that property on `ParamsProcessorUtil`);
- `api.domain.Meeting`: `getRegisteredUserWithUserId`, `getRegisteredUsers`,
  `userUnregistered` and setters for values the builder sets
  (`setAuthenticatedGuest`, `setMeetingLayout` and others); `Meeting.Builder`:
  `withEndWhenNoModerator` and `withEndWhenNoModeratorDelayInMinutes`;
- `api.domain.User`'s, `RegisteredUser`'s, `UserSession`'s,
  `UserSessionBasicData`'s, `Group`'s and `PluginManifest`'s accessors that
  nothing reads, and their `toString`; `UserSession.incrementConnectionNum`
  and `PluginManifest`'s `(url, checksum)` constructor;
- the getters of `api.exception`'s plugin exceptions;
- `api.service`: `SessionService.getSessionToken`, `ValidatedUrl`'s and
  `ValidationService`'s unused helpers, `ValidationService.ApiCall.getRequestType`
  and `BaseUrlRedirectValidator.isRedirectValid` (callers use `validateUrl`);
- `api.service.impl.RecordingServiceFileImpl`: `createDirectory`,
  `deleteDirectory`, `deleteRecording`, `getAllRecordingsFor`,
  `indexRecordings` and `getCaptionsDir`;
- `api.util`: `RequestRateLimiter.setSweepIntervalSec`, `ParamsUtil`'s
  `containsChar` and `isValidMeetingId`; `api.Util`: `getMeetingDirPath` and
  `stripPresBaseDirFromPath`;
- `api2`: `BbbWebApiGWApp.send` and the accessors of values it only sets
  (`appsRedisSubscriberActor`, `oldMessageReceivedGW`, `redisStorage_=`,
  `timeout`, `log`); `RecMetaXmlHelper.saveCaptionsFile` and `loggerName`;
  `ReceivedJsonMsgHdlrActor.JsonDeserializer.toBbbCoreMessageFromClient`;
  `UploadedTrack.track` and `RecMetaResponse.meeting`;
- `presentation`: `ConversionUpdateMessage` (`PresentationFileProcessor`
  fills its builder but never builds the message);
  `GeneratedSlidesInfoHelperImp` (the bean is set on the notifier, which
  never calls it); `PresentationFileProcessor.start` and `stop` (its bean
  definition names no init or destroy method); unused getters and setters
  of `DocumentConversionServiceImp`, `UploadedPresentation`, `PageToConvert`,
  `PageCounterService`, `ImageSlidesGenerationService`,
  `AbstractCommandHandler` and `S3FileManager`; the creators'
  `cleanDirectory`; `UploadedPresentation.getUploadFailReason` (the upload
  action doesn't hand a failed upload on);
- `web.controllers.ApiController`: `decodePresentationUrlFilename`,
  `getParameters`, `logSession`, `logSessionInfo` and `respondWithJSONError`;
- `web.services.PresentationService`: the `deletePresentation`,
  `deleteDirectory` and `listPresentations` closures, and the
  `getPresentationDir` closure, which the `presentationDir` property's
  getter shadows; `KeepAliveService.isDown`;
  `UserCleanupTimerTask.setRunEvery`.

## Not methods

Leftovers that leave no method to list:

- the join parameter `defaultLayout` is stored on the user's session, but
  nothing reads it;
- the setting `redisKeyExpiry` is used only by `recordAndExpire`, which
  bbb-web never calls;
- the settings `appLogLevel`, read only by `application.groovy`'s log4j
  block, which is commented out (`logback.xml` sets bbb-web's log levels),
  and `configDir`, which nothing reads;
- the settings `beans.presentationService.presentationBaseUrl`,
  `beans.presentationService.presentationDir` and
  `beans.presentationService.testConferenceMock`: `resources.xml` gives
  `presentationService` those values itself, from `presentationBaseURL`,
  `presentationDir` and `testConferenceMock`;
- the conversion settings `bigPdfSize` (set, never read),
  `presOfficeConversionTimeout` (never read; the converter's timeout is
  `officeToPdfConversionTimeout`) and `pdfPageDownscaleExecTimeoutInMs`
  (configures a `pdfPageDownscaler` bean nothing uses);
- the translations in `grails-app/i18n/messages_*.properties`: no
  controller uses them.
