package org.bigbluebutton.core.apps.groupchats

import org.bigbluebutton.ClientSettings.{ getConfigPropertyValueByPathAsBooleanOrElse, getConfigPropertyValueByPathAsIntOrElse }
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.PermissionCheck
import org.bigbluebutton.core.apps.plugin.PluginHdlrHelpers.checkPermission
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.PluginModel.{ ServerCommands, getPluginManifestContentByName }
import org.bigbluebutton.core.running.{ HandlerHelpers, LiveMeeting }
import org.bigbluebutton.core.models.{ GroupChatMessage, PluginModel, Roles, UserState, Users2x }
import org.bigbluebutton.core.apps.fileupload.FileUploadSurfaces

trait SendGroupChatMessageMsgHdlr extends HandlerHelpers {
  this: GroupChatHdlrs =>

  import SendGroupChatMessageMsgHdlr.isCustomFlagSet

  def handle(msg: SendGroupChatMessageMsg, state: MeetingState2x,
             liveMeeting: LiveMeeting, bus: MessageBus): MeetingState2x = {

    def determineMessageType(metadata: Map[String, Any]): String = {
      if (metadata.contains("pluginName")) {
        GroupChatMessageType.PLUGIN
      } else {
        GroupChatMessageType.DEFAULT
      }
    }

    val minMsgLen = getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.chat.min_message_length", 1)
    val maxMsgLen = getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.chat.max_message_length", 5000)
    val maxAttachments = ChatAttachment.maxAttachmentsOrDefault(
      getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.chat.maxAttachmentsPerMessage", 10)
    )
    val maxFileSizeKb = getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.fileUpload.maxFileSizeKb", 5120)
    val enabledGroups =
      (if (FileUploadSurfaces.isGroupEnabled("chat", "image", liveMeeting)) Set("image") else Set.empty[String]) ++
        (if (FileUploadSurfaces.isGroupEnabled("chat", "file", liveMeeting)) Set("file") else Set.empty[String])
    val attachmentValidation = ChatAttachment.validate(
      msg.body.msg.metadata,
      liveMeeting.props.meetingProp.intId,
      enabledGroups,
      maxFileSizeKb.toLong * 1024L,
      maxAttachments
    )
    val incomingMessage = msg.body.msg.copy(metadata = attachmentValidation.metadata)
    val msgLen = incomingMessage.message.length

    val invalidAttachmentOnlyMessage = attachmentValidation.hadAttachments &&
      attachmentValidation.attachments.isEmpty && msgLen == 0

    if (invalidAttachmentOnlyMessage ||
        (ChatAttachment.minLengthApplies(attachmentValidation.attachments) && msgLen < minMsgLen) ||
        msgLen > maxMsgLen) {
      if (invalidAttachmentOnlyMessage) {
        log.warning(
          s"Ignoring chat message from user ${msg.header.userId} in meeting ${liveMeeting.props.meetingProp.intId}: it has no text and none of its attachments is valid"
        )
      } else {
        log.warning(
          s"Ignoring chat message from user ${msg.header.userId} in meeting ${liveMeeting.props.meetingProp.intId}: message length $msgLen out of bounds [$minMsgLen, $maxMsgLen]"
        )
      }
      state
    } else {
      if (attachmentValidation.hadAttachments && attachmentValidation.attachments.isEmpty) {
        log.warning(
          s"Removing invalid chat attachments from user ${msg.header.userId} in meeting ${liveMeeting.props.meetingProp.intId}"
        )
      }
      val replyChatMessageDisabled: Boolean = liveMeeting.props.meetingProp.disabledFeatures.contains("replyChatMessage")
      val sendCheck = for {
        user <- Users2x.findWithIntId(liveMeeting.users2x, msg.header.userId)
        chat <- state.groupChats.find(msg.body.chatId)
      } yield GroupChatApp.canSendToChat(user, chat, liveMeeting, applyPermissionCheck)

      if (sendCheck.contains(GroupChatApp.Allowed)) {
        val newState = for {
          userState <- Users2x.findWithIntId(liveMeeting.users2x, msg.header.userId)
          sender <- GroupChatApp.findGroupChatUser(msg.header.userId, liveMeeting.users2x)
          chat <- state.groupChats.find(msg.body.chatId)
        } yield {
          val chatIsPrivate = chat.access == GroupChatAccess.PRIVATE;

            val moderatorChatEmphasizedEnabled = getConfigPropertyValueByPathAsBooleanOrElse(
              liveMeeting.clientSettings,
              "public.chat.moderatorChatEmphasized",
              alternativeValue = true
            )

            val emphasizedText = moderatorChatEmphasizedEnabled &&
              !chatIsPrivate &&
              sender.role == Roles.MODERATOR_ROLE

            val messageType = determineMessageType(incomingMessage.metadata)
            val isPluginMessage = messageType == GroupChatMessageType.PLUGIN

            val groupChatMsgReceived = {
              if (replyChatMessageDisabled && incomingMessage.replyToMessageId != "") {
                incomingMessage.copy(replyToMessageId = "")
              } else {
                incomingMessage
              }
            }

            val allowedHtmlElements = getConfigPropertyValueByPathAsBooleanOrElse(liveMeeting.clientSettings, "public.chat.markdownImageAllowed", false)
            val gcMessageRaw = GroupChatApp.toGroupChatMessage(sender, groupChatMsgReceived, emphasizedText, messageType, allowedHtmlElements)

            // Mentions only make sense where there is a participant list to pick from, and
            // skipping private chats keeps their messages off the name matching entirely.
            val (mentionedHtml, mentionedUserIds) = if (chatIsPrivate) {
              (gcMessageRaw.messageAsHtml, List.empty[String])
            } else {
              GroupChatApp.applyMentions(
                gcMessageRaw.messageAsHtml,
                liveMeeting.users2x,
                GroupChatApp.parseRequestedMentions(gcMessageRaw.metadata)
              )
            }

            // The client asks for mentions, the server decides them: never persist either key
            // as it arrived.
            val baseMetadata = gcMessageRaw.metadata - "mentionedUserIds" - "mentions"
            val gcMessage = if (mentionedUserIds.nonEmpty) {
              val updatedMetadata = baseMetadata + ("mentionedUserIds" -> mentionedUserIds)
              gcMessageRaw.copy(messageAsHtml = mentionedHtml, metadata = updatedMetadata)
            } else {
              gcMessageRaw.copy(messageAsHtml = mentionedHtml, metadata = baseMetadata)
            }

            val allowSendPluginMessage =
              if (isPluginMessage) getAllowSendPluginMessage(liveMeeting.plugins, gcMessage, userState) else true

            if (allowSendPluginMessage) {
              val updatedGroupChat = GroupChatApp.addGroupChatMessage(liveMeeting.props.meetingProp.intId, chat, state.groupChats, gcMessage, messageType)

              val event = buildGroupChatMessageBroadcastEvtMsg(
                liveMeeting.props.meetingProp.intId,
                msg.header.userId, msg.body.chatId,
                chat.users.map(u => u.id), gcMessage
              )

              bus.outGW.send(event)

              state.update(updatedGroupChat)
            } else {
              val reason = f"Plugin message is not allowed for user with userId ${msg.header.userId}"
              PermissionCheck.ejectUserForFailedPermission(msg.header.meetingId, msg.header.userId, reason, bus.outGW, liveMeeting)
              state
            }
        }

        newState match {
          case Some(ns) => ns
          case None     => state
        }
      } else {
        if (sendCheck.contains(GroupChatApp.NotParticipant)) {
          val reason = "User isn't a participant of the chat"
          PermissionCheck.ejectUserForFailedPermission(msg.header.meetingId, msg.header.userId, reason, bus.outGW, liveMeeting)
        }
        state
      }
    }
  }

