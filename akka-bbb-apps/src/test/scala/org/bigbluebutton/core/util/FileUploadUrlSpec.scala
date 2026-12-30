package org.bigbluebutton.core.util

import org.scalatest.flatspec.AnyFlatSpec

class FileUploadUrlSpec extends AnyFlatSpec {
  private val meetingId = "meeting-123"
  private val valid = s"/bigbluebutton/fileUpload/$meetingId/0f8fad5b-d9cb-469f-a165-70867728950e.png"
  private val images = Set("png", "jpg", "jpeg", "gif", "webp")

  behavior of "FileUploadUrl.matches"

  it should "accept a file upload URL for the requested meeting and extension" in {
    assert(FileUploadUrl.matches(valid, meetingId, images))
  }

  it should "reject URLs outside the canonical file upload form" in {
    val invalid = Seq(
      valid.replace(meetingId, "another-meeting"), s"//host$valid", s"/\\host$valid",
      s"https://example.org$valid", "data:image/png;base64,AAAA",
      valid.replace("fileUpload", "fileUpload/.."), valid.replace("0f8fad5b", "0F8FAD5B"),
      valid.replace("0f8fad5b", "0g8fad5b"), valid.replace("0f8fad5b-", "0f8fad5-"),
      valid.replace(".png", ".pdf"), valid.replace(".png", ".p"), valid.replace(".png", ".abcdef"),
      s"$valid?u=user", s"$valid#preview",
      s"$valid ", s"$valid\t", s"$valid\n"
    )
    invalid.foreach(url => assert(!FileUploadUrl.matches(url, meetingId, images), s"'$url' should be rejected"))
  }

  it should "reject null inputs" in {
    assert(!FileUploadUrl.matches(null, meetingId, images))
    assert(!FileUploadUrl.matches(valid, null, images))
    assert(!FileUploadUrl.matches(valid, meetingId, null))
  }
}
