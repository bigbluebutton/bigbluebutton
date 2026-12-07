package org.bigbluebutton.core.apps.layout

import org.bigbluebutton.ClientSettings.{ getConfigPropertyValueByPath, getConfigPropertyValueByPathAsBooleanOrElse }
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.{ PermissionCheck, RightsManagementTrait }
import org.bigbluebutton.core.db.LayoutDAO
import org.bigbluebutton.core.models.Layouts
import org.bigbluebutton.core.running.{ MeetingActor, OutMsgRouter }

trait SetTilesPerPageReqMsgHdlr extends RightsManagementTrait {
  this: MeetingActor =>

  val outGW: OutMsgRouter

  def handleSetTilesPerPageReqMsg(msg: SetTilesPerPageReqMsg): Unit = {
    val meetingId = liveMeeting.props.meetingProp.intId

    if (liveMeeting.props.meetingProp.disabledFeatures.contains("layoutView") ||
      !getConfigPropertyValueByPathAsBooleanOrElse(liveMeeting.clientSettings, "public.layout.layoutViewEnabled", true)) {
      val reason = "Layout view is disabled for this meeting."
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, outGW, liveMeeting)
    } else if (permissionFailed(PermissionCheck.MOD_LEVEL, PermissionCheck.VIEWER_LEVEL, liveMeeting.users2x, msg.header.userId) &&
      permissionFailed(PermissionCheck.GUEST_LEVEL, PermissionCheck.PRESENTER_LEVEL, liveMeeting.users2x, msg.header.userId)) {
      val reason = "No permission to set tiles per page."
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, outGW, liveMeeting)
    } else {
      val maxPageSize = getMaxTilesPerPage
      val tilesPerPage = msg.body.tilesPerPage

      if (tilesPerPage < 1 || tilesPerPage > maxPageSize) {
        log.warning(
          "Ignoring tiles per page {} from user {} in meeting {}: outside 1..{}",
          tilesPerPage, msg.header.userId, meetingId, maxPageSize
        )
      } else {
        val changed = !Layouts.getTilesPerPage(liveMeeting.layouts).contains(tilesPerPage)
        Layouts.setTilesPerPage(liveMeeting.layouts, Some(tilesPerPage))
        LayoutDAO.insertOrUpdate(meetingId, liveMeeting.layouts)
        sendSetTilesPerPageEvtMsg(msg.header.userId)
        if (changed) {
          LayoutHdlrHelpers.notifyLayoutUpdate(msg.header.userId, liveMeeting, outGW)
        }
      }
    }
  }

  // The largest grid a client has: each client caps the value at its own grid size.
  private def getMaxTilesPerPage: Int = {
    val settings = liveMeeting.clientSettings
    val gridSizes = Seq("moderator", "viewer").flatMap { role =>
      intValue(getConfigPropertyValueByPath(settings, s"public.kurento.pagination.desktopGridSizes.$role"))
    }
    math.max(1, gridSizes.maxOption.getOrElse(48))
  }

  private def intValue(value: Option[Any]): Option[Int] = value match {
    case Some(n: Number) => Some(n.intValue)
    case _               => None
  }

  def sendSetTilesPerPageEvtMsg(fromUserId: String): Unit = {
    val routing = Routing.addMsgToClientRouting(MessageTypes.BROADCAST_TO_MEETING, liveMeeting.props.meetingProp.intId, fromUserId)
    val envelope = BbbCoreEnvelope(SetTilesPerPageEvtMsg.NAME, routing)
    val header = BbbClientMsgHeader(SetTilesPerPageEvtMsg.NAME, liveMeeting.props.meetingProp.intId, fromUserId)
    val body = SetTilesPerPageEvtMsgBody(Layouts.getTilesPerPage(liveMeeting.layouts).getOrElse(0), fromUserId)
    val event = SetTilesPerPageEvtMsg(header, body)

    outGW.send(BbbCommonEnvCoreMsg(envelope, event))
  }
}
