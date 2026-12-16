package org.bigbluebutton.api

import java.util.List
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.messaging.messages.FileUploadToken
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class MeetingServiceFileUploadTokenTest extends AnyFlatSpec with Matchers {
  "file upload tokens" should "be consumed once without another user burning them" in {
    val service=new MeetingService(); val token=new FileUploadToken("token","meeting","user","chat",List.of("image"))
    service.processFileUploadToken(token)
    service.consumeFileUploadToken("token",new FileUploadToken("token","meeting","other","chat",List.of("image"))) shouldBe null
    service.consumeFileUploadToken("token",token) shouldBe theSameInstanceAs(token)
    service.consumeFileUploadToken("token",token) shouldBe null
  }
  it should "discard expired entries while inserting" in {
    val service=new MeetingService(); val old=new FileUploadToken("old","meeting","user","chat",List.of("image"),System.currentTimeMillis()-61000)
    service.processFileUploadToken(old); service.processFileUploadToken(new FileUploadToken("new","meeting","user","chat",List.of("image")))
    service.getFileUploadToken("old") shouldBe null
    service.getFileUploadToken("new") should not be null
  }
  it should "remove only tokens for the ended meeting" in {
    val service=new MeetingService()
    service.processFileUploadToken(new FileUploadToken("first","meeting-1","user","chat",List.of("image")))
    service.processFileUploadToken(new FileUploadToken("second","meeting-2","user","chat",List.of("image")))
    service.removeFileUploadTokensForMeeting("meeting-1")
    service.getFileUploadToken("first") shouldBe null
    service.getFileUploadToken("second") should not be null
  }
  "the session index" should "list the sessions of one user in one meeting" in {
    val service = new MeetingService()
    def session(meeting: String, user: String) = { val s = new UserSession(); s.meetingID = meeting; s.internalUserId = user; s }
    service.addUserSession("tab-1", session("meeting-1", "user"))
    service.addUserSession("tab-2", session("meeting-1", "user"))
    service.addUserSession("other-user", session("meeting-1", "someone"))
    service.addUserSession("other-meeting", session("meeting-2", "user"))
    service.getUserSessionsWithUserId("meeting-1", "user").keySet should contain only ("tab-1", "tab-2")
    service.getUserSessionsWithUserId("meeting-2", "user").keySet should contain only "other-meeting"
    service.getUserSessionsWithUserId("meeting-1", "nobody") shouldBe empty
  }
  it should "forget a session that is replaced under another user or removed" in {
    val service = new MeetingService()
    def session(meeting: String, user: String) = { val s = new UserSession(); s.meetingID = meeting; s.internalUserId = user; s }
    service.addUserSession("token", session("meeting-1", "first"))
    service.addUserSession("token", session("meeting-1", "second"))
    service.getUserSessionsWithUserId("meeting-1", "first") shouldBe empty
    service.getUserSessionsWithUserId("meeting-1", "second").keySet should contain only "token"
    service.removeUserSessionWithSessionToken("token")
    service.getUserSessionsWithUserId("meeting-1", "second") shouldBe empty
  }
}
