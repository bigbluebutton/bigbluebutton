package org.bigbluebutton.api2

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class MsgBuilderPageTokenTest extends AnyFlatSpec with Matchers {

  private val secret = "independent-page-secret"

  it should "bind generated page tokens to conference and room" in {
    val intended = MsgBuilder.generatePresentationPages(
      "conference-1", "room-1", "slides", 1, "https://example.invalid/slides", secret
    )("slides/1").pageToken
    val otherConference = MsgBuilder.generatePresentationPages(
      "conference-2", "room-1", "slides", 1, "https://example.invalid/slides", secret
    )("slides/1").pageToken
    val otherRoom = MsgBuilder.generatePresentationPages(
      "conference-1", "room-2", "slides", 1, "https://example.invalid/slides", secret
    )("slides/1").pageToken

    intended should not be empty
    intended should not equal otherConference
    intended should not equal otherRoom
  }
}
