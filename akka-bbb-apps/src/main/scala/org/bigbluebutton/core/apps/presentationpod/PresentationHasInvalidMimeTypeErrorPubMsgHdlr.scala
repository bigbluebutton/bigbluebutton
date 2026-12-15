package org.bigbluebutton.core.apps.presentationpod

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.PresPresentationDAO
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.PresentationInPod
import org.bigbluebutton.core.running.LiveMeeting

trait PresentationHasInvalidMimeTypeErrorPubMsgHdlr {
  this: PresentationPodHdlrs =>

  def handle(
      msg: PresentationHasInvalidMimeTypeErrorSysPubMsg, state: MeetingState2x,
      liveMeeting: LiveMeeting, bus: MessageBus
  ): MeetingState2x = {

    def broadcastEvent(msg: PresentationHasInvalidMimeTypeErrorSysPubMsg): Unit = {
      val routing = Routing.addMsgToClientRouting(
        MessageTypes.BROADCAST_TO_MEETING,
        liveMeeting.props.meetingProp.intId, msg.header.userId
      )
      val envelope = BbbCoreEnvelope(PresentationHasInvalidMimeTypeErrorEvtMsg.NAME, routing)
      val header = BbbClientMsgHeader(
        PresentationHasInvalidMimeTypeErrorEvtMsg.NAME,
        liveMeeting.props.meetingProp.intId, msg.header.userId
      )

      val body = PresentationHasInvalidMimeTypeErrorEvtMsgBody(msg.body.podId, msg.body.meetingId,
        msg.body.presentationName, msg.body.temporaryPresentationId,
        msg.body.presentationId, msg.body.messageKey, msg.body.fileMime, msg.body.fileExtension)
      val event = PresentationHasInvalidMimeTypeErrorEvtMsg(header, body)
      val msgEvent = BbbCommonEnvCoreMsg(envelope, event)
      bus.outGW.send(msgEvent)
    }

    val errorDetails = scala.collection.immutable.Map(
      "fileMime" -> msg.body.fileMime,
      "fileExtension" -> msg.body.fileExtension
    )

    // A document given to create or insertDocument has no row until its conversion starts, and one
    // refused before then never gets there, so a plain UPDATE would record nothing and the presenter
    // would never be told. Insert the row with its reason (a no-op when the client's upload path already
    // created it from the upload token), then record the error on the row that exists.
    PresPresentationDAO.insertRejectedUpload(
      liveMeeting.props.meetingProp.intId, "", "", msg.body.presentationId, msg.body.presentationName,
      msg.body.messageKey, errorDetails
    )
    PresPresentationDAO.updateErrors(msg.body.presentationId, msg.body.messageKey, errorDetails)
    broadcastEvent(msg)

    state
  }
}
