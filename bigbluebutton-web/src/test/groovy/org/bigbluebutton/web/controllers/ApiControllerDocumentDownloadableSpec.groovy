package org.bigbluebutton.web.controllers

import org.bigbluebutton.api.domain.Meeting
import spock.lang.Specification
import spock.lang.Unroll

/**
 * Coverage for the download flag of documents sent with create/insertDocument:
 * it is honoured only when the meeting allows original-file downloads.
 */
class ApiControllerDocumentDownloadableSpec extends Specification {

  private static Meeting meetingDisabling(String... features) {
    new Meeting.Builder("ext-id", "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1531155809613", System.currentTimeMillis())
      .withDisabledFeatures(new ArrayList<String>(Arrays.asList(features)))
      .build()
  }

  @Unroll
  def "a document's download request is #expected when #desc"() {
    expect:
    ApiController.documentDownloadable(meetingDisabling(*disabled), requested) == expected

    where:
    desc                                         | disabled                                | requested | expected
    "requested and allowed"                      | []                                      | true      | true
    "requested but original downloads disabled"  | ["downloadPresentationOriginalFile"]    | true      | false
    "requested, only converted disabled"         | ["downloadPresentationConvertedToPdf"]  | true      | true
    "not requested"                              | []                                      | false     | false
    "not requested, original disabled"           | ["downloadPresentationOriginalFile"]    | false     | false
  }
}
