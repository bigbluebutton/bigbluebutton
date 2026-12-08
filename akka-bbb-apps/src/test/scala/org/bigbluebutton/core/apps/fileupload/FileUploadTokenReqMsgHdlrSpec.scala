package org.bigbluebutton.core.apps.fileupload

import org.scalatest.flatspec.AnyFlatSpec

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
}
