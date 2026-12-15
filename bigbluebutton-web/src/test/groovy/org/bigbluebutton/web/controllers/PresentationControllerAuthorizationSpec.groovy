package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.web.services.PresentationService
import spock.lang.Specification
import spock.lang.TempDir

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import java.nio.charset.StandardCharsets

class PresentationControllerAuthorizationSpec extends Specification implements ControllerUnitTest<PresentationController> {

  static final String SESSION = 'abcdefghijklmnop'
  static final String MEETING = 'meeting-1'
  static final String PRESENTATION = 'slides'
  static final String SECRET = 'independent-page-secret'

  @TempDir
  File presentationDir

  def setup() {
    def userSession = new UserSession(meetingID: MEETING, internalUserId: 'w_1', fullname: 'Test User')
    def meetingService = new MeetingService()
    meetingService.addUserSession(SESSION, userSession)
    controller.meetingService = meetingService
    controller.pageTokenKey = SECRET
    controller.presentationService = new PresentationService(
      presentationDir: presentationDir.absolutePath,
      pageTokenSecret: SECRET
    )
    session[SESSION] = SESSION
  }

  def "a token bound to its conference and room authorizes the intended page"() {
    given:
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = MEETING
    params.presentation_name = PRESENTATION
    params.id = '1'
    params.pageToken = token(MEETING, MEETING, PRESENTATION, 1)

    when:
    controller.showSvgImage()

    then:
    response.status == 200
  }

  def "a token valid for another room cannot be used by this meeting session"() {
    given:
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = 'other-room'
    params.presentation_name = PRESENTATION
    params.id = '1'
    params.pageToken = token(MEETING, 'other-room', PRESENTATION, 1)

    when:
    controller.showSvgImage()

    then:
    response.status == 403
  }

  def "a token bound to another #boundTo is refused for this meeting's page"() {
    given:
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = MEETING
    params.presentation_name = PRESENTATION
    params.id = '1'
    params.pageToken = token(tokenConference, tokenRoom, PRESENTATION, 1)

    when:
    controller.showSvgImage()

    then:
    response.status == 403

    where:
    boundTo      | tokenConference    | tokenRoom
    'room'       | MEETING            | 'other-room'
    'conference' | 'other-conference' | MEETING
  }

  def "a controller action rejects a presentation traversal before reading a file"() {
    given:
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = MEETING
    params.presentation_name = '../other-room/slides'
    params.id = '1'
    params.pageToken = token(MEETING, MEETING, '../other-room/slides', 1)

    when:
    controller.showSvgImage()

    then:
    response.status == 403
  }

  def "count action rejects a presentation traversal"() {
    given:
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = MEETING
    params.presentation_name = '../other-room/slides'
    request.format = 'xml'

    when:
    controller."${action}"()

    then:
    response.status == 403

    where:
    action << ['numberOfSlides', 'numberOfThumbnails', 'numberOfSvgs', 'numberOfTextfiles']
  }

  def "#action rejects a presentation name that climbs into another meeting with a #tokenKind token"() {
    given:
    String otherMeeting = 'meeting-2'
    String climbingName = "../../${otherMeeting}/${otherMeeting}/${PRESENTATION}"
    createPresentationFiles(otherMeeting, otherMeeting, PRESENTATION)
    params.sessionToken = SESSION
    params.conference = MEETING
    params.room = MEETING
    params.presentation_name = climbingName
    params.id = '1'
    params.pageToken = tokenKind == 'unbound' ? legacyToken(PRESENTATION, 1) : token(MEETING, MEETING, climbingName, 1)
    request.format = 'xml'

    when:
    controller."${action}"()

    then:
    response.status == 403

    where:
    [action, tokenKind] << [
      ['showSvgImage', 'showThumbnail', 'showPng', 'showTextfile',
       'numberOfSlides', 'numberOfThumbnails', 'numberOfSvgs', 'numberOfTextfiles'],
      ['unbound', 'path-bound']
    ].combinations()
  }

  def "nginx authorization rejects another conference even with a token valid for that path"() {
    given:
    String otherConference = 'other-conference'
    String validToken = token(otherConference, MEETING, PRESENTATION, 1)
    request.addHeader('x-original-uri',
      "/bigbluebutton/presentation/${otherConference}/${MEETING}/${PRESENTATION}/svg/1?sessionToken=${SESSION}&pageToken=${validToken}")

    when:
    controller.checkPresentationAuthorization()

    then:
    response.status == 403
    response.text == 'forbidden'
  }

  private void createPresentationFiles(String conference, String room, String presentation) {
    File base = new File(presentationDir, "${conference}/${room}/${presentation}")
    [
      'svgs/slide1.svg'     : '<svg xmlns="http://www.w3.org/2000/svg"/>',
      'thumbnails/thumb-1.png': 'png',
      'pngs/slide-1.png'    : 'png',
      'textfiles/slide-1.txt': 'text'
    ].each { String path, String content ->
      File file = new File(base, path)
      file.parentFile.mkdirs()
      file.text = content
    }
  }

  private static String token(String conference, String room, String presentation, int page) {
    hmac("${conference}|${room}|${presentation}|${page}")
  }

  private static String legacyToken(String presentation, int page) {
    hmac("${presentation}|${page}")
  }

  private static String hmac(String value) {
    Mac mac = Mac.getInstance('HmacSHA256')
    mac.init(new SecretKeySpec(SECRET.getBytes(StandardCharsets.UTF_8), 'HmacSHA256'))
    mac.doFinal(value.getBytes(StandardCharsets.UTF_8)).collect { String.format('%02x', it) }.join()
  }
}
