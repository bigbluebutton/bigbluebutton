package org.bigbluebutton.web.controllers

import grails.testing.web.controllers.ControllerUnitTest
import groovy.json.JsonSlurper
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.ParamsProcessorUtil
import org.bigbluebutton.api.util.ResponseBuilder
import spock.lang.Specification

/**
 * Coverage for the `format` parameter of publishRecordings and deleteRecordings: playback formats
 * reach MeetingService, while `xml` and `json` keep selecting the response format as before.
 */
class RecordingControllerFormatSpec extends Specification implements ControllerUnitTest<RecordingController> {

  MeetingService meetingService

  def setup() {
    meetingService = Mock(MeetingService)
    controller.meetingService = meetingService
    ParamsProcessorUtil util = Stub(ParamsProcessorUtil)
    util.isChecksumSame(_, _, _) >> true
    util.decodeIds(_) >> { String ids -> ids.split(",").toList() }
    controller.paramsProcessorUtil = util
  }

  def "deleteRecordings deletes only the playback formats given"() {
    given:
    params.checksum = "x"
    params.recordID = "r1,r2"
    params.format = " presentation, podcast ,"

    when:
    controller.deleteRecordings()

    then:
    1 * meetingService.existsAnyRecording(["r1", "r2"]) >> true
    1 * meetingService.deleteRecordings(["r1", "r2"], ["presentation", "podcast"] as Set)
    response.text.contains("<deleted>true</deleted>")
  }

  def "deleteRecordings without format deletes every format"() {
    given:
    params.checksum = "x"
    params.recordID = "r1"

    when:
    controller.deleteRecordings()

    then:
    1 * meetingService.existsAnyRecording(_) >> true
    1 * meetingService.deleteRecordings(["r1"], [] as Set)
  }

  def "publishRecordings changes only the playback formats given, repeated parameters included"() {
    given:
    params.checksum = "x"
    params.recordID = "r1"
    params.publish = "false"
    params.format = ["presentation", "video"] as String[]

    when:
    controller.publishRecordings()

    then:
    1 * meetingService.existsAnyRecording(_) >> true
    1 * meetingService.setPublishRecording(["r1"], false, ["presentation", "video"] as Set)
    response.text.contains("<published>false</published>")
  }

  def "format=json still returns errors as JSON (#action, format=#format)"() {
    given: "no checksum, so the call fails"
    params.recordID = "r1"
    params.publish = "true"
    params.format = format
    and: "the response format already resolved from the raw parameter, as Grails does before the action on a server"
    response.format

    when:
    controller."$action"()

    then:
    0 * meetingService.deleteRecordings(*_)
    0 * meetingService.setPublishRecording(*_)
    response.contentType.startsWith("application/json")
    def body = new JsonSlurper().parseText(response.text)
    body.response.returncode == "FAILED"
    body.response.messageKey == "checksumError"

    where:
    action              | format
    "deleteRecordings"  | "json"
    "publishRecordings" | "json"
    "deleteRecordings"  | "presentation,json"
    "publishRecordings" | "json,podcast"
  }

  def "a playback format alone answers XML, even after the response format was resolved from it"() {
    given:
    params.recordID = "r1"
    params.format = "podcast"
    response.format
    controller.responseBuilder = Stub(ResponseBuilder) { buildError(*_) >> "<response/>" }

    when:
    controller.deleteRecordings()

    then:
    response.contentType.startsWith("text/xml")
  }

  def "json is not taken as a playback format"() {
    given:
    params.checksum = "x"
    params.recordID = "r1"
    params.format = "json,presentation"

    when:
    controller.deleteRecordings()

    then:
    1 * meetingService.existsAnyRecording(_) >> true
    1 * meetingService.deleteRecordings(["r1"], ["presentation"] as Set)
  }
}
