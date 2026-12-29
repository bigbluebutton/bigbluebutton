package org.bigbluebutton.core.util

object FileUploadUrl {
  private val Pattern = """\A/bigbluebutton/fileUpload/([A-Za-z0-9-]+)/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([a-z0-9]{2,5})\z""".r

  def matches(url: String, meetingId: String, extensions: Set[String]): Boolean = {
    if (url == null || meetingId == null || extensions == null) false
    else url match {
      case Pattern(urlMeetingId, _, extension) =>
        urlMeetingId == meetingId && extensions.contains(extension)
      case _ => false
    }
  }

  def fileId(url: String): Option[String] = Option(url).flatMap {
    case Pattern(_, id, _) => Some(id)
    case _                 => None
  }
}
