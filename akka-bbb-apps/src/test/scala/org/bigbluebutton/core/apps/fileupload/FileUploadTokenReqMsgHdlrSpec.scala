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

  it should "return surface_disabled when the setting key is off or disabledFeatures contains its value" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector.empty, allowed = true).errorCode == "surface_disabled")
  }

  it should "return not_allowed when the user lacks the surface permission" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = false).errorCode == "not_allowed")
  }

  it should "accept keys enabled only through the create override" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = true) == FileUploadDecision(Vector("image"), ""))
  }

  it should "accept whiteboard users with the right group" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = true).groups == Vector("image"))
  }

  it should "refuse disabled notes and allow a moderator despite a notes lock" in {
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = true, Vector("sharedNotes")))
    assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = true).errorCode.isEmpty)
  }

  it should "return the enabled chat image, file, or combined groups" in {
    Vector(Vector("image"), Vector("file"), Vector("image", "file")).foreach { groups =>
      assert(FileUploadSurfaces.decideEnabledGroups(groups, allowed = true).groups == groups)
    }
  }

  it should "refuse missing and unknown chat ids after groups are enabled" in {
    Vector("", "unknown").foreach { _ =>
      assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = false).errorCode == "not_allowed")
    }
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
