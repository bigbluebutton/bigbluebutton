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

  "chat send derivation" should "let a moderator member lift private locks and disabled private chat" in {
    assert(GroupChatApp.deriveChatSend(true, true, false, true, true, false, true, true, false, false, true) == GroupChatApp.Allowed)
  }

  it should "refuse a locked viewer when private chat is disabled and no moderator participates" in {
    assert(GroupChatApp.deriveChatSend(true, true, false, true, false, false, false, true, false, false, true) == GroupChatApp.Refused)
  }

  it should "ignore permission locks when permission checking is disabled" in {
    assert(GroupChatApp.deriveChatSend(true, true, false, true, false, false, false, true, false, false, false) == GroupChatApp.Allowed)
  }

  it should "distinguish a permission refusal from ejection of a non-member" in {
    assert(GroupChatApp.deriveChatSend(true, true, false, true, false, false, false, true, false, false, true) == GroupChatApp.Refused)
    assert(GroupChatApp.deriveChatSend(true, false, false, false, false, false, false, false, false, false, true) == GroupChatApp.NotParticipant)
  }
}
