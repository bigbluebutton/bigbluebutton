package org.bigbluebutton.core.apps.screenshare

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.layout.ScreenshareAsContenthdlrHelper
import org.bigbluebutton.core.apps.{ ExternalVideoModel, ScreenshareModel }
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.{ LayoutDAO, ScreenshareDAO }
import org.bigbluebutton.core.models.Layouts
import org.bigbluebutton.core.models.Users2x.{ findPresenter, isPresenter }
import org.bigbluebutton.core.running.LiveMeeting

trait ScreenshareRtmpBroadcastStartedVoiceConfEvtMsgHdlr {
  this: ScreenshareApp2x =>

  def handle(msg: ScreenshareRtmpBroadcastStartedVoiceConfEvtMsg, liveMeeting: LiveMeeting, bus: MessageBus): Unit = {
    def broadcastEvent(voiceConf: String, screenshareConf: String, userId: String, stream: String, vidWidth: Int, vidHeight: Int,
                       timestamp: String, hasAudio: Boolean, contentType: String): BbbCommonEnvCoreMsg = {

      val routing = Routing.addMsgToClientRouting(
        MessageTypes.BROADCAST_TO_MEETING,
        liveMeeting.props.meetingProp.intId, "not-used"
      )
      val envelope = BbbCoreEnvelope(ScreenshareRtmpBroadcastStartedEvtMsg.NAME, routing)
      val header = BbbClientMsgHeader(
        ScreenshareRtmpBroadcastStartedEvtMsg.NAME,
        liveMeeting.props.meetingProp.intId, "not-used"
      )

      val body = ScreenshareRtmpBroadcastStartedEvtMsgBody(voiceConf, screenshareConf, userId,
        stream, vidWidth, vidHeight, timestamp, hasAudio, contentType)
      val event = ScreenshareRtmpBroadcastStartedEvtMsg(header, body)
      BbbCommonEnvCoreMsg(envelope, event)
    }

    log.info("handleScreenshareRTMPBroadcastStartedRequest: isBroadcastingRTMP=" +
      ScreenshareModel.isBroadcastingRTMP(liveMeeting.screenshareModel) +
      " URL:" + ScreenshareModel.getRTMPBroadcastingUrl(liveMeeting.screenshareModel))

    if (msg.body.contentType == "camera" && liveMeeting.props.meetingProp.disabledFeatures.contains("cameraAsContent")) {
      log.error(
        "Camera as a content is disabled for meeting {}, meetingID = {}",
        liveMeeting.props.meetingProp.name, liveMeeting.props.meetingProp.intId
      )
    } else if (msg.body.contentType == "screenshare" && liveMeeting.props.meetingProp.disabledFeatures.contains("screenshare")) {
      val meetingId = liveMeeting.props.meetingProp.intId
      log.error("Screen sharing is disabled for this meeting, meetingID = {}", meetingId)
    } else {
      val screenshareModel = liveMeeting.screenshareModel
      // The same presenter can switch sources before the old stop arrives.
      // Checking start times keeps an older event from replacing the active broadcast.
      val canReplaceActiveBroadcast = ScreenshareModel.isBroadcastingRTMP(screenshareModel) &&
        ScreenshareModel.getUserId(screenshareModel) == msg.body.userId && isPresenter(msg.body.userId, liveMeeting.users2x) &&
        ScreenshareModel.getContentType(screenshareModel) != msg.body.contentType &&
        msg.body.stream.nonEmpty && msg.body.stream != ScreenshareModel.getRTMPBroadcastingUrl(screenshareModel) &&
        msg.body.timestamp.toLongOption.exists { incomingTimestamp =>
          ScreenshareModel.getTimestamp(screenshareModel).toLongOption.exists(activeTimestamp => activeTimestamp <= incomingTimestamp)
        }
      if (canReplaceActiveBroadcast) ScreenshareApp2x.broadcastStopped(bus.outGW, liveMeeting)

      if (!ScreenshareModel.isBroadcastingRTMP(liveMeeting.screenshareModel)) {
        // Stop external video if it's running
        ExternalVideoModel.stop(bus.outGW, liveMeeting)

        ScreenshareModel.setRTMPBroadcastingUrl(liveMeeting.screenshareModel, msg.body.stream)
        ScreenshareModel.broadcastingRTMPStarted(liveMeeting.screenshareModel)
        ScreenshareModel.setScreenshareVideoWidth(liveMeeting.screenshareModel, msg.body.vidWidth)
        ScreenshareModel.setScreenshareVideoHeight(liveMeeting.screenshareModel, msg.body.vidHeight)
        ScreenshareModel.setVoiceConf(liveMeeting.screenshareModel, msg.body.voiceConf)
        ScreenshareModel.setScreenshareConf(liveMeeting.screenshareModel, msg.body.screenshareConf)
        ScreenshareModel.setTimestamp(liveMeeting.screenshareModel, msg.body.timestamp)
        ScreenshareModel.setHasAudio(liveMeeting.screenshareModel, msg.body.hasAudio)
        ScreenshareModel.setContentType(liveMeeting.screenshareModel, msg.body.contentType)
        ScreenshareModel.setUserId(liveMeeting.screenshareModel, msg.body.userId)

        log.info("START broadcast ALLOWED when isBroadcastingRTMP=false")

        ScreenshareDAO.insert(liveMeeting.props.meetingProp.intId, liveMeeting.screenshareModel)
        if (!Layouts.getScreenshareAsContent(liveMeeting.layouts)) {
          Layouts.setScreenshareAsContent(liveMeeting.layouts, true)
          LayoutDAO.insertOrUpdate(liveMeeting.props.meetingProp.intId, liveMeeting.layouts)
          for {
            presenter <- findPresenter(liveMeeting.users2x)
          } yield {
            ScreenshareAsContenthdlrHelper.sendSetScreenshareAsContentEvtMsg(presenter.intId, liveMeeting, bus.outGW)
          }
        }

        // Notify viewers in the meeting that there's an rtmp stream to view
        val msgEvent = broadcastEvent(msg.body.voiceConf, msg.body.screenshareConf, msg.body.userId, msg.body.stream,
          msg.body.vidWidth, msg.body.vidHeight, msg.body.timestamp, msg.body.hasAudio, msg.body.contentType)
        bus.outGW.send(msgEvent)
      } else {
        log.info("START broadcast NOT ALLOWED when isBroadcastingRTMP=true")
      }
    }
  }

}
