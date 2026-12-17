/**
* BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
*
* Copyright (c) 2019 BigBlueButton Inc. and by respective authors (see below).
*
* This program is free software; you can redistribute it and/or modify it under the
* terms of the GNU Lesser General Public License as published by the Free Software
* Foundation; either version 3.0 of the License, or (at your option) any later
* version.
*
* BigBlueButton is distributed in the hope that it will be useful, but WITHOUT ANY
* WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
* PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.
*
* You should have received a copy of the GNU Lesser General Public License along
* with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.
*
*/
package org.bigbluebutton.web.controllers

import groovy.json.JsonBuilder
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.domain.User
import org.bigbluebutton.api.domain.UserSessionBasicData
import org.bigbluebutton.api.util.ParamsUtil
import org.bigbluebutton.api.util.SignedUrlVerifier
import org.bigbluebutton.api.messaging.messages.FileUploadToken
import org.bigbluebutton.api.ParamsProcessorUtil
import java.nio.charset.StandardCharsets


class ConnectionController {
  MeetingService meetingService
  ParamsProcessorUtil paramsProcessorUtil

  private static final FILE_UPLOAD_PATH = ~/^\/bigbluebutton\/fileUpload\/([A-Za-z0-9-]+)\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.[a-z0-9]{2,5}$/

  def checkFileUploadAuthorization = {
    String uri = request.getHeader('x-original-uri')
    String path = uri?.split('\\?', 2)?.first()
    def match = path =~ FILE_UPLOAD_PATH
    if (!match.matches()) { finishFileUploadAuthorization(403); return }
    UserSession verified = verifySignedFileUrl(uri, match[0][1], path)
    finishFileUploadAuthorization(verified ? 200 : 401)
  }

  def checkFileUploadPostAuthorization = {
    String uri = request.getHeader('x-original-uri')
    String path = uri?.split('\\?', 2)?.first()
    String uploadToken = ParamsUtil.extractQueryParam(uri, 'uploadToken')
    FileUploadToken token = meetingService.getFileUploadToken(uploadToken)
    if (!token) { finishFileUploadAuthorization(403); return }
    UserSession verified = verifySignedFileUrl(uri, token.meetingId, path + '\n' + uploadToken)
    if (!verified) { finishFileUploadAuthorization(401); return }
    Meeting meeting = meetingService.getMeeting(token.meetingId)
    User user = meeting?.getUserById(verified.internalUserId)
    if (!meeting || meeting.isForciblyEnded() || !user || user.hasLeft() || token.userId != verified.internalUserId || System.currentTimeMillis() - token.createdAt > MeetingService.FILE_UPLOAD_TOKEN_TTL_MS || !meetingService.consumeFileUploadToken(uploadToken, token)) { finishFileUploadAuthorization(403); return }
    response.addHeader('Meeting-Id', token.meetingId)
    response.addHeader('User-Id', token.userId)
    response.addHeader('Upload-Groups', token.groups.join(','))
    meetingService.fileUploadQuotaHeaders(meeting, verified, httpSessionTokens()).each { name, value -> response.addHeader(name, value) }
    finishFileUploadAuthorization(200)
  }

  private void finishFileUploadAuthorization(int status) {
    response.setStatus(status)
    response.addHeader('Cache-Control', 'no-cache')
    response.contentType = 'plain/text'
    response.outputStream << (status == 200 ? 'authorized' : 'unauthorized')
  }

  // The session tokens this browser joined with, kept in its HTTP session by every join.
  // Reading them must not open an HTTP session for a request that has none.
  private List<String> httpSessionTokens() {
    def httpSession = request.getSession(false)
    return httpSession ? Collections.list(httpSession.getAttributeNames()) : []
  }

  private UserSession verifySignedFileUrl(String uri, String meetingId, String message) {
    String userId = ParamsUtil.extractQueryParam(uri, 'u')
    String signature = ParamsUtil.extractQueryParam(uri, 'sig')
    if (!userId || !signature) return null
    SignedUrlVerifier.Verification result = new SignedUrlVerifier(meetingService).verifyWithToken(meetingId, userId, signature, message, httpSessionTokens())
    if (!result) return null
    String sessionToken = result.sessionToken
    UserSession verified = result.session
    if (meetingService.getUserSessionWithSessionToken(sessionToken) != verified) return null
    Boolean withoutCookie = meetingService.getAllowRequestsWithoutSession(sessionToken)
    return session[sessionToken] || withoutCookie ? verified : null
  }

  def checkAuthorization = {
    try {
      def uri = request.getHeader("x-original-uri")
      def sessionToken = ParamsUtil.getSessionToken(uri)
      if (!sessionToken) {
        response.setStatus(401)
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'plain/text'
        response.outputStream << 'unauthorized'
        return
      }
      UserSession userSession = meetingService.getUserSessionWithSessionToken(sessionToken)
      Boolean allowRequestsWithoutSession = meetingService.getAllowRequestsWithoutSession(sessionToken)
      Boolean isSessionTokenInvalid = !session[sessionToken] && !allowRequestsWithoutSession

      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'plain/text'

      if (userSession != null && !isSessionTokenInvalid) {
        Meeting meeting = meetingService.getMeeting(userSession.meetingID)
        response.addHeader("User-Id", userSession.internalUserId)
        response.addHeader("Meeting-Id", userSession.meetingID)
        response.addHeader("Voice-Bridge", userSession.voicebridge )
        response.addHeader("User-Name", URLEncoder.encode(userSession.fullname, StandardCharsets.UTF_8.name()))
        if (meeting) {
          response.addHeader("Meeting-Name", URLEncoder.encode(meeting.getName(), StandardCharsets.UTF_8.name()))
          response.addHeader("Meeting-Create-Time", meeting.getCreateTime().toString())
        }
        response.setStatus(200)
        response.outputStream << 'authorized'
      } else {
        response.setStatus(401)
        response.outputStream << 'unauthorized'
      }
    } catch (IOException e) {
      log.error("Error while authenticating connection.\n" + e.getMessage())
    }
  }