  private def getAllowSendPluginMessage(pluginInstance: PluginModel, chatMessage: GroupChatMessage, user: UserState): Boolean = {
    (for {
      rawPluginName <- chatMessage.metadata.get("pluginName")
      pluginName = rawPluginName.toString
      rawCustomValue <- chatMessage.metadata.get("custom")
      custom = isCustomFlagSet(rawCustomValue)
      // A generator, not a value binding: an unknown pluginName short-circuits to
      // the getOrElse(true) below instead of throwing. There is no manifest to
      // read a restriction from, so there is nothing to enforce - and the name is
      // caller controlled, so a bogus one must not be a failure path.
      plugin <- getPluginManifestContentByName(pluginInstance, pluginName)
    } yield {
      val isCustomPluginMessage = pluginName.nonEmpty && custom

      def checkServerCommandPermission(permissionList: Option[List[String]]): Boolean = {
        permissionList match {
          case Some(permissionList) => isRoleAllowedToSendMessage(permissionList, user)
          case None                 => true
        }
      }
      if (isCustomPluginMessage) {
        val customMessagePermissions = ServerCommands.getPluginPermissionForCustomMessage(plugin)
        checkServerCommandPermission(customMessagePermissions)
      } else true
    }).getOrElse(true)
  }

  private def isRoleAllowedToSendMessage(allowedRoles: List[String], user: UserState): Boolean = {
    checkPermission(user, allowedRoles).contains(true)
  }

}

object SendGroupChatMessageMsgHdlr {

  // The client decides a message is a custom plugin card with a JavaScript truthiness
  // test on `metadata.custom` (chat-message component). Accepting only the literal "true"
  // here would leave every other truthy value (1, "yes", {}, []) outside the role gate.
  //
  // Lives in the companion object, and not in the trait, so it can be exercised on its
  // own - the trait needs a LiveMeeting and a MessageBus to be instantiated at all.
  private[apps] def isCustomFlagSet(value: Any): Boolean = value match {
    case null       => false
    case b: Boolean => b
    case s: String  => s.nonEmpty
    case n: Number =>
      val d = n.doubleValue()
      d != 0.0d && !d.isNaN
    case _ => true
  }

}
