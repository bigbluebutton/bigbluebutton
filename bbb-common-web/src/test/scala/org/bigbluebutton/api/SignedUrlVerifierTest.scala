package org.bigbluebutton.api

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.util.SignedUrlVerifier
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class SignedUrlVerifierTest extends AnyFlatSpec with Matchers {
  private val meetingId = "183f0bf3a0982a127bdb8161e0c44eb696b3e75c-1700000000000"

  private val candidates = java.util.List.of("first-token", "second-token")

  private def hex(bytes: Array[Byte]) = bytes.map("%02x".format(_)).mkString

  private def sign(key: String, message: String) = {
    val mac = Mac.getInstance("HmacSHA256")
    mac.init(new SecretKeySpec(key.getBytes("UTF-8"), "HmacSHA256"))
    hex(mac.doFinal(message.getBytes("UTF-8")))
  }

  private def serviceWithSessions(): MeetingService = {
    val service = new MeetingService()
    Seq("first-token", "second-token").foreach { token =>
      val session = new UserSession()
      session.meetingID = meetingId
      session.internalUserId = "w_user"
      service.addUserSession(token, session)
    }
    val other = new UserSession()
    other.meetingID = "other"
    other.internalUserId = "w_user"
    service.addUserSession("other-token", other)
    service
  }

  "SignedUrlVerifier" should "verify either session in the requested meeting" in {
    val service = serviceWithSessions()
    val verifier = new SignedUrlVerifier(service)
    val message = "/bigbluebutton/fileUpload/path"
    service.getUserSessionsWithUserId(meetingId, "w_user").keySet should contain only (
      "first-token",
      "second-token"
    )
    verifier.verifyWithToken(meetingId, "w_user", sign("first-token", message), message, candidates) should not be null
    verifier.verifyWithToken(meetingId, "w_user", sign("second-token", message), message, candidates) should not be null
    verifier.verifyWithToken(meetingId, "w_user", sign("other-token", message), message, candidates) shouldBe null
  }

  it should "reject malformed signatures and a changed upload message" in {
    val verifier = new SignedUrlVerifier(serviceWithSessions())
    val message = "/upload\ntoken"
    verifier.verifyWithToken(meetingId, "w_user", sign("first-token", message).toUpperCase, message, candidates) shouldBe null
    verifier.verifyWithToken(meetingId, "w_user", "a" * 63, message, candidates) shouldBe null
    verifier.verifyWithToken(meetingId, "w_user", sign("first-token", message), "/uploadtoken", candidates) shouldBe null
  }
}