  def checkGraphqlAuthorization = {
    String sessionToken = ""

    try {
      /* the graphql connection in cluster setups is a CORS request. The OPTIONS
       * call is done as a preflight quest by the browser and does not contain
       * secrets. The Access-Allow-Origin Header is added by Grails. This is just
       * the auth_request endpoint called by nginx to check authorization.
       */
      if (request.getHeader("x-original-method") == 'OPTIONS') {
          log.debug "OPTIONS SUCCESS \n"
          response.setStatus(200)
          response.addHeader("Cache-Control", "no-cache")
          response.contentType = 'plain/text'
          response.outputStream << 'graphql-success';
          return;
      }
      sessionToken = request.getHeader("x-session-token")

      UserSession userSession = meetingService.getUserSessionWithSessionToken(sessionToken)
      Boolean allowRequestsWithoutSession = meetingService.getAllowRequestsWithoutSession(sessionToken)
      Boolean isSessionTokenValid = session[sessionToken] != null || allowRequestsWithoutSession

      response.addHeader("Cache-Control", "no-cache")

      if (userSession != null && isSessionTokenValid) {
        Meeting m = meetingService.getMeeting(userSession.meetingID)
        User u
        if(m) {
          u = m.getUserById(userSession.internalUserId)
        }

        response.addHeader("Meeting-Id", userSession.meetingID)
        response.addHeader("Meeting-External-Id", userSession.externMeetingID)
        response.addHeader("User-Id", userSession.internalUserId)
        response.addHeader("User-External-Id", userSession.externUserID)
        response.addHeader("User-Name", URLEncoder.encode(userSession.fullname, StandardCharsets.UTF_8.name()))
        response.addHeader("User-Is-Moderator", u && u.isModerator() ? "true" : "false")
        response.addHeader("User-Is-Presenter", u && u.isPresenter() ? "true" : "false")
        response.addHeader("User-Notes-Enabled", u && (u.isModerator() || !u.isLocked() || !m.lockSettingsParams.disableNotes) ? "true" : "false")
        // A valid session does not imply current meeting membership.
        response.addHeader("User-Currently-Online", m && u && !u.hasLeft() ? "true" : "false")
        if (m) {
          response.addHeader("Meeting-Name", URLEncoder.encode(m.getName(), StandardCharsets.UTF_8.name()))
          response.addHeader("Meeting-Create-Time", m.getCreateTime().toString())
        }
        response.setStatus(200)
        withFormat {
          json {
            def builder = new JsonBuilder()
            builder {
              "response" "authorized"
              "X-Currently-Online" m && u && !u.hasLeft() ? "true" : "false"
              "X-Moderator" u && u.isModerator() ? "true" : "false"
              "X-Presenter" u && u.isPresenter() ? "true" : "false"
              "X-UserId" userSession.internalUserId
              "X-MeetingId" userSession.meetingID
            }
            render(contentType: "application/json", text: builder.toPrettyString())
          }
        }
      } else if(isSessionTokenValid) {
        UserSessionBasicData removedUserSession = meetingService.getRemovedUserSessionWithSessionToken(sessionToken)
        if(removedUserSession) {
          response.addHeader("Meeting-Id", removedUserSession.meetingId)
          response.addHeader("Meeting-External-Id", removedUserSession.extMeetingId)
          response.addHeader("User-Id", removedUserSession.userId)
          response.addHeader("User-External-Id", removedUserSession.extUserId)
          response.addHeader("User-Name", URLEncoder.encode(removedUserSession.userFullName, StandardCharsets.UTF_8.name()))
          response.addHeader("User-Is-Moderator", removedUserSession.isModerator() ? "true" : "false")
          response.addHeader("User-Is-Presenter", "false")
          response.addHeader("User-Notes-Enabled", "false")
          response.addHeader("User-Currently-Online", "false")
          response.setStatus(200)
          withFormat {
            json {
              def builder = new JsonBuilder()
              builder {
                "response" "authorized"
                "X-Currently-Online" "false"
                "X-Moderator" removedUserSession.isModerator()  ? "true" : "false"
                "X-Presenter" "false"
                "X-UserId" removedUserSession.userId
                "X-MeetingId" removedUserSession.meetingId
              }
              render(contentType: "application/json", text: builder.toPrettyString())
            }
          }
        } else {
          throw new Exception("Invalid User Session")
        }
      } else {
        throw new Exception("Invalid sessionToken")
      }
    } catch (Exception e) {
      log.debug("Error while authenticating graphql connection {"+sessionToken+"}: " + e.getMessage())
      response.setStatus(401)
      withFormat {
        json {
          def builder = new JsonBuilder()
          builder {
            "response" "unauthorized"
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    }
  }

  def legacyCheckAuthorization = {
    try {
      def uri = request.getHeader("x-original-uri")
      def sessionToken = ParamsUtil.getSessionToken(uri)
      if (!sessionToken) {
        response.setStatus(401)
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'plain/text'
        response.outputStream << 'unauthorized'
        return
      }
      UserSession userSession = meetingService.getUserSessionWithSessionToken(sessionToken)

      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'plain/text'
      if (userSession != null) {
        response.setStatus(200)
        response.outputStream << 'authorized'
      } else {
        response.setStatus(401)
        response.outputStream << 'unauthorized'
      }
    } catch (IOException e) {
      log.error("Error while authenticating connection.\n" + e.getMessage())
    }
  }
}
