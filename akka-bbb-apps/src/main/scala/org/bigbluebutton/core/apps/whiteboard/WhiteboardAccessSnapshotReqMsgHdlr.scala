package org.bigbluebutton.core.apps.whiteboard

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.models.Users2x
import org.bigbluebutton.core.running.{ MeetingActor, OutMsgRouter }
import org.bigbluebutton.core2.MeetingStatus2x

// bbb-whiteboard-server asks for the meeting's drawing permissions when it loads a board; it then
// follows the usual user and lock events. akka stays the authority for who may draw.
trait WhiteboardAccessSnapshotReqMsgHdlr {
  this: MeetingActor =>

  val outGW: OutMsgRouter

  def handleWhiteboardAccessSnapshotReqMsg(msg: WhiteboardAccessSnapshotReqMsg): Unit = {
    val meetingId = props.meetingProp.intId
    val users = Users2x.findAll(liveMeeting.users2x)
      .filterNot(_.userLeftFlag.left)
      .map(u => WhiteboardAccessUserVO(u.intId, u.role, u.presenter, u.whiteboardWriteAccess, u.locked))
    val permissions = MeetingStatus2x.getPermissions(liveMeeting.status)

    val routing = collection.immutable.HashMap("sender" -> "bbb-apps-akka")
    val envelope = BbbCoreEnvelope(WhiteboardAccessSnapshotRespMsg.NAME, routing)
    val header = BbbCoreHeaderWithMeetingId(WhiteboardAccessSnapshotRespMsg.NAME, meetingId)
    val body = WhiteboardAccessSnapshotRespMsgBody(
      requestId = msg.body.requestId,
      // bbb-whiteboard-server refuses to load a board unless the meeting reports this engine
      whiteboardEngine = "excalidraw",
      users = users,
      hideViewersAnnotation = permissions.hideViewersAnnotation,
      multiUserWhiteboardEnabled = MeetingStatus2x.multiUserWhiteboardEnabled(liveMeeting.status)
    )
    outGW.send(BbbCommonEnvCoreMsg(envelope, WhiteboardAccessSnapshotRespMsg(header, body)))
  }
}
