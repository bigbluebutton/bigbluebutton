package org.bigbluebutton.core.apps.polls

import org.scalatest.flatspec.AnyFlatSpec

// The disabledFeatures check both poll handlers apply before starting a poll,
// a custom one included.
class DisabledPollFeatureSpec extends AnyFlatSpec {

  import PollHdlrHelpers.disabledPollFeatureReason

  it should "refuse any poll when polls is disabled" in {
    assert(disabledPollFeatureReason(Vector("polls"), quiz = false).contains("Polling is disabled for this meeting."))
    assert(disabledPollFeatureReason(Vector("polls"), quiz = true).contains("Polling is disabled for this meeting."))
  }

  it should "refuse a quiz, and only a quiz, when quizzes is disabled" in {
    assert(disabledPollFeatureReason(Vector("quizzes"), quiz = true).contains("Quiz is disabled for this meeting."))
    assert(disabledPollFeatureReason(Vector("quizzes"), quiz = false).isEmpty)
  }

  it should "allow a poll when neither feature is disabled" in {
    assert(disabledPollFeatureReason(Vector.empty, quiz = true).isEmpty)
    assert(disabledPollFeatureReason(Vector("chat", "sharedNotes"), quiz = false).isEmpty)
  }
}
