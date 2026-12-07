package org.bigbluebutton.core.apps.groupchats

import org.scalatest.flatspec.AnyFlatSpec

class CanSendToChatSpec extends AnyFlatSpec {
  "chat send authorization" should "preserve public and private permission semantics" in {
    assert(GroupChatApp.decideChatSend(false, true, false, false, false, false, false) == GroupChatApp.Allowed)
    assert(GroupChatApp.decideChatSend(false, true, true, false, false, false, false) == GroupChatApp.Refused)
    assert(GroupChatApp.decideChatSend(false, true, false, false, false, true, false) == GroupChatApp.Refused)
    assert(GroupChatApp.decideChatSend(false, true, false, false, false, false, true) == GroupChatApp.Refused)
    assert(GroupChatApp.decideChatSend(true, false, false, false, false, false, false) == GroupChatApp.NotParticipant)
    assert(GroupChatApp.decideChatSend(true, true, false, true, false, false, false) == GroupChatApp.Refused)
    assert(GroupChatApp.decideChatSend(true, true, false, true, true, false, false) == GroupChatApp.Allowed)
  }
}
