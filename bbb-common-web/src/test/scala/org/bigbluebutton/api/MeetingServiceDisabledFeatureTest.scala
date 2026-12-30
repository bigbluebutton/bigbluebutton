package org.bigbluebutton.api

import java.util
import java.util.concurrent.ConcurrentMap

import org.bigbluebutton.api.domain.Meeting
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

// NOTE: extends AnyFlatSpec directly rather than the shared UnitSpec, which does
// not compile against the resolved ScalaTest 3.2.x.
class MeetingServiceDisabledFeatureTest extends AnyFlatSpec with Matchers {

  private val MeetingId = "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1531155809613"
  private val Feature = "downloadPresentationOriginalFile"

  // Meetings are normally registered through the asynchronous create path;
  // place one directly in the service's map for this check.
  private def serviceWith(disabledFeatures: String*): MeetingService = {
    val service = new MeetingService()
    val meeting = new Meeting.Builder("ext-id", MeetingId, System.currentTimeMillis())
      .withDisabledFeatures(new util.ArrayList[String](util.Arrays.asList(disabledFeatures: _*)))
      .build()
    val field = classOf[MeetingService].getDeclaredField("meetings")
    field.setAccessible(true)
    field.get(service).asInstanceOf[ConcurrentMap[String, Meeting]].put(MeetingId, meeting)
    service
  }

  "isMeetingWithDisabledFeature" should "report a feature the meeting disables" in {
    serviceWith(Feature).isMeetingWithDisabledFeature(MeetingId, Feature) should be(true)
  }

  it should "report a feature the meeting allows as not disabled" in {
    serviceWith().isMeetingWithDisabledFeature(MeetingId, Feature) should be(false)
  }

  it should "treat an unknown meeting as having the feature disabled" in {
    serviceWith().isMeetingWithDisabledFeature("0" * 40 + "-1531155809613", Feature) should be(true)
  }

  it should "treat a missing meeting id as having the feature disabled" in {
    serviceWith().isMeetingWithDisabledFeature(null, Feature) should be(true)
  }

  it should "match the exact meeting id only" in {
    serviceWith().isMeetingWithDisabledFeature(MeetingId.take(20), Feature) should be(true)
  }
}
