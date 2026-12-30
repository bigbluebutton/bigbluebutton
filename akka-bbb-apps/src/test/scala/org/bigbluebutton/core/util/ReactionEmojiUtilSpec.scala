package org.bigbluebutton.core.util

import org.scalatest.flatspec.AnyFlatSpec

// ReactionEmojiUtil follows the emoji contract of bbb-graphql-actions and the varchar(25) column.
class ReactionEmojiUtilSpec extends AnyFlatSpec {

  behavior of "ReactionEmojiUtil.isValidReactionEmoji"

  it should "accept the reactions the client offers and clearing the reaction" in {
    val valid = Seq("😃", "😐", "🙁", "👎", "👍", "👏", "none")
    valid.foreach(r => assert(ReactionEmojiUtil.isValidReactionEmoji(r), s"'$r' should be accepted"))
  }

  it should "accept the other emoji forms the actions handler accepts" in {
    // U+1FAE9 (face with bags under eyes) verifies that valid emoji newer than Java 21's Unicode tables pass.
    val valid = Seq("❤️", "1️⃣", "#️⃣", "🇧🇷", "☝", "✅", "🧑‍💻", "👨‍👩‍👧", "🏳️‍🌈", "™️", "\uD83E\uDEE9")
    valid.foreach(r => assert(ReactionEmojiUtil.isValidReactionEmoji(r), s"'$r' should be accepted"))
  }

  it should "reject anything that is not a single emoji" in {
    val invalid = Seq("", "a", "None", "😃😃", "👍 ", " 👍", "©", "‍", "<i>x</i>", "👍<i>", "&amp;", "😃\n")
    invalid.foreach(r => assert(!ReactionEmojiUtil.isValidReactionEmoji(r), s"'$r' should be rejected"))
    assert(!ReactionEmojiUtil.isValidReactionEmoji(null))
  }

  it should "reject a value longer than the database column" in {
    val longest = Seq.fill(13)("👍").mkString("‍")
    val onePastLimit = Seq.fill(12)("👍").mkString("‍") + "‍❤️"
    assert(longest.codePointCount(0, longest.length) == 25)
    assert(onePastLimit.codePointCount(0, onePastLimit.length) == 26)
    assert(ReactionEmojiUtil.isValidReactionEmoji(longest))
    assert(!ReactionEmojiUtil.isValidReactionEmoji(onePastLimit))
    assert(!ReactionEmojiUtil.isValidReactionEmoji(longest + "‍👍"))
  }
}
