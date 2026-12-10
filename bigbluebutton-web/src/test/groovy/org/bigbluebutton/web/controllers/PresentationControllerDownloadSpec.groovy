package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.web.services.PresentationService
import org.grails.web.mime.DefaultMimeUtility
import spock.lang.Specification
import spock.lang.TempDir
import spock.lang.Unroll

/**
 * Coverage for `PresentationController#downloadFile` defence-in-depth.
 *
 * The download endpoint enforces the meeting's presentation-download policy in
 * addition to the akka handler: a download is allowed only if the meeting's
 * setting for the file actually served -- the original upload, or the PDF
 * converted from a separately uploaded original -- permits it.
 */
class PresentationControllerDownloadSpec extends Specification implements ControllerUnitTest<PresentationController> {

  static final String SESSION_TOKEN = "wxyz0123456789ab"
  static final String MEETING_ID = "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1531155809613"
  static final String PRES_ID = "abcabcabcabcabcabcabcabcabcabcabcabcabca-1531155809613"

  MeetingService meetingService

  @TempDir
  File presentationBaseDir

  // Lays out <base>/<meetingId>/<meetingId>/<presId>/ with the given files, as
  // the upload and conversion steps leave it on disk.
  private void arrangeFiles(String... names) {
    if (!names) return
    File presDir = new File(presentationBaseDir, "${MEETING_ID}/${MEETING_ID}/${PRES_ID}")
    presDir.mkdirs()
    names.each { new File(presDir, it).text = "x" }
  }

  private void arrangeSession(String meetingId = MEETING_ID) {
    UserSession us = new UserSession()
    us.meetingID = meetingId
    meetingService.getUserSessionWithSessionToken(SESSION_TOKEN) >> us
    meetingService.getAllowRequestsWithoutSession(SESSION_TOKEN) >> true
    params.sessionToken = SESSION_TOKEN
    params.meetingId = MEETING_ID
    params.presId = PRES_ID
  }

  def setup() {
    meetingService = Mock(MeetingService)
    controller.meetingService = meetingService
    controller.presentationService = new PresentationService(presentationDir: presentationBaseDir.absolutePath)
    controller.grailsMimeUtility = Stub(DefaultMimeUtility)
  }

  @Unroll
  def "downloadFile returns 403 when #desc"() {
    given:
    arrangeSession()
    arrangeFiles(*files.collect { "${PRES_ID}.${it}".toString() })
    params.presFilename = "${PRES_ID}.${requested}"
    params.filename = "slides"

    and:
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, "downloadPresentationOriginalFile") >> origDisabled
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, "downloadPresentationConvertedToPdf") >> convDisabled

    when:
    controller.downloadFile()

    then:
    response.status == 403
    // The policy check short-circuits before the file lookup.
    0 * meetingService.getDownloadablePresentationFile(_, _, _)

    where:
    desc                                                   | files           | requested | origDisabled | convDisabled
    "both disabled, converted pdf requested"               | ["docx", "pdf"] | "pdf"     | true         | true
    "both disabled, office original requested"             | ["docx", "pdf"] | "docx"    | true         | true
    "original disabled, office original requested"         | ["docx", "pdf"] | "docx"    | true         | false
    "original disabled, upper-case office original"        | ["DOCX", "pdf"] | "DOCX"    | true         | false
    "original disabled, the pdf is the uploaded original"  | ["pdf"]         | "pdf"     | true         | false
    "original disabled, upper-case pdf original"           | ["PDF"]         | "PDF"     | true         | false
    "original disabled, image original"                    | ["png"]         | "png"     | true         | false
    "converted disabled, converted pdf requested"          | ["docx", "pdf"] | "pdf"     | false        | true
    "original disabled, presentation dir missing"          | []              | "pdf"     | true         | false
  }

  @Unroll
  def "downloadFile serves the file when #desc"() {
    given:
    arrangeSession()
    arrangeFiles(*files.collect { "${PRES_ID}.${it}".toString() })
    params.presFilename = "${PRES_ID}.${requested}"
    params.filename = "slides"
    File served = new File(presentationBaseDir, "${MEETING_ID}/${MEETING_ID}/${PRES_ID}/${PRES_ID}.${requested}")
    served.text = "content of ${requested}"

    and:
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, "downloadPresentationOriginalFile") >> origDisabled
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, "downloadPresentationConvertedToPdf") >> convDisabled
    meetingService.getDownloadablePresentationFile(MEETING_ID, PRES_ID, "${PRES_ID}.${requested}") >> served

    when:
    controller.downloadFile()

    then:
    response.status == 200
    response.contentAsByteArray == served.bytes

    where:
    desc                                                   | files                          | requested | origDisabled | convDisabled
    "only original disabled, converted pdf requested"      | ["docx", "pdf"]                | "pdf"     | true         | false
    "only original disabled, upper-case office original"   | ["PPTX", "pdf"]                | "pdf"     | true         | false
    "only converted disabled, the pdf is the original"     | ["pdf"]                        | "pdf"     | false        | true
    "only converted disabled, office original requested"   | ["docx", "pdf"]                | "docx"    | false        | true
    "only converted disabled, a marker is not an original" | ["pdf", "pdf.downloadable"]    | "pdf"     | false        | true
    "no download feature is disabled"                      | ["pdf"]                        | "pdf"     | false        | false
  }

  def "downloadFile returns 404 when no downloadable file is found"() {
    given:
    arrangeSession()
    params.presFilename = "${PRES_ID}.pdf"
    params.filename = "slides.pdf"

    and:
    meetingService.isMeetingWithDisabledFeature(MEETING_ID, _) >> false
    meetingService.getDownloadablePresentationFile(MEETING_ID, PRES_ID, "${PRES_ID}.pdf") >> null

    when:
    controller.downloadFile()

    then:
    response.status == 404
  }

  def "downloadFile returns 401 without a valid session"() {
    given:
    params.sessionToken = SESSION_TOKEN
    meetingService.getUserSessionWithSessionToken(SESSION_TOKEN) >> null
    meetingService.getAllowRequestsWithoutSession(SESSION_TOKEN) >> false

    when:
    controller.downloadFile()

    then:
    response.status == 401
  }

  def "downloadFile returns 403 when the meeting id does not match the session"() {
    given:
    arrangeSession()
    params.meetingId = "some-other-meeting"
    params.presFilename = "${PRES_ID}.pdf"

    when:
    controller.downloadFile()

    then:
    response.status == 403
  }
}
