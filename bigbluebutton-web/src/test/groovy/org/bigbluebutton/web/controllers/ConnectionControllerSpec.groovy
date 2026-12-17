package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.domain.User
import org.bigbluebutton.api.messaging.messages.FileUploadToken
import org.apache.commons.codec.digest.DigestUtils
import spock.lang.Specification

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec

/**
 * Coverage for `ConnectionController#checkAuthorization` and `#legacyCheckAuthorization`, the
 * nginx auth_request checks that read the session token from the x-original-uri header: a
 * request without a usable token is refused with 401, a known token is let through.
 */
class ConnectionControllerSpec extends Specification implements ControllerUnitTest<ConnectionController> {

  static final String TOKEN = 'abcdefghijklmnop'
  static final String MEETING_ID = 'meeting-1'
  static final String USER_ID = 'w_1'
  static final String FILE_PATH = '/bigbluebutton/fileUpload/meeting-1/0f8fad5b-d9cb-469f-a165-70867728950e.png'

  private static String signature(String key, String message) {
    Mac mac = Mac.getInstance('HmacSHA256')
    mac.init(new SecretKeySpec(key.bytes, 'HmacSHA256'))
    return mac.doFinal(message.bytes).encodeHex().toString()
  }

  private static UserSession userSession(String token = TOKEN, String userId = USER_ID, String meetingId = MEETING_ID) {
    def value = new UserSession()
    value.authToken = token
    value.internalUserId = userId
    value.meetingID = meetingId
    value.externUserID = 'external-user'
    value.voicebridge = '70000'
    value.fullname = 'Test User'
    return value
  }

  def setup() {
    def userSession = new UserSession()
    userSession.authToken = TOKEN
    userSession.internalUserId = 'w_1'
    userSession.meetingID = 'meeting-1'
    userSession.voicebridge = '70000'
    userSession.fullname = 'Test User'

    // The real service, so a lookup with a null token fails the way it does in production.
    def meetingService = new MeetingService()
    meetingService.addUserSession(TOKEN, userSession)
    controller.meetingService = meetingService
  }

  def "#action refuses a request without the x-original-uri header"() {
    when:
    controller."$action"()

    then:
    noExceptionThrown()
    response.status == 401
    response.text == 'unauthorized'

    where:
    action << ['checkAuthorization', 'legacyCheckAuthorization']
  }

  def "#action refuses #uri"() {
    given:
    request.addHeader('x-original-uri', uri)

    when:
    controller."$action"()

    then:
    noExceptionThrown()
    response.status == 401
    response.text == 'unauthorized'

    where:
    [action, uri] << [
      ['checkAuthorization', 'legacyCheckAuthorization'],
      ['/bbb-webrtc-sfu?sessionToken=', '/bbb-webrtc-sfu?sessionToken=%', '/bbb-webrtc-sfu?sessionToken=unknown']
    ].combinations()
  }

  def "#action lets a known session token through"() {
    given: "the HTTP session that /join opened for the token"
    session[TOKEN] = TOKEN
    request.addHeader('x-original-uri', "/bbb-webrtc-sfu?sessionToken=${TOKEN}")

    when:
    controller."$action"()

    then:
    response.status == 200
    response.text == 'authorized'

    where:
    action << ['checkAuthorization', 'legacyCheckAuthorization']
  }

  def "file upload read authorization rejects an invalid path"() {
    given:
    request.addHeader('x-original-uri', '/bigbluebutton/fileUpload/not-a-file')

    when:
    controller.checkFileUploadAuthorization()

    then:
    response.status == 403
  }

  def "file upload read authorization accepts the contract path shape before signature verification"() {
    given:
    request.addHeader('x-original-uri', '/bigbluebutton/fileUpload/meeting-Outside-The-Legacy-Shape/123e4567-e89b-42d3-a456-426614174000.abc?u=w_1&sig=' + ('a' * 64))

    when:
    controller.checkFileUploadAuthorization()

    then: "the valid shape reaches signature verification instead of the 403 path rejection"
    response.status == 401
  }

  def "file upload post authorization rejects a missing upload token"() {
    given:
    request.addHeader('x-original-uri', '/bigbluebutton/fileUpload/upload?u=w_1&sig=' + ('a' * 64))

    when:
    controller.checkFileUploadPostAuthorization()

    then:
    response.status == 403
  }

  def "file upload read authorization accepts a signed address for the user's meeting"() {
    given:
    def current = userSession()
    def service = Mock(MeetingService)
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> current
    controller.meetingService = service
    session[TOKEN] = TOKEN
    request.addHeader('x-original-uri', "${FILE_PATH}?u=${USER_ID}&sig=${signature(TOKEN, FILE_PATH)}")

    when:
    controller.checkFileUploadAuthorization()

    then:
    response.status == 200
  }

