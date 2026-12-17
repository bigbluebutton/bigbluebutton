package org.bigbluebutton.core2.message.handlers

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.{ FeatureCheck, PermissionCheck, RightsManagementTrait }
import org.bigbluebutton.core.apps.users.{ ChangeUserRaiseHandReqMsgHdlr, SetRecordingStatusCmdMsgHdlr }
import org.bigbluebutton.core.db.MeetingDAO
import org.bigbluebutton.core.running.{ MeetingActor, OutMsgRouter }
import org.bigbluebutton.core2.MeetingStatus2x

/**
 * Changes the room config. Reached only from ApplyRoomModeCmdMsgHdlr, so every change
 * comes with the RoomConfiguredEvtMsg that webhooks and the recording read; no command
 * of its own comes from Redis.
 */
trait UpdateRoomConfigCmdMsgHdlr extends RightsManagementTrait {
  this: MeetingActor =>

  val outGW: OutMsgRouter

  def handleUpdateRoomConfigCmdMsg(msg: UpdateRoomConfigCmdMsg): Unit = {
    val meetingId = liveMeeting.props.meetingProp.intId

    // The room config belongs to the room modes: a room created without them keeps
    // its features as the create left them. preFlight takes the room modes away too.
    val disabledFeatures = liveMeeting.props.meetingProp.disabledFeatures
    if (disabledFeatures.contains("roomModes") || disabledFeatures.contains("preFlight")) {
      val reason = "Room modes are disabled for this meeting."
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, outGW, liveMeeting)
    } else if (permissionFailed(PermissionCheck.MOD_LEVEL, PermissionCheck.VIEWER_LEVEL, liveMeeting.users2x, msg.header.userId) || liveMeeting.props.meetingProp.isBreakout) {
      val reason = "No permission to change the room config."
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, outGW, liveMeeting)
    } else if (msg.body.changes.isEmpty || !msg.body.changes.keys.forall(RoomConfig.Keys.contains)) {
      // bbb-graphql-actions refuses these before the apply reaches Redis.
      log.warning("Ignoring invalid room config. meetingId={} userId={} changes={}", meetingId, msg.header.userId, msg.body.changes)
    } else {
      val previous = MeetingStatus2x.roomConfig(liveMeeting.status)
      val roomConfig = previous.merge(msg.body.changes)

      if (roomConfig != previous) {
        MeetingStatus2x.setRoomConfig(liveMeeting.status, roomConfig)
        MeetingDAO.updateRoomConfig(meetingId, roomConfig)

        if (previous.raiseHand && !roomConfig.raiseHand) {
          ChangeUserRaiseHandReqMsgHdlr.lowerAllHands(liveMeeting, outGW)
        }

        // Nothing more is recorded once moderators lose start and stop: a running
        // recording stops as a moderator's stop would. A recording the create locked
        // (allowStartStopRecording=false) keeps running, as no moderator could stop it.
        val couldStartStop = liveMeeting.props.recordProp.allowStartStopRecording && previous.allowStartStopRecording
        if (couldStartStop && !FeatureCheck.canStartStopRecording(liveMeeting) &&
          MeetingStatus2x.isRecording(liveMeeting.status)) {
          state = SetRecordingStatusCmdMsgHdlr.stopRecording(liveMeeting, outGW, state, msg.body.setBy)
        }

        val routing = Routing.addMsgToClientRouting(MessageTypes.BROADCAST_TO_MEETING, meetingId, msg.header.userId)
        val envelope = BbbCoreEnvelope(RoomConfigUpdatedEvtMsg.NAME, routing)
        val header = BbbClientMsgHeader(RoomConfigUpdatedEvtMsg.NAME, meetingId, msg.header.userId)
        val body = RoomConfigUpdatedEvtMsgBody(roomConfig, msg.body.setBy)
        outGW.send(BbbCommonEnvCoreMsg(envelope, RoomConfigUpdatedEvtMsg(header, body)))
      }
    }
  }
}
