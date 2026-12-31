package org.bigbluebutton.core.util

object FileUploadUrl {
  // Same shape as FILE_UPLOAD_URL_PATTERN in bigbluebutton-html5 services/file-upload and URL_REGEX in
  // record-and-playback file_uploads.rb; change them together. The nginx route (bbb-file-upload.nginx)
  // is deliberately looser ([a-f0-9-]{36}): it only routes, this pattern decides what a message may cite.
  private val Pattern = """\A/bigbluebutton/fileUpload/([A-Za-z0-9-]+)/([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\.([a-z0-9]{2,5})\z""".r

  def matches(url: String, meetingId: String, extensions: Set[String]): Boolean = {
    if (url == null || meetingId == null || extensions == null) false
    else url match {
      case Pattern(urlMeetingId, _, extension) =>
        urlMeetingId == meetingId && extensions.contains(extension)
      case _ => false
    }
  }
}
