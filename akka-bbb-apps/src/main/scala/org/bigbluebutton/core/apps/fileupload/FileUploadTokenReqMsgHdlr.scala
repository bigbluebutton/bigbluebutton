package org.bigbluebutton.core.apps.fileupload

import org.bigbluebutton.SystemConfiguration
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.UserFileUploadTokenDAO
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.PresentationUploadTokenRateLimiter
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core.util.RandomStringGenerator

trait FileUploadTokenReqMsgHdlr {
  this: SystemConfiguration =>
  def handle(msg: FileUploadTokenReqMsg, state: MeetingState2x, liveMeeting: LiveMeeting, bus: MessageBus): MeetingState2x = {
    val meetingId = liveMeeting.props.meetingProp.intId
    val userId = msg.header.userId
    val now = System.currentTimeMillis()
    val window = fileUploadTokenWindowSec * 1000L
    val rateAllowed = liveMeeting.fileUploadRateLimiter.allow(userId, now, fileUploadTokenMaxRequests, window)
    val decision = if (rateAllowed) FileUploadSurfaces.decide(msg.body.surface, msg.body.chatId, userId, state, liveMeeting, applyPermissionCheck)
      else FileUploadDecision(Vector.empty, "rate_limited")
    val token = if (decision.errorCode.isEmpty) "FileUploadToken-" + RandomStringGenerator.randomAlphanumericString(32) else ""
    val writeRow = rateAllowed || liveMeeting.fileUploadRateLimiter.allowRateLimitRow(
      userId,
      now,
      PresentationUploadTokenRateLimiter.MaxRateLimitRowsPerWindow,
      window
    )
    if (writeRow) {
      UserFileUploadTokenDAO.insert(meetingId, userId, msg.body.requestId, token, decision.errorCode)
      val maxRows = PresentationUploadTokenRateLimiter.maxRejectionRows(fileUploadTokenMaxRequests)
      liveMeeting.fileUploadRateLimiter.recordRejectionRow(userId, msg.body.requestId, maxRows)
        .foreach(requestId => UserFileUploadTokenDAO.delete(meetingId, userId, requestId))
    }
    if (token.nonEmpty) {
      val routing = collection.immutable.HashMap("sender" -> "bbb-apps-akka")
      val envelope = BbbCoreEnvelope(FileUploadTokenSysPubMsg.NAME, routing)
      val header = BbbClientMsgHeader(FileUploadTokenSysPubMsg.NAME, meetingId, userId)
      bus.outGW.send(BbbCommonEnvCoreMsg(envelope, FileUploadTokenSysPubMsg(header,
        FileUploadTokenSysPubMsgBody(token, meetingId, userId, msg.body.surface, decision.groups))))
    }
    state
  }
}
