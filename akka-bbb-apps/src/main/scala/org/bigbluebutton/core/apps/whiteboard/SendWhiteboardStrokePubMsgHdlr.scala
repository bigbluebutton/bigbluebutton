package org.bigbluebutton.core.apps.whiteboard

import org.bigbluebutton.ClientSettings.{ getConfigPropertyValueByPathAsBooleanOrElse, getConfigPropertyValueByPathAsIntOrElse }
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.WhiteboardModel
import org.bigbluebutton.core.apps.presentationpod.PresentationPodsApp
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.{ Roles, Users2x }
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core2.MeetingStatus2x

/**
 * Passes on a stroke while it is being drawn. It is neither stored nor recorded: the finished
 * stroke comes in a SendWhiteboardAnnotationsPubMsg.
 */
trait SendWhiteboardStrokePubMsgHdlr {
  this: WhiteboardApp2x =>

  def handle(msg: SendWhiteboardStrokePubMsg, state: MeetingState2x, liveMeeting: LiveMeeting, bus: MessageBus): Unit = {
    val meetingId = liveMeeting.props.meetingProp.intId
    val userId = msg.header.userId
    val pageId = msg.body.whiteboardId

    val isEnabled = getConfigPropertyValueByPathAsBooleanOrElse(
      liveMeeting.clientSettings, "public.whiteboard.liveStrokes.enabled", alternativeValue = false
    )

    // The client applies the same limits, but its view of the users can be late.
    def isAffordable: Boolean = LiveStroke.isAffordable(
      Users2x.findAll(liveMeeting.users2x),
      getConfigPropertyValueByPathAsIntOrElse(
        liveMeeting.clientSettings, "public.whiteboard.liveStrokes.userLimit", alternativeValue = 50
      ),
      getConfigPropertyValueByPathAsBooleanOrElse(
        liveMeeting.clientSettings, "public.whiteboard.liveStrokes.presenterOnly", alternativeValue = true
      )
    )

    // Without a log line for what is refused: messages of a user who just lost access are normal.
    for {
      user <- Users2x.findWithIntId(liveMeeting.users2x, userId)
      if isEnabled && (user.whiteboardWriteAccess || user.presenter)
      if PresentationPodsApp.pageBelongsToMeeting(state, pageId)
      stroke <- LiveStroke.sanitize(msg.body.stroke, WhiteboardModel.allowedAnnotationTypes)
      if LiveStroke.isEnd(stroke) || isAffordable
      isModerator = user.role == Roles.MODERATOR_ROLE
      if liveMeeting.wbModel.canChangeAnnotation(pageId, stroke("id").toString, userId, user.presenter, isModerator)
    } yield {
      // The same rule as for saved annotations (v_pres_annotation_curr): those of moderators are
      // always visible. The lock travels with each message, as it does for cursors.
      val hiddenForLockedViewers = !isModerator && MeetingStatus2x.getPermissions(liveMeeting.status).hideViewersAnnotation

      val routing = Routing.addMsgToClientRouting(MessageTypes.BROADCAST_TO_MEETING, meetingId, userId)
      val envelope = BbbCoreEnvelope(SendWhiteboardStrokeEvtMsg.NAME, routing)
      val header = BbbClientMsgHeader(SendWhiteboardStrokeEvtMsg.NAME, meetingId, userId)
      val event = SendWhiteboardStrokeEvtMsg(header, SendWhiteboardStrokeEvtMsgBody(pageId, hiddenForLockedViewers, stroke))
      bus.outGW.send(BbbCommonEnvCoreMsg(envelope, event))
    }
  }
}
