package org.bigbluebutton.core.util

object ReactionEmojiUtil {
  // "user_reaction"."reactionEmoji" is varchar(25)
  private val MaxReactionEmojiLength = 25

  // Same contract as bbb-graphql-actions' EMOJI_REGEX: a single emoji, or a zero-width-joiner sequence of emojis.
  // The last alternative accepts emojis newer than the JVM's Unicode tables, which bbb-graphql-actions already accepts.
  private val EmojiPart =
    """(?:\p{IsEmoji_Presentation}|\p{IsExtended_Pictographic}\x{FE0F}|\p{IsEmoji_Modifier_Base}|[\x{1F1E6}-\x{1F1FF}]{2}|[0-9#*]\x{FE0F}?\x{20E3}|[\x{1F000}-\x{1FAFF}&&\p{Cn}])"""
  private val ReactionEmojiPattern = s"""$EmojiPart(?:\\x{200D}$EmojiPart)*""".r

  def isValidReactionEmoji(reactionEmoji: String): Boolean = reactionEmoji match {
    case null => false
    case "none" => true
    case r if r.codePointCount(0, r.length) > MaxReactionEmojiLength => false
    case r => ReactionEmojiPattern.pattern.matcher(r).matches()
  }
}
