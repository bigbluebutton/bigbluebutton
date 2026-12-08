package org.bigbluebutton.core.apps.fileupload

import org.scalatest.flatspec.AnyFlatSpec
import org.bigbluebutton.core.apps.groupchats.GroupChatApp
import org.bigbluebutton.core.models.PresentationUploadTokenRateLimiter

class FileUploadTokenReqMsgHdlrSpec extends AnyFlatSpec {
  "file upload surfaces" should "keep group settings and disabled features in one table" in {
    assert(FileUploadSurfaces.groupRequirements("chat", "image") == Vector("public.chat.imageAttachments.enabled" -> "chatImageAttachments"))
    assert(FileUploadSurfaces.groupRequirements("chat", "file") == Vector("public.chat.fileAttachments.enabled" -> "chatFileAttachments"))
    assert(FileUploadSurfaces.groupRequirements("whiteboard", "image") == Vector("public.whiteboard.insertImagesEnabled" -> "whiteboardInsertImages"))
    assert(FileUploadSurfaces.groupRequirements("sharedNotes", "image") == Vector("public.sharedNotes.insertImagesEnabled" -> "sharedNotesInsertImages"))
    assert(FileUploadSurfaces.groupRequirements("unknown", "image").isEmpty)
  }

  it should "disable every surface group when its setting is off" in {
    Vector(
      "chat" -> Vector("image", "file"),
      "whiteboard" -> Vector("image"),
      "sharedNotes" -> Vector("image")
    ).foreach { case (surface, groups) =>
      assert(FileUploadSurfaces.enabledGroups(surface, Map.empty, Vector.empty).isEmpty)
      groups.foreach(group => assert(FileUploadSurfaces.groupRequirements(surface, group).nonEmpty))
    }
  }

  it should "disable every surface group when disabledFeatures contains its value" in {
    Vector(
      ("chat", "public.chat.imageAttachments.enabled", "chatImageAttachments"),
      ("chat", "public.chat.fileAttachments.enabled", "chatFileAttachments"),
      ("whiteboard", "public.whiteboard.insertImagesEnabled", "whiteboardInsertImages"),
      ("sharedNotes", "public.sharedNotes.insertImagesEnabled", "sharedNotesInsertImages")
    ).foreach { case (surface, setting, disabledFeature) =>
      assert(FileUploadFeature.enabledFor(settingEnabled = true, Vector.empty, disabledFeature))
      assert(!FileUploadFeature.enabledFor(settingEnabled = true, Vector(disabledFeature), disabledFeature))
      assert(FileUploadSurfaces.enabledGroups(surface, Map(setting -> true), Vector(disabledFeature)).isEmpty)
    }
  }

  it should "accept a setting enabled only in the create override map" in {
    val overrideSettings = Map("public.whiteboard.insertImagesEnabled" -> true)
    assert(FileUploadSurfaces.enabledGroups("whiteboard", overrideSettings, Vector.empty) == Vector("image"))
  }

  it should "return exactly the enabled chat image and file groups" in {
    val image = "public.chat.imageAttachments.enabled"
    val file = "public.chat.fileAttachments.enabled"
    assert(FileUploadSurfaces.enabledGroups("chat", Map(image -> true), Vector.empty) == Vector("image"))
    assert(FileUploadSurfaces.enabledGroups("chat", Map(file -> true), Vector.empty) == Vector("file"))
    assert(FileUploadSurfaces.enabledGroups("chat", Map(image -> true, file -> true), Vector.empty) == Vector("image", "file"))
  }

  it should "apply whiteboard presenter and write-access permissions" in {
    assert(!FileUploadSurfaces.whiteboardAllowed(presenter = false, whiteboardWriteAccess = false))
    assert(FileUploadSurfaces.whiteboardAllowed(presenter = true, whiteboardWriteAccess = false))
    assert(FileUploadSurfaces.whiteboardAllowed(presenter = false, whiteboardWriteAccess = true))
  }

  it should "apply shared notes enabled, moderator, lock, and disableNotes permissions" in {
    assert(!FileUploadSurfaces.notesAllowed(notesEnabled = false, isModerator = true, locked = false, disableNotes = false))
    assert(!FileUploadSurfaces.notesAllowed(notesEnabled = true, isModerator = false, locked = true, disableNotes = true))
    assert(FileUploadSurfaces.notesAllowed(notesEnabled = true, isModerator = true, locked = true, disableNotes = true))
  }

  it should "allow only an Allowed chat send check" in {
    assert(FileUploadSurfaces.chatAllowed(GroupChatApp.Allowed))
    assert(!FileUploadSurfaces.chatAllowed(GroupChatApp.Refused))
    assert(!FileUploadSurfaces.chatAllowed(GroupChatApp.NotParticipant))
  }

  it should "return surface_disabled before evaluating permission" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector.empty, throw new AssertionError("permission evaluated")).errorCode == "surface_disabled")
  }

  it should "return not_allowed when an enabled surface fails permission" in {
    assert(FileUploadSurfaces.decideEnabledGroups(Vector("image"), allowed = false).errorCode == "not_allowed")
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
