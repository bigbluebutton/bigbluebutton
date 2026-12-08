package org.bigbluebutton.api2

import org.bigbluebutton.api.util.UnitSpec

class MsgBuilderPageTokenTest extends UnitSpec {

  private val secret = "independent-page-secret"
  private val pageId = "3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e"

  it should "bind generated page tokens to conference and room" in {
    val intended = MsgBuilder.generatePresentationPages(
      "conference-1", "room-1", "slides", Seq(pageId), "https://example.invalid/slides", secret
    )(pageId).pageToken
    val otherConference = MsgBuilder.generatePresentationPages(
      "conference-2", "room-1", "slides", Seq(pageId), "https://example.invalid/slides", secret
    )(pageId).pageToken
    val otherRoom = MsgBuilder.generatePresentationPages(
      "conference-1", "room-2", "slides", Seq(pageId), "https://example.invalid/slides", secret
    )(pageId).pageToken

    intended should not be empty
    intended should not equal otherConference
    intended should not equal otherRoom
  }
}
