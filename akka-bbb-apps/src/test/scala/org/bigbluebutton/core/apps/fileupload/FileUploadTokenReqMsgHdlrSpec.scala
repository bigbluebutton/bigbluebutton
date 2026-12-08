package org.bigbluebutton.core.apps.fileupload

import org.scalatest.flatspec.AnyFlatSpec
import org.bigbluebutton.core.models.PresentationUploadTokenRateLimiter

class FileUploadTokenReqMsgHdlrSpec extends AnyFlatSpec {
  "shared notes uploads" should "require both the client setting and the meeting feature" in {
    assert(FileUploadSurfaces.notesEnabled(configEnabled = true, Vector.empty))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = false, Vector.empty))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = true, Vector("sharedNotes")))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = false, Vector("sharedNotes")))
  }

  "file upload surfaces" should "keep group settings and disabled features in one table" in {
    assert(FileUploadSurfaces.groupRequirements("chat", "image") == Vector("public.chat.imageAttachments.enabled" -> "chatImageAttachments"))
    assert(FileUploadSurfaces.groupRequirements("chat", "file") == Vector("public.chat.fileAttachments.enabled" -> "chatFileAttachments"))
    assert(FileUploadSurfaces.groupRequirements("whiteboard", "image") == Vector("public.whiteboard.insertImagesEnabled" -> "whiteboardInsertImages"))
    assert(FileUploadSurfaces.groupRequirements("sharedNotes", "image") == Vector("public.sharedNotes.insertImagesEnabled" -> "sharedNotesInsertImages"))
    assert(FileUploadSurfaces.groupRequirements("unknown", "image").isEmpty)
  }

  "file upload refusal rows" should "stop at the per-window cap" in {
    val limiter = new PresentationUploadTokenRateLimiter
    val cap = PresentationUploadTokenRateLimiter.MaxRateLimitRowsPerWindow
    (0 until cap).foreach(index =>
      assert(limiter.allowRateLimitRow("user", index, cap, 60000L)))
    assert(!limiter.allowRateLimitRow("user", cap, cap, 60000L))
  }

  it should "delete the oldest rows beyond the per-user limit" in {
    val limiter = new PresentationUploadTokenRateLimiter
    assert(limiter.recordRejectionRow("user", "first", 2).isEmpty)
    assert(limiter.recordRejectionRow("user", "second", 2).isEmpty)
    assert(limiter.recordRejectionRow("user", "third", 2) == Vector("first"))
    assert(limiter.recordRejectionRow("user", "fourth", 2) == Vector("second"))
  }
}
