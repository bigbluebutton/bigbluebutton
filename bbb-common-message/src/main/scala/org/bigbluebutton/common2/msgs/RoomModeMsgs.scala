package org.bigbluebutton.common2.msgs

import org.bigbluebutton.common2.domain.{ DefaultProps, LockSettingsProps }

/**
 * Sets what the room is set up as (e.g. "class"). An empty roomMode means the room is not
 * configured. Clients send ApplyRoomModeCmdMsg, whose handler goes through this one.
 */
object SetRoomModeCmdMsg { val NAME = "SetRoomModeCmdMsg" }
case class SetRoomModeCmdMsg(
    header: BbbClientMsgHeader,
    body:   SetRoomModeCmdMsgBody
) extends StandardMsg
case class SetRoomModeCmdMsgBody(roomMode: String, setBy: String)

/**
 * Message sent to all clients that the room mode has been changed.
 */
object RoomModeChangedEvtMsg { val NAME = "RoomModeChangedEvtMsg" }
case class RoomModeChangedEvtMsg(
    header: BbbClientMsgHeader,
    body:   RoomModeChangedEvtMsgBody
) extends BbbCoreMsg
case class RoomModeChangedEvtMsgBody(roomMode: String, setBy: String)

/**
 * Message from a moderator to apply a room mode and every setting it changes as one
 * change of the room. With expectedRoomMode, it lands only while the room still has
 * that mode; "" claims a room that has none. A setting sent as null is left as it is.
 */
object ApplyRoomModeCmdMsg { val NAME = "ApplyRoomModeCmdMsg" }
case class ApplyRoomModeCmdMsg(
    header: BbbClientMsgHeader,
    body:   ApplyRoomModeCmdMsgBody
) extends StandardMsg
case class ApplyRoomModeCmdMsgBody(
    roomMode:                String,
    expectedRoomMode:        Option[String],
    lockSettings:            Option[ApplyRoomModeLockSettings],
    webcamsOnlyForModerator: Option[Boolean],
    guestPolicy:             Option[String],
    muteOnStart:             Option[Boolean],
    multiUserWhiteboard:     Option[Boolean],
    roomConfig:              Option[Map[String, Boolean]],
    setBy:                   String
)
// Named as in ChangeLockSettingsInMeetingCmdMsgBody, which they are applied through. A lock
// sent as null stays as the room has it.
case class ApplyRoomModeLockSettings(
    disableCam:             Option[Boolean],
    disableMic:             Option[Boolean],
    disablePrivChat:        Option[Boolean],
    disablePubChat:         Option[Boolean],
    disableNotes:           Option[Boolean],
    hideUserList:           Option[Boolean],
    lockOnJoin:             Option[Boolean],
    lockOnJoinConfigurable: Option[Boolean],
    hideViewersCursor:      Option[Boolean],
    hideViewersAnnotation:  Option[Boolean],
    presenterPolicy:        Option[String]
)

/**
 * The settings a room mode controls, shaped like the room's base (the values it was
 * created with, meeting.roomBaseSettings), so the two can be compared field by field.
 */
case class RoomModeSettings(
    lockSettings:  LockSettingsProps,
    usersPolicies: RoomModeUsersPolicies,
    voiceSettings: RoomModeVoiceSettings,
    roomConfig:    RoomConfig
)
case class RoomModeUsersPolicies(webcamsOnlyForModerator: Boolean, guestPolicy: String, multiUserWhiteboardEnabled: Boolean)
case class RoomModeVoiceSettings(muteOnStart: Boolean)

object RoomModeSettings {
  def fromProps(props: DefaultProps): RoomModeSettings =
    RoomModeSettings(
      props.lockSettingsProps,
      RoomModeUsersPolicies(
        props.usersProp.webcamsOnlyForModerator,
        props.usersProp.guestPolicy,
        props.usersProp.multiUserWhiteboardEnabled
      ),
      RoomModeVoiceSettings(props.voiceProp.muteOnStart),
      RoomConfig()
    )
}

