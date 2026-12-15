package org.bigbluebutton.api

import java.nio.file.{Files, Path}

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class MeetingServiceBbbVersionTest extends AnyFlatSpec with Matchers {

  private def releaseFile(content: String): Path = {
    val file = Files.createTempFile("bigbluebutton-release", "")
    file.toFile.deleteOnExit()
    Files.writeString(file, content)
  }

  "readBbbVersion" should "return the value of the BIGBLUEBUTTON_RELEASE line" in {
    MeetingService.readBbbVersion(releaseFile("BIGBLUEBUTTON_RELEASE=3.0.0\n")) shouldBe "3.0.0"
  }

  it should "find the BIGBLUEBUTTON_RELEASE line among other lines" in {
    MeetingService.readBbbVersion(releaseFile("FOO=bar\r\nBIGBLUEBUTTON_RELEASE=3.0.0\r\nBAZ=1\r\n")) shouldBe "3.0.0"
  }

  it should "return an empty string when the line is missing" in {
    MeetingService.readBbbVersion(releaseFile("FOO=bar\n")) shouldBe ""
  }

  it should "return an empty string when the file does not exist" in {
    MeetingService.readBbbVersion(Path.of("/nonexistent/bigbluebutton-release")) shouldBe ""
  }
}
