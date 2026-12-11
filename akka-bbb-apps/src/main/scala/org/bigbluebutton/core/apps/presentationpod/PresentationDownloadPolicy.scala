package org.bigbluebutton.core.apps.presentationpod

import java.util.Locale

/**
 * Central policy for presentation-download requests.
 *
 * The meeting-level disabledFeatures controls are evaluated against the file a
 * request resolves to. Only the known file states are valid; a "Converted"
 * request that resolves to the original file (a PDF upload's converted form is
 * the upload itself) is judged as Original.
 *
 * Pure and self-contained so it can be unit-tested without a LiveMeeting.
 */
object PresentationDownloadPolicy {

  sealed trait FileStateType
  case object Original extends FileStateType
  case object Converted extends FileStateType
  case object Annotated extends FileStateType

  val OriginalFeature: String = "downloadPresentationOriginalFile"
  val ConvertedFeature: String = "downloadPresentationConvertedToPdf"
  val AnnotatedFeature: String = "downloadPresentationWithAnnotations"

  /** Only the three known labels are valid; anything else yields None. */
  def parse(fileStateType: String): Option[FileStateType] = fileStateType match {
    case "Original"  => Some(Original)
    case "Converted" => Some(Converted)
    case "Annotated" => Some(Annotated)
    case _           => None
  }

  // Case is preserved: the stored file, its .downloadable marker and the download
  // URI all use the extension exactly as uploaded.
  private def extensionOf(filename: String): String =
    if (filename.contains(".")) filename.split("\\.").last else ""

  private def sameExtension(a: String, b: String): Boolean =
    extensionOf(a).toLowerCase(Locale.ROOT) == extensionOf(b).toLowerCase(Locale.ROOT)

  /**
   * The file state a request resolves to. A "Converted" request is Original when
   * the converted file is the original file (same extension, or no separate
   * converted file exists).
   */
  def effectiveType(t: FileStateType, originalName: String, filenameConverted: String): FileStateType =
    t match {
      case Converted if filenameConverted == "" => Original
      case Converted if sameExtension(filenameConverted, originalName) => Original
      case other => other
    }

  /**
   * The extension the marker/serve step should use for a valid ENABLE request,
   * or None when the request cannot resolve to a concrete downloadable file
   * (Annotated is not served this way; an image has no converted form).
   */
  def downloadableExtension(t: FileStateType, originalName: String, filenameConverted: String): Option[String] =
    t match {
      case Original                             => Some(extensionOf(originalName))
      case Converted if filenameConverted != "" => Some(extensionOf(filenameConverted))
      case Converted                            => None
      case Annotated                            => None
    }

  /**
   * The file a stored downloadFileExtension refers to. It is Converted only when it
   * names a separate converted file; an empty extension (download requested at
   * upload/insert time) or any other value refers to the original.
   */
  def recordedFileState(originalName: String, filenameConverted: String, recordedExtension: String): FileStateType =
    if (filenameConverted != ""
      && recordedExtension == extensionOf(filenameConverted)
      && !sameExtension(filenameConverted, originalName)) Converted
    else Original

  /**
   * The extension whose download a DISABLE request clears: the one recorded as
   * downloadable, otherwise the original's (the only file made downloadable before
   * one is recorded). Disabling always resolves to a file, since it only reduces
   * what is exposed.
   */
  def extensionToClear(originalName: String, recordedExtension: String): String =
    if (recordedExtension != "") recordedExtension
    else extensionOf(originalName)

  /** A denial reason when the effective file state is disabled for the meeting. */
  def denialReason(effective: FileStateType, disabledFeatures: Vector[String]): Option[String] =
    effective match {
      case Original if disabledFeatures.contains(OriginalFeature) =>
        Some("Original presentation download is disabled for this meeting.")
      case Converted if disabledFeatures.contains(ConvertedFeature) =>
        Some("Converted presentation download is disabled for this meeting.")
      case Annotated if disabledFeatures.contains(AnnotatedFeature) =>
        Some("Annotated presentation download is disabled for this meeting.")
      case _ => None
    }
}
