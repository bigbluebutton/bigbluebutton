package org.bigbluebutton.core.apps.groupchats

import org.bigbluebutton.core.util.FileUploadUrl
import org.bigbluebutton.core.db.JsonUtils
import scala.jdk.CollectionConverters._
import scala.util.Try

object ChatAttachment {
  case class SupportedType(extensions: Set[String], group: String)

  val SupportedTypes: Map[String, SupportedType] = Map(
    "image/png" -> SupportedType(Set("png"), "image"),
    "image/jpeg" -> SupportedType(Set("jpg", "jpeg"), "image"),
    "image/gif" -> SupportedType(Set("gif"), "image"),
    "image/webp" -> SupportedType(Set("webp"), "image"),
    "application/pdf" -> SupportedType(Set("pdf"), "file"),
    "video/mp4" -> SupportedType(Set("mp4"), "file"),
    "audio/mpeg" -> SupportedType(Set("mp3"), "file"),
    "application/x-7z-compressed" -> SupportedType(Set("7z"), "file"),
    "application/vnd.rar" -> SupportedType(Set("rar"), "file"),
    "application/x-tar" -> SupportedType(Set("tar"), "file"),
    "application/gzip" -> SupportedType(Set("gz", "tgz"), "file"),
    "application/x-bzip2" -> SupportedType(Set("bz2", "tbz2"), "file"),
    "application/x-xz" -> SupportedType(Set("xz", "txz"), "file"),
    "application/zstd" -> SupportedType(Set("zst", "tzst"), "file"),
    "application/zip" -> SupportedType(Set("zip"), "file"),
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document" -> SupportedType(Set("docx"), "file"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" -> SupportedType(Set("xlsx"), "file"),
    "application/vnd.openxmlformats-officedocument.presentationml.presentation" -> SupportedType(Set("pptx"), "file"),
    "application/vnd.oasis.opendocument.text" -> SupportedType(Set("odt"), "file"),
    "application/vnd.oasis.opendocument.spreadsheet" -> SupportedType(Set("ods"), "file"),
    "application/vnd.oasis.opendocument.presentation" -> SupportedType(Set("odp"), "file"),
    "text/plain; charset=utf-8" -> SupportedType(Set("txt", "md", "csv", "tsv", "json", "xml", "yml", "yaml", "ini", "conf", "cfg", "toml", "log"), "file"),
  )

  case class Validation(
      metadata:       Map[String, Any],
      attachments:    List[Map[String, Any]],
      hadAttachments: Boolean
  )

  private val DefaultMaxAttachments = 10
  private val MaxNameLength = 255

  def validate(
      metadata:       Map[String, Any],
      meetingId:      String,
      enabledGroups:  Set[String],
      maxBytes:       Long,
      maxAttachments: Int
  ): Validation = {
    val safeMetadata = Option(metadata).getOrElse(Map.empty[String, Any])
    val hadAttachments = safeMetadata.contains("attachments")
    val rawAttachments = safeMetadata.get("attachments").flatMap(asList)
    val validated = rawAttachments
      .filter(items => items.nonEmpty && items.size <= maxAttachmentsOrDefault(maxAttachments))
      .flatMap { items =>
        val attachments = items.map(validateItem(_, meetingId, enabledGroups, maxBytes))
        if (attachments.forall(_.isDefined)) Some(attachments.flatten) else None
      }
      .getOrElse(List.empty)

    val validatedMetadata = if (validated.nonEmpty) {
      safeMetadata + ("attachments" -> validated)
    } else {
      withoutAttachments(safeMetadata)
    }

    Validation(validatedMetadata, validated, hadAttachments)
  }

  def maxAttachmentsOrDefault(raw: Any): Int = raw match {
    case value: java.lang.Byte if value.intValue >= 1    => value.intValue
    case value: java.lang.Short if value.intValue >= 1   => value.intValue
    case value: java.lang.Integer if value.intValue >= 1 => value.intValue
    case _                                                => DefaultMaxAttachments
  }

  def minLengthApplies(validAttachments: List[_]): Boolean = validAttachments.isEmpty

  def withoutAttachments(metadata: Map[String, Any]): Map[String, Any] = {
    Option(metadata).getOrElse(Map.empty[String, Any]) - "attachments"
  }

  def recordingJson(attachments: Seq[Map[String, Any]]): String = {
    val recorded = attachments.flatMap { attachment =>
      for {
        url <- attachment.get("url")
        name <- attachment.get("name")
      } yield Map("url" -> url, "name" -> name)
    }
    JsonUtils.mapToJson(Map("attachments" -> recorded)).asJsObject.fields("attachments").compactPrint
  }

  private def asList(raw: Any): Option[List[Any]] = raw match {
    case values: Seq[_]            => Some(values.toList)
    case values: java.util.List[_] => Some(values.asScala.toList)
    case _                         => None
  }

  private def asMap(raw: Any): Option[Map[String, Any]] = raw match {
    case value: scala.collection.Map[_, _] =>
      Try(value.asInstanceOf[scala.collection.Map[String, Any]].toMap).toOption
    case value: java.util.Map[_, _] =>
      Try(value.asInstanceOf[java.util.Map[String, Any]].asScala.toMap).toOption
    case _ => None
  }

  private def validateItem(
      raw:           Any,
      meetingId:     String,
      enabledGroups: Set[String],
      maxBytes:      Long
  ): Option[Map[String, Any]] = {
    for {
      item <- asMap(raw)
      mime <- item.get("mime").collect { case value: String => value }
      supportedType <- SupportedTypes.get(mime)
      if enabledGroups.contains(supportedType.group)
      url <- item.get("url").collect { case value: String => value }
      if FileUploadUrl.matches(url, meetingId, supportedType.extensions)
      name <- item.get("name").collect { case value: String => value }
      if validName(name, supportedType.extensions)
      size <- item.get("size").flatMap(asLong)
      if size >= 0 && size <= maxBytes
    } yield Map("url" -> url, "name" -> name, "size" -> size, "mime" -> mime)
  }

  private def validName(name: String, extensions: Set[String]): Boolean = {
    val dot = name.lastIndexOf('.')
    name.nonEmpty &&
      name.length <= MaxNameLength &&
      !name.exists(character => character == '/' || character == '\\' || Character.isISOControl(character)) &&
      dot > 0 && dot < name.length - 1 &&
      extensions.contains(name.substring(dot + 1).toLowerCase(java.util.Locale.ROOT))
  }

  private def asLong(raw: Any): Option[Long] = raw match {
    case value: java.lang.Byte       => Some(value.longValue)
    case value: java.lang.Short      => Some(value.longValue)
    case value: java.lang.Integer    => Some(value.longValue)
    case value: java.lang.Long       => Some(value.longValue)
    case value: java.math.BigInteger => Try(value.longValueExact()).toOption
    case value: BigInt               => if (value.isValidLong) Some(value.longValue) else None
    case value: java.math.BigDecimal => Try(value.longValueExact()).toOption
    case value: BigDecimal           => Try(value.toLongExact).toOption
    case _                           => None
  }
}
