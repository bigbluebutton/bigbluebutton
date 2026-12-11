/**
 ** BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 *
 * Copyright (c) 2012 BigBlueButton Inc. and by respective authors (see below).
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

import com.google.gson.Gson
import grails.web.context.ServletContextHolder
import groovy.json.JsonBuilder
import groovy.xml.MarkupBuilder
import groovy.xml.XmlSlurper
import org.apache.commons.codec.binary.Base64
import org.apache.commons.io.FilenameUtils
import org.apache.commons.lang3.StringUtils
import org.bigbluebutton.api.*
import org.bigbluebutton.api.domain.GuestPolicy
import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.service.DownloadResult
import org.bigbluebutton.api.service.ServiceUtils
import org.bigbluebutton.api.service.ValidationService
import org.bigbluebutton.api.util.ParamsUtil
import org.bigbluebutton.api.util.RequestRateLimiter
import org.bigbluebutton.api.util.ResponseBuilder
import org.bigbluebutton.presentation.PresentationUrlDownloadService
import org.bigbluebutton.presentation.SupportedFileTypes
import org.bigbluebutton.presentation.UploadedPresentation
import org.bigbluebutton.web.services.PresentationService
import org.bigbluebutton.web.services.turn.RemoteIceCandidate
import org.bigbluebutton.web.services.turn.StunServer
import org.bigbluebutton.web.services.turn.StunTurnService
import org.bigbluebutton.web.services.turn.TurnEntry
import org.json.JSONArray

import jakarta.servlet.ServletRequest
import jakarta.servlet.http.HttpServletRequest

class ApiController {
  private static final String CONTROLLER_NAME = 'ApiController'
  protected static final String RESP_CODE_SUCCESS = 'SUCCESS'
  protected static final String RESP_CODE_FAILED = 'FAILED'
  private static final String ROLE_MODERATOR = "MODERATOR"
  private static final String ROLE_ATTENDEE = "VIEWER"
  private static final String MODULE_PRESENTATION = "presentation"
  private static final String PARAM_PRE_UPLOADED_PRESENTATION = "preUploadedPresentation"
  private static final String PARAM_PRE_UPLOADED_PRESENTATION_NAME = "preUploadedPresentationName"
  private static final String PARAM_PRE_UPLOADED_PRESENTATION_OVERRIDE_DEFAULT = "preUploadedPresentationOverrideDefault"
  private static final String ERROR_MALFORMED_XML = "malformedXml"
  private static final String ERROR_MALFORMED_XML_MESSAGE = "The request body contains malformed XML."
  private static final String ERROR_INVALID_PRESENTATION_URL = "invalidPresentationUrl"
  private static final String ERROR_INVALID_PRESENTATION_URL_MESSAGE = "Presentation URL is malformed."

  // Outcomes of prepareDocuments
  private static final String DOCUMENTS_READY = "ready"
  private static final String DOCUMENTS_DISABLED = "disabled"
  private static final String DOCUMENTS_INVALID_FILENAME = "invalidFilename"

  // SUCCESS messageKey of create and insertDocument when documents beyond maxPresentationsPerRequest were dropped
  private static final String MSG_KEY_DOCUMENTS_DROPPED = "documentsDropped"

  private static final String URL_ENCODING = "UTF-8"
  protected static Boolean REDIRECT_RESPONSE = true

  MeetingService meetingService;
  PresentationService presentationService
  ParamsProcessorUtil paramsProcessorUtil
  PresentationUrlDownloadService presDownloadService
  RequestRateLimiter insertDocumentRateLimiter
  StunTurnService stunTurnService
  ResponseBuilder responseBuilder = initResponseBuilder()
  ValidationService validationService


  private ResponseBuilder initResponseBuilder() {
    String protocol = this.getClass().getResource("").getProtocol();
    if (Objects.equals(protocol, "jar")) {
      // Application running inside a JAR file
      return new ResponseBuilder(getClass().getClassLoader(), "/WEB-INF/freemarker")
    } else if (Objects.equals(protocol, "file")) {
      // Application unzipped and running outside a JAR file
      String templateLoc = ServletContextHolder.servletContext.getRealPath("/WEB-INF/freemarker")
      // We should never have a null `templateLoc`
      return new ResponseBuilder(new File(templateLoc))
    }
    return null
  }

  /* general methods */
  def index = {
    log.debug CONTROLLER_NAME + "#index"
    response.addHeader("Cache-Control", "no-cache")

    def contentType = request.getHeader("content-type")

    if(contentType == 'application/json') {
      withFormat {
        json {
          def builder = new JsonBuilder()
          builder.response {
            returncode RESP_CODE_SUCCESS
            version paramsProcessorUtil.getApiVersion()
            apiVersion paramsProcessorUtil.getApiVersion()
            bbbVersion paramsProcessorUtil.getBbbVersion()
            graphqlWebsocketUrl paramsProcessorUtil.getGraphqlWebsocketUrl()
            graphqlApiUrl paramsProcessorUtil.getGraphqlApiUrl()
            html5PluginSdkVersion paramsProcessorUtil.getHtml5PluginSdkVersion()
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    } else {
      withFormat {
        xml {
          render(text: responseBuilder.buildMeetingVersion(
                  paramsProcessorUtil.getApiVersion(),
                  paramsProcessorUtil.getBbbVersion(),
                  paramsProcessorUtil.getGraphqlWebsocketUrl(),
                  paramsProcessorUtil.getHtml5PluginSdkVersion(),
                  paramsProcessorUtil.getGraphqlApiUrl(),
                  RESP_CODE_SUCCESS),
                  contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildMeetingVersion(
                  paramsProcessorUtil.getApiVersion(),
                  paramsProcessorUtil.getBbbVersion(),
                  paramsProcessorUtil.getGraphqlWebsocketUrl(),
                  paramsProcessorUtil.getHtml5PluginSdkVersion(),
                  paramsProcessorUtil.getGraphqlApiUrl(),
                  RESP_CODE_SUCCESS),
                  contentType: "text/xml")
        }
      }
    }
  }

  /***********************************
   * CREATE (API)
   ***********************************/
  def create = {
    String API_CALL = 'create'
    log.debug CONTROLLER_NAME + "#${API_CALL}"
    log.debug request.getParameterMap().toMapString()
    log.debug request.getQueryString()

    String[] ap = request.getParameterMap().get("attendeePW")
    String attendeePW
    if(ap == null) log.info("No attendeePW provided")
    else attendeePW = ap[0]

    String[] mp = request.getParameterMap().get("moderatorPW")
    String moderatorPW
    if(mp == null) log.info("No moderatorPW provided")
    else moderatorPW = mp[0]

    log.info("attendeePW [${attendeePW}]")
    log.info("moderatorPW [${moderatorPW}]")

    if(attendeePW.equals("")) log.info("attendeePW is empty")
    if(moderatorPW.equals("")) log.info("moderatorPW is empty")

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.CREATE,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    } else if (ParamsUtil.sanitizeString(params.meetingID) != params.meetingID) {
      invalid("validationError", "Invalid meeting ID")
      return
    }

    Boolean isBreakoutRoom = false
    if (!StringUtils.isEmpty(params.isBreakout)) {
      isBreakoutRoom = Boolean.parseBoolean(params.isBreakout)
    }

    if(isBreakoutRoom) {
      if(StringUtils.isEmpty(params.parentMeetingID)) {
        invalid("parentMeetingIDMissing", "No parent meeting ID was provided for the breakout room")
        return
      }
      if(!paramsProcessorUtil.parentMeetingExists(params.parentMeetingID)) {
        invalid("parentMeetingDoesNotExist", "No parent meeting exists for the breakout room")
        return
      }
    }

    // Ensure unique TelVoice. Uniqueness is not guaranteed by paramsProcessorUtil.
    if (!params.voiceBridge) {
      // Try up to 10 times. We should find a valid telVoice quickly unless
      // the server hosts ~100k meetings (default 5-digit telVoice)
      for (int i in 1..10) {
        String telVoice = paramsProcessorUtil.processTelVoice("");
        if (!meetingService.getNotEndedMeetingWithTelVoice(telVoice)) {
          params.voiceBridge = telVoice;
          break;
        }
      }
      // Still no unique voiceBridge found? Let createMeeting handle it.
    }

    Meeting newMeeting = paramsProcessorUtil.processCreateParams(params)

    String requestBody = request.inputStream == null ? null : request.inputStream.text
    requestBody = StringUtils.isEmpty(requestBody) ? null : requestBody

    def xmlModules = processValidatedRequestXmlModules(requestBody)
    if (xmlModules == null) return

    // Set Client Settings Override:
    // clientSettingsOverrideJsonUrl (GET) takes precedence and is already resolved in processCreateParams.
    // Fall back to clientSettingsOverride from the POST body only when the URL param did not supply a value.
    if(xmlModules.containsKey("clientSettingsOverride")) {
      if(paramsProcessorUtil.getAllowOverrideClientSettingsOnCreateCall()) {
        if(StringUtils.isEmpty(newMeeting.getOverrideClientSettings())) {
          newMeeting.setOverrideClientSettings(xmlModules.get("clientSettingsOverride").text())
          log.info("Module `clientSettingsOverride` in POST body loaded.")
          println(xmlModules.get("clientSettingsOverride").text())
        } else {
          log.info("Module `clientSettingsOverride` in POST body ignored because `clientSettingsOverrideJsonUrl` took precedence.")
        }
      } else {
        log.warn("Module `clientSettingsOverride` provided but this option is disabled by `allowOverrideClientSettingsOnCreateCall=false` config.");
      }
    }

    if(xmlModules.containsKey("sharedNotesInitialContentJson")) {
      newMeeting.setSharedNotesInitialContentJsonFromPayload(xmlModules.get("sharedNotesInitialContentJson").text())
    }

    if(xmlModules.containsKey("sharedNotesInitialContentMarkdown")) {
      newMeeting.setSharedNotesInitialContentMarkdownFromPayload(xmlModules.get("sharedNotesInitialContentMarkdown").text())
    }

    ApiErrors errors = new ApiErrors()

    // Strict client-settings override validation (test/staging only, off by default): reject the
    // create call when the override (POST body or clientSettingsOverrideJsonUrl) contains
    // unknown/malformed keys. The meeting is not created and nothing is passed to akka-apps.
    if (paramsProcessorUtil.getClientSettingsOverrideStrictValidation()
        && StringUtils.isNotEmpty(newMeeting.getOverrideClientSettings())) {
      List<String> overrideIssues = paramsProcessorUtil.validateClientSettingsOverride(newMeeting.getOverrideClientSettings())
      if (!overrideIssues.isEmpty()) {
        log.warn("Rejecting create for meetingID [{}]: client settings override has issues {}", params.meetingID, overrideIssues)
        errors.clientSettingsOverrideError(overrideIssues.join("; "))
        respondWithErrors(errors)
        return
      }
    }

    if (meetingService.createMeeting(newMeeting)) {
      // See if the request came with pre-uploading of presentation.
      // The meeting is already created and running, so a failure in the
      // synchronous portion of the upload handling must not turn a successful
      // creation into a 500 — log it and still respond with success (the actual
      // download/processing runs async and reports its own failures).
      def documents = null
      try {
        documents = prepareDocuments(xmlModules, newMeeting, false)
        documents.tasks.each { it() }
      } catch (Exception e) {
        log.error("Failed to handle pre-uploaded presentations for meeting [${newMeeting.getInternalId()}]", e)
      }

      if (documents != null && documents.dropped > 0) {
        respondWithConference(newMeeting, MSG_KEY_DOCUMENTS_DROPPED, droppedDocumentsMessage(documents))
      } else {
        respondWithConference(newMeeting, null, null)
      }
    } else {
      // Translate the external meeting id into an internal meeting id.
      String internalMeetingId = paramsProcessorUtil.convertToInternalMeetingId(params.meetingID);
      Meeting existing = meetingService.getNotEndedMeetingWithId(internalMeetingId);
      if (existing != null) {
        log.debug "Existing conference found"
        Map<String, Object> updateParams = paramsProcessorUtil.processUpdateCreateParams(params);
        if (
          (existing.getViewerPassword().equals(params.get("attendeePW")) && existing.getModeratorPassword().equals(params.get("moderatorPW")))
          ||
          (!params.attendeePW && !params.moderatorPW)
        ) {
          //paramsProcessorUtil.updateMeeting(updateParams, existing);
          // trying to create a conference a second time, return success, but give extra info
          // Ignore pre-uploaded presentations. We only allow uploading of presentation once.
          //uploadDocuments(existing);
          respondWithConference(existing, "duplicateWarning", "This conference was already in existence and may currently be in progress.");
        } else {
          // BEGIN - backward compatibility
          invalid("idNotUnique", "A meeting already exists with that meeting ID.  Please use a different meeting ID.");
          return
          // END - backward compatibility

          // enforce meetingID unique-ness
          errors.nonUniqueMeetingIdError()
          respondWithErrors(errors)
        }

        return
      } else {
        Meeting existingTelVoice = meetingService.getNotEndedMeetingWithTelVoice(newMeeting.getTelVoice());
        if (existingTelVoice != null) {
          log.error "VoiceBridge already in use by another meeting (different meetingId)"
          errors.nonUniqueVoiceBridgeError()
          respondWithErrors(errors)
        }
      }
    }
  }

  /**********************************************
   * JOIN API
   *********************************************/
  def join = {
    String API_CALL = 'join'
    log.debug CONTROLLER_NAME + "#${API_CALL}"
    log.debug request.getParameterMap().toMapString()
    log.debug request.getQueryString()

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.JOIN,
            request
    )

    // Its first value, since a repeated one is refused through it
    String errorRedirectUrl = StringUtils.defaultString(getFirstRequestParameter("errorRedirectUrl"))

    boolean redirectClient = REDIRECT_RESPONSE
    if(!(validationResponse == null)) {
      if (validationResponse.getKey() == "checksumError") {
        invalid(validationResponse.getKey(), validationResponse.getValue(), redirectClient, "", false);
      } else {
        invalid(validationResponse.getKey(), validationResponse.getValue(), redirectClient, errorRedirectUrl);
      }
      return
    }

    String existingUserID = params.existingUserID
    if (!StringUtils.isEmpty(existingUserID)) {
      handleJoinExistingUser(existingUserID)
      return
    }

    HashMap<String, String> roles = new HashMap<String, String>();

    roles.put("moderator", ROLE_MODERATOR)
    roles.put("viewer", ROLE_ATTENDEE)

    //check if exists the param redirect
    String clientURL = paramsProcessorUtil.getDefaultHTML5ClientUrl();

    if (!StringUtils.isEmpty(params.redirect)) {
      try {
        redirectClient = Boolean.parseBoolean(params.redirect);
      } catch (Exception ignored) {}
    }

    Boolean authenticated = false;

    Boolean guest = false;
    if (!StringUtils.isEmpty(params.guest)) {
      guest = Boolean.parseBoolean(params.guest)
    } else {
      // guest param has not been passed. Make user as
      // authenticated by default. (ralam july 3, 2018)
      authenticated = true
    }

    Boolean bot = false;
    if(!StringUtils.isEmpty(params.bot)) {
      bot = Boolean.parseBoolean(params.bot)
    }


    if (!StringUtils.isEmpty(params.auth)) {
      authenticated = Boolean.parseBoolean(params.auth)
    }

    String fullName = ParamsUtil.stripControlChars(params.fullName)

    String attPW = params.password

    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);

    // the createTime mismatch with meeting's createTime, complain
    // In the future, the createTime param will be required
    if (params.createTime != null) {
      long createTime = 0;
      try {
        createTime = Long.parseLong(params.createTime);
      } catch (Exception e) {
        log.warn("could not parse createTime param");
        createTime = -1;
      }
      if (createTime != meeting.getCreateTime()) {
        // BEGIN - backward compatibility
        invalid("mismatchCreateTimeParam", "The createTime parameter submitted mismatches with the current meeting.", redirectClient, errorRedirectUrl);
        return
        // END - backward compatibility

        errors.mismatchCreateTimeParam();
        respondWithErrors(errors, REDIRECT_RESPONSE);
        return
      }
    }

    // Now determine if this user is a moderator or a viewer.
    String role = null;

    // First Case: send a valid role
    if (!StringUtils.isEmpty(params.role) && roles.containsKey(params.role.toLowerCase())) {
      role = roles.get(params.role.toLowerCase());

    // Second case: role is not present or valid BUT there is password
    } else if (attPW != null && !attPW.isEmpty()){
      // Check if the meeting has passwords
      if ((meeting.getModeratorPassword() != null && !meeting.getModeratorPassword().isEmpty())
              && (meeting.getViewerPassword() != null && !meeting.getViewerPassword().isEmpty())){
        // Check which role does the user belong
        if (meeting.getModeratorPassword().equals(attPW)) {
          role = Meeting.ROLE_MODERATOR
        } else if (meeting.getViewerPassword().equals(attPW)) {
          role = Meeting.ROLE_ATTENDEE
        } else {
          log.debug("Password does not match any of the registered ones");
          response.addHeader("Cache-Control", "no-cache")
          withFormat {
            xml {
              render(text: responseBuilder.buildError("Params required", "You must enter a valid password",
                      RESP_CODE_FAILED), contentType: "text/xml")
            }
            '*' {
              render(text: responseBuilder.buildError("Params required", "You must enter a valid password",
                      RESP_CODE_FAILED), contentType: "text/xml")
            }
          }
          return
        }
      // In this case, the meeting doesn't have any password registered and there is no role param
      } else {
        log.debug("This meeting doesn't have any password");
        response.addHeader("Cache-Control", "no-cache")
        withFormat {
          xml {
            render(text: responseBuilder.buildError("Params required", "You must send the 'role' parameter, since " +
                    "this meeting doesn't have any password.", RESP_CODE_FAILED), contentType: "text/xml")
          }
         '*' {
            render(text: responseBuilder.buildError("Params required", "You must send the 'role' parameter, since " +
                    "this meeting doesn't have any password.", RESP_CODE_FAILED), contentType: "text/xml")
          }
        }
        return
      }

    // Third case: No valid role + no valid password
    } else {
      log.debug("No matching params encountered");
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildError("Params required", "You must either send the valid role of the user, or " +
                  "the password, should the meeting have one.", RESP_CODE_FAILED), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildError("Params required", "You must either send the valid role of the user, or " +
                  "the password, should the meeting have one.", RESP_CODE_FAILED), contentType: "text/xml")
        }
      }
      return
    }

    // We prepend "w_" to our internal meeting Id to indicate that this is a web user.
    // For users joining using the phone, we will prepend "v_" so it will be easier
    // to distinguish users who doesn't have a web client. (ralam june 12, 2017)
    String internalUserID = "w_" + Util.randomAlphanumeric(12).toLowerCase()

    String authToken = Util.randomAlphanumeric(12).toLowerCase()

    log.debug "Auth token: " + authToken

    String sessionToken = Util.randomAlphanumeric(16).toLowerCase()

    log.debug "Session token: " + sessionToken

    String externUserID = params.userID
    if (StringUtils.isEmpty(externUserID)) {
      externUserID = internalUserID
    }

    // Get the logoutUrl, either from the meeting or from the join api.
    // Also replace the tokens.
    String logoutUrl = meeting.getLogoutUrl()
    if(!StringUtils.isEmpty(params.get(ApiParams.LOGOUT_URL))) {
      String userProvidedUrl = params.get(ApiParams.LOGOUT_URL)
      if(!ServiceUtils.getValidationService().isValidURL(userProvidedUrl)) {
        log.warn("Invalid logout URL provided: " + userProvidedUrl)
        // Use default URL from meeting
      } else {
        logoutUrl = params.get(ApiParams.LOGOUT_URL)
        log.debug "The following logout URL is present: " + logoutUrl
      }
    }
    logoutUrl = subLogoutParams(logoutUrl, meeting.getInternalId(), internalUserID, fullName);

    //Return a Map with the user custom data
    Map<String, String> userCustomData = meetingService.getUserCustomData(meeting, externUserID, params);

    // Build joinRequestMetadata with client request info (IP, User-Agent, Referer, sessionToken)
    // This is static metadata from the initial join request, not dynamic user state
    String clientIp = paramsProcessorUtil.extractClientIp(
        request.getHeader("X-Forwarded-For"),
        request.getHeader("X-Real-IP"),
        request.getRemoteAddr()
    )
    String userAgent = paramsProcessorUtil.sanitizeHeader(request.getHeader('User-Agent'), 512)
    String referer = paramsProcessorUtil.sanitizeHeader(request.getHeader('Referer'), 1024)

    Map<String, String> joinRequestMetadata = new HashMap<>()
    joinRequestMetadata.put("ipAddress", clientIp)
    joinRequestMetadata.put("userAgent", userAgent)
    joinRequestMetadata.put("referer", referer)
    joinRequestMetadata.put("sessionToken", sessionToken)

    //Currently, it's associated with the externalUserID
    meetingService.addUserCustomData(meeting.getInternalId(), externUserID, userCustomData);

    String guestStatusVal = meeting.calcGuestStatus(role, guest, authenticated)

    UserSession us = new UserSession();
    us.authToken = authToken;
    us.internalUserId = internalUserID
    us.conferencename = meeting.getName()
    us.meetingID = meeting.getInternalId()
    us.externMeetingID = meeting.getExternalId()
    us.externUserID = externUserID
    us.fullname = fullName
    us.role = role
    us.conference = meeting.getInternalId()
    us.room = meeting.getInternalId()
    us.voicebridge = meeting.getTelVoice()
    us.mode = "LIVE"
    us.record = meeting.isRecord()
    us.welcome = meeting.getWelcomeMessage()
    us.bot = bot
    us.guest = guest
    us.authed = authenticated
    us.guestStatus = guestStatusVal
    us.logoutUrl = logoutUrl
    us.defaultLayout = meeting.getMeetingLayout()

    if (!StringUtils.isEmpty(params.defaultLayout)) {
      us.defaultLayout = params.defaultLayout;
    }

    if (!StringUtils.isEmpty(params.enforceLayout)) {
      us.enforceLayout = params.enforceLayout;
    }

    if (!StringUtils.isEmpty(params.avatarURL)) {
      us.avatarURL = params.avatarURL;
    } else if (us.bot) {
      us.avatarURL = meeting.defaultBotAvatarURL
    } else {
      us.avatarURL = meeting.defaultAvatarURL
    }

    if (!StringUtils.isEmpty(params.webcamBackgroundURL)) {
      us.webcamBackgroundURL = params.webcamBackgroundURL;
    } else {
      us.webcamBackgroundURL = meeting.defaultWebcamBackgroundURL
    }

    if (!StringUtils.isEmpty(params.excludeFromDashboard)) {
      try {
        us.excludeFromDashboard = Boolean.parseBoolean(params.excludeFromDashboard)
      } catch (Exception e) {
        // Do nothing, prop excludeFromDashboard was already initialized
      }
    }

    if (!StringUtils.isEmpty(params.firstName)) {
      us.firstName = params.firstName;
    }

    if (!StringUtils.isEmpty(params.lastName)) {
      us.lastName = params.lastName;
    }

    String meetingId = meeting.getInternalId()

    if (hasReachedMaxParticipants(meeting, us)) {
      // BEGIN - backward compatibility
      invalid("maxParticipantsReached", "The number of participants allowed for this meeting has been reached.", redirectClient, errorRedirectUrl)
      return
      // END - backward compatibility

      errors.maxParticipantsReached();
      respondWithErrors(errors, REDIRECT_RESPONSE);
      return;
    }

    // Register user into the meeting.
    meetingService.registerUser(
        us.meetingID,
        us.internalUserId,
        us.fullname,
        us.firstName,
        us.lastName,
        us.role,
        us.externUserID,
        us.authToken,
        sessionToken,
        us.avatarURL,
        us.webcamBackgroundURL,
        us.bot,
        us.guest,
        us.authed,
        guestStatusVal,
        us.excludeFromDashboard,
        us.enforceLayout,
        us.logoutUrl,
        joinRequestMetadata,
        meeting.getUserCustomData(us.externUserID)
    )

    session.setMaxInactiveInterval(paramsProcessorUtil.getDefaultHttpSessionTimeout())

    String msgKey = "successfullyJoined"
    String msgValue = "You have joined successfully."

    // Keep track of the client url in case this needs to wait for
    // approval as guest. We need to be able to send the user to the
    // client after being approved by moderator.
    us.clientUrl = handleCreateUserClientUrl(sessionToken, us)

    session[sessionToken] = sessionToken
    meetingService.addUserSession(sessionToken, us)

    //Identify which of these to logs should be used. sessionToken or user-token
    log.info("Session sessionToken for " + us.fullname + " [" + session[sessionToken] + "]")
    log.info("Session user-token for " + us.fullname + " [" + session['user-token'] + "]")

    log.info("Session token: ${sessionToken}")

    // Process if we send the user directly to the client or
    // have it wait for approval.
    String destUrl = us.clientUrl
    if (guestStatusVal == GuestPolicy.DENY) {
      invalid("guestDeniedAccess", "You have been denied access to this meeting based on the meeting's guest policy", redirectClient, errorRedirectUrl)
      return
    }

    Map<String, Object> logData = new HashMap<String, Object>();
    logData.put("meetingid", us.meetingID);
    logData.put("extMeetingid", us.externMeetingID);
    logData.put("name", us.fullname);
    logData.put("userid", us.internalUserId);
    logData.put("sessionToken", sessionToken);
    logData.put("logCode", "join_api");
    logData.put("description", "Handle JOIN API.");

    Gson gson = new Gson();
    String logStr = gson.toJson(logData);

    log.info(" --analytics-- data=" + logStr);

    if (redirectClient) {
      log.info("Redirecting to ${destUrl}");
      redirect(url: destUrl);
    } else {
      log.info("Successfully joined. Sending XML response.");
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildJoinMeeting(us, session[sessionToken], guestStatusVal, destUrl, msgKey, msgValue, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildJoinMeeting(us, session[sessionToken], guestStatusVal, destUrl, msgKey, msgValue, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    }
  }

  private handleJoinExistingUser(String existingUserID) {
    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);
    UserSession existingUserSession = meetingService.getUserSessionWithUserId(existingUserID)

    if (existingUserSession == null) {
      invalid("userNotFound", "No active session found for the provided user ID.", false)
      return
    }


    //check if exists the param redirect
    boolean redirectClient = REDIRECT_RESPONSE
    String clientURL = paramsProcessorUtil.getDefaultHTML5ClientUrl();

    if (!StringUtils.isEmpty(params.redirect)) {
      try {
        redirectClient = Boolean.parseBoolean(params.redirect);
      } catch (Exception ignored) {}
    }

    String sessionToken = Util.randomAlphanumeric(16).toLowerCase()
    log.debug "Session token: " + sessionToken

    UserSession us = new UserSession();
    us.authToken = existingUserSession.authToken;
    us.internalUserId = existingUserSession.internalUserId
    us.conferencename = meeting.getName()
    us.meetingID = meeting.getInternalId()
    us.externMeetingID = meeting.getExternalId()
    us.externUserID = existingUserSession.externUserID
    us.fullname = existingUserSession.fullname
    us.firstName = existingUserSession.firstName
    us.lastName = existingUserSession.lastName
    us.role = existingUserSession.role
    us.conference = meeting.getInternalId()
    us.room = meeting.getInternalId()
    us.voicebridge = meeting.getTelVoice()
    us.mode = "LIVE"
    us.record = meeting.isRecord()
    us.welcome = meeting.getWelcomeMessage()
    us.guest = existingUserSession.guest
    us.authed = existingUserSession.authed
    us.guestStatus = existingUserSession.guestStatus
    us.logoutUrl = meeting.getLogoutUrl()
    us.defaultLayout = meeting.getMeetingLayout()
    us.avatarURL = existingUserSession.avatarURL
    us.excludeFromDashboard = existingUserSession.excludeFromDashboard

    if (!StringUtils.isEmpty(params.defaultLayout)) {
      us.defaultLayout = params.defaultLayout;
    }

    if (!StringUtils.isEmpty(params.enforceLayout)) {
      us.enforceLayout = params.enforceLayout;
    }

    if (!StringUtils.isEmpty(params.sessionName)) {
      us.sessionName = params.sessionName;
    }

    //used to drop the previous session of the user
    String replaceSessionToken = ""
    if (!StringUtils.isEmpty(params.replaceSessionToken)) {
      replaceSessionToken = params.replaceSessionToken;
    }

    Map<String, String> userSessionCustomData = paramsProcessorUtil.getUserCustomData(params)

    // Register a new session token to the user
    meetingService.registerUserSession(
            us.meetingID,
            us.internalUserId,
            sessionToken,
            us.sessionName,
            replaceSessionToken,
            us.enforceLayout,
            userSessionCustomData
    )

    session.setMaxInactiveInterval(paramsProcessorUtil.getDefaultHttpSessionTimeout())

    String msgKey = "successfullyJoined"
    String msgValue = "You have joined successfully."

    // Keep track of the client url in case this needs to wait for
    // approval as guest. We need to be able to send the user to the
    // client after being approved by moderator.
    us.clientUrl = handleCreateUserClientUrl(sessionToken, us)

    session[sessionToken] = sessionToken
    meetingService.addUserSession(sessionToken, us)

    //Identify which of these to logs should be used. sessionToken or user-token
    log.info("Session sessionToken for " + us.fullname + " [" + session[sessionToken] + "]")
    log.info("Session user-token for " + us.fullname + " [" + session['user-token'] + "]")

    log.info("Session token: ${sessionToken}")

    // Process if we send the user directly to the client or
    // have it wait for approval.
    String destUrl = us.clientUrl

    Map<String, Object> logData = new HashMap<String, Object>();
    logData.put("meetingid", us.meetingID);
    logData.put("extMeetingid", us.externMeetingID);
    logData.put("name", us.fullname);
    logData.put("userid", us.internalUserId);
    logData.put("sessionToken", sessionToken);
    logData.put("logCode", "join_api");
    logData.put("description", "Handle JOIN API.");

    Gson gson = new Gson();
    String logStr = gson.toJson(logData);

    log.info(" --analytics-- data=" + logStr);

    if (redirectClient) {
      log.info("Redirecting to ${destUrl}");
      redirect(url: destUrl);
    } else {
      log.info("Successfully joined. Sending XML response.");
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildJoinMeeting(us, session[sessionToken], us.guestStatus, destUrl, msgKey, msgValue, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildJoinMeeting(us, session[sessionToken], us.guestStatus, destUrl, msgKey, msgValue, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    }
  }

  private String handleCreateUserClientUrl(String sessionToken, UserSession session) {
    String clientUrl = paramsProcessorUtil.getDefaultHTML5ClientUrl()
    String redirectUrl = clientUrl
    if (!StringUtils.isEmpty(session.getEnforceLayout())) {
      redirectUrl = redirectUrl + "?waitLayout=1&sessionToken=" + sessionToken
    } else {
      redirectUrl = redirectUrl + "?sessionToken=" + sessionToken
    }
    return redirectUrl
  }

  /*******************************************
   * IS_MEETING_RUNNING API
   *******************************************/
  def isMeetingRunning = {
    String API_CALL = 'isMeetingRunning'
    log.debug CONTROLLER_NAME + "#${API_CALL}"
    log.debug request.getParameterMap().toMapString()
    log.debug request.getQueryString()

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.MEETING_RUNNING,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);
    boolean isRunning = meeting != null && meeting.isRunning();

    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      xml {
        render(contentType: "text/xml") {
          render(text: responseBuilder.buildIsMeetingRunning(isRunning, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
      '*' {
        render(contentType: "text/xml") {
            render(text: responseBuilder.buildIsMeetingRunning(isRunning, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    }
  }

  /************************************
   * END API
   ************************************/
  def end = {
    String API_CALL = "end"
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.END,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);

    Map<String, Object> logData = new HashMap<String, Object>();
    logData.put("meetingid", meeting.getInternalId());
    logData.put("extMeetingid", meeting.getExternalId());
    logData.put("name", meeting.getName());
    logData.put("logCode", "end_api");
    logData.put("description", "Handle END API.");

    Gson gson = new Gson();
    String logStr = gson.toJson(logData);

    log.info(" --analytics-- data=" + logStr);

    meetingService.endMeeting(meeting.getInternalId());

    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      xml {
        render(contentType: "text/xml") {
          render(text: responseBuilder.buildEndRunning("sentEndMeetingRequest", "A request to end the meeting was sent.  Please wait a few seconds, and then use the getMeetingInfo or isMeetingRunning API calls to verify that it was ended.", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
      '*' {
        render(contentType: "text/xml") {
            render(text: responseBuilder.buildEndRunning("sentEndMeetingRequest", "A request to end the meeting was sent.  Please wait a few seconds, and then use the getMeetingInfo or isMeetingRunning API calls to verify that it was ended.", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    }
  }

  /*****************************************
   * GETMEETINGINFO API
   *****************************************/
  def getMeetingInfo = {
    String API_CALL = "getMeetingInfo"
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.GET_MEETING_INFO,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    String meetingId = params.list("meetingID")[0]
    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(meetingId);

    withFormat {
      xml {
        render(text: responseBuilder.buildGetMeetingInfoResponse(meeting, RESP_CODE_SUCCESS), contentType: "text/xml")
      }
      '*' {
        render(text: responseBuilder.buildGetMeetingInfoResponse(meeting, RESP_CODE_SUCCESS), contentType: "text/xml")
      }
    }
  }

  /************************************
   *  GETMEETINGS API
   ************************************/
  def getMeetingsHandler = {
    String API_CALL = "getMeetings"
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.GET_MEETINGS,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    Collection<Meeting> mtgs = meetingService.getMeetings();

    if (mtgs == null || mtgs.isEmpty()) {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildGetMeetingsResponse(mtgs, "noMeetings", "no meetings were found on this server", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildGetMeetingsResponse(mtgs, "noMeetings", "no meetings were found on this server", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    } else {
      response.addHeader("Cache-Control", "no-cache")

      withFormat {
        xml {
          render(text: responseBuilder.buildGetMeetingsResponse(mtgs, null, null, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildGetMeetingsResponse(mtgs, null, null, RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    }
  }

  /************************************
   *  GETSESSIONS API
   ************************************/
  def getSessionsHandler = {
    String API_CALL = "getSessions"
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.GET_SESSIONS,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    Collection<UserSession> sssns = meetingService.getSessions()

    if (sssns == null || sssns.isEmpty()) {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildGetSessionsResponse(sssns, "noSessions", "no sessions were found on this server", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
        '*' {
          render(text: responseBuilder.buildGetSessionsResponse(sssns, "noSessions", "no sessions were found on this server", RESP_CODE_SUCCESS), contentType: "text/xml")
        }
      }
    } else {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(contentType: "text/xml") {
            render(text: responseBuilder.buildGetSessionsResponse(sssns, null, null, RESP_CODE_SUCCESS), contentType: "text/xml")
          }
        }
        '*' {
          render(contentType: "text/xml") {
              render(text: responseBuilder.buildGetSessionsResponse(sssns, null, null, RESP_CODE_SUCCESS), contentType: "text/xml")
          }
        }
      }
    }
  }


  private static Map<String, String[]> getParameters(ServletRequest request) {
    // Copy the parameters into our own Map as we can't pass the paramMap
    // from the request as it's an unmodifiable map.
    Map<String, String[]> reqParams = new HashMap<String, String[]>();
    Map<String, String[]> unModReqParams = request.getParameterMap();

    SortedSet<String> keys = new TreeSet<String>(unModReqParams.keySet());

    for(String key : keys) {
      reqParams.put(key, unModReqParams.get(key));
    }

    return reqParams;
  }

  /***********************************************
   * STUN/TURN API
   ***********************************************/
  def stuns = {
    String API_CALL = 'stuns'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    boolean reject = false;

    String sessionToken
    UserSession us
    Meeting meeting

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.STUNS,
            request
    )

    if(!(validationResponse == null)) {
      reject = true
    } else {
      sessionToken = sanitizeSessionToken(params.sessionToken)
      us = getUserSession(sessionToken)
      meeting = meetingService.getMeeting(us.meetingID)

      if (!hasValidSession(sessionToken)) {
        reject = true;
      }
    }

    if (reject) {
      String logoutUrl = paramsProcessorUtil.getDefaultLogoutUrl()

      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        json {
          def builder = new JsonBuilder()
          builder {
            returncode RESP_CODE_FAILED
            message "Could not find conference."
            logoutURL logoutUrl
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    } else {
      Set<StunServer> stuns = stunTurnService.getStunServers()
      Set<TurnEntry> turns = stunTurnService.getStunAndTurnServersFor(us.internalUserId)
      Set<RemoteIceCandidate> candidates = stunTurnService.getRemoteIceCandidates()

      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        json {
          def builder = new JsonBuilder()
          builder {
            stunServers (
              stuns.collect { stun ->
                [url: stun.url]
              }
            )
            turnServers (
              turns.collect { turn ->
                [
                  username: turn.username,
                  password: turn.password,
                  url: turn.url,
                  ttl: turn.ttl
                ]
              }
            )
            remoteIceCandidates (
              candidates.collect { candidate ->
                [ip: candidate.ip ]
              }
            )
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    }
  }

  /*************************************************
   * SIGNOUT API
   *************************************************/
  def signOut = {
    String API_CALL = 'signOut'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.SIGN_OUT,
            request
    )

    if(validationResponse == null) {
      String sessionToken = sanitizeSessionToken(params.sessionToken)
      UserSession us = meetingService.removeUserSessionWithSessionToken(sessionToken)
      Map<String, Object> logData = new HashMap<String, Object>();
      logData.put("meetingid", us.meetingID);
      logData.put("extMeetingid", us.externMeetingID);
      logData.put("name", us.fullname);
      logData.put("userid", us.internalUserId);
      logData.put("sessionToken", sessionToken);
      logData.put("message", "handle_signout_api");
      logData.put("logCode", "signout_api");
      logData.put("description", "Handling SIGNOUT API.");

      Gson gson = new Gson();
      String logStr = gson.toJson(logData);
      log.info(" --analytics-- data=" + logStr)

      session.removeAttribute(sessionToken)
    } else {
      log.info("Could not find user session for session token {}", params.sessionToken)
    }

    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      xml {
        // No need to use the response builder here until we have a more complex response
        render(text: "<response><returncode>$RESP_CODE_SUCCESS</returncode></response>", contentType: "text/xml")
      }
      '*' {
        // No need to use the response builder here until we have a more complex response
        render(text: "<response><returncode>$RESP_CODE_SUCCESS</returncode></response>", contentType: "text/xml")
      }
    }
  }

  /*************************************************
   * INSERT_DOCUMENT API
   *************************************************/

  def insertDocument = {
    String API_CALL = 'insertDocument'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.INSERT_DOCUMENT,
            request
    )

    def externalMeetingId = params.meetingID.toString()
    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);

    if (meeting != null) {
      // Keyed by the internal meeting ID, which is guaranteed unique. A meeting over the limit
      // is turned away before the request body is read; otherwise a request is counted below,
      // only once it is known to upload documents.
      String internalMeetingId = meeting.getInternalId()
      if (insertDocumentRateLimiter.isLimited(internalMeetingId, System.currentTimeMillis())) {
        respondWithInsertDocumentRateLimited(externalMeetingId, internalMeetingId)
        return
      }

      String requestBody = request.inputStream == null ? null : request.inputStream.text
      requestBody = StringUtils.isEmpty(requestBody) ? null : requestBody

      // The XML body, the presentation URLs and the filenames are all validated before
      // anything is downloaded, so an invalid request is reported as a failure instead of a
      // misleading SUCCESS, and does not count against the rate limit.
      def xmlModules = processValidatedRequestXmlModules(requestBody)
      if (xmlModules == null) return
      def documents = prepareDocuments(xmlModules, meeting, true)

      if (documents.status == DOCUMENTS_DISABLED) {
        respondWithInsertDocument(RESP_CODE_FAILED, "presentationDisabled",
                "Presentation feature is disabled, ignoring.")
      } else if (documents.status == DOCUMENTS_INVALID_FILENAME) {
        respondWithInsertDocument(RESP_CODE_FAILED, "invalidFilename",
                "One or more documents could not be uploaded due to an invalid filename.")
      } else if (documents.tasks.isEmpty()) {
        respondWithInsertDocument(RESP_CODE_FAILED, "noDocuments",
                "Request body must contain a presentation module with at least one document.")
      } else if (!insertDocumentRateLimiter.allow(internalMeetingId, System.currentTimeMillis())) {
        respondWithInsertDocumentRateLimited(externalMeetingId, internalMeetingId)
      } else {
        documents.tasks.each { it() }
        if (documents.dropped > 0) {
          respondWithInsertDocument(RESP_CODE_SUCCESS, MSG_KEY_DOCUMENTS_DROPPED, droppedDocumentsMessage(documents))
        } else {
          respondWithInsertDocument(RESP_CODE_SUCCESS, null, "Presentation is being uploaded")
        }
      }
    } else {
      log.warn("Meeting with externalID ${externalMeetingId} doesn't exist.")
      respondWithInsertDocument(RESP_CODE_FAILED, "notFound",
              "Meeting with id [${externalMeetingId}] not found.")
    }
  }

  def sendChatMessage = {
    String API_CALL = 'sendChatMessage'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.SEND_CHAT_MESSAGE,
            request
    )

    if(!(validationResponse == null)) {
      invalid(validationResponse.getKey(), validationResponse.getValue())
      return
    }

    String userName = "System";
    String chatMessage = params.message;

    if (params.userName != null && params.userName != "") {
      userName = params.userName;
    }

    Meeting meeting = ServiceUtils.findMeetingFromMeetingID(params.meetingID);
    boolean isRunning = meeting != null && meeting.isRunning();

    if(!isRunning) {
      invalid("meetingNotFound", "Meeting not found")
      return
    }

    meetingService.sendChatMessage(meeting.internalId, userName, chatMessage);
    withFormat {
      xml {
        render(text: responseBuilder.buildSendChatMessageResponse("Message successfully sent", RESP_CODE_SUCCESS)
                , contentType: "text/xml")
      }
      '*' {
        render(text: responseBuilder.buildSendChatMessageResponse("Message successfully sent", RESP_CODE_SUCCESS)
                , contentType: "text/xml")
      }
    }
  }

  def getJoinUrl = {
    String API_CALL = 'getJoinUrl'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    String respMessage = ""
    boolean reject = false

    String sessionToken
    UserSession us
    Meeting meeting

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.GET_JOIN_URL,
            request
    )

    //Validate Session
    if(!(validationResponse == null)) {
      respMessage = validationResponse.getValue()
      reject = true
    } else {
      sessionToken = sanitizeSessionToken(params.sessionToken)
      if (!hasValidSession(sessionToken)) {
        reject = true
        respMessage = "Invalid Session"
      }
    }

    //Validate User
    if(reject == false) {
      us = getUserSession(sessionToken)

      if(us == null) {
        reject = true;
        respMessage = "Access denied"
      }
    }

    //Validate Meeting
    if(reject == false) {
      meeting = meetingService.getMeeting(us.meetingID)
      boolean isRunning = meeting != null && meeting.isRunning();
      if(!isRunning) {
        reject = true
        respMessage = "Meeting not found"
      }
    }

    if (reject) {
      def builder = new JsonBuilder()
      builder.response {
        returncode RESP_CODE_FAILED
        message respMessage
        sessionToken
      }
      String responseText = builder.toPrettyString()

      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        json { render(contentType: "application/json", text: responseText) }
        '*' { render(contentType: "application/json", text: responseText) }
      }
    } else {
      Map<String, Object> logData = new HashMap<String, Object>();
      logData.put("meetingid", us.meetingID);
      logData.put("extMeetingid", us.externMeetingID);
      logData.put("name", us.fullname);
      logData.put("userid", us.internalUserId);
      logData.put("sessionToken", sessionToken);
      logData.put("logCode", "getJoinUrl");
      logData.put("description", "Request join URL");
      Gson gson = new Gson();
      String logStr = gson.toJson(logData);

      log.info(" --analytics-- data=" + logStr);

      String method = 'join'
      String externalMeetingId = meeting.getExternalId()
      String fullName = us.fullname
      LinkedHashMap<String, String> queryParameters = new LinkedHashMap<>();
      queryParameters.put("fullName", fullName);
      queryParameters.put("meetingID", externalMeetingId);
      queryParameters.put("role", us.role.equals(ROLE_MODERATOR) ? ROLE_MODERATOR : ROLE_ATTENDEE);
      queryParameters.put("redirect", "true");
      queryParameters.put("existingUserID", us.getInternalUserId());

      // replaceSession: If this link is intended to replace the previous session of the user
      if (!StringUtils.isEmpty(params.replaceSession) && Boolean.parseBoolean(params.replaceSession)) {
        queryParameters.put("replaceSessionToken", sessionToken);
      }

      if (!StringUtils.isEmpty(params.sessionName)) {
        queryParameters.put("sessionName", params.sessionName);
      }

      List<String> userdataBlocklistForViewers=Arrays.asList(paramsProcessorUtil.getGetJoinUrlUserdataBlocklist().split(",")).collect { it.trim() };

      boolean isModerator = us.role?.equals(ROLE_MODERATOR);
      boolean blockAllUserdataForViewers = userdataBlocklistForViewers.any { it.equalsIgnoreCase("all") };

      request.getParameterMap()
              .findAll { key, value ->
                // always allow `enforceLayout`
                if (key == "enforceLayout") return true

                // For prefix userdata-
                if (key.startsWith("userdata-")) {
                  String userdataName = key - "userdata-"
                  if (!userdataName.matches(/[A-Za-z0-9_.]+/)) {
                    log.warn("Ignoring malformed userdata parameter in getJoinUrl request: [{}]", ParamsUtil.sanitizeString(key))
                    return false
                  }

                  if (isModerator && !meeting.isBreakout()) return true
                  if (blockAllUserdataForViewers) return false
                  return !userdataBlocklistForViewers.any { it.equalsIgnoreCase(userdataName) }
                }

                return false
              }
              .findAll { key, value -> !StringUtils.isEmpty(value[-1]) }
              .each { key, value -> queryParameters.put(key, value[-1]) }

      String httpQueryString = "";
      for(String parameterName : queryParameters.keySet()) {
        httpQueryString += ( queryParameters.isEmpty() ? "?" : "&" ) + validationService.encodeString(parameterName) + "=" + validationService.encodeString(queryParameters.get(parameterName));
      }

      String checksum = validationService.calculateChecksum(method + httpQueryString + validationService.getSecuritySalt())
      String defaultServerUrl = paramsProcessorUtil.defaultServerUrl

      def builder = new JsonBuilder()
      builder.response {
        returncode RESP_CODE_SUCCESS
        message "Join URL provided successfully."
        url "${defaultServerUrl}/bigbluebutton/api/${method}?${httpQueryString}&checksum=${checksum}"
      }
      String responseText = builder.toPrettyString()

      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        json { render(contentType: "application/json", text: responseText) }
        '*' { render(contentType: "application/json", text: responseText) }
      }
    }
  }

  /***********************************************
   * LEARNING DASHBOARD DATA
   ***********************************************/
  def learningDashboard = {
    String API_CALL = 'learningDashboard'
    log.debug CONTROLLER_NAME + "#${API_CALL}"

    String respMessage = ""
    boolean reject = false

    String sessionToken
    UserSession us
    Meeting meeting

    Map.Entry<String, String> validationResponse = validateRequest(
            ValidationService.ApiCall.LEARNING_DASHBOARD,
            request
    )

    //Validate Session
    if(!(validationResponse == null)) {
      respMessage = validationResponse.getValue()
      reject = true
    } else {
      sessionToken = sanitizeSessionToken(params.sessionToken)
      if (!hasValidSession(sessionToken)) {
        reject = true
        respMessage = "Invalid Session"
      }
    }

    //Validate User
    if(reject == false) {
      us = getUserSession(sessionToken)

      if(us == null) {
        reject = true;
        respMessage = "Access denied"
      } else if(!us.role.equals(ROLE_MODERATOR)) {
        reject = true
        respMessage = "Access denied"
      }
    }

    //Validate Meeting
    if(reject == false) {
      meeting = meetingService.getMeeting(us.meetingID)
      boolean isRunning = meeting != null && meeting.isRunning();
      if(!isRunning) {
        reject = true
        respMessage = "Meeting not found"
      }

      if(meeting.getDisabledFeatures().contains("learningDashboard") == true) {
        reject = true
        respMessage = "Learning Dashboard disabled for this meeting"
      }
    }

    //Validate File
    File jsonDataFile
    if(reject == false) {
      jsonDataFile = meetingService.learningDashboardService.getJsonDataFile(us.meetingID,meeting.getLearningDashboardAccessToken());
      if (!jsonDataFile.exists()) {
        reject = true
        respMessage = "Learning Dashboard data not found"
      }
    }

    if (reject) {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        json {
          def builder = new JsonBuilder()
          builder.response {
            returncode RESP_CODE_FAILED
            message respMessage
            sessionToken
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    } else {
      Map<String, Object> logData = new HashMap<String, Object>();
      logData.put("meetingid", us.meetingID);
      logData.put("extMeetingid", us.externMeetingID);
      logData.put("name", us.fullname);
      logData.put("userid", us.internalUserId);
      logData.put("sessionToken", sessionToken);
      logData.put("logCode", "learningDashboard");
      logData.put("description", "Request Learning Dashboard data.");

      Gson gson = new Gson();
      String logStr = gson.toJson(logData);

      log.info(" --analytics-- data=" + logStr);

      response.addHeader("Cache-Control", "no-cache")

      withFormat {
        json {
          def builder = new JsonBuilder()
          builder.response {
            returncode RESP_CODE_SUCCESS
            data jsonDataFile.getText()
            sessionToken
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
      }
    }
  }

  // The original-file download setting also governs a download requested by a
  // document in create/insertDocument.
  private static boolean documentDownloadable(Meeting conf, boolean requested) {
    return requested && !conf.getDisabledFeatures().contains("downloadPresentationOriginalFile")
  }

  // Validates the request's documents on the request thread, while failures are still tied to
  // the request. Returns [status, tasks, requested, dropped]: running tasks submits the accepted
  // documents for download and processing, which the caller does only once it accepts the request.
  private Map prepareDocuments(xmlModules, conf, isFromInsertAPI) {
    if (conf.getDisabledFeatures().contains(MODULE_PRESENTATION)) {
      log.warn("Presentation feature is disabled.")
      return [status: DOCUMENTS_DISABLED, tasks: [], requested: 0, dropped: 0]
    }
    log.debug("ApiController#prepareDocuments(${conf.getInternalId()})");

    //sanitizeInput
    params.each {
      key, value -> params[key] = sanitizeInput(value)
    }

    Boolean preUploadedPresentationOverrideDefault = true
    if (!isFromInsertAPI) {
      String[] po = request.getParameterMap().get(PARAM_PRE_UPLOADED_PRESENTATION_OVERRIDE_DEFAULT)
      if (po == null) preUploadedPresentationOverrideDefault = presentationService.preUploadedPresentationOverrideDefault.toBoolean()
      else preUploadedPresentationOverrideDefault = po[0].toBoolean()
    }

    Boolean isDefaultPresentationUsed = false;
    Boolean isDefaultPresentationCurrent = false;
    def listOfPresentation = []
    def presentationListHasCurrent = false

    Boolean hasPresentationUrlInParameter = false


    String[] pu = request.getParameterMap().get(PARAM_PRE_UPLOADED_PRESENTATION)
    String[] puName = request.getParameterMap().get(PARAM_PRE_UPLOADED_PRESENTATION_NAME)
    if (pu != null) {
      String preUploadedPresentation = pu[0]
      hasPresentationUrlInParameter = true
      def xmlString = new StringWriter()
      def xml = new MarkupBuilder(xmlString)
      String filename
      if (puName == null) {
        filename = Util.extractFilenameFromUrl(preUploadedPresentation)
        if (filename == null) {
          filename = "untitled"
        }
      } else {
        filename = puName[0]
      }
      xml.document (
        removable: "true",
        downloadable: "false",
        url: preUploadedPresentation,
        filename: filename,
        isPreUploadedPresentationFromParameter: "true"
      )

      def parsedXml = new XmlSlurper().parseText(xmlString.toString())

      listOfPresentation << parsedXml
    }

    // This part of the code is responsible for organize the presentations in a certain order
    // It selects the one that has the current=true, and put it in the 0th place.
    // Afterwards, the 0th presentation is going to be uploaded first, which spares processing time
    if (!xmlModules.containsKey(MODULE_PRESENTATION)) {
      if (isFromInsertAPI) {
        log.warn("Insert Document API called without a payload - ignoring")
        return [status: DOCUMENTS_READY, tasks: [], requested: 0, dropped: 0]
      }

     if (hasPresentationUrlInParameter) {
        if (!preUploadedPresentationOverrideDefault) {
          listOfPresentation << [name: "default", current: true]
        }
      } else {
        listOfPresentation << [name: "default", current: true]
      }
    } else {
      Boolean hasCurrent = hasPresentationUrlInParameter;
      Boolean hasPresentationModule = false;
      if (xmlModules.containsKey(MODULE_PRESENTATION)) {
        def modulePresentation = xmlModules.get(MODULE_PRESENTATION)
        hasPresentationModule = true
        for (document in modulePresentation.children()) {
          if (!StringUtils.isEmpty(document.@current.toString()) && java.lang.Boolean.parseBoolean(
                  document.@current.toString()) && !hasCurrent) {
            listOfPresentation.add(0, document)
            hasCurrent = true;
          } else {
            listOfPresentation << document
          }
        }

        Boolean uploadDefault = !preUploadedPresentationOverrideDefault && !isDefaultPresentationUsed && !isFromInsertAPI;
        if (uploadDefault) {
          isDefaultPresentationCurrent = !hasCurrent;
          hasCurrent = true
          isDefaultPresentationUsed = true
          if (isDefaultPresentationCurrent) {
            listOfPresentation.add(0, [name: "default", current: true])
          } else {
            listOfPresentation << [name: "default", current: false];
          }
        }
      }
      if (!hasPresentationModule) {
        hasCurrent = true
        listOfPresentation.add(0, [name: "default", current: true])
      }
      presentationListHasCurrent = hasCurrent;
    }

    // The default presentation is added by the server, not by the request, so it is neither
    // counted against maxPresentationsPerRequest nor dropped.
    def isRequestedDocument = { !(it instanceof Map && it.name == "default") }
    int requested = listOfPresentation.count(isRequestedDocument)
    int dropped = 0
    int maxPresentations = paramsProcessorUtil.getMaxPresentationsPerRequest()
    if (maxPresentations > 0 && requested > maxPresentations) {
      dropped = requested - maxPresentations
      log.warn("Presentation count {} exceeds maxPresentationsPerRequest {} for meeting {} " +
               "(isFromInsertAPI={}); processing first {} and dropping {}.",
               requested, maxPresentations, conf.getInternalId(),
               isFromInsertAPI, maxPresentations, dropped)
      int kept = 0
      listOfPresentation = listOfPresentation.findAll { !isRequestedDocument(it) || kept++ < maxPresentations }
    }

    // Filenames are validated synchronously (on the request thread) while the
    // request is still in scope; the slow download/processing is only submitted
    // afterwards, by the caller. Collect the submissions so that, for
    // insertDocument, an invalid filename can be reported as a failed response
    // instead of being silently skipped.
    def pendingPresentationTasks = []
    boolean invalidFilenameFound = false

    listOfPresentation.eachWithIndex { document, index ->
      def Boolean isCurrent = false;
      def Boolean isRemovable = true;
      def Boolean isDownloadable = false;
      def Boolean isDefaultPresentation = false;
      def Boolean isPreUploadedPresentationFromParameter = false;

      if (document.name != null && "default".equals(document.name)) {
        if (presentationService.defaultUploadedPresentation) {
          if (document.current) {
            isDefaultPresentation = true
          }

          // Validate the filename on the request thread; only then run the slow
          // download and processing async for fast API responses
          def defaultPresentationUrl = presentationService.defaultUploadedPresentation
          def defaultPresFilename = resolvePresentationFilename(defaultPresentationUrl, '', false)
          if (defaultPresFilename == null) {
            log.error("Skipping default presentation: could not derive a valid filename from [${defaultPresentationUrl}]")
            invalidFilenameFound = true
          } else {
            pendingPresentationTasks << {
              presentationService.submitPresentationTask(conf.getInternalId(), "default presentation") {
                downloadAndProcessDocument(defaultPresentationUrl, conf.getInternalId(),
                        document.current /* default presentation */, defaultPresFilename, false,
                        true, isDefaultPresentation, isPreUploadedPresentationFromParameter);
              }
            }
          }
        } else {
          log.error "Default presentation could not be read, it is (" + presentationService.defaultUploadedPresentation + ")", "error"
        }
      } else {
        if (!StringUtils.isEmpty(document.@isPreUploadedPresentationFromParameter.toString())) {
          isPreUploadedPresentationFromParameter = java.lang.Boolean.parseBoolean(
                  document.@isPreUploadedPresentationFromParameter.toString());
        }
        // Extracting all properties inside the xml
        if (!StringUtils.isEmpty(document.@removable.toString())) {
          isRemovable = java.lang.Boolean.parseBoolean(document.@removable.toString());
        }
        if (!StringUtils.isEmpty(document.@downloadable.toString())) {
          boolean downloadRequested = java.lang.Boolean.parseBoolean(document.@downloadable.toString())
          isDownloadable = documentDownloadable(conf, downloadRequested)
          if (downloadRequested && !isDownloadable) {
            log.warn "Ignoring downloadable=true: downloadPresentationOriginalFile is disabled for meeting ${conf.getInternalId()}"
          }
        }
        // The array has already been processed to let the first be the current. (This way it is
        // ensured that only one document is current)
        if (index == 0 && isFromInsertAPI) {
          if (presentationListHasCurrent) {
            isCurrent = true
          }
        } else if (index == 0 && !isFromInsertAPI) {
          isDefaultPresentation = true
          isCurrent = true
        }

        // Verifying whether the document is a base64 encoded or a url to download.
        if (!StringUtils.isEmpty(document.@url.toString())) {
          def fileName;
          if (!StringUtils.isEmpty(document.@filename.toString())) {
            log.debug("user provided filename: [${document.@filename}]");
            fileName = document.@filename.toString();
          }

          // Validate the filename on the request thread, where failures are still
          // tied to the request; only then run the slow download and processing async
          def documentUrl = document.@url.toString()
          def presOrigFilename = resolvePresentationFilename(documentUrl, fileName, isPreUploadedPresentationFromParameter)
          if (presOrigFilename == null) {
            log.error("Skipping presentation [${documentUrl}]: could not derive a valid filename")
            invalidFilenameFound = true
          } else {
            pendingPresentationTasks << {
              presentationService.submitPresentationTask(conf.getInternalId(), documentUrl) {
                downloadAndProcessDocument(documentUrl, conf.getInternalId(), isCurrent /* default presentation */,
                        presOrigFilename, isDownloadable, isRemovable, isDefaultPresentation, isPreUploadedPresentationFromParameter);
              }
            }
          }
        } else if (!StringUtils.isEmpty(document.@name.toString())) {
          // Validate the document name on the request thread; only then run the
          // slow processing async
          def documentName = resolvePresentationFilename(null, document.@name.toString(), false)
          if (documentName == null) {
            log.error("Skipping raw-bytes presentation: invalid document name [${document.@name}]")
            invalidFilenameFound = true
          } else {
            pendingPresentationTasks << {
              // Decoded only once the request is accepted.
              def b64 = new Base64()
              def decodedBytes = b64.decode(document.text().getBytes())
              presentationService.submitPresentationTask(conf.getInternalId(), documentName) {
                processDocumentFromRawBytes(decodedBytes, documentName,
                        conf.getInternalId(), isCurrent, isDownloadable, isRemovable/* default presentation */, isDefaultPresentation);
              }
            }
          }
        } else {
          log.debug("presentation module config found, but it did not contain url or name attributes");
        }
      }
    }

    // For insertDocument, reject the whole request if any document had an invalid
    // filename so the caller reports a failure rather than a misleading SUCCESS.
    // For create, invalid documents are just skipped (logged above) and meeting
    // creation still proceeds with the valid ones.
    if (isFromInsertAPI && invalidFilenameFound) {
      log.warn("insertDocument rejected for meeting [${conf.getInternalId()}]: one or more documents had an invalid filename")
      return [status: DOCUMENTS_INVALID_FILENAME, tasks: [], requested: requested, dropped: dropped]
    }

    return [status: DOCUMENTS_READY, tasks: pendingPresentationTasks, requested: requested, dropped: dropped]
  }

  private Map processRequestXmlModules(String requestBody) {
    def xmlModules = [:]

    if (requestBody != null && requestBody != "") {
      def xml = new XmlSlurper().parseText(requestBody)
      xml.children().each { module ->
        log.debug("module found: [${module.@name}]")
        xmlModules.put(module.@name.toString(), module);
      }
    }

    return xmlModules
  }

  private Map processValidatedRequestXmlModules(String requestBody) {
    Map xmlModules = processRequestXmlModulesSafely(requestBody)
    if (xmlModules == null) return null

    return validatePresentationUploadUrls(xmlModules) ? xmlModules : null
  }

  private Map processRequestXmlModulesSafely(String requestBody) {
    try {
      return processRequestXmlModules(requestBody)
    } catch (org.xml.sax.SAXException e) {
      log.warn("Malformed XML request body: {}", e.getMessage())
      invalid(ERROR_MALFORMED_XML, ERROR_MALFORMED_XML_MESSAGE)
      return null
    }
  }

  private Boolean validatePresentationUploadUrls(Map xmlModules) {
    if (!validatePresentationUploadUrl(getFirstRequestParameter(PARAM_PRE_UPLOADED_PRESENTATION))) return false

    if (xmlModules.containsKey(MODULE_PRESENTATION)) {
      def modulePresentation = xmlModules.get(MODULE_PRESENTATION)
      for (document in modulePresentation.children()) {
        if (!validatePresentationUploadUrl(document.@url.toString())) return false
      }
    }

    return true
  }

  private Boolean validatePresentationUploadUrl(String url) {
    if (StringUtils.isEmpty(url) || isPresentationUrlSyntaxValid(url)) return true

    invalid(ERROR_INVALID_PRESENTATION_URL, ERROR_INVALID_PRESENTATION_URL_MESSAGE)
    return false
  }

  private String getFirstRequestParameter(String name) {
    String[] values = request.getParameterMap().get(name)
    return values == null || values.length == 0 ? null : values[0]
  }

  private Boolean isPresentationUrlSyntaxValid(String url) {
    try {
      new URI(url)
      URLDecoder.decode(url, URL_ENCODING)
      return true
    } catch (URISyntaxException e) {
      log.warn("Malformed presentation URL [{}]: {}", url, e.getMessage())
    } catch (IllegalArgumentException e) {
      log.warn("Malformed presentation URL [{}]: {}", url, e.getMessage())
    } catch (UnsupportedEncodingException e) {
      log.error("Could not validate presentation URL because UTF-8 is not supported", e)
    }

    return false
  }

  private String decodePresentationUrlFilename(String address) {
    try {
      def urlParts = address.tokenize("/")
      if (urlParts.isEmpty()) return ""
      return URLDecoder.decode(urlParts[-1], URL_ENCODING)
    } catch (IllegalArgumentException e) {
      log.warn("Could not decode presentation file name from URL [{}]: {}", address, e.getMessage())
    } catch (UnsupportedEncodingException e) {
      log.error("Couldn't decode the uploaded file name.", e)
    }

    return null
  }

  private processDocumentFromRawBytes(bytes, presOrigFilename, meetingId, current, isDownloadable, isRemovable,
                                  isDefaultPresentation) {
    def uploadFailed = false
    def uploadFailReasons = new ArrayList<String>()
    long maxFileSize = paramsProcessorUtil.getMaxPresentationFileUpload()

    // Gets the name minus the path from a full fileName.
    // a/b/c.txt --> c.txt
    def presFilename =  FilenameUtils.getName(presOrigFilename)
    def filenameExt = FilenameUtils.getExtension(presOrigFilename)
    def pres = null
    def presId = null

    if (presFilename == "" || filenameExt == "") {
        log.debug("Upload failed. Invalid filename " + presOrigFilename)
      uploadFailReasons.add("invalid_filename")
      uploadFailed = true
    } else if (bytes != null && bytes.length > maxFileSize) {
      log.warn("Upload failed. File too large: ${bytes.length} bytes exceeds max ${maxFileSize} bytes for meeting=[${meetingId}], filename=[${presOrigFilename}]")
      presId = Util.generatePresentationId(presFilename)
      uploadFailReasons.add("file_too_large")
      uploadFailed = true
      // Reported for create's documents as for insertDocument's: either way the caller already got
      // SUCCESS, and only this tells the presenter why the document is missing. Once the meeting has
      // started, as a conversion is: akka-apps drops it for a meeting it hasn't made yet.
      def refusedId = presId, refusedName = presFilename, refusedSize = bytes.length
      presentationService.whenMeetingStarted(meetingId) {
        meetingService.sendPresentationUploadMaxFilesizeMessage(
                refusedId, "DEFAULT_PRESENTATION_POD", meetingId, refusedName,
                "preupload-raw-authz-token", refusedSize, (int) Math.min(maxFileSize, Integer.MAX_VALUE))
      }
    } else {
      String presentationDir = presentationService.getPresentationDir()
      presId = Util.generatePresentationId(presFilename)

      File uploadDir = Util.createPresentationDir(meetingId, presentationDir, presId)
      if (uploadDir != null) {
        def newFilename = Util.createNewFilename(presId, filenameExt)
        pres = new File(uploadDir.absolutePath + File.separatorChar + newFilename);

        FileOutputStream fos = new java.io.FileOutputStream(pres)
        fos.write(bytes)
        fos.flush()
        fos.close()
      } else {
        log.warn "Upload failed. File Empty."
        uploadFailReasons.add("failed_to_download_file")
        uploadFailed = true
      }
    }

    // Hardcode pre-uploaded presentation to the default presentation window
    if (SupportedFileTypes.isPresentationMimeTypeValid(pres, filenameExt)) {
      processUploadedFile("DEFAULT_PRESENTATION_POD",
              meetingId,
              presId,
              presFilename,
              pres,
              current,
              "preupload-raw-authz-token",
              uploadFailed,
              uploadFailReasons,
              isDownloadable,
              isRemovable,
              isDefaultPresentation,
      )
    } else {
      if (pres != null) {
        sendInvalidMimeType(meetingId, presId, presFilename, pres, filenameExt, current,
                "preupload-raw-authz-token", isDefaultPresentation)
      }
      org.bigbluebutton.presentation.Util.deleteDirectoryFromFileHandlingErrors(pres)
    }
  }

  /**
   * Derives and validates a presentation's original filename, either from the
   * caller-provided name or from the last segment of the download address.
   * Runs on the request thread, before the async download/processing task is
   * submitted, so invalid filenames are detected while the request is still
   * being handled. Returns null when no valid filename can be derived.
   */
  private String resolvePresentationFilename(address, String providedFilename, Boolean allowMissingExtension) {
    String presOrigFilename
    if (StringUtils.isEmpty(providedFilename)) {
      try {
        // Derive the name from the URL path only, dropping any query string or
        // fragment (e.g. presigned S3 links carry ?X-Amz-... parameters that are
        // not part of the filename), then percent-decode it.
        String urlPath = new URL(address.toString()).getPath()
        presOrigFilename = URLDecoder.decode(FilenameUtils.getName(urlPath), "UTF-8")
      } catch (MalformedURLException | UnsupportedEncodingException | IllegalArgumentException e) {
        log.error "Couldn't decode the uploaded file name from [${address}].", e
        return null
      }
    } else {
      presOrigFilename = providedFilename
    }

    String presFilename = FilenameUtils.getName(presOrigFilename)
    String filenameExt = FilenameUtils.getExtension(presOrigFilename)
    if (StringUtils.isEmpty(presFilename) || (StringUtils.isEmpty(filenameExt) && !allowMissingExtension)) {
      log.error("Invalid presentation filename [${presOrigFilename}]")
      return null
    }
    return presOrigFilename
  }

  private downloadAndProcessDocument(address, meetingId, current, presOrigFilename, isDownloadable, isRemovable,
                                 isDefaultPresentation, isPreUploadedPresentationFromParameter) {
    log.debug("ApiController#downloadAndProcessDocument(${address}, ${meetingId}, ${presOrigFilename})");

    def uploadFailed = false
    def uploadFailReasons = new ArrayList<String>()
    long maxFileSize = paramsProcessorUtil.getMaxPresentationFileUpload()

    // Gets the name minus the path from a full fileName.
    // a/b/c.txt --> c.txt
    def presFilename =  FilenameUtils.getName(presOrigFilename)
    def filenameExt = FilenameUtils.getExtension(presOrigFilename)
    def pres = null
    def presId

    if (presFilename == "" || (filenameExt == "" && !isPreUploadedPresentationFromParameter)) {
      log.debug("presentation is null by default")
      return
    } else {
      String presentationDir = presentationService.getPresentationDir()
      presId = Util.generatePresentationId(presFilename)
      File uploadDir = Util.createPresentationDir(meetingId, presentationDir, presId)
      if (uploadDir != null) {
        def newFilename = Util.createNewFilename(presId, filenameExt)
        def newFilePath = uploadDir.absolutePath + File.separatorChar + newFilename

        def downloadResult = presDownloadService.savePresentation(meetingId, newFilePath, address, maxFileSize)
        switch (downloadResult) {
          case DownloadResult.SUCCESS:
            pres = new File(newFilePath)
            break
          case DownloadResult.TOO_LARGE:
            log.warn("Upload failed. Downloaded file exceeded max ${maxFileSize} bytes for meeting=[${meetingId}], url=[${address}]")
            uploadFailReasons.add("file_too_large")
            uploadFailed = true
            // Reported for create's documents as for insertDocument's: either way the caller already
            // got SUCCESS, and only this tells the presenter why the document is missing. Once the
            // meeting has started, as a conversion is: akka-apps drops it for a meeting it hasn't made yet.
            def refusedId = presId, refusedName = presFilename
            presentationService.whenMeetingStarted(meetingId) {
              meetingService.sendPresentationUploadMaxFilesizeMessage(
                      refusedId, "DEFAULT_PRESENTATION_POD", meetingId, refusedName,
                      "preupload-download-authz-token", (int) Math.min(maxFileSize, Integer.MAX_VALUE), (int) Math.min(maxFileSize, Integer.MAX_VALUE))
            }
            break
          default:
            log.error("Failed to download presentation=[${address}], meeting=[${meetingId}], fileName=[${presOrigFilename}]")
            uploadFailReasons.add("failed_to_download_file")
            uploadFailed = true
        }

        if (pres != null && isPreUploadedPresentationFromParameter && filenameExt.isEmpty()) {
          String fileExtension = SupportedFileTypes.detectFileExtensionBasedOnMimeType(pres)
          newFilename = Util.createNewFilename(presId, fileExtension)
          newFilePath = uploadDir.absolutePath + File.separatorChar + newFilename
          File destination = new File(newFilePath)
          filenameExt = fileExtension
          presFilename = Util.createNewFilename(presFilename, fileExtension)
          if (pres.renameTo(destination)) {
            log.info("Presentation coming from URL parameter is at ${destination.getAbsolutePath()}")
            pres = destination
          } else {
            log.error("Error while renaming presentation from URL parameter to ${destination.getAbsolutePath()}, " +
                    "consider sending it through `/insertDocument`")
          }
        }
      } else {
        log.error("Null presentation directory meeting=[${meetingId}], presentationDir=[${presentationDir}], presId=[${presId}]")
        uploadFailReasons.add("null_presentation_dir")
        uploadFailed = true
      }
    }

    if (SupportedFileTypes.isPresentationMimeTypeValid(pres, filenameExt)) {
      // Hardcode pre-uploaded presentation to the default presentation window
      processUploadedFile(
              "DEFAULT_PRESENTATION_POD",
              meetingId,
              presId,
              presFilename,
              pres,
              current,
              "preupload-download-authz-token",
              uploadFailed,
              uploadFailReasons,
              isDownloadable,
              isRemovable,
              isDefaultPresentation,
      )
    } else {
      if (pres != null) {
        sendInvalidMimeType(meetingId, presId, presFilename, pres, filenameExt, current,
                "preupload-download-authz-token", isDefaultPresentation)
      }
      org.bigbluebutton.presentation.Util.deleteDirectoryFromFileHandlingErrors(pres)
      log.error("Document [${address}] sent is not supported as a presentation")
    }
  }

  // A document bbb-web has (pres is null when it couldn't be fetched or written, and that is
  // reported, or not, where it failed) but won't convert, because of its type or a type that doesn't
  // match its extension, is reported as INVALID_MIME_TYPE, as an upload of it is. Otherwise the caller
  // got SUCCESS and the presenter is never told why the document is missing. Call it before the file
  // is deleted: the message carries the type found in it.
  private sendInvalidMimeType(meetingId, presId, filename, File presFile, filenameExt, current, authzToken,
                              isDefaultPresentation) {
    UploadedPresentation uploadedPres = new UploadedPresentation("DEFAULT_PRESENTATION_POD",
            meetingId,
            presId,
            filename,
            presentationService.presentationBaseUrl,
            current,
            authzToken,
            false,
            new ArrayList<String>(),
            isDefaultPresentation
    )
    presentationService.sendDocConversionFailedOnMimeType(uploadedPres,
            SupportedFileTypes.detectMimeType(presFile), filenameExt)
  }


  private processUploadedFile(podId, meetingId, presId, filename, presFile, current,
                          authzToken, uploadFailed, uploadFailReasons, isDownloadable, isRemovable, isDefaultPresentation ) {
    def presentationBaseUrl = presentationService.presentationBaseUrl
    // TODO add podId
    UploadedPresentation uploadedPres = new UploadedPresentation(podId,
            meetingId,
            presId,
            filename,
            presentationBaseUrl,
            current,
            authzToken,
            uploadFailed,
            uploadFailReasons,
            isDefaultPresentation
    )
    uploadedPres.setUploadedFile(presFile);
    if (isRemovable != null) {
      uploadedPres.setRemovable(isRemovable);
    }
    if (isDownloadable != null && isDownloadable){
      uploadedPres.setDownloadable();
    }
    presentationService.processUploadedPresentation(uploadedPres);
  }

  private respondWithInsertDocument(String returnCode, String msgKey, String msg) {
    withFormat {
      xml {
        render(text: responseBuilder.buildInsertDocumentResponse(msgKey, msg, returnCode), contentType: "text/xml")
      }
      '*' {
        render(text: responseBuilder.buildInsertDocumentResponse(msgKey, msg, returnCode), contentType: "text/xml")
      }
    }
  }

  private respondWithInsertDocumentRateLimited(String externalMeetingId, String internalMeetingId) {
    log.warn("Rejecting insertDocument: rate limit exceeded. meetingID={} internalMeetingID={}",
            externalMeetingId, internalMeetingId)
    respondWithInsertDocument(RESP_CODE_FAILED, "rateLimitExceeded",
            "Too many presentation upload requests, please try again later.")
  }

  private static String droppedDocumentsMessage(Map documents) {
    int accepted = documents.requested - documents.dropped
    return "Only the first ${accepted} of ${documents.requested} presentations are being uploaded; " +
            "at most ${accepted} are accepted per request."
  }

  private respondWithConference(meeting, msgKey, msg) {
    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      xml {
        log.debug "Rendering as xml"
        render(text: responseBuilder.buildMeeting(meeting, msgKey, msg, RESP_CODE_SUCCESS), contentType: "text/xml")
      }
      '*' {
          render(text: responseBuilder.buildMeeting(meeting, msgKey, msg, RESP_CODE_SUCCESS), contentType: 'text/xml')
      }
    }
  }

  private getUserSession(token) {
    if (token == null) {
      return null
    }

    UserSession us = meetingService.getUserSessionWithSessionToken(token)
    if (us == null) {
      log.info("Cannot find UserSession for token ${token}")
    }

    return us
  }

  // Can be removed. Input sanitization is performed in the ValidationService.
  private def sanitizeInput (input) {
    if(input == null)
      return

    if(!("java.lang.String".equals(input.getClass().getName())))
      return input

    StringUtils.strip(input.replaceAll("\\p{Cntrl}", ""));
  }

  private sanitizeSessionToken(param) {
    if (param == null) {
      log.info("sanitizeSessionToken: token is null")
      return null
    }

    if (StringUtils.isEmpty(param)) {
      log.info("sanitizeSessionToken: token is empty")
      return null
    }

    return StringUtils.strip(param)
  }

  private Boolean hasValidSession(token) {
    UserSession us = getUserSession(token)
    if (us == null) {
      return false
    }

    if (!session[token]) {
      log.info("Session for token ${token} not found")

      Boolean allowRequestsWithoutSession = meetingService.getAllowRequestsWithoutSession(token)
      if (!allowRequestsWithoutSession) {
        log.info("Meeting related to ${token} doesn't allow requests without session")
        return false
      }
    }

    log.info("Token ${token} is valid")
    return true
  }

  private void logSession() {
    Enumeration<String> e = session.getAttributeNames()
    log.info("---------- Session attributes ----------")
    while(e.hasMoreElements()) {
      String attribute = (String) e.nextElement()
      log.info("${attribute}: ${session[attribute]}")
    }
    log.info("--------------------------------------")
  }

  private void logSessionInfo() {
    log.info("***** Session Info ****")
    log.info("ID - ${session.getId()}")
    log.info("Creation Time - ${session.getCreationTime()}")
    log.info("Last Accessed Time - ${session.getLastAccessedTime()}")
    log.info("Max Inactive Interval - ${session.getMaxInactiveInterval}")
    log.info("***********************")
  }

  // Validate maxParticipants constraint
  private Boolean hasReachedMaxParticipants(meeting, us) {
    // Meeting object calls it maxUsers to build up the drama
    int maxParticipants = meeting.getMaxUsers();
    // When is set to 0, the validation is ignored
    Boolean enabled = maxParticipants > 0;
    // Users refreshing page or reconnecting must be identified
    Boolean rejoin = meeting.getUserById(us.internalUserId) != null;
    // User are able to rejoin if he already joined previously with the same extId
    Boolean userExtIdAlreadyJoined = meeting.getUsersWithExtId(us.externUserID).size() > 0
    // Bot users should not be affected by max partiicpants limitation
    Boolean isBot = us.bot
    // Users that already joined the meeting
    // It will count only unique users in order to avoid the same user from filling all slots
    int joinedUniqueUsers = meeting.countUniqueExtIds()

    log.info("Joined users - ${joinedUniqueUsers}")

    Boolean reachedMax = joinedUniqueUsers >= maxParticipants;
    if (enabled && !rejoin && !userExtIdAlreadyJoined && reachedMax && !isBot) {
      return true;
    }

    return false;
  }

  private void respondWithJSONError(msgKey, msgValue, destUrl) {
    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      json {
        def builder = new JsonBuilder()
        builder.response {
          returncode RESP_CODE_FAILED
          messageKey msgKey
          message msgValue
          url destUrl
        }
        render(contentType: "application/json", text: builder.toPrettyString())
      }
    }
  }

  private void respondWithErrors(errorList, redirectResponse = false) {
    log.debug CONTROLLER_NAME + "#invalid"
    if (redirectResponse) {
      ArrayList<Object> errors = new ArrayList<Object>();
      errorList.getErrors().each { error ->
        Map<String, String> errorMap = new LinkedHashMap<String, String>()
        errorMap.put("key", error[0])
        errorMap.put("message", error[1])
        errors.add(errorMap)
      }

      JSONArray errorsJSONArray = new JSONArray(errors);
      log.debug errorsJSONArray

      respondWithRedirect(errorsJSONArray)
    } else {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildErrors(errorList.getErrors(), RESP_CODE_FAILED), contentType: "text/xml")
        }
        json {
          log.debug "Rendering as json"
          def builder = new JsonBuilder()
          builder.response {
            returncode RESP_CODE_FAILED
            messageKey key
            message msg
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
        '*' {
            render(text: responseBuilder.buildErrors(errorList.getErrors(), RESP_CODE_FAILED), contentType: "text/xml")
        }
      }
    }
  }

  //TODO: method added for backward compatibility, it will be removed in next versions after 0.8
  private void invalid(key, msg, redirectResponse = false, errorRedirectUrl = "", useLogoutUrl = true) {
    // Note: This xml scheme will be DEPRECATED.
    log.debug CONTROLLER_NAME + "#invalid " + msg
    if (redirectResponse) {
      ArrayList<Object> errors = new ArrayList<Object>();
      Map<String, String> errorMap = new LinkedHashMap<String, String>()
      errorMap.put("key", key)
      errorMap.put("message", msg)
      errors.add(errorMap)

      JSONArray errorsJSONArray = new JSONArray(errors)
      log.debug "JSON Errors {}", errorsJSONArray.toString()

      respondWithRedirect(errorsJSONArray, errorRedirectUrl, useLogoutUrl)
    } else {
      response.addHeader("Cache-Control", "no-cache")
      withFormat {
        xml {
          render(text: responseBuilder.buildError(key, msg, RESP_CODE_FAILED), contentType: "text/xml")
        }
        json {
          log.debug "Rendering as json"
          def builder = new JsonBuilder()
          builder.response {
            returncode RESP_CODE_FAILED
            messageKey key
            message msg
          }
          render(contentType: "application/json", text: builder.toPrettyString())
        }
        '*' {
          render(text: responseBuilder.buildError(key, msg, RESP_CODE_FAILED), contentType: "text/xml")
        }
      }
    }
  }

  private String subLogoutParams(logoutUrl, meetingID, userID, fullName) {
    String newURL = logoutUrl;
    String userName = fullName != null ? validationService.encodeString(fullName) : "";

    newURL = newURL.replace('%%MEETINGID%%', meetingID != null ? meetingID : "");
    newURL = newURL.replace('%%USERID%%', userID != null ? userID : "");
    newURL = newURL.replace('%%USERNAME%%', userName);

    return newURL;
  }

  private void respondWithRedirect(errorsJSONArray, redirectUrl = "", useLogoutUrl = true) {
    String uriString = paramsProcessorUtil.getDefaultLogoutUrl();

    // Its first value, since a repeated one is refused through it
    String logoutURL = getFirstRequestParameter("logoutURL")
    if (useLogoutUrl && !StringUtils.isEmpty(logoutURL)) {
      uriString = logoutURL
    }

    // If logoutUrl strings get here with %%FIELDS%% we don't
    // have enough info to construct them, so just clear the fields
    uriString = subLogoutParams(uriString, "", "", "");

    if(!StringUtils.isEmpty(redirectUrl)) {
      try {
        uriString = redirectUrl;
      } catch(Exception ignored) {}
    }

    URI oldUri
    try {
      oldUri = URI.create(uriString)
    } catch (IllegalArgumentException ignored) {
      // A URL that doesn't parse can't take the errors: the default logout URL does
      oldUri = URI.create(subLogoutParams(paramsProcessorUtil.getDefaultLogoutUrl(), "", "", ""))
    }
    String newQuery = oldUri.getQuery();

    if (newQuery == null) {
      newQuery = "errors="
    } else {
      newQuery += "&" + "errors="
    }
    newQuery += errorsJSONArray

    URI newUri = new URI(oldUri.getScheme(), oldUri.getAuthority(), oldUri.getPath(), newQuery, oldUri.getFragment())

    log.debug "Constructed logout URL {}", newUri.toString()
    redirect(url: newUri)
  }

  private Map.Entry<String, String> validateRequest(ValidationService.ApiCall apiCall, HttpServletRequest request) {
    Map<String, String> violations = validationService.validate(apiCall, request)
    Map.Entry<String, String> response = null

    if(!violations.isEmpty()) {
      for (Map.Entry<String, String> violation: violations.entrySet()) {
        log.error violation.getValue()
      }

      if (violations.containsKey("checksumError")) {
        response = new AbstractMap.SimpleEntry<String, String>("checksumError", violations.get("checksumError"))
      }

      if(response == null) {
        for(Map.Entry<String, String> violation: violations.entrySet()) {
          response = new AbstractMap.SimpleEntry<String, String>(violation.getKey(), violation.getValue())
          break
        }
      }
    }

    return response
  }

}
