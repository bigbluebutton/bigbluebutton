package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import org.apache.commons.codec.digest.DigestUtils
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.service.ServiceUtils
import org.bigbluebutton.api.service.ValidationService
import spock.lang.Specification
import spock.lang.Unroll

import static org.bigbluebutton.api.service.ValidationService.ApiCall.*

/**
 * create, join, isMeetingRunning, end, insertDocument and sendChatMessage
 * refuse a param given more than once with validationError, once the checksum
 * is checked: bbb-web reads each of their params as one value (#26359). create
 * may still repeat the preUploadedPresentation params, of which it takes the
 * first value. The calls that take a repeated param are left out:
 * getMeetingInfo (the first meetingID), getMeetings and getSessions (no
 * param), and getJoinUrl, signed by the session token, which keeps a repeated
 * userdata- param's last value. The refusal names the param only when its
 * name is plain.
 *
 * Like ValidationServiceChecksumSpec, this runs against the bbb-common-web jar
 * published to mavenLocal, not the working-tree source.
 */
class ValidationServiceRepeatedParameterSpec extends Specification implements ControllerUnitTest<ApiController> {

  static final String SALT = "b4578c133b8a49acaecacbb3abec91a1"
  static final String ALGORITHMS = "sha1,sha256,sha384,sha512"
  static final Map<String, String> UNNAMED_REFUSAL = [validationError: "A parameter must not be repeated"]

  ValidationService validationService

  def setup() {
    validationService = new ValidationService()
    validationService.setSecuritySalt(SALT)
    validationService.setSupportedChecksumAlgorithms(ALGORITHMS)

    // GetChecksumValidator reaches the salt through these statics, and the
    // meeting constraints reach the meeting store the same way.
    ServiceUtils serviceUtils = new ServiceUtils()
    serviceUtils.setValidationService(validationService)
    serviceUtils.setMeetingService(new MeetingService())
  }

  // Adds the params to the request in order, with a checksum over the query
  // as sent, or the given one. A param's optional third entry is its name as
  // written in the query.
  private void send(String apiCall, List<List<String>> params, String checksum = null) {
    String query = params.collect { "${it.size() > 2 ? it[2] : it[0]}=${it[1]}" }.join("&")
    params.each { request.addParameter(it[0], it[1]) }
    String sum = checksum ?: DigestUtils.sha1Hex(apiCall + query + SALT)
    request.addParameter("checksum", sum)
    request.setQueryString(query ? "${query}&checksum=${sum}" : "checksum=${sum}")
  }

  private static Map<String, String> refusal(String param) {
    return [validationError: "Param ${param} must not be repeated".toString()]
  }

  @Unroll
  def "#apiCall.name refuses #param given #how"() {
    given:
    send(apiCall.name, params)

    expect:
    validationService.validate(apiCall, request) == refusal(param)

    where:
    apiCall           | param             | how                    | params
    CREATE            | "maxParticipants" | "twice"                | [["name", "Repeated"], ["meetingID", "repeated"], ["maxParticipants", "3"], ["maxParticipants", "7"]]
    CREATE            | "maxParticipants" | "twice, the same"      | [["name", "Repeated"], ["meetingID", "repeated"], ["maxParticipants", "3"], ["maxParticipants", "3"]]
    CREATE            | "meta_color"      | "three times"          | [["name", "Repeated"], ["meetingID", "repeated"], ["meta_color", "a"], ["meta_color", "b"], ["meta_color", "c"]]
    CREATE            | "name"            | "twice, with an error" | [["name", "R"], ["name", "Repeated"], ["meetingID", "repeated"]]
    JOIN              | "fullName"        | "twice"                | [["fullName", "Ann"], ["fullName", "Bob"], ["meetingID", "repeated"], ["role", "VIEWER"]]
    JOIN              | "userdata-lang"   | "twice"                | [["fullName", "Ann"], ["meetingID", "repeated"], ["role", "VIEWER"], ["userdata-lang", "fr"], ["userdata-lang", "de"]]
    MEETING_RUNNING   | "meetingID"       | "twice"                | [["meetingID", "a1"], ["meetingID", "b1"]]
    END               | "meetingID"       | "twice"                | [["meetingID", "a1"], ["meetingID", "b1"]]
    INSERT_DOCUMENT   | "meetingID"       | "twice"                | [["meetingID", "a1"], ["meetingID", "b1"]]
    SEND_CHAT_MESSAGE | "message"         | "twice"                | [["meetingID", "a1"], ["message", "Hi"], ["message", "Ho"]]
  }

