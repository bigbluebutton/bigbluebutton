package org.bigbluebutton.core.apps.fileupload

import org.scalatest.flatspec.AnyFlatSpec

class FileUploadTokenReqMsgHdlrSpec extends AnyFlatSpec {
  "shared notes uploads" should "require both the client setting and the meeting feature" in {
    assert(FileUploadSurfaces.notesEnabled(configEnabled = true, Vector.empty))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = false, Vector.empty))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = true, Vector("sharedNotes")))
    assert(!FileUploadSurfaces.notesEnabled(configEnabled = false, Vector("sharedNotes")))
  }
}
