package org.bigbluebutton.common2.msgs

object GetCurrentLayoutReqMsg { val NAME = "GetCurrentLayoutReqMsg" }
case class GetCurrentLayoutReqMsg(header: BbbClientMsgHeader, body: GetCurrentLayoutReqMsgBody) extends StandardMsg
case class GetCurrentLayoutReqMsgBody()

object GetCurrentLayoutRespMsg { val NAME = "GetCurrentLayoutRespMsg" }
case class GetCurrentLayoutRespMsg(header: BbbClientMsgHeader, body: GetCurrentLayoutRespMsgBody) extends BbbCoreMsg
case class GetCurrentLayoutRespMsgBody(layout: String, setByUserId: String)

object BroadcastLayoutMsg { val NAME = "BroadcastLayoutMsg" }
case class BroadcastLayoutMsg(header: BbbClientMsgHeader, body: BroadcastLayoutMsgBody) extends StandardMsg
case class BroadcastLayoutMsgBody(layout: String, pushLayout: Boolean, presentationIsOpen: Boolean, isResizing: Boolean, cameraPosition: String, focusedCamera: String, presentationVideoRate: Double)

object BroadcastLayoutEvtMsg { val NAME = "BroadcastLayoutEvtMsg" }
case class BroadcastLayoutEvtMsg(header: BbbClientMsgHeader, body: BroadcastLayoutEvtMsgBody) extends BbbCoreMsg
case class BroadcastLayoutEvtMsgBody(layout: String, pushLayout: Boolean, presentationIsOpen: Boolean, isResizing: Boolean, cameraPosition: String, focusedCamera: String, presentationVideoRate: Double, setByUserId: String)

object BroadcastPushLayoutMsg { val NAME = "BroadcastPushLayoutMsg" }
case class BroadcastPushLayoutMsg(header: BbbClientMsgHeader, body: BroadcastPushLayoutMsgBody) extends StandardMsg
case class BroadcastPushLayoutMsgBody(pushLayout: Boolean)

object BroadcastPushLayoutEvtMsg { val NAME = "BroadcastPushLayoutEvtMsg" }
case class BroadcastPushLayoutEvtMsg(header: BbbClientMsgHeader, body: BroadcastPushLayoutEvtMsgBody) extends BbbCoreMsg
case class BroadcastPushLayoutEvtMsgBody(pushLayout: Boolean, setByUserId: String)

object SetScreenshareAsContentReqMsg { val NAME = "SetScreenshareAsContentReqMsg" }
case class SetScreenshareAsContentReqMsg(header: BbbClientMsgHeader, body: SetScreenshareAsContentReqMsgBody) extends StandardMsg
case class SetScreenshareAsContentReqMsgBody(screenshareAsContent: Boolean)

object SetScreenshareAsContentEvtMsg { val NAME = "SetScreenshareAsContentEvtMsg" }
case class SetScreenshareAsContentEvtMsg(header: BbbClientMsgHeader, body: SetScreenshareAsContentEvtMsgBody) extends StandardMsg
case class SetScreenshareAsContentEvtMsgBody(screenshareAsContent: Boolean)

object SetHideUsersWithoutCameraReqMsg { val NAME = "SetHideUsersWithoutCameraReqMsg" }
case class SetHideUsersWithoutCameraReqMsg(header: BbbClientMsgHeader, body: SetHideUsersWithoutCameraReqMsgBody) extends StandardMsg
case class SetHideUsersWithoutCameraReqMsgBody(hideUsersWithoutCamera: Boolean)

object SetHideUsersWithoutCameraEvtMsg { val NAME = "SetHideUsersWithoutCameraEvtMsg" }
case class SetHideUsersWithoutCameraEvtMsg(header: BbbClientMsgHeader, body: SetHideUsersWithoutCameraEvtMsgBody) extends BbbCoreMsg
case class SetHideUsersWithoutCameraEvtMsgBody(hideUsersWithoutCamera: Boolean, setByUserId: String)

object SetTilesPerPageReqMsg { val NAME = "SetTilesPerPageReqMsg" }
case class SetTilesPerPageReqMsg(header: BbbClientMsgHeader, body: SetTilesPerPageReqMsgBody) extends StandardMsg
case class SetTilesPerPageReqMsgBody(tilesPerPage: Int)

object SetTilesPerPageEvtMsg { val NAME = "SetTilesPerPageEvtMsg" }
case class SetTilesPerPageEvtMsg(header: BbbClientMsgHeader, body: SetTilesPerPageEvtMsgBody) extends BbbCoreMsg
case class SetTilesPerPageEvtMsgBody(tilesPerPage: Int, setByUserId: String)
