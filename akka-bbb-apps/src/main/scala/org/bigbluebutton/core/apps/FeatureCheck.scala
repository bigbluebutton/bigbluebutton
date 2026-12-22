package org.bigbluebutton.core.apps

import org.bigbluebutton.core.running.{ LiveMeeting, OutMsgRouter }
import org.bigbluebutton.core2.MeetingStatus2x

object FeatureCheck {
  // True to refuse. A create-time disable ejects the sender; a session-time one
  // (meeting.roomConfig) only drops, as it can race the client hiding the feature.
  def refuseIfOff(liveMeeting: LiveMeeting, feature: String, userId: String, reason: String,
                  outGW: OutMsgRouter): Boolean =
    if (liveMeeting.props.meetingProp.disabledFeatures.contains(feature)) {
      val meetingId = liveMeeting.props.meetingProp.intId
      PermissionCheck.ejectUserForFailedPermission(meetingId, userId, reason, outGW, liveMeeting)
      true
    } else {
      !MeetingStatus2x.roomConfig(liveMeeting.status).allows(feature)
    }

  // Whether moderators may start and stop the recording: the create's
  // allowStartStopRecording, narrowed by meeting.roomConfig. The record check stays with
  // each caller, as it did before the room config.
  def canStartStopRecording(liveMeeting: LiveMeeting): Boolean =
    liveMeeting.props.recordProp.allowStartStopRecording &&
      MeetingStatus2x.roomConfig(liveMeeting.status).allowStartStopRecording

  // Whether the recording may start on its own: the create's autoStartRecording, unless a
  // moderator turned recording off since. The room config changes nothing in a room created
  // without start and stop, here as for its running recording.
  def canAutoStartRecording(liveMeeting: LiveMeeting): Boolean =
    liveMeeting.props.recordProp.autoStartRecording &&
      (!liveMeeting.props.recordProp.allowStartStopRecording || canStartStopRecording(liveMeeting))

  // Everything off right now, as a breakout room created from this meeting gets it.
  def disabledFeatures(liveMeeting: LiveMeeting): Vector[String] =
    (liveMeeting.props.meetingProp.disabledFeatures ++ MeetingStatus2x.roomConfig(liveMeeting.status).turnedOff).distinct
}
