package org.bigbluebutton.api

import java.util.concurrent.ConcurrentMap
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.apache.commons.codec.digest.DigestUtils
import org.bigbluebutton.api.domain.{ Meeting, UserSession }
import org.bigbluebutton.api.util.SignedUrlVerifier
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

// The candidate sessions of a signed file URL come from the tokens of the request's HTTP session.
// The server-wide scan is kept for meetings that allow requests without a session cookie and for
// the parent session of a breakout.
class MeetingServiceSignedUrlCandidatesTest extends AnyFlatSpec with Matchers {
  private val MeetingId = "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1700000000000"
  private val ParentId = "parent-meeting"
  private val User = "w_user"
  private val Message = "/bigbluebutton/fileUpload/path"

  private def session(meeting: String, user: String, external: String = "external-user") = {
    val s = new UserSession()
    s.meetingID = meeting
    s.internalUserId = user
    s.externUserID = external
    s
  }

  private def sign(key: String, message: String) = {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(new SecretKeySpec(key.getBytes("UTF-8"), "HmacSHA256"))
    mac.doFinal(message.getBytes("UTF-8")).map("%02x".format(_)).mkString
  }

  private def serviceWith(allowWithoutSession: Boolean): MeetingService = {
    val service = new MeetingService()
    val meeting = new Meeting.Builder("ext-id", MeetingId, System.currentTimeMillis())
      .withAllowRequestsWithoutSession(allowWithoutSession)
      .build()
    val field = classOf[MeetingService].getDeclaredField("meetings")
    field.setAccessible(true)
    field.get(service).asInstanceOf[ConcurrentMap[String, Meeting]].put(MeetingId, meeting)
    service.addUserSession("tab-1", session(MeetingId, User))
    service.addUserSession("tab-2", session(MeetingId, User))
    service.addUserSession("other-user", session(MeetingId, "someone"))
    service.addUserSession("other-meeting", session("meeting-2", User))
    service
  }

  private def tokens(values: String*) = java.util.List.of(values: _*)

  "getUserSessionsFromTokens" should "keep only the candidates of that meeting and user" in {
    val service = serviceWith(false)
    service.getUserSessionsFromTokens(MeetingId, User, tokens("tab-1", "other-user", "other-meeting", "unknown")).keySet should contain only "tab-1"
    service.getUserSessionsFromTokens(MeetingId, User, tokens("tab-1", "tab-2")).keySet should contain only ("tab-1", "tab-2")
    service.getUserSessionsFromTokens(MeetingId, User, tokens()) shouldBe empty
  }

  it should "not fail on an empty or null token list" in {
    val service = serviceWith(false)
    service.getUserSessionsFromTokens(MeetingId, User, null) shouldBe empty
  }

  "allowsRequestsWithoutSession" should "follow the flag of an existing meeting and be false otherwise" in {
    serviceWith(true).allowsRequestsWithoutSession(MeetingId) shouldBe true
    serviceWith(false).allowsRequestsWithoutSession(MeetingId) shouldBe false
    serviceWith(true).allowsRequestsWithoutSession("unknown") shouldBe false
  }

  "SignedUrlVerifier with HTTP-session candidates" should "refuse, in an ordinary meeting, a signature of a session that is not among the candidates" in {
    val service = serviceWith(false)
    val verifier = new SignedUrlVerifier(service)
    verifier.verifyWithToken(MeetingId, User, sign("tab-2", Message), Message, tokens("tab-1")) shouldBe null
    verifier.verifyWithToken(MeetingId, User, sign("tab-1", Message), Message, tokens("tab-1")).getSessionToken shouldBe "tab-1"
  }

  it should "scan the sessions of the user when no candidate verifies in a meeting that allows requests without a session" in {
    val verifier = new SignedUrlVerifier(serviceWith(true))
    verifier.verifyWithToken(MeetingId, User, sign("tab-2", Message), Message, tokens("tab-1")).getSessionToken shouldBe "tab-2"
  }

  it should "scan when the request carries no candidate in a meeting that allows requests without a session" in {
    val verifier = new SignedUrlVerifier(serviceWith(true))
    verifier.verifyWithToken(MeetingId, User, sign("tab-1", Message), Message, tokens()).getSessionToken shouldBe "tab-1"
  }

  it should "still refuse a signature no session of the user made, even where the scan runs" in {
    val verifier = new SignedUrlVerifier(serviceWith(true))
    verifier.verifyWithToken(MeetingId, User, sign("other-user", Message), Message, tokens("tab-1")) shouldBe null
  }

  "the file upload quota identity of a breakout" should "come from the parent session among the candidates" in {
    val service = quotaService("parent-token")
    val headers = service.fileUploadQuotaHeaders(breakout(), breakoutSession, tokens("parent-token", "breakout-token"))
    headers.get("Quota-User-Id") shouldBe DigestUtils.sha256Hex("stable-external-user")
  }

  it should "come from the scan of the parent meeting when the parent token is not among the candidates" in {
    val service = quotaService("parent-token")
    val headers = service.fileUploadQuotaHeaders(breakout(), breakoutSession, tokens("breakout-token"))
    headers.get("Quota-User-Id") shouldBe DigestUtils.sha256Hex("stable-external-user")
  }

  it should "fall back to the external id of the breakout session when the parent has no session" in {
    val service = new MeetingService()
    val headers = service.fileUploadQuotaHeaders(breakout(), breakoutSession, tokens("breakout-token"))
    headers.get("Quota-User-Id") shouldBe DigestUtils.sha256Hex(s"$User-1")
  }

  private def breakoutSession = session("breakout-meeting", User, s"$User-1")

  private def breakout(): Meeting = {
    val meeting = new Meeting.Builder("breakout-ext", "breakout-meeting", System.currentTimeMillis())
      .withIsBreakout(true)
      .withFileUploadMeetingQuotaMb(100)
      .withFileUploadUserQuotaMb(1)
      .build()
    meeting.setParentMeetingId(ParentId)
    meeting
  }

  private def quotaService(parentToken: String): MeetingService = {
    val service = new MeetingService()
    service.addUserSession(parentToken, session(ParentId, User, "stable-external-user"))
    service
  }
}
