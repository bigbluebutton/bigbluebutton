package org.bigbluebutton.core.models

object AudioCaptions {
  // Bounds the locales a meeting takes transcripts and typed captions in:
  // each one is a caption track of the recording, and the set is never pruned
  // while the meeting runs. 20 is well above the number of transcription
  // languages a meeting offers (public.app.audioCaptions.language.available).
  // A transcript or typed caption in a new locale beyond this is dropped, and
  // UpdateTranscriptPubMsgHdlr or CaptionApp2x logs a warning.
  val MaxLocalesPerMeeting = 20
}

// The locales a meeting has taken transcripts or typed captions in. The
// captions are not kept here: each one is stored, broadcast and recorded as it
// arrives.
class AudioCaptions {
  private var locales = Set.empty[String]

  def localeCount: Int = locales.size

  /*
   * @return : true if a transcript in this locale may be taken, i.e. the locale
   *           is open already or one more fits within MaxLocalesPerMeeting
   *           (it is then opened)
   */
  def openLocale(locale: String): Boolean = {
    if (locales.contains(locale)) {
      true
    } else if (locales.size >= AudioCaptions.MaxLocalesPerMeeting) {
      false
    } else {
      locales += locale
      true
    }
  }
}
