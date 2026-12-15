package org.bigbluebutton.api

import java.util.List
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
}
