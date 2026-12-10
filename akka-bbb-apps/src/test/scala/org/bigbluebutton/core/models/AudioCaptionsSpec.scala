package org.bigbluebutton.core.models

import org.scalatest.flatspec.AnyFlatSpec

// AudioCaptions keeps the locales a meeting takes transcripts in, so that a
// meeting cannot open more than MaxLocalesPerMeeting of them (each one is a
// caption track of the recording). The transcripts themselves are recorded
// per segment as they arrive (CaptionUpdatedEvent).
class AudioCaptionsSpec extends AnyFlatSpec {

  behavior of "AudioCaptions.openLocale"

  it should "open a locale once and keep taking transcripts in it" in {
    val captions = new AudioCaptions
    assert(captions.openLocale("en-US"))
    assert(captions.openLocale("en-US"))
    assert(captions.localeCount === 1)
  }

  it should "keep locales apart" in {
    val captions = new AudioCaptions
    assert(captions.openLocale("en-US"))
    assert(captions.openLocale("es-ES"))
    assert(captions.localeCount === 2)
  }

  it should "refuse a new locale once MaxLocalesPerMeeting are open, but keep taking the open ones" in {
    val captions = new AudioCaptions
    val locales = (1 to AudioCaptions.MaxLocalesPerMeeting).map(i => f"aa-L$i%02d")
    locales.foreach(locale => assert(captions.openLocale(locale)))
    assert(captions.localeCount === AudioCaptions.MaxLocalesPerMeeting)

    assert(!captions.openLocale("zz-ZZ"), "the next locale must be refused")
    assert(captions.localeCount === AudioCaptions.MaxLocalesPerMeeting)

    assert(captions.openLocale(locales.head))
  }
}
