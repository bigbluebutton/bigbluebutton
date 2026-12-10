package org.bigbluebutton.core.apps.groupchats

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.util.{ ArrayList, HashMap }

class ChatAttachmentSpec extends AnyFlatSpec with Matchers {
  private val meetingId = "meeting-1"
  private val maxBytes = 5120L * 1024L
  private val validUrl = s"/bigbluebutton/fileUpload/$meetingId/0f8fad5b-d9cb-469f-a165-70867728950e.png"

  private def attachment(
      url: String = validUrl,
      name: String = "image.png",
      size: Any = 123L,
      mime: String = "image/png"
  ): Map[String, Any] = Map("url" -> url, "name" -> name, "size" -> size, "mime" -> mime)

  private def validate(raw: Any, maxAttachments: Int = 10, enabledGroups: Set[String] = Set("image")) =
    ChatAttachment.validate(Map("keep" -> "value", "attachments" -> raw), meetingId, enabledGroups, maxBytes, maxAttachments)

  behavior of "ChatAttachment.validate"

  it should "accept Scala and Java lists containing Scala and Java maps" in {
    val javaItem = new HashMap[String, Any]()
    attachment().foreach { case (key, value) => javaItem.put(key, value) }
    val javaList = new ArrayList[Any]()
    javaList.add(javaItem)

    validate(List(attachment())).attachments should have size 1
    validate(javaList).attachments should have size 1
  }

  it should "remove null, scalar, map, empty, and non-map attachment lists without throwing" in {
    List[Any](null, "attachment", 1, attachment(), List.empty, List("not-a-map")).foreach { raw =>
      val result = validate(raw)
      result.attachments shouldBe empty
      result.metadata shouldBe Map("keep" -> "value")
    }
    ChatAttachment.validate(null, meetingId, Set("image"), maxBytes, 10).metadata shouldBe empty
  }

  it should "accept every supported image type and canonical service name" in {
    val cases = List(
      ("image/png", "image.png", "png"),
      ("image/jpeg", "image.jpg", "jpg"),
      ("image/jpeg", "image.jpeg", "jpg"),
      ("image/gif", "image.gif", "gif"),
      ("image/webp", "image.webp", "webp")
    )
    cases.foreach { case (mime, name, urlExt) =>
      val url = validUrl.stripSuffix("png") + urlExt
      validate(List(attachment(url = url, name = name, mime = mime))).attachments should have size 1
    }
    List(
      "Aula de revisão.png",
      "IMAGE.PNG",
      "page.html.png",
      "file.png",
      ("a" * 251) + ".png"
    ).foreach(name => validate(List(attachment(name = name))).attachments should have size 1)
  }

  it should "reject unsupported or disabled types and mismatched URL or name extensions" in {
    validate(List(attachment(mime = "image/svg+xml"))).attachments shouldBe empty
    validate(List(attachment()), enabledGroups = Set.empty).attachments shouldBe empty
    validate(List(attachment(url = validUrl.stripSuffix("png") + "jpg"))).attachments shouldBe empty
    validate(List(attachment(name = "image.jpg"))).attachments shouldBe empty
  }

  it should "keep accepting supported images when the file group is enabled" in {
    validate(List(attachment()), enabledGroups = Set("image", "file")).attachments should have size 1
  }

  it should "reject names that are empty, too long, unsafe, controlled, or lack a basename" in {
    List("", ".png", "a" * 252 + ".png", "dir/image.png", "dir\\image.png", "bad\nname.png", "image").foreach { name =>
      validate(List(attachment(name = name))).attachments shouldBe empty
    }
    validate(List(attachment(name = "a" * 251 + ".png"))).attachments should have size 1
  }

  it should "accept integral sizes through Long and reject invalid sizes" in {
    List[Any](0, 1L, java.lang.Long.valueOf(maxBytes), BigInt(2), new java.math.BigInteger("3"), BigDecimal("4.0"))
      .foreach(size => validate(List(attachment(size = size))).attachments should have size 1)
    List[Any](-1, maxBytes + 1, 1.5d, BigDecimal("1.5"), "1", null)
      .foreach(size => validate(List(attachment(size = size))).attachments shouldBe empty)
  }

  it should "accept ten attachments and reject eleven or a lower configured limit" in {
    validate(List.fill(10)(attachment())).attachments should have size 10
    validate(List.fill(11)(attachment())).attachments shouldBe empty
    validate(List.fill(2)(attachment()), maxAttachments = 1).attachments shouldBe empty
  }

  it should "remove the entire list when any item is invalid and preserve order and canonical fields otherwise" in {
    validate(List(attachment(), attachment(name = "bad.jpg"))).attachments shouldBe empty
    val result = validate(List(attachment(name = "first.png", size = 1), attachment(name = "second.png", size = 2)))
    result.attachments.map(_("name")) shouldBe List("first.png", "second.png")
    result.attachments.foreach(_.keySet shouldBe Set("url", "name", "size", "mime"))
    result.attachments.map(_("size")) shouldBe List(1L, 2L)
    result.metadata("keep") shouldBe "value"
  }

  behavior of "ChatAttachment settings helpers"

  it should "default invalid attachment limits to ten" in {
    ChatAttachment.maxAttachmentsOrDefault(10) shouldBe 10
    ChatAttachment.maxAttachmentsOrDefault(1) shouldBe 1
    ChatAttachment.maxAttachmentsOrDefault(0) shouldBe 10
    ChatAttachment.maxAttachmentsOrDefault(-1) shouldBe 10
    ChatAttachment.maxAttachmentsOrDefault(2.0) shouldBe 10
    ChatAttachment.maxAttachmentsOrDefault("2") shouldBe 10
    ChatAttachment.maxAttachmentsOrDefault(null) shouldBe 10
  }

  it should "skip the minimum message length only for valid attachments" in {
    ChatAttachment.minLengthApplies(List.empty) shouldBe true
    ChatAttachment.minLengthApplies(List(attachment())) shouldBe false
  }

  it should "remove attachments while preserving other metadata" in {
    ChatAttachment.withoutAttachments(Map("attachments" -> List(attachment()), "keep" -> true)) shouldBe Map("keep" -> true)
  }

  it should "record only attachment URLs and names in message order" in {
    val attachments = List(
      attachment(name = "first.png", size = 1),
      attachment(name = "second.png", size = 2)
    )
    ChatAttachment.recordingJson(attachments) shouldBe
      s"""[{"url":"$validUrl","name":"first.png"},{"url":"$validUrl","name":"second.png"}]"""
  }
}