  def "file upload read authorization enforces the matching HTTP session unless cookie-less requests are allowed"() {
    given:
    def current = userSession()
    def service = Mock(MeetingService)
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [:]
    service.allowsRequestsWithoutSession(MEETING_ID) >> allowWithoutSession
    service.getUserSessionsWithUserId(MEETING_ID, USER_ID) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> current
    service.getAllowRequestsWithoutSession(TOKEN) >> allowWithoutSession
    controller.meetingService = service
    request.addHeader('x-original-uri', "${FILE_PATH}?u=${USER_ID}&sig=${signature(TOKEN, FILE_PATH)}")

    when:
    controller.checkFileUploadAuthorization()

    then:
    response.status == expectedStatus

    where:
    allowWithoutSession || expectedStatus
    false               || 401
    true                || 200
  }

  def "file upload read authorization does not open an HTTP session for a request that has none"() {
    given:
    def service = Mock(MeetingService)
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, []) >> [:]
    service.allowsRequestsWithoutSession(MEETING_ID) >> false
    controller.meetingService = service
    request.addHeader('x-original-uri', "${FILE_PATH}?u=${USER_ID}&sig=${signature(TOKEN, FILE_PATH)}")

    when:
    controller.checkFileUploadAuthorization()

    then:
    response.status == 401
    request.getSession(false) == null
  }

  def "file upload read authorization rejects another session of the same user"() {
    given:
    def otherToken = 'other-session-token'
    def other = userSession(otherToken)
    def service = Mock(MeetingService)
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): userSession()]
    service.getUserSessionWithSessionToken(otherToken) >> other
    controller.meetingService = service
    session[TOKEN] = TOKEN
    request.addHeader('x-original-uri', "${FILE_PATH}?u=${USER_ID}&sig=${signature(otherToken, FILE_PATH)}")

    when:
    controller.checkFileUploadAuthorization()

    then:
    response.status == 401
  }

  def "file upload read authorization returns 401 when the matched session disappears"() {
    given:
    def current = userSession()
    def service = Mock(MeetingService)
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> null
    controller.meetingService = service
    session[TOKEN] = TOKEN
    request.addHeader('x-original-uri', "${FILE_PATH}?u=${USER_ID}&sig=${signature(TOKEN, FILE_PATH)}")

    when:
    controller.checkFileUploadAuthorization()

    then:
    noExceptionThrown()
    response.status == 401
    0 * service.getAllowRequestsWithoutSession(_)
  }

  def "file upload post authorization returns the six identity and quota headers"() {
    given:
    def uploadToken = new FileUploadToken('upload-token', MEETING_ID, USER_ID, 'chat', ['image'])
    def current = userSession()
    def meeting = Mock(Meeting)
    def user = Mock(User)
    def service = Mock(MeetingService)
    service.getFileUploadToken('upload-token') >> uploadToken
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> current
    service.getMeeting(MEETING_ID) >> meeting
    meeting.getUserById(USER_ID) >> user
    meeting.isForciblyEnded() >> false
    user.hasLeft() >> false
    service.consumeFileUploadToken('upload-token', uploadToken) >> uploadToken
    service.fileUploadQuotaHeaders(meeting, current, _) >> [
      'Meeting-Quota-Mb': '100', 'User-Quota-Mb': '25', 'Quota-User-Id': 'quota-id'
    ]
    controller.meetingService = service
    session[TOKEN] = TOKEN
    def message = '/bigbluebutton/fileUpload/upload\nupload-token'
    request.addHeader(
      'x-original-uri',
      "/bigbluebutton/fileUpload/upload?uploadToken=upload-token&u=${USER_ID}&sig=${signature(TOKEN, message)}"
    )

    when:
    controller.checkFileUploadPostAuthorization()

    then:
    response.status == 200
    response.getHeader('Meeting-Id') == MEETING_ID
    response.getHeader('User-Id') == USER_ID
    response.getHeader('Upload-Groups') == 'image'
    response.getHeader('Meeting-Quota-Mb') == '100'
    response.getHeader('User-Quota-Mb') == '25'
    response.getHeader('Quota-User-Id') == 'quota-id'
  }

  def "file upload post authorization rejects invalid token state without spending another user's token"() {
    given:
    def createdAt = old ? System.currentTimeMillis() - 61_000 : System.currentTimeMillis()
    def uploadToken = new FileUploadToken('upload-token', MEETING_ID, tokenUserId, 'chat', ['image'], createdAt)
    def current = userSession()
    def meeting = Mock(Meeting)
    def user = Mock(User)
    def service = Mock(MeetingService)
    service.getFileUploadToken('upload-token') >> uploadToken
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> current
    service.getMeeting(MEETING_ID) >> meeting
    meeting.getUserById(USER_ID) >> user
    meeting.isForciblyEnded() >> ended
    user.hasLeft() >> false
    controller.meetingService = service
    session[TOKEN] = TOKEN
    def message = '/bigbluebutton/fileUpload/upload\nupload-token'
    request.addHeader(
      'x-original-uri',
      "/bigbluebutton/fileUpload/upload?uploadToken=upload-token&u=${USER_ID}&sig=${signature(TOKEN, message)}"
    )

    when:
    controller.checkFileUploadPostAuthorization()

    then:
    response.status == 403
    0 * service.consumeFileUploadToken(_, _)

    where:
    tokenUserId || old   || ended
    'w_other'   || false || false
    USER_ID     || true  || false
    USER_ID     || false || true
  }

  def "file upload post authorization consumes a token only once"() {
    given:
    def uploadToken = new FileUploadToken('upload-token', MEETING_ID, USER_ID, 'chat', ['image'])
    def current = userSession()
    def meeting = Mock(Meeting)
    def user = Mock(User)
    def service = Mock(MeetingService)
    service.getFileUploadToken('upload-token') >>> [uploadToken, uploadToken]
    service.getUserSessionsFromTokens(MEETING_ID, USER_ID, _) >> [(TOKEN): current]
    service.getUserSessionWithSessionToken(TOKEN) >> current
    service.getMeeting(MEETING_ID) >> meeting
    meeting.getUserById(USER_ID) >> user
    meeting.isForciblyEnded() >> false
    user.hasLeft() >> false
    service.consumeFileUploadToken('upload-token', uploadToken) >>> [uploadToken, null]
    service.fileUploadQuotaHeaders(meeting, current, _) >> [
      'Meeting-Quota-Mb': '100', 'User-Quota-Mb': '25', 'Quota-User-Id': 'quota-id'
    ]
    controller.meetingService = service
    session[TOKEN] = TOKEN
    def message = '/bigbluebutton/fileUpload/upload\nupload-token'
    def uri = "/bigbluebutton/fileUpload/upload?uploadToken=upload-token&u=${USER_ID}&sig=${signature(TOKEN, message)}"

    when:
    request.addHeader('x-original-uri', uri)
    controller.checkFileUploadPostAuthorization()
    def firstStatus = response.status
    response.reset()
    request.removeHeader('x-original-uri')
    request.addHeader('x-original-uri', uri)
    controller.checkFileUploadPostAuthorization()

    then:
    firstStatus == 200
    response.status == 403
  }

  def "file upload quota identity is stable across sessions, rejoin and breakouts"() {
    given:
    def service = new MeetingService()
    def parentFirst = userSession('parent-1', USER_ID, 'parent-meeting')
    parentFirst.externUserID = 'stable-external-user'
    service.addUserSession('parent-1', parentFirst)
    def breakoutSession = userSession('breakout', USER_ID, 'breakout-meeting')
    breakoutSession.externUserID = "${USER_ID}-1"
    def regularMeeting = Stub(Meeting) {
      isBreakout() >> false
      getFileUploadMeetingQuotaMb() >> 100
      getFileUploadUserQuotaMb() >> 1
    }
    def breakoutMeeting = Stub(Meeting) {
      isBreakout() >> true
      getParentMeetingId() >> 'parent-meeting'
      getInternalId() >> 'breakout-meeting'
      getFileUploadMeetingQuotaMb() >> 100
      getFileUploadUserQuotaMb() >> 1
    }

    expect:
    service.fileUploadQuotaHeaders(regularMeeting, parentFirst, ['parent-1'])['Quota-User-Id'] == DigestUtils.sha256Hex('stable-external-user')
    service.fileUploadQuotaHeaders(breakoutMeeting, breakoutSession, ['breakout', 'parent-1'])['Quota-User-Id'] == DigestUtils.sha256Hex('stable-external-user')
    service.fileUploadQuotaHeaders(breakoutMeeting, breakoutSession, ['breakout'])['Quota-User-Id'] == DigestUtils.sha256Hex('stable-external-user')

    when: 'the parent session is replaced by a rejoin with the same user id'
    service.removeUserSessionWithSessionToken('parent-1')
    def parentRejoin = userSession('parent-2', USER_ID, 'parent-meeting')
    parentRejoin.externUserID = 'stable-external-user'
    service.addUserSession('parent-2', parentRejoin)

    then:
    service.fileUploadQuotaHeaders(breakoutMeeting, breakoutSession, ['breakout', 'parent-2'])['Quota-User-Id'] == DigestUtils.sha256Hex('stable-external-user')

    when: 'the parent session is absent'
    service.removeUserSessionWithSessionToken('parent-2')

    then: 'the breakout identity is the documented fallback and the service logs its warning'
    service.fileUploadQuotaHeaders(breakoutMeeting, breakoutSession, ['breakout'])['Quota-User-Id'] == DigestUtils.sha256Hex("${USER_ID}-1")
  }
}
