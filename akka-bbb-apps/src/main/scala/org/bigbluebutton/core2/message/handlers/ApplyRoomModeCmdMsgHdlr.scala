package org.bigbluebutton.core2.message.handlers

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.{ PermissionCheck, RightsManagementTrait }
import org.bigbluebutton.core.db.NotificationDAO
import org.bigbluebutton.core.running.{ MeetingActor, OutMsgRouter }
import org.bigbluebutton.core2.MeetingStatus2x
import org.bigbluebutton.core2.message.senders.MsgBuilder

/**
 * Applies a room mode and the settings it changes in one message of this actor, so a
 * closed tab cannot leave the room half set. Of two claims on a room with no mode, only
 * the first lands.
 *
 * Each setting runs through its own handler, checks and events included, with
 * notify = false: the room gets one notice, only when the mode changes. A stopped
 * recording still tells the room, and the writers' limit still tells the moderator.
 */
trait ApplyRoomModeCmdMsgHdlr extends RightsManagementTrait {
  this: MeetingActor =>

  val outGW: OutMsgRouter

  def handleApplyRoomModeCmdMsg(msg: ApplyRoomModeCmdMsg): Unit = {
    val meetingId = liveMeeting.props.meetingProp.intId
    val userId = msg.header.userId
    val body = msg.body

    val disabledFeatures = liveMeeting.props.meetingProp.disabledFeatures
    if (disabledFeatures.contains("roomModes") || disabledFeatures.contains("preFlight")) {
      val reason = "Room modes are disabled for this meeting."
      PermissionCheck.ejectUserForFailedPermission(meetingId, userId, reason, outGW, liveMeeting)
    } else if (permissionFailed(PermissionCheck.MOD_LEVEL, PermissionCheck.VIEWER_LEVEL, liveMeeting.users2x, userId) || liveMeeting.props.meetingProp.isBreakout) {
      val reason = "No permission to apply a room mode."
      PermissionCheck.ejectUserForFailedPermission(meetingId, userId, reason, outGW, liveMeeting)
    } else if (!SetRoomModeCmdMsgHdlr.isValidRoomMode(body.roomMode) ||
      body.expectedRoomMode.exists(mode => mode.nonEmpty && !SetRoomModeCmdMsgHdlr.isValidRoomMode(mode)) ||
      body.roomConfig.exists(changes => !changes.keys.forall(RoomConfig.Keys.contains))) {
      // bbb-graphql-actions refuses these before they reach Redis.
      log.warning("Ignoring invalid room mode apply. meetingId={} userId={} roomMode={}", meetingId, userId, body.roomMode)
    } else if (body.expectedRoomMode.exists(_ != MeetingStatus2x.roomMode(liveMeeting.status))) {
      // Another moderator's mode landed first: nothing of this one is applied.
      val current = MeetingStatus2x.roomMode(liveMeeting.status)
      log.info("Room mode claim lost. meetingId={} userId={} roomMode={} current={}", meetingId, userId, body.roomMode, current)
      // The same mode won: the moderator is told it is in use, not that theirs was left out.
      val (messageId, description) =
        if (current == body.roomMode) ("app.preFlight.roomMode.notAppliedModeInUse", "Notification when another moderator set the same room mode first")
        else ("app.preFlight.roomMode.notAppliedModeSet", "Notification when another moderator set the room mode first")
      outGW.send(MsgBuilder.buildNotifyUserInMeetingEvtMsg(
        userId,
        meetingId,
        "info",
        "settings",
        messageId,
        description,
        Map()
      ))
    } else {
      def header(name: String) = BbbClientMsgHeader(name, meetingId, userId)
      val previousMode = MeetingStatus2x.roomMode(liveMeeting.status)

      // The mode goes last, so its RoomConfiguredEvtMsg reports every setting in place.
      body.lockSettings.foreach { lock =>
        // The sender's copy of the other locks can be behind: they come from the room.
        val current = MeetingStatus2x.getPermissions(liveMeeting.status)
        val lockBody = ChangeLockSettingsInMeetingCmdMsgBody(
          disableCam = lock.disableCam.getOrElse(current.disableCam),
          disableMic = lock.disableMic.getOrElse(current.disableMic),
          disablePrivChat = lock.disablePrivChat.getOrElse(current.disablePrivChat),
          disablePubChat = lock.disablePubChat.getOrElse(current.disablePubChat),
          disableNotes = lock.disableNotes.getOrElse(current.disableNotes),
          hideUserList = lock.hideUserList.getOrElse(current.hideUserList),
          lockOnJoin = lock.lockOnJoin.getOrElse(current.lockOnJoin),
          lockOnJoinConfigurable = lock.lockOnJoinConfigurable.getOrElse(current.lockOnJoinConfigurable),
          hideViewersCursor = lock.hideViewersCursor.getOrElse(current.hideViewersCursor),
          hideViewersAnnotation = lock.hideViewersAnnotation.getOrElse(current.hideViewersAnnotation),
          presenterPolicy = lock.presenterPolicy.getOrElse(current.presenterPolicy),
          setBy = body.setBy
        )
        handleSetLockSettings(ChangeLockSettingsInMeetingCmdMsg(header(ChangeLockSettingsInMeetingCmdMsg.NAME), lockBody), notify = false)
      }
      body.webcamsOnlyForModerator.foreach { webcamsOnlyForModerator =>
        val webcamsBody = UpdateWebcamsOnlyForModeratorCmdMsgBody(webcamsOnlyForModerator, body.setBy)
        webcamApp2x.handle(UpdateWebcamsOnlyForModeratorCmdMsg(header(UpdateWebcamsOnlyForModeratorCmdMsg.NAME), webcamsBody), liveMeeting, msgBus, notify = false)
      }
      body.guestPolicy.foreach { policy =>
        handleSetGuestPolicyMsg(SetGuestPolicyCmdMsg(header(SetGuestPolicyCmdMsg.NAME), SetGuestPolicyCmdMsgBody(policy, body.setBy)), notify = false)
      }
      body.muteOnStart.foreach { mute =>
        handleMuteMeetingCmdMsg(MuteMeetingCmdMsg(header(MuteMeetingCmdMsg.NAME), MuteMeetingCmdMsgBody(body.setBy, mute)), notify = false)
      }
      body.multiUserWhiteboard.foreach { whiteboardWriteAccess =>
        val whiteboardBody = SetUserWhiteboardWriteAccessReqMsgBody(Vector(), allUsers = true, whiteboardWriteAccess)
        usersApp.handleSetUserWhiteboardWriteAccessReqMsg(SetUserWhiteboardWriteAccessReqMsg(header(SetUserWhiteboardWriteAccessReqMsg.NAME), whiteboardBody), notify = false)
      }
      // Its own notice, that a running recording was stopped, is kept: it reports what
      // happened to the recording, not a setting.
      body.roomConfig.filter(_.nonEmpty).foreach { changes =>
        handleUpdateRoomConfigCmdMsg(UpdateRoomConfigCmdMsg(header(UpdateRoomConfigCmdMsg.NAME), UpdateRoomConfigCmdMsgBody(changes, body.setBy)))
      }
      handleSetRoomModeCmdMsg(SetRoomModeCmdMsg(header(SetRoomModeCmdMsg.NAME), SetRoomModeCmdMsgBody(body.roomMode, body.setBy)))

      // Sent after every event of the apply, and only when the mode changed: edits to the mode
      // in place come with no notice. The client shows the mode's name for its id.
      if (previousMode != body.roomMode) {
        val notifyEvent = MsgBuilder.buildNotifyAllInMeetingEvtMsg(
          meetingId,
          "info",
          "settings",
          "app.settings.roomMode.changed",
          "Notification when a room mode is applied",
          Map("0" -> body.roomMode)
        )
        outGW.send(notifyEvent)
        NotificationDAO.insert(notifyEvent)
      }
    }
  }
}
