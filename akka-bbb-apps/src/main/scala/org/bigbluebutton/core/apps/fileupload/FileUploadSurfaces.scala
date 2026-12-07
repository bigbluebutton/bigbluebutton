package org.bigbluebutton.core.apps.fileupload

import org.bigbluebutton.ClientSettings.getConfigPropertyValueByPathAsBooleanOrElse
import org.bigbluebutton.core.apps.groupchats.GroupChatApp
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.{ Roles, Users2x }
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core2.MeetingStatus2x

case class FileUploadDecision(groups: Vector[String], errorCode: String)

object FileUploadFeature {
  def enabled(liveMeeting: LiveMeeting, setting: String, disabledFeature: String): Boolean =
    !liveMeeting.props.meetingProp.disabledFeatures.contains(disabledFeature) &&
      getConfigPropertyValueByPathAsBooleanOrElse(liveMeeting.clientSettings, setting, alternativeValue = false)
}

object FileUploadSurfaces {
  private[fileupload] def notesEnabled(configEnabled: Boolean, disabledFeatures: Vector[String]): Boolean =
    configEnabled && !disabledFeatures.contains("sharedNotes")

  def decide(surface: String, chatId: String, userId: String, state: MeetingState2x,
             liveMeeting: LiveMeeting, checkPermissions: Boolean): FileUploadDecision = {
    val user = Users2x.findWithIntId(liveMeeting.users2x, userId)
    val groups = surface match {
      case "chat" => Vector(
        ("image", FileUploadFeature.enabled(liveMeeting, "public.chat.imageAttachments.enabled", "chatImageAttachments")),
        ("file", FileUploadFeature.enabled(liveMeeting, "public.chat.fileAttachments.enabled", "chatFileAttachments"))
      ).collect { case (group, true) => group }
      case "whiteboard" => if (FileUploadFeature.enabled(liveMeeting, "public.whiteboard.insertImagesEnabled", "whiteboardInsertImages")) Vector("image") else Vector.empty
      case "sharedNotes" => if (FileUploadFeature.enabled(liveMeeting, "public.sharedNotes.insertImagesEnabled", "sharedNotesInsertImages")) Vector("image") else Vector.empty
      case _ => Vector.empty
    }
    if (groups.isEmpty) FileUploadDecision(Vector.empty, "surface_disabled")
    else {
      val allowed: Boolean = surface match {
        case "chat" => (for { u <- user; chat <- state.groupChats.find(chatId) } yield GroupChatApp.canSendToChat(u, chat, liveMeeting, checkPermissions) == GroupChatApp.Allowed).contains(true)
        case "whiteboard" => user.exists(u => u.presenter || u.whiteboardWriteAccess)
        case "sharedNotes" =>
          val enabled = notesEnabled(
            getConfigPropertyValueByPathAsBooleanOrElse(liveMeeting.clientSettings, "public.notes.enabled", alternativeValue = true),
            liveMeeting.props.meetingProp.disabledFeatures
          )
          enabled && user.exists(u => u.role == Roles.MODERATOR_ROLE || !u.locked || !MeetingStatus2x.getPermissions(liveMeeting.status).disableNotes)
        case _ => false
      }
      if (allowed) FileUploadDecision(groups, "") else FileUploadDecision(Vector.empty, "not_allowed")
    }
  }
}
