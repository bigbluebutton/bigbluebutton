/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 *
 * Copyright (c) 2017 BigBlueButton Inc. and by respective authors (see below).
 *
 * This program is free software; you can redistribute it and/or modify it under the
 * terms of the GNU Lesser General Public License as published by the Free Software
 * Foundation; either version 3.0 of the License, or (at your option) any later
 * version.
 *
 * BigBlueButton is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
 * PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License along
 * with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.
 *
 */

package org.bigbluebutton.core.record.events

class PublicChatRecordEvent extends AbstractChatRecordEvent {
  import PublicChatRecordEvent._

  setEvent("PublicChatEvent")

  def setSenderId(senderId: String) {
    eventMap.put(SENDERID, senderId)
  }

  final def setMessageId(messageId: String) {
    eventMap.put(MESSAGE_ID, messageId)
  }

  def setSenderRole(senderRole: String): Unit = {
    eventMap.put(SENDER_ROLE, senderRole)
  }

  def setChatEmphasizedText(chatEmphasizedText: Boolean): Unit = {
    eventMap.put(CHAT_EMPHASIZED_TEXT, chatEmphasizedText.toString)
  }

  def setMessage(message: String) {
    eventMap.put(MESSAGE, message)
  }

  def setAttachments(attachments: String) {
    eventMap.put(ATTACHMENTS, attachments)
  }

  def setReplyToMessageId(replyToMessageId: String) {
    eventMap.put(REPLY_TO_MESSAGEID, replyToMessageId)
  }
}

object PublicChatRecordEvent {
  private final val SENDERID = "senderId"
  private final val MESSAGE = "message"
  private final val ATTACHMENTS = "attachments"
  private final val SENDER_ROLE = "senderRole"
  private final val MESSAGE_ID = "messageId"
  private final val CHAT_EMPHASIZED_TEXT = "chatEmphasizedText"
  private final val REPLY_TO_MESSAGEID = "replyToMessageId"
}
