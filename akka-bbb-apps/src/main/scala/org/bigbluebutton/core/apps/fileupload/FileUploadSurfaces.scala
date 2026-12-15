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
    enabledFor(
      getConfigPropertyValueByPathAsBooleanOrElse(
        liveMeeting.clientSettings,
        setting,
        alternativeValue = false
      ),
      liveMeeting.props.meetingProp.disabledFeatures,
      disabledFeature
    )

  private[fileupload] def enabledFor(settingEnabled: Boolean, disabledFeatures: Vector[String], disabledFeature: String): Boolean =
    settingEnabled && !disabledFeatures.contains(disabledFeature)
}

object FileUploadSurfaces {
  private case class Surface(
      groups: Vector[(String, Vector[(String, String)])],
      allowed: (String, String, MeetingState2x, LiveMeeting, Boolean) => Boolean
  )

  private[fileupload] def groupEnabled(requirements: Vector[(Boolean, String)], disabledFeatures: Vector[String]): Boolean =
    requirements.nonEmpty && requirements.forall { case (settingEnabled, disabledFeature) =>
      FileUploadFeature.enabledFor(settingEnabled, disabledFeatures, disabledFeature)
    }

  private[fileupload] def whiteboardAllowed(presenter: Boolean, whiteboardWriteAccess: Boolean): Boolean =
    presenter || whiteboardWriteAccess

  private[fileupload] def notesAllowed(
      notesEnabled: Boolean,
      isModerator: Boolean,
      locked: Boolean,
      disableNotes: Boolean
  ): Boolean = notesEnabled && (isModerator || !locked || !disableNotes)

  private[fileupload] def chatAllowed(check: GroupChatApp.ChatSendCheck): Boolean =
    check == GroupChatApp.Allowed

  private val surfaces = Map(
    "chat" -> Surface(
      Vector(
        "image" -> Vector("public.chat.imageAttachments.enabled" -> "chatImageAttachments"),
        "file" -> Vector("public.chat.fileAttachments.enabled" -> "chatFileAttachments")
      ),
      (chatId, userId, state, liveMeeting, checkPermissions) =>
        (for {
          user <- Users2x.findWithIntId(liveMeeting.users2x, userId)
          chat <- state.groupChats.find(chatId)
        } yield chatAllowed(GroupChatApp.canSendToChat(user, chat, liveMeeting, checkPermissions))).contains(true)
    ),
    "whiteboard" -> Surface(
      Vector("image" -> Vector("public.whiteboard.insertImagesEnabled" -> "whiteboardInsertImages")),
      (_, userId, _, liveMeeting, _) =>
        Users2x.findWithIntId(liveMeeting.users2x, userId)
          .exists(user => whiteboardAllowed(user.presenter, user.whiteboardWriteAccess))
    ),
    "sharedNotes" -> Surface(
      Vector("image" -> Vector("public.sharedNotes.insertImagesEnabled" -> "sharedNotesInsertImages")),
      (_, userId, _, liveMeeting, _) => {
        val enabled = getConfigPropertyValueByPathAsBooleanOrElse(
          liveMeeting.clientSettings,
          "public.notes.enabled",
          alternativeValue = true
        ) && !liveMeeting.props.meetingProp.disabledFeatures.contains("sharedNotes")
        Users2x.findWithIntId(liveMeeting.users2x, userId).exists(user => notesAllowed(
          enabled,
          user.role == Roles.MODERATOR_ROLE,
          user.locked,
          MeetingStatus2x.getPermissions(liveMeeting.status).disableNotes
        ))
      }
    )
  )

  private[fileupload] def groupRequirements(surface: String, group: String): Vector[(String, String)] =
    surfaces.get(surface).flatMap(_.groups.find(_._1 == group).map(_._2)).getOrElse(Vector.empty)

  private[fileupload] def enabledGroups(
      surface: String,
      settingValues: Map[String, Boolean],
      disabledFeatures: Vector[String]
  ): Vector[String] = surfaces.get(surface).toVector.flatMap(_.groups).collect {
    case (group, requirements) if groupEnabled(
      requirements.map { case (setting, disabled) => settingValues.getOrElse(setting, false) -> disabled },
      disabledFeatures
    ) => group
  }

  private[fileupload] def decideEnabledGroups(groups: Vector[String], allowed: => Boolean): FileUploadDecision = {
    if (groups.isEmpty) FileUploadDecision(Vector.empty, "surface_disabled")
    else if (allowed) FileUploadDecision(groups, "")
    else FileUploadDecision(Vector.empty, "not_allowed")
  }

  def isGroupEnabled(surface: String, group: String, liveMeeting: LiveMeeting): Boolean = {
    val requirements = groupRequirements(surface, group)
    val settingValues = requirements.map { case (setting, _) =>
      setting -> getConfigPropertyValueByPathAsBooleanOrElse(
        liveMeeting.clientSettings,
        setting,
        alternativeValue = false
      )
    }.toMap
    enabledGroups(surface, settingValues, liveMeeting.props.meetingProp.disabledFeatures).contains(group)
  }

  def decide(surface: String, chatId: String, userId: String, state: MeetingState2x,
             liveMeeting: LiveMeeting, checkPermissions: Boolean): FileUploadDecision = {
    val definition = surfaces.get(surface)
    val groups = definition.toVector.flatMap(_.groups.map(_._1)).filter(group => isGroupEnabled(surface, group, liveMeeting))
    decideEnabledGroups(
      groups,
      definition.exists(_.allowed(chatId, userId, state, liveMeeting, checkPermissions))
    )
  }
}
