package org.bigbluebutton.common2.msgs

/** Position of a page at the time a message is built; keyed by whiteboardId (= pageId) in pageRefs. */
case class PageRef(presentationId: String, pageNum: Int)

// A page of an annotated presentation export: its position, size and page id. The drawings stay
// in bbb-whiteboard-server, which bbb-export-annotations reads them from.
case class PresentationPageForExport(
  page: Int,
  width: Double,
  height: Double,
  pageId: String,
)

case class StoredAnnotations(
  jobId: String,
  presId: String,
  pages: List[PresentationPageForExport],
)

case class ExportJob(
  jobId: String,
  jobType: String,
  filename: String,
  serverSideFilename: String,
  presId: String,
  presLocation: String,
  allPages: Boolean,
  pages: List[Int],
  parentMeetingId: String,
  presUploadToken: String,
  // The drawings come from bbb-whiteboard-server, from the board of `boardMeetingId` (the breakout
  // room for a capture). `engine` is always "excalidraw"; it stays in the job bbb-export-annotations
  // reads, which picks the Excalidraw collector by it.
  engine: String = "excalidraw",
  boardMeetingId: String = "",
)

// ------------ client to akka-apps ------------
object ClientToServerLatencyTracerMsg { val NAME = "ClientToServerLatencyTracerMsg" }
case class ClientToServerLatencyTracerMsg(header: BbbClientMsgHeader, body: ClientToServerLatencyTracerMsgBody) extends StandardMsg
case class ClientToServerLatencyTracerMsgBody(timestampUTC: Long, rtt: Long, senderId: String)

object SendCursorPositionPubMsg { val NAME = "SendCursorPositionPubMsg" }
case class SendCursorPositionPubMsg(header: BbbClientMsgHeader, body: SendCursorPositionPubMsgBody) extends StandardMsg
case class SendCursorPositionPubMsgBody(whiteboardId: String, xPercent: Double, yPercent: Double)
// ------------ client to akka-apps ------------

// ------------ akka-apps to client ------------
object ServerToClientLatencyTracerMsg { val NAME = "ServerToClientLatencyTracerMsg" }
case class ServerToClientLatencyTracerMsg(header: BbbClientMsgHeader, body: ServerToClientLatencyTracerMsgBody) extends BbbCoreMsg
case class ServerToClientLatencyTracerMsgBody(timestampUTC: Long, rtt: Long, senderId: String)

object DoLatencyTracerMsg { val NAME = "DoLatencyTracerMsg" }
case class DoLatencyTracerMsg(header: BbbClientMsgHeader, body: DoLatencyTracerMsgBody) extends BbbCoreMsg
case class DoLatencyTracerMsgBody(timestampUTC: Long)

object SendCursorPositionEvtMsg { val NAME = "SendCursorPositionEvtMsg" }
case class SendCursorPositionEvtMsg(header: BbbClientMsgHeader, body: SendCursorPositionEvtMsgBody) extends BbbCoreMsg
case class SendCursorPositionEvtMsgBody(whiteboardId: String, userIsViewer: Boolean, hiddenForLockedViewers: Boolean, xPercent: Double, yPercent: Double,
                                        pageRefs: Map[String, PageRef])

// ------------ akka-apps to client ------------
object StoreAnnotationsInRedisSysMsg { val NAME = "StoreAnnotationsInRedisSysMsg" }
case class StoreAnnotationsInRedisSysMsg(header: BbbCoreHeaderWithMeetingId, body:   StoreAnnotationsInRedisSysMsgBody) extends BbbCoreMsg
case class StoreAnnotationsInRedisSysMsgBody(annotations: StoredAnnotations)

object StoreExportJobInRedisSysMsg { val NAME = "StoreExportJobInRedisSysMsg" }
case class StoreExportJobInRedisSysMsg(header: BbbCoreHeaderWithMeetingId, body:   StoreExportJobInRedisSysMsgBody) extends BbbCoreMsg
case class StoreExportJobInRedisSysMsgBody(exportJob: ExportJob)
