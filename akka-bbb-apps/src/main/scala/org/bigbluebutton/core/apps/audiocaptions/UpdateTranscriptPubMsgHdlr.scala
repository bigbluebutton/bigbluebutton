package org.bigbluebutton.core.apps.audiocaptions

import org.bigbluebutton.ClientSettings.getConfigPropertyValueByPathAsIntOrElse
import org.bigbluebutton.LockSettingsUtil
import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.CaptionDAO
import org.bigbluebutton.core.models.{ AudioCaptions, Users2x, VoiceUsers }
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core.util.LocaleUtil

trait UpdateTranscriptPubMsgHdlr {
  this: AudioCaptionsApp2x =>

  def handle(msg: UpdateTranscriptPubMsg, liveMeeting: LiveMeeting, bus: MessageBus): Unit = {
    val meetingId = liveMeeting.props.meetingProp.intId

    // Keeps the speaker's client in sync and, through the recorder, becomes the
    // CaptionUpdatedEvent of the recording: one segment per user and transcriptId,
    // whole text.
    def broadcastEvent(userId: String, transcriptId: String, transcript: String, locale: String, result: Boolean): Unit = {
      val routing = Routing.addMsgToClientRouting(MessageTypes.DIRECT, meetingId, userId)
      val envelope = BbbCoreEnvelope(TranscriptUpdatedEvtMsg.NAME, routing)
      val header = BbbClientMsgHeader(TranscriptUpdatedEvtMsg.NAME, meetingId, userId)
      val body = TranscriptUpdatedEvtMsgBody(transcriptId, transcript, locale, result)
      val event = TranscriptUpdatedEvtMsg(header, body)
      val msgEvent = BbbCommonEnvCoreMsg(envelope, event)

      bus.outGW.send(msgEvent)
    }

    val isTranscriptionEnabled = !liveMeeting.props.meetingProp.disabledFeatures.contains("liveTranscription")
    val maxTextLength = getConfigPropertyValueByPathAsIntOrElse(liveMeeting.clientSettings, "public.captions.maxTextLength", 8192)

    if (!isTranscriptionEnabled) {
      log.debug("Ignoring transcript from user {} in meeting {}: liveTranscription is disabled", msg.header.userId, meetingId)
    } else if (!LocaleUtil.isValidLocale(msg.body.locale) || !LocaleUtil.isCanonicalLocale(msg.body.locale)) {
      log.warning("Ignoring transcript from user {} in meeting {}: invalid locale '{}'", msg.header.userId, meetingId, msg.body.locale)
    } else if (!LocaleUtil.isValidCaptionId(msg.body.transcriptId)) {
      log.warning("Ignoring transcript from user {} in meeting {}: invalid transcriptId", msg.header.userId, meetingId)
    } else if (msg.body.transcript.length > maxTextLength || msg.body.text.length > maxTextLength) {
      log.warning(
        "Ignoring transcript from user {} in meeting {}: length {} exceeds {}",
        msg.header.userId, meetingId, msg.body.transcript.length, maxTextLength
      )
    } else {
      // The lookups stay in the for-comprehension, but the decisions do not: a
      // guard that fails here yields None with no log, which is precisely what
      // made the previous muted guard invisible in production.
      for {
        user <- Users2x.findWithIntId(liveMeeting.users2x, msg.header.userId)
        voiceUser <- VoiceUsers.findWithIntId(liveMeeting.voiceUsers, msg.header.userId)
      } yield {
        if (voiceUser.listenOnly) {
          log.debug(
            "Ignoring transcript from user {} in meeting {}: user is listen-only",
            msg.header.userId, meetingId
          )
        } else if (applyPermissionCheck && LockSettingsUtil.isMicrophoneSharingLocked(user, liveMeeting)) {
          // Automatic captions are a transcript of the user's microphone, so a
          // user barred from the microphone has nothing legitimate to
          // transcribe. This is the moderator control for caption submission.
          log.warning(
            "Ignoring transcript from user {} in meeting {}: microphone sharing is locked",
            msg.header.userId, meetingId
          )
        } else if (!liveMeeting.audioCaptions.openLocale(msg.body.locale)) {
          log.warning(
            "Ignoring transcript from user {} in meeting {}: locale limit reached for locale '{}'",
            msg.header.userId, meetingId, msg.body.locale
          )
        } else {
          CaptionDAO.insertOrUpdateCaption(msg.body.transcriptId, meetingId, msg.header.userId, msg.body.transcript, msg.body.locale)

          broadcastEvent(
            msg.header.userId,
            msg.body.transcriptId,
            msg.body.transcript,
            msg.body.locale,
            msg.body.result,
          )
        }
      }
    }
  }
}