/**
 * The features a moderator can turn off and back on during the session, on top of
 * what the create turned off. True means allowed: it never turns on a feature in the
 * create's disabledFeatures. Each feature is named after its disabledFeatures value;
 * allowStartStopRecording, named after the create parameter, only narrows the create's
 * record and allowStartStopRecording. Every field is always written, so a reader never
 * keeps a stale value.
 */
case class RoomConfig(
    virtualBackgrounds: Boolean = true,
    userReactions:      Boolean = true,
    reactions:          Boolean = true,
    raiseHand:          Boolean = true,
    polls:              Boolean = true,
    quizzes:            Boolean = true,
    breakoutRooms:      Boolean = true,
    allowStartStopRecording: Boolean = true
) {
  def allows(feature: String): Boolean = feature match {
    case "virtualBackgrounds" => virtualBackgrounds
    case "userReactions"      => userReactions
    case "reactions"          => reactions
    case "raiseHand"          => raiseHand
    case "polls"              => polls
    case "quizzes"            => quizzes
    case "breakoutRooms"      => breakoutRooms
    case "allowStartStopRecording" => allowStartStopRecording
    case _                    => true
  }

  def turnedOff: Vector[String] = RoomConfig.Features.filterNot(allows)

  def merge(changes: Map[String, Boolean]): RoomConfig = changes.foldLeft(this) {
    case (config, ("virtualBackgrounds", value)) => config.copy(virtualBackgrounds = value)
    case (config, ("userReactions", value))      => config.copy(userReactions = value)
    case (config, ("reactions", value))          => config.copy(reactions = value)
    case (config, ("raiseHand", value))          => config.copy(raiseHand = value)
    case (config, ("polls", value))              => config.copy(polls = value)
    case (config, ("quizzes", value))            => config.copy(quizzes = value)
    case (config, ("breakoutRooms", value))      => config.copy(breakoutRooms = value)
    case (config, ("allowStartStopRecording", value)) => config.copy(allowStartStopRecording = value)
    case (config, _)                             => config
  }
}

object RoomConfig {
  val Features: Vector[String] =
    Vector("virtualBackgrounds", "userReactions", "reactions", "raiseHand", "polls", "quizzes", "breakoutRooms")

  // Every key a moderator may send. The recording switch is not a disabledFeatures
  // value, so it never joins a breakout room's disabledFeatures.
  val Keys: Vector[String] = Features :+ "allowStartStopRecording"
}

/**
 * Message from a moderator to turn some of the room's features off or back on.
 * Only the features that change are sent.
 */
object UpdateRoomConfigCmdMsg { val NAME = "UpdateRoomConfigCmdMsg" }
case class UpdateRoomConfigCmdMsg(
    header: BbbClientMsgHeader,
    body:   UpdateRoomConfigCmdMsgBody
) extends StandardMsg
case class UpdateRoomConfigCmdMsgBody(changes: Map[String, Boolean], setBy: String)

/**
 * Message for the systems around the meeting that the room's features changed, with
 * all of them as they are now.
 */
object RoomConfigUpdatedEvtMsg { val NAME = "RoomConfigUpdatedEvtMsg" }
case class RoomConfigUpdatedEvtMsg(
    header: BbbClientMsgHeader,
    body:   RoomConfigUpdatedEvtMsgBody
) extends BbbCoreMsg
case class RoomConfigUpdatedEvtMsgBody(roomConfig: RoomConfig, setBy: String)

/**
 * Message for the systems around the meeting that a room mode was applied, the
 * current one included, with the settings the room has once it is applied.
 */
object RoomConfiguredEvtMsg { val NAME = "RoomConfiguredEvtMsg" }
case class RoomConfiguredEvtMsg(
    header: BbbClientMsgHeader,
    body:   RoomConfiguredEvtMsgBody
) extends BbbCoreMsg
case class RoomConfiguredEvtMsgBody(roomMode: String, settings: RoomModeSettings, setBy: String, setOn: Long)
