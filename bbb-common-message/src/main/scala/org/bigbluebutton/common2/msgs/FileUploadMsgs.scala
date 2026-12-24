package org.bigbluebutton.common2.msgs

object FileUploadTokenReqMsg { val NAME = "FileUploadTokenReqMsg" }
case class FileUploadTokenReqMsg(header: BbbClientMsgHeader, body: FileUploadTokenReqMsgBody) extends StandardMsg
case class FileUploadTokenReqMsgBody(surface: String, requestId: String, chatId: String)

object FileUploadTokenSysPubMsg { val NAME = "FileUploadTokenSysPubMsg" }
case class FileUploadTokenSysPubMsg(header: BbbClientMsgHeader, body: FileUploadTokenSysPubMsgBody) extends StandardMsg
case class FileUploadTokenSysPubMsgBody(token: String, meetingId: String, userId: String, surface: String, groups: Vector[String])
