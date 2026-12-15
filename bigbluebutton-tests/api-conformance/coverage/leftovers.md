# bbb-web code with no effect

The code in bbb-web's scope that no request can reach, or that runs and
changes nothing. `coverage/triage.yaml` points each such method here with
`outcome: leftover`. Each section says what the code is and why nothing
reaches it. All of it can be removed or wired up. Nothing here is a defect
that a caller sees: those have cases and issues of their own.

Package names are relative to `org.bigbluebutton`.

## Unread members

Methods nothing calls, left behind as the code changed (bean property
getters Spring never reads, setters no bean definition sets, helpers whose
callers went away):

- `api.ParamsProcessorUtil`: `decodeFilters`, `hasChecksumAndQueryString`,
  `isPostChecksumSame`, `setChecksumHash`, the `presentationUploadExternal*`
  setters, and the getters of settings that `Meeting` carries
  (`getAudioBridge`, `getMuteOnStart` and others);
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
