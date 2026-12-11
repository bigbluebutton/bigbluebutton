package org.bigbluebutton.core.apps.presentationpod

import org.scalatest.flatspec.AnyFlatSpec

// Exercises the pure download-policy rules that decide whether a presentation
// download/export request is allowed, given the meeting's disabledFeatures and
// the file the request resolves to. The logic lives in the
// PresentationDownloadPolicy object so it can be tested without a LiveMeeting /
// MessageBus / presentation-pod fixtures.
//
// NOTE: extends AnyFlatSpec directly rather than the shared UnitSpec, which does
// not compile against the resolved ScalaTest 3.2.x. Same choice PollHdlrHelpersSpec made.
class PresentationDownloadPolicySpec extends AnyFlatSpec {

  import PresentationDownloadPolicy._

  private val ORIG = Vector(OriginalFeature)
  private val CONV = Vector(ConvertedFeature)
  private val ANNOT = Vector(AnnotatedFeature)
  private val ALL = Vector(OriginalFeature, ConvertedFeature, AnnotatedFeature)
  private val NONE = Vector.empty[String]

  // -- parse ----------------------------------------------------------------

  "parse" should "accept only the three known labels" in {
    assert(parse("Original").contains(Original))
    assert(parse("Converted").contains(Converted))
    assert(parse("Annotated").contains(Annotated))
  }

  it should "reject any other string" in {
    assert(parse("Unexpected").isEmpty)
    assert(parse("").isEmpty)
    assert(parse("original").isEmpty) // case-sensitive by design
    assert(parse("ORIGINAL").isEmpty)
  }

  // -- effectiveType --------------------------------------------------------

  "effectiveType" should "treat Converted as Original when the converted file is the original (PDF)" in {
    assert(effectiveType(Converted, "slides.pdf", "slides.pdf") == Original)
  }

  it should "treat Converted as Original when there is no separate converted file" in {
    assert(effectiveType(Converted, "image.png", "") == Original)
  }

  it should "keep Converted when the converted file differs from the original (office doc)" in {
    assert(effectiveType(Converted, "report.docx", "report.pdf") == Converted)
  }

  it should "compare extensions case-insensitively" in {
    assert(effectiveType(Converted, "Slides.PDF", "Slides.pdf") == Original)
  }

  it should "leave Original and Annotated unchanged" in {
    assert(effectiveType(Original, "a.pdf", "a.pdf") == Original)
    assert(effectiveType(Annotated, "a.pdf", "a.pdf") == Annotated)
  }

  // -- denialReason ---------------------------------------------------------

  "denialReason" should "deny each state when its own feature is disabled" in {
    assert(denialReason(Original, ORIG).isDefined)
    assert(denialReason(Converted, CONV).isDefined)
    assert(denialReason(Annotated, ANNOT).isDefined)
  }

  it should "allow a state when its feature is not disabled" in {
    assert(denialReason(Converted, ORIG).isEmpty) // only Original disabled
    assert(denialReason(Original, CONV).isEmpty)
    assert(denialReason(Annotated, ORIG).isEmpty)
    assert(denialReason(Original, NONE).isEmpty)
  }

  it should "block a Converted-on-PDF request when Original is disabled (via effectiveType)" in {
    val effective = effectiveType(Converted, "slides.pdf", "slides.pdf")
    assert(denialReason(effective, ORIG).isDefined)
  }

  it should "allow a Converted office-doc download when only Original is disabled" in {
    val effective = effectiveType(Converted, "report.docx", "report.pdf")
    assert(denialReason(effective, ORIG).isEmpty)
  }

  // -- downloadableExtension ------------------------------------------------

  "downloadableExtension" should "use the original extension for Original" in {
    assert(downloadableExtension(Original, "report.docx", "report.pdf").contains("docx"))
  }

  it should "preserve the extension's case, matching the stored file and download URI" in {
    assert(downloadableExtension(Original, "report.DOCX", "report.pdf").contains("DOCX"))
    assert(downloadableExtension(Converted, "report.DOCX", "report.pdf").contains("pdf"))
  }

  it should "use the converted extension for a Converted office doc" in {
    assert(downloadableExtension(Converted, "report.docx", "report.pdf").contains("pdf"))
  }

  it should "be undefined for Converted when there is no converted file, and for Annotated" in {
    assert(downloadableExtension(Converted, "image.png", "").isEmpty)
    assert(downloadableExtension(Annotated, "a.pdf", "a.pdf").isEmpty)
  }

  // -- recordedFileState ----------------------------------------------------

  "recordedFileState" should "be Converted only for the separate converted file's extension" in {
    assert(recordedFileState("report.docx", "report.pdf", "pdf") == Converted)
  }

  it should "be Original for an empty, original or unrelated extension" in {
    assert(recordedFileState("report.docx", "report.pdf", "") == Original)
    assert(recordedFileState("report.docx", "report.pdf", "docx") == Original)
    assert(recordedFileState("report.docx", "", "pdf") == Original)
  }

  it should "be Original when the converted file is the original (PDF, image)" in {
    assert(recordedFileState("Slides.pdf", "Slides.pdf", "pdf") == Original)
    assert(recordedFileState("Slides.PDF", "Slides.pdf", "pdf") == Original)
    assert(recordedFileState("image.png", "", "") == Original)
  }

  it should "be judged by the policy for the file it refers to" in {
    assert(denialReason(recordedFileState("report.docx", "report.pdf", "pdf"), ORIG).isEmpty)
    assert(denialReason(recordedFileState("report.docx", "report.pdf", ""), ORIG).isDefined)
    assert(denialReason(recordedFileState("slides.pdf", "slides.pdf", ""), ORIG).isDefined)
  }

  // -- extensionToClear -----------------------------------------------------

  "extensionToClear" should "clear the extension recorded as downloadable" in {
    assert(extensionToClear("image.png", "png") == "png")
    assert(extensionToClear("report.docx", "pdf") == "pdf")
  }

  it should "clear the original's extension when nothing is recorded" in {
    assert(extensionToClear("report.docx", "") == "docx")
    assert(extensionToClear("image.png", "") == "png")
    assert(extensionToClear("Lecture.PPTX", "") == "PPTX")
  }

  // -- unknown states and the all-disabled meeting ---------------------------

  "an unknown fileStateType" should "be rejected" in {
    assert(parse("Unexpected").isEmpty)
  }

  "the all-disabled meeting" should "deny every real file state" in {
    assert(denialReason(Original, ALL).isDefined)
    assert(denialReason(Converted, ALL).isDefined)
    assert(denialReason(Annotated, ALL).isDefined)
  }
}
