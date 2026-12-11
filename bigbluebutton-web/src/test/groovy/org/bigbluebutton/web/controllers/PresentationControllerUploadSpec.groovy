package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.messaging.messages.PresentationUploadToken
import org.bigbluebutton.presentation.UploadedPresentation
import org.bigbluebutton.web.services.PresentationService
import org.grails.plugins.testing.GrailsMockMultipartFile
import spock.lang.Specification
import spock.lang.TempDir
import spock.lang.Unroll

/**
 * Coverage for `PresentationController#upload`: a download requested with the
 * upload is honoured only when the meeting allows original-file downloads.
 */
class PresentationControllerUploadSpec extends Specification implements ControllerUnitTest<PresentationController> {

  static final String AUTHZ_TOKEN = "upload-authz-token"
  static final String MEETING_ID = "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1531155809613"
  static final String PRES_ID = "abcabcabcabcabcabcabcabcabcabcabcabcabca-1531155809613"

  // A minimal one-page PDF, so the upload's real mime-type check accepts it.
  static final byte[] PDF = (
    "%PDF-1.4\n" +
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n" +
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n" +
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] >>\nendobj\n" +
    "trailer\n<< /Size 4 /Root 1 0 R >>\nstartxref\n0\n%%EOF\n"
  ).getBytes("US-ASCII")

  MeetingService meetingService
  UploadedPresentation processed

  @TempDir
  File presentationBaseDir

  def setup() {
    meetingService = Mock(MeetingService)
    controller.meetingService = meetingService
    PresentationService presentationService = new PresentationService(presentationDir: presentationBaseDir.absolutePath)
    presentationService.processUploadedPresentation = { UploadedPresentation up -> processed = up }
    controller.presentationService = presentationService

    meetingService.consumePresentationUploadToken(AUTHZ_TOKEN) >>
      new PresentationUploadToken("DEFAULT_PRESENTATION_POD", AUTHZ_TOKEN, "slides.pdf", MEETING_ID, PRES_ID, "w_uploader")
    meetingService.getNotEndedMeetingWithId(MEETING_ID) >>
      new Meeting.Builder("ext-id", MEETING_ID, System.currentTimeMillis()).build()
    meetingService.isMeetingWithDisabledPresentation(MEETING_ID) >> false

    // The upload endpoint takes its token from the request path.
    request.requestURI = "/bigbluebutton/presentation/${AUTHZ_TOKEN}/upload"
    params.conference = MEETING_ID
    // The mock's transferTo only records the target; write the bytes so the
    // upload's mime-type check sees a real file.
    request.addFile(new GrailsMockMultipartFile("fileUpload", "slides.pdf", "application/pdf", PDF) {
      @Override
      void transferTo(File dest) { dest.bytes = PDF }
    })
  }

  @Unroll
  def "upload marks the presentation downloadable=#expected when #desc"() {
    given:
    if (requested != null) params.is_downloadable = requested
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, "downloadPresentationOriginalFile") >> origDisabled

    when:
    controller.upload()

    then:
    response.contentAsString == "upload-success"
    processed != null
    processed.isDownloadable() == expected

    where:
    desc                                             | requested | origDisabled | expected
    "a download is requested and allowed"            | "true"    | false        | true
    "a download is requested but original disabled"  | "true"    | true         | false
    "no download is requested"                       | null      | false        | false
  }
}
