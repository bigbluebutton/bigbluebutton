package org.bigbluebutton.core.apps.polls

import org.bigbluebutton.ClientSettings.getConfigPropertyValueByPathAsIntOrElse
import org.bigbluebutton.common2.domain.SimplePollOutVO
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.Polls
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core.apps.{ FeatureCheck, PermissionCheck, RightsManagementTrait }

trait StartPollReqMsgHdlr extends RightsManagementTrait {
  this: PollApp2x =>

  def handle(reqMsg: StartPollReqMsg, state: MeetingState2x, liveMeeting: LiveMeeting, bus: MessageBus): Unit = {
    val maxQuestionLength = getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.poll.maxQuestionLength", PollHdlrHelpers.DefaultMaxQuestionLength)
    val msg = reqMsg.copy(body = PollHdlrHelpers.limitStartPollBody(reqMsg.body, maxQuestionLength))

    def broadcastEvent(msg: StartPollReqMsg, poll: SimplePollOutVO): Unit = {
      val routing = Routing.addMsgToClientRouting(MessageTypes.BROADCAST_TO_MEETING, liveMeeting.props.meetingProp.intId, msg.header.userId)
      val envelope = BbbCoreEnvelope(PollStartedEvtMsg.NAME, routing)
      val header = BbbClientMsgHeader(PollStartedEvtMsg.NAME, liveMeeting.props.meetingProp.intId, msg.header.userId)

      val body = PollStartedEvtMsgBody(msg.header.userId, poll.id, msg.body.pollType, msg.body.secretPoll, msg.body.question, poll)
      val event = PollStartedEvtMsg(header, body)
      val msgEvent = BbbCommonEnvCoreMsg(envelope, event)
      bus.outGW.send(msgEvent)
    }

    if (FeatureCheck.refuseIfOff(liveMeeting, "polls", msg.header.userId, "Polling is disabled for this meeting.", bus.outGW)) {
      log.info("Poll refused: polls are off. meetingId={} userId={}", liveMeeting.props.meetingProp.intId, msg.header.userId)
    } else if (msg.body.quiz && FeatureCheck.refuseIfOff(liveMeeting, "quizzes", msg.header.userId, "Quiz is disabled for this meeting.", bus.outGW)) {
      log.info("Quiz refused: quizzes are off. meetingId={} userId={}", liveMeeting.props.meetingProp.intId, msg.header.userId)
    } else if (permissionFailed(PermissionCheck.GUEST_LEVEL, PermissionCheck.PRESENTER_LEVEL, liveMeeting.users2x, msg.header.userId)) {
      val meetingId = liveMeeting.props.meetingProp.intId
      val reason = "No permission to start poll."
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, bus.outGW, liveMeeting)
    } else {
      for {
        pvo <- Polls.handleStartPollReqMsg(state, msg.header.userId, msg, liveMeeting)
      } yield {
        broadcastEvent(msg, pvo)
      }
    }
  }
}
