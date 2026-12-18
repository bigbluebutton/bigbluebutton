# bbb-web code with no effect

The code in bbb-web's scope that no request can reach, or that runs and
changes nothing. `coverage/triage.yaml` points each such method here with
`outcome: leftover`. Each section says what the code is and why nothing
reaches it. All of it can be removed or wired up. Nothing here is a defect
that a caller sees: those have cases and issues of their own.

Package names are relative to `org.bigbluebutton`.

## Unread members

Methods nothing calls, left behind as the code changed:

- `api2.bus.ReceivedJsonMsgHdlrActor.JsonDeserializer.toBbbCoreMessageFromClient`:
  inherited from bbb-common-message's `Deserializer`, which akka-apps
  shares;
- `presentation.UploadedPresentation.getUploadFailReason`: only
  `DocumentConversionServiceImp` calls it, for a failed upload, and the
  upload action doesn't hand a failed upload on;
- `presentation.imp.SvgImageCreatorImp.copyBlankSvgs`: a private method
  nothing calls; a page's blank SVG is written by `createBlank` and
  `writeBlankSvg`.

## Not methods

Leftovers that leave no method to list:

- the settings `appLogLevel`, read only by `application.groovy`'s log4j
  block, which is commented out (`logback.xml` sets bbb-web's log levels),
  and `configDir`, which nothing reads;
- the settings `beans.presentationService.presentationBaseUrl`,
  `beans.presentationService.presentationDir` and
  `beans.presentationService.testConferenceMock`: `resources.xml` gives
  `presentationService` those values itself, from `presentationBaseURL`,
  `presentationDir` and `testConferenceMock`.
