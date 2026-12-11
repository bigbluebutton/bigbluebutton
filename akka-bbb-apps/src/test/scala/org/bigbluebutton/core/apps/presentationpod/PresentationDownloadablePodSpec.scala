package org.bigbluebutton.core.apps.presentationpod

import org.bigbluebutton.core.models.{ PresentationInPod, PresentationPod }
import org.scalatest.flatspec.AnyFlatSpec

// Drives the same pod-state transitions as SetPresentationDownloadablePubMsgHdlr:
// the extension it resolves for a request, then
// PresentationPod.setPresentationDownloadable with that extension. The handler
// itself needs a LiveMeeting / MessageBus, so its extension resolution is
// mirrored in resolveExtension below.
//
// bbb-web toggles exactly one marker per event, <presId>.<ext>.downloadable, so
// the extension resolved for a DISABLE must be the one whose marker was created
// when that presentation was enabled.
class PresentationDownloadablePodSpec extends AnyFlatSpec {

  import PresentationDownloadPolicy._

  private def pres(id: String, name: String, filenameConverted: String): PresentationInPod =
    PresentationInPod(id, name, pages = Map.empty, downloadable = false, removable = true,
      filenameConverted = filenameConverted, uploadCompleted = true, numPages = 1, errorDetails = Map.empty)

  // Mirrors the extension resolution in SetPresentationDownloadablePubMsgHdlr.
  private def resolveExtension(p: PresentationInPod, t: FileStateType, downloadable: Boolean): Option[String] =
    if (downloadable) downloadableExtension(t, p.name, p.filenameConverted)
    else Some(extensionToClear(p.name, p.downloadFileExtension))

  // Applies one toggle and returns the new pod and the marker extension sent to bbb-web.
  private def toggle(pod: PresentationPod, presId: String, t: FileStateType, downloadable: Boolean): (PresentationPod, String) = {
    val p = pod.getPresentation(presId).get
    val ext = resolveExtension(p, t, downloadable).get
    (pod.setPresentationDownloadable(presId, downloadable, ext).get, ext)
  }

  private val podWithTwo = PresentationPod("pod", "presenter", Map.empty)
    .addPresentation(pres("B", "B.docx", "B.pdf"))
    .addPresentation(pres("D", "default.pdf", "default.pdf"))

  "Disabling a presentation's download" should "clear the marker created when it was enabled, after another presentation in the pod was toggled" in {
    val (afterEnableB, enabledExt) = toggle(podWithTwo, "B", Original, downloadable = true)
    assert(enabledExt == "docx")

    val (afterToggleD, _) = toggle(afterEnableB, "D", Original, downloadable = true)

    val (_, clearedExt) = toggle(afterToggleD, "B", Original, downloadable = false)
    assert(clearedExt == enabledExt)
  }

  it should "clear the enabled marker when no other presentation was toggled" in {
    val (afterEnableB, enabledExt) = toggle(podWithTwo, "B", Original, downloadable = true)
    val (_, clearedExt) = toggle(afterEnableB, "B", Original, downloadable = false)
    assert(clearedExt == enabledExt)
  }

  // State recorded by PresentationPageConversionStartedSysMsgHdlr for an office
  // upload requested as downloadable: no extension recorded yet. bbb-web wrote the
  // upload-time marker for the original file (PresentationFileProcessor).
  private val podWithConvertingDoc = PresentationPod("pod", "presenter", Map.empty)
    .addPresentation(pres("R", "report.docx", "report.pdf").copy(downloadable = true))

  it should "clear the upload-time marker when disabled before conversion completes, whichever file state is named" in {
    for (t <- Seq(Original, Converted)) {
      val (_, clearedExt) = toggle(podWithConvertingDoc, "R", t, downloadable = false)
      assert(clearedExt == "docx", s"disabling with $t")
    }
  }

  "Toggling one presentation's download" should "not change another presentation's downloadable state" in {
    val (afterEnableB, _) = toggle(podWithTwo, "B", Original, downloadable = true)
    val (afterToggleD, _) = toggle(afterEnableB, "D", Original, downloadable = false)

    val b = afterToggleD.getPresentation("B").get
    assert(b.downloadable)
    assert(b.downloadFileExtension == "docx")
  }
}