  @Unroll
  def "the refusal names a repeated param only when its name is plain: #query"() {
    given:
    send("create", [["name", "Repeated"], ["meetingID", "repeated"], [param, "1", query], [param, "2", query]])

    expect:
    validationService.validate(CREATE, request) == expected

    where:
    param        | query          || expected
    "a&b"        | "a%26b"        || UNNAMED_REFUSAL
    "a=b"        | "a%3Db"        || UNNAMED_REFUSAL
    "meta_a b"   | "meta_a%20b"   || UNNAMED_REFUSAL
    "m" * 129    | "m" * 129      || UNNAMED_REFUSAL
    "m" * 128    | "m" * 128      || refusal("m" * 128)
    "meta_x-y_z" | "meta_x-y_z"   || refusal("meta_x-y_z")
  }

  def "join refuses a repeated createTime whose first value doesn't convert"() {
    given: "a meeting, so that join's own checks pass"
    new ServiceUtils().setMeetingService(Mock(MeetingService) {
      getMeeting(_) >> new Meeting.Builder("repeated", "repeated-int", 1531155809613L).build()
    })
    send("join", [["fullName", "Ann"], ["meetingID", "repeated"], ["role", "VIEWER"], ["createTime", ""], ["createTime", "1"]])

    expect:
    validationService.validate(JOIN, request) == refusal("createTime")
  }

  def "a wrong checksum is still answered with checksumError"() {
    given:
    send("create", [["name", "Repeated"], ["meetingID", "repeated"], ["maxParticipants", "3"], ["maxParticipants", "7"]], "a" * 40)

    when:
    Map<String, String> violations = validationService.validate(CREATE, request)

    then:
    violations.keySet() == ["checksumError"] as Set
  }

  def "create may repeat the preUploadedPresentation params"() {
    given:
    send("create", [["name", "Repeated"], ["meetingID", "repeated"],
                    ["preUploadedPresentation", "https%3A%2F%2Fexample.com%2Fa.pdf"],
                    ["preUploadedPresentationName", "a.pdf"],
                    ["preUploadedPresentationOverrideDefault", "true"],
                    ["preUploadedPresentation", "https%3A%2F%2Fexample.com%2Fb.pdf"],
                    ["preUploadedPresentationName", "b.pdf"],
                    ["preUploadedPresentationOverrideDefault", "false"]])

    expect:
    validationService.validate(CREATE, request).isEmpty()
  }

  @Unroll
  def "#apiCall.name doesn't refuse #param given twice"() {
    given:
    send(apiCall.name, params)

    when:
    Map<String, String> violations = validationService.validate(apiCall, request)

    then:
    !violations.containsValue("Param ${param} must not be repeated".toString())

    where:
    apiCall          | param       | params
    GET_MEETING_INFO | "meetingID" | [["meetingID", "a1"], ["meetingID", "b1"]]
    GET_MEETINGS     | "extra"     | [["extra", "1"], ["extra", "2"]]
    GET_SESSIONS     | "extra"     | [["extra", "1"], ["extra", "2"]]
  }

  def "each param given once is taken"() {
    given:
    send("create", [["name", "Repeated"], ["meetingID", "repeated"], ["maxParticipants", "3"]])

    expect:
    validationService.validate(CREATE, request).isEmpty()
  }

  def "getJoinUrl doesn't refuse a repeated userdata- param"() {
    given: "no session token, so the session check fails instead"
    request.addParameter("userdata-lang", "fr")
    request.addParameter("userdata-lang", "de")
    request.setQueryString("userdata-lang=fr&userdata-lang=de")

    when:
    Map<String, String> violations = validationService.validate(GET_JOIN_URL, request)

    then:
    !violations.isEmpty()
    !violations.containsValue("Param userdata-lang must not be repeated")
  }
}
