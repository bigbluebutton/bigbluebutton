package org.bigbluebutton.core.apps.whiteboard

import org.apache.pekko.actor.ActorContext
import org.apache.pekko.event.Logging

// The drawings of the Excalidraw whiteboard live in bbb-whiteboard-server; akka only relays the
// cursor and answers the server's access snapshot (WhiteboardAccessSnapshotReqMsgHdlr).
class WhiteboardApp2x(implicit val context: ActorContext)
  extends SendCursorPositionPubMsgHdlr {

  val log = Logging(context.system, getClass)

}
