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

  it should "accept every supported file type and service display name" in {
    val cases = List(
      ("application/pdf", "report.pdf", "pdf"),
      ("video/mp4", "recording.mp4", "mp4"),
      ("audio/mpeg", "audio.mp3", "mp3"),
      ("application/x-7z-compressed", "archive.7z", "7z"),
      ("application/vnd.rar", "archive.rar", "rar"),
      ("application/x-tar", "archive.tar", "tar"),
      ("application/gzip", "archive.gz", "gz"),
      ("application/gzip", "archive.tgz", "gz"),
      ("application/x-bzip2", "archive.bz2", "bz2"),
      ("application/x-bzip2", "archive.tbz2", "bz2"),
      ("application/x-xz", "archive.xz", "xz"),
      ("application/x-xz", "archive.txz", "xz"),
      ("application/zstd", "archive.zst", "zst"),
      ("application/zstd", "archive.tzst", "zst"),
      ("application/zip", "archive.zip", "zip"),
      ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "document.docx", "docx"),
      ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "sheet.xlsx", "xlsx"),
      ("application/vnd.openxmlformats-officedocument.presentationml.presentation", "slides.pptx", "pptx"),
      ("application/vnd.oasis.opendocument.text", "document.odt", "odt"),
      ("application/vnd.oasis.opendocument.spreadsheet", "sheet.ods", "ods"),
      ("application/vnd.oasis.opendocument.presentation", "slides.odp", "odp"),
      ("text/plain; charset=utf-8", "notes.txt", "txt"),
      ("text/plain; charset=utf-8", "notes.md", "txt"),
      ("text/plain; charset=utf-8", "table.csv", "txt"),
      ("text/plain; charset=utf-8", "table.tsv", "txt"),
      ("text/plain; charset=utf-8", "data.json", "txt"),
      ("text/plain; charset=utf-8", "data.xml", "txt"),
      ("text/plain; charset=utf-8", "config.yml", "txt"),
      ("text/plain; charset=utf-8", "config.yaml", "txt"),
      ("text/plain; charset=utf-8", "config.ini", "txt"),
      ("text/plain; charset=utf-8", "config.conf", "txt"),
      ("text/plain; charset=utf-8", "config.cfg", "txt"),
      ("text/plain; charset=utf-8", "config.toml", "txt"),
      ("text/plain; charset=utf-8", "server.log", "txt")
    )
    cases.foreach { case (mime, name, urlExt) =>
      val url = validUrl.stripSuffix("png") + urlExt
      validate(List(attachment(url = url, name = name, mime = mime)), enabledGroups = Set("file")).attachments should have size 1
    }
  }

  it should "reject a name extension from another supported type for every file MIME" in {
    val cases = List(
      ("application/pdf", "mp4", "pdf"),
      ("video/mp4", "mp3", "mp4"),
      ("audio/mpeg", "7z", "mp3"),
      ("application/x-7z-compressed", "rar", "7z"),
      ("application/vnd.rar", "tar", "rar"),
      ("application/x-tar", "gz", "tar"),
      ("application/gzip", "bz2", "gz"),
      ("application/x-bzip2", "xz", "bz2"),
      ("application/x-xz", "zst", "xz"),
      ("application/zstd", "zip", "zst"),
      ("application/zip", "docx", "zip"),
      ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "xlsx", "docx"),
      ("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "pptx", "xlsx"),
      ("application/vnd.openxmlformats-officedocument.presentationml.presentation", "odt", "pptx"),
      ("application/vnd.oasis.opendocument.text", "ods", "odt"),
      ("application/vnd.oasis.opendocument.spreadsheet", "odp", "ods"),
      ("application/vnd.oasis.opendocument.presentation", "txt", "odp"),
      ("text/plain; charset=utf-8", "pdf", "txt")
    )
    cases.foreach { case (mime, nameExt, urlExt) =>
      val url = validUrl.stripSuffix("png") + urlExt
      validate(
        List(attachment(url = url, name = s"wrong.$nameExt", mime = mime)),
        enabledGroups = Set("file")
      ).attachments shouldBe empty
    }
  }

  it should "apply image and file group settings independently" in {
    val image = attachment()
    val file = attachment(
      url = validUrl.stripSuffix("png") + "pdf",
      name = "report.pdf",
      mime = "application/pdf"
    )
    validate(List(image), enabledGroups = Set("image")).attachments should have size 1
    validate(List(file), enabledGroups = Set("image")).attachments shouldBe empty
    validate(List(image), enabledGroups = Set("file")).attachments shouldBe empty
    validate(List(file), enabledGroups = Set("file")).attachments should have size 1
    validate(List(image), enabledGroups = Set("image", "file")).attachments should have size 1
    validate(List(file), enabledGroups = Set("image", "file")).attachments should have size 1
    validate(List(image), enabledGroups = Set.empty).attachments shouldBe empty
    validate(List(file), enabledGroups = Set.empty).attachments shouldBe empty
  }

  it should "accept every normalized display name returned by the file service" in {
    val cases = List(
      ("application/vnd.openxmlformats-officedocument.wordprocessingml.document", "relatorio.docx", "docx"),
      ("application/zip", "dados.zip", "zip"),
      ("text/plain; charset=utf-8", "config.yml", "txt"),
      ("text/plain; charset=utf-8", "page.html.txt", "txt"),
      ("application/zip", "macro.docm.zip", "zip"),
      ("application/zip", "planilha.xlsm.zip", "zip"),
      ("application/zip", "app.jar.zip", "zip"),
      ("application/pdf", "page.html.pdf", "pdf")
    )
    cases.foreach { case (mime, name, urlExt) =>
      val url = validUrl.stripSuffix("png") + urlExt
      validate(List(attachment(url = url, name = name, mime = mime)), enabledGroups = Set("file")).attachments should have size 1
    }
  }

  it should "remove a forged file attachment when its group is disabled while preserving the message metadata" in {
    val file = attachment(
      url = validUrl.stripSuffix("png") + "pdf",
      name = "report.pdf",
      mime = "application/pdf"
    )
    val result = validate(List(file), enabledGroups = Set("image"))
    result.attachments shouldBe empty
    result.metadata shouldBe Map("keep" -> "value")
    result.hadAttachments shouldBe true
  }
}
