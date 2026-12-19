/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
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


import org.apache.commons.io.FilenameUtils
import org.bigbluebutton.api.MeetingService
import org.bigbluebutton.api.ParamsProcessorUtil
import org.bigbluebutton.api.Util
import org.bigbluebutton.api.domain.UserSession
import org.bigbluebutton.api.messaging.messages.PresentationUploadToken
import org.bigbluebutton.api.util.ParamsUtil
import org.bigbluebutton.presentation.SupportedFileTypes
import org.bigbluebutton.presentation.UploadedPresentation
import org.bigbluebutton.web.filters.PresentationUploadFilter
import org.bigbluebutton.web.services.PresentationService
import org.grails.web.mime.DefaultMimeUtility
import org.springframework.web.util.UriComponentsBuilder

import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import java.nio.charset.StandardCharsets
import java.util.regex.Pattern

class PresentationController {
  MeetingService meetingService
  PresentationService presentationService
  // The page-token key bbbWebApiGWApp signs with (resources.xml), injected by name. The checks
  // use it rather than presentationService.pageTokenSecret, which a beans.* line in
  // /etc/bigbluebutton/bbb-web.properties can replace. def, not String: Spring does not
  // autowire String properties by name.
  def pageTokenKey
  ParamsProcessorUtil paramsProcessorUtil
  DefaultMimeUtility grailsMimeUtility

  private static final Pattern SLIDE_URI_PATTERN = Pattern.compile(
    '/bigbluebutton/presentation/([A-Za-z0-9\\-]+)/([A-Za-z0-9\\-]+)/([A-Za-z0-9\\-]+)/(svg|thumbnail|textfiles|png)/(\\d+)'
  )
  private static final Pattern DOWNLOAD_URI_PATTERN = Pattern.compile(
    '/bigbluebutton/presentation/download/([A-Za-z0-9\\-]+)/([A-Za-z0-9\\-]+)'
  )
  private static final Pattern PDF_URI_PATTERN = Pattern.compile(
    '/bigbluebutton/presentation/([A-Za-z0-9\\-]+)/([A-Za-z0-9\\-]+)/([A-Za-z0-9\\-]+)/pdf/([A-Za-z0-9]+)/annotated_slides\\.pdf'
  )

  private static final Pattern UPLOAD_URI_PATTERN = PresentationUploadFilter.UPLOAD_URI_PATTERN

  private static final int MAX_LOGGED_PARAM_LENGTH = 64

  private static String sanitizeForLog(Object value) {
    if (value == null) return "null"
    String sanitized = String.valueOf(value).replaceAll('[^A-Za-z0-9_./-]', '?')
    return sanitized.length() > MAX_LOGGED_PARAM_LENGTH ?
            sanitized.substring(0, MAX_LOGGED_PARAM_LENGTH) + "..." : sanitized
  }

  def checkPresentationAuthorization = {
    try {
      def uri = request.getHeader("x-original-uri")
      if (uri == null) {
        response.setStatus(401)
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'text/plain'
        response.outputStream << 'unauthorized'
        return
      }

      def sessionToken = ParamsUtil.getSessionToken(uri)
      UserSession userSession = meetingService.getUserSessionWithSessionToken(sessionToken)
      Boolean allowRequestsWithoutSession = meetingService.getAllowRequestsWithoutSession(sessionToken)
      Boolean isSessionTokenInvalid = !session[sessionToken] && !allowRequestsWithoutSession

      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'

      if (userSession == null || isSessionTokenInvalid) {
        response.setStatus(401)
        response.outputStream << 'unauthorized'
        return
      }

      def uriPath = uri.split('\\?')[0]

      def slideMatcher = SLIDE_URI_PATTERN.matcher(uriPath)
      if (slideMatcher.matches()) {
        def conferenceFromUri = slideMatcher.group(1)
        def roomFromUri = slideMatcher.group(2)
        if (conferenceFromUri != userSession.meetingID || roomFromUri != userSession.meetingID) {
          response.setStatus(403)
          response.outputStream << 'forbidden'
          return
        }

        def pageToken = extractQueryParam(uri, "pageToken")
        def conference = slideMatcher.group(1)
        def room = slideMatcher.group(2)
        def presId = slideMatcher.group(3)
        def pageNum = slideMatcher.group(5)
        def expectedToken = generatePageToken(conference, room, presId, Integer.parseInt(pageNum), pageTokenKey)
        if (pageToken == null || pageToken != expectedToken) {
          response.setStatus(403)
          response.outputStream << 'invalid-token'
          return
        }

        response.setStatus(200)
        response.outputStream << 'authorized'
        return
      }

      def downloadMatcher = DOWNLOAD_URI_PATTERN.matcher(uriPath)
      if (downloadMatcher.matches()) {
        def meetingIdFromUri = downloadMatcher.group(1)
        if (meetingIdFromUri != userSession.meetingID) {
          response.setStatus(403)
          response.outputStream << 'forbidden'
          return
        }

        response.setStatus(200)
        response.outputStream << 'authorized'
        return
      }

      def pdfMatcher = PDF_URI_PATTERN.matcher(uriPath)
      if (pdfMatcher.matches()) {
        def meetingIdFromUri = pdfMatcher.group(2)
        if (meetingIdFromUri != userSession.meetingID) {
          response.setStatus(403)
          response.outputStream << 'forbidden'
          return
        }

        response.setStatus(200)
        response.outputStream << 'authorized'
        return
      }

      response.setStatus(403)
      response.outputStream << 'forbidden'
    } catch (Exception e) {
      log.error("Error in checkPresentationAuthorization.\n" + e.getMessage())
      response.setStatus(401)
      response.contentType = 'text/plain'
      response.outputStream << 'unauthorized'
    }
  }

  private static String extractQueryParam(String uri, String paramName) {
    return UriComponentsBuilder.fromUriString(uri).build().getQueryParams().getFirst(paramName)
  }

  private static String generatePageToken(String conference, String room, String presId, int page, String secret) {
    Mac mac = Mac.getInstance("HmacSHA256")
    mac.init(new SecretKeySpec(secret.getBytes(StandardCharsets.UTF_8), "HmacSHA256"))
    return mac.doFinal("${conference}|${room}|${presId}|${page}".getBytes(StandardCharsets.UTF_8)).collect { String.format('%02x', it) }.join()
  }

  private boolean rejectInvalidPresentationPath(Object conference, Object room, Object presentationName) {
    try {
      presentationService.presentationDirectory(conference, room, presentationName)
      return false
    } catch (IllegalArgumentException ignored) {
      response.setStatus(403)
      return true
    }
  }

  // True when presFilename names the PDF converted from a separately uploaded
  // original: the converter always writes <presId>.pdf next to the original
  // <presId>.<ext>. Any other file (a PDF/image upload included) is the original.
  private static boolean isConvertedPdf(File presDir, String presId, String presFilename) {
    if (presDir == null || FilenameUtils.getExtension(presFilename ?: "") != "pdf") return false
    String prefix = presId + "."
    return presDir.listFiles()?.any { File f ->
      String ext = f.name.startsWith(prefix) ? f.name.substring(prefix.length()) : ""
      f.isFile() && ext && !ext.contains(".") && !ext.equalsIgnoreCase("pdf")
    } ?: false
  }

  private UserSession validateSession() {
    def sessionToken = params.sessionToken
    if (!sessionToken) return null
    UserSession userSession = meetingService.getUserSessionWithSessionToken(sessionToken)
    Boolean allowRequestsWithoutSession = meetingService.getAllowRequestsWithoutSession(sessionToken)
    if (userSession == null || (!session[sessionToken] && !allowRequestsWithoutSession)) return null
    return userSession
  }

  def checkPresentationBeforeUploading = {
    try {
      def maxUploadFileSize = paramsProcessorUtil.getMaxPresentationFileUpload()
      def presentationToken = request.getHeader("x-presentation-token")
      def originalContentLengthString = request.getHeader("x-original-content-length")

      def originalContentLength = 0
      // x-original-content-length may be missing (for example in CORS OPTION requests)
      if (null != originalContentLengthString && originalContentLengthString.isNumber()) {
        originalContentLength = originalContentLengthString as int
      }
      if (request.getHeader("x-original-method") == 'OPTIONS') {
        if (meetingService.authzTokenIsValid(presentationToken)) {
          log.debug "OPTIONS SUCCESS \n"
          response.setStatus(200)
          response.addHeader("Cache-Control", "no-cache")
          response.contentType = 'text/plain'
          response.outputStream << 'upload-success';
          return;
        } else {
          log.debug "OPTIONS FAIL\n"
          response.setStatus(403)
          response.addHeader("Cache-Control", "no-cache")
          response.contentType = 'text/plain'
          response.outputStream << 'upload-fail';
          return;
        }
      }

      if (null != presentationToken
          && meetingService.authzTokenIsValid(presentationToken) // this we do in the upload handling
          && originalContentLength < maxUploadFileSize
          && 0 != originalContentLength) {
        log.debug "SUCCESS\n"
        response.setStatus(200);
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'text/plain'
        response.outputStream << 'upload-success';
      } else {
        log.debug "NO SUCCESS \n"

        // An unknown or already used token is refused as such: there is no upload to report a
        // file size error on, and without x-file-too-large nginx answers 403 rather than 413.
        PresentationUploadToken presUploadToken = meetingService.getPresentationUploadToken(presentationToken);
        if (presUploadToken == null) {
          response.setStatus(403);
          response.addHeader("Cache-Control", "no-cache")
          response.contentType = 'text/plain'
          response.outputStream << 'invalid auth token';
          return;
        }

        //Send upload error message
        meetingService.sendPresentationUploadMaxFilesizeMessage(presUploadToken, originalContentLength, maxUploadFileSize as int);

        response.setStatus(403);
        response.addHeader("Cache-Control", "no-cache")
        response.addHeader("x-file-too-large", "1")
        response.contentType = 'text/plain'
        response.outputStream << 'file-empty';
      }
    } catch (IOException e) {
      log.error("Error in checkPresentationBeforeUploading.\n" + e.getMessage());
    }
  }

  def upload = {
    // The token is taken from the request path, which is the only form the upload endpoint is
    // reachable through. Anything else is refused without consuming a token.
    def requestUri = request.requestURI == null ? "" : request.requestURI.split('\\?')[0]
    def uriMatcher = UPLOAD_URI_PATTERN.matcher(requestUri)
    if (!uriMatcher.matches()) {
      log.debug("Refusing presentation upload that did not arrive on the upload path." +
              " uri=" + sanitizeForLog(requestUri))
      response.setStatus(403)
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'invalid auth token'
      return
    }
    def authzToken = uriMatcher.group(1)

    // Atomically validate and consume the single-use authorization token.
    // Only the first concurrent POST with a given token gets a non-null result;
    // any replay (or an unknown token) gets null and is rejected.
    PresentationUploadToken presUploadToken = meetingService.consumePresentationUploadToken(authzToken)
    if (presUploadToken == null) {
      log.debug "WARNING! AuthzToken=" + sanitizeForLog(authzToken) + " was not valid (or already used) in meetingId=" + sanitizeForLog(params.conference)
      response.setStatus(403)
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'invalid auth token'
      return
    }

    if (!presUploadToken.isValidFor(params.conference)) {
      log.warn "Presentation upload token scope mismatch for requested meetingId=" + sanitizeForLog(params.conference)
      // The token is spent, so this upload cannot be sent again. A request whose body was cut
      // short (the client left, or stalled until the connection timed out) also ends here, with
      // no parameters at all and nobody left to answer, so bbb-apps-akka is told that it failed.
      meetingService.sendPresentationUploadFailedMessage(presUploadToken, "Upload request refused or incomplete")
      response.setStatus(403)
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'upload token scope mismatch'
      return
    }

    def meetingId = presUploadToken.meetingId
    if (Util.isMeetingIdValidFormat(meetingId)) {
      def meeting = meetingService.getNotEndedMeetingWithId(meetingId)
      if (meeting == null) {
        log.debug("Upload failed. No meeting running " + meetingId)
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'text/plain'
        response.outputStream << 'no-meeting'
        return
      }
    } else {
      log.debug("Upload failed. Invalid meeting id format " + meetingId)
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'no-meeting';
      return
    }

    if (meetingService.isMeetingWithDisabledPresentation(meetingId)) {
      log.error "This meeting has presentation as a disabledFeature, it is not possible to upload anything"
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'presentation in disabled features'
      return
    }

    def isDownloadable = params.boolean('is_downloadable') //instead of params.is_downloadable
    // The original-file download setting also governs a download requested at
    // upload time.
    if (isDownloadable && meetingService.isMeetingWithDisabledFeature(meetingId, "downloadPresentationOriginalFile")) {
      log.warn "Ignoring is_downloadable=true: downloadPresentationOriginalFile is disabled for meeting ${meetingId}"
      isDownloadable = false
    }
    def expandAnimations = paramsProcessorUtil.isAllowPptxAnimationExpansion() && params.boolean('expand_animations')
    def podId = presUploadToken.podId
    if (params.pod_id != null && params.pod_id != podId) {
      log.warn("Ignoring pod_id parameter that does not match the upload token." +
              " meetingId=" + meetingId +
              " presentationId=" + presUploadToken.presentationId +
              " tokenPodId=" + podId +
              " requestedPodId=" + sanitizeForLog(params.pod_id))
    }

    // Defaults current to false (optional upload parameter)
    def current = false
    
    if (null != params.current) {
      current = params.current.toBoolean()
    }
    
    log.debug "Presentation pod from upload token: " + podId

    def uploadFailed = false
    def uploadFailReasons = new ArrayList<String>()
    def presOrigFilename = ""
    def presFilename = ""
    def filenameExt = ""
    def presId = presUploadToken.presentationId
    def pres = null
    def temporaryPresentationId = params.temporaryPresentationId

    def file = request.getFile('fileUpload')
    if (file && !file.empty) {
      presOrigFilename = file.getOriginalFilename()
      // Gets the name minus the path from a full fileName.
      // a/b/c.txt --> c.txt
      presFilename =  FilenameUtils.getName(presOrigFilename)
      presFilename = ParamsUtil.stripTags(presFilename)
      filenameExt = FilenameUtils.getExtension(presFilename)
    } else {
      log.warn "Upload failed. File Empty."
      uploadFailReasons.add("uploaded_file_empty")
      uploadFailed = true
    }

    if (presFilename == "" || filenameExt == "") {
      log.debug("Upload failed. Invalid filename " + sanitizeForLog(presOrigFilename))
      uploadFailReasons.add("invalid_filename")
      uploadFailed = true
    } else {
      String presentationDir = presentationService.getPresentationDir()
      File uploadDir = Util.createPresentationDir(meetingId, presentationDir, presId)
      if (uploadDir != null) {
        def newFilename = Util.createNewFilename(presId, filenameExt)
        pres = new File(uploadDir.absolutePath + File.separatorChar + newFilename)
        file.transferTo(pres)
      }
    }

    log.debug("processing file upload " + sanitizeForLog(presFilename) + " (presId: " + presId + ")")
    def presentationBaseUrl = presentationService.presentationBaseUrl
    def isPresentationMimeTypeValid = SupportedFileTypes.isPresentationMimeTypeValid(pres, filenameExt)
    UploadedPresentation uploadedPres = new UploadedPresentation(
            podId,
            meetingId,
            presId,
            temporaryPresentationId,
            presFilename,
            presentationBaseUrl,
            current,
            authzToken,
            uploadFailed,
            uploadFailReasons
    )
    uploadedPres.setSystemUpload(presUploadToken.isSystemUpload())
    if (isPresentationMimeTypeValid) {
      if (expandAnimations && filenameExt.equalsIgnoreCase("pptx")) {
        File marker = new File(pres.absolutePath + ".expand-animations")
        try {
          if (!marker.createNewFile() && !marker.isFile()) {
            throw new IOException("Unable to create PowerPoint animation expansion marker")
          }
          log.info("PowerPoint animation expansion requested for " + presFilename + " (presId: " + presId + ")")
        } catch (IOException e) {
          log.error("Unable to create PowerPoint animation expansion marker for " + presFilename, e)
          org.bigbluebutton.presentation.Util.deleteDirectoryFromFileHandlingErrors(pres)
		  meetingService.sendPresentationUploadFailedMessage(
			  presUploadToken,
			  "Unable to create PowerPoint animation expansion marker"
          )
          response.status = 500
          response.addHeader("Cache-Control", "no-cache")
          response.contentType = 'text/plain'
          response.outputStream << 'upload-failed'
          return
        }
      }
      if (isDownloadable) {
        log.debug "@Setting file to be downloadable..."
        uploadedPres.setDownloadable();
      }
      uploadedPres.setUploadedFile(pres);
      presentationService.processUploadedPresentation(uploadedPres)
      log.debug("file upload success " + sanitizeForLog(presFilename))
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'upload-success'
    } else {
      def mimeType = SupportedFileTypes.detectMimeType(pres)
      presentationService.sendDocConversionFailedOnMimeType(uploadedPres, mimeType, filenameExt)
      org.bigbluebutton.presentation.Util.deleteDirectoryFromFileHandlingErrors(pres)
      log.debug("file upload failed " + sanitizeForLog(presFilename))
      response.addHeader("Cache-Control", "no-cache")
      response.contentType = 'text/plain'
      response.outputStream << 'upload-failed'
    }
  }

  def testConversion = {
    presentationService.testConversionProcess()
  }

  def showSvgImage = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presentationName = params.presentation_name
    def conf = params.conference
    def rm = params.room
    def slide = params.id

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, presentationName)) return
    def pageToken = params.pageToken
    if (!slide?.isInteger()) { response.setStatus(403); return }
    def expected = generatePageToken(conf, rm, presentationName, Integer.parseInt(slide), pageTokenKey)
    if (pageToken == null || pageToken != expected) { response.setStatus(403); return }

    log.error("Nginx should be serving this SVG file! meetingId=" + conf + ",presId=" + presentationName + ",page=" + slide);

    InputStream is = null;
    try {
      def pres = presentationService.showSvgImage(conf, rm, presentationName, slide)
      if (pres.exists()) {
        def bytes = pres.readBytes()
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'image/svg+xml'
        response.outputStream << bytes;
      }
    } catch (IOException e) {
      log.error("Failed to read SVG file. meetingId=" + conf + ",presId=" + presentationName + ",page=" + slide);
      log.error("Error reading SVG file.\n" + e.getMessage());
    }
  }

  def showThumbnail = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presentationName = params.presentation_name
    def conf = params.conference
    def rm = params.room
    def thumb = params.id

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, presentationName)) return
    def pageToken = params.pageToken
    if (!thumb?.isInteger()) { response.setStatus(403); return }
    def expected = generatePageToken(conf, rm, presentationName, Integer.parseInt(thumb), pageTokenKey)
    if (pageToken == null || pageToken != expected) { response.setStatus(403); return }

    log.error("Nginx should be serving this thumb file! meetingId=" + conf + ",presId=" + presentationName + ",page=" + thumb);

    InputStream is = null;
    try {
      def pres = presentationService.showThumbnail(conf, rm, presentationName, thumb)
      if (pres.exists()) {

        def bytes = pres.readBytes()
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'image'
        response.outputStream << bytes;
      }
    } catch (IOException e) {
      log.error("Failed to read thumb file. meetingId=" + conf + ",presId=" + presentationName + ",page=" + thumb);
      log.error("Error reading thunb file.\n" + e.getMessage());
    }
  }

  def showPng = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presentationName = params.presentation_name
    def conf = params.conference
    def rm = params.room
    def png = params.id

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, presentationName)) return
    def pageToken = params.pageToken
    if (!png?.isInteger()) { response.setStatus(403); return }
    def expected = generatePageToken(conf, rm, presentationName, Integer.parseInt(png), pageTokenKey)
    if (pageToken == null || pageToken != expected) { response.setStatus(403); return }

    InputStream is = null;
    try {
      def pres = presentationService.showPng(conf, rm, presentationName, png)
      if (pres.exists()) {

        def bytes = pres.readBytes()
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'image'
        response.outputStream << bytes;
      }
    } catch (IOException e) {
      log.error("Error reading file.\n" + e.getMessage());
    }
  }

  def showTextfile = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presentationName = params.presentation_name
    def conf = params.conference
    def rm = params.room
    def textfile = params.id

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, presentationName)) return
    def pageToken = params.pageToken
    if (!textfile?.isInteger()) { response.setStatus(403); return }
    def expected = generatePageToken(conf, rm, presentationName, Integer.parseInt(textfile), pageTokenKey)
    if (pageToken == null || pageToken != expected) { response.setStatus(403); return }

    log.debug "Controller: Show textfile request for $presentationName $textfile"
    log.error("Nginx should be serving this text file! meetingId=" + conf + ",presId=" + presentationName + ",page=" + textfile);

    InputStream is = null;
    try {
      def pres = presentationService.showTextfile(conf, rm, presentationName, textfile)
      if (pres.exists()) {
        log.debug "Controller: Sending textfiles reply for $presentationName $textfile"

        def bytes = pres.readBytes()
        response.addHeader("Cache-Control", "no-cache")
        response.contentType = 'text/plain'
        response.outputStream << bytes;
      } else {
        log.debug "$pres does not exist."
      }
    } catch (IOException e) {
      log.error("Failed to read text file. meetingId=" + conf + ",presId=" + presentationName + ",page=" + textfile);
      log.error("Error reading text file.\n" + e.getMessage());
    }
  }

  def downloadFile = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presId = params.presId
    def presFilename = params.presFilename
    def meetingId = params.meetingId
    def filename = params.filename

    if (meetingId != userSession.meetingID) { response.setStatus(403); return }

    // Defence in depth: independently of any .downloadable marker, a download is
    // allowed only if the meeting's setting for the file actually served (the
    // original upload or the PDF converted from it) permits it.
    File presDir = Util.getPresentationDir(presentationService.getPresentationDir(), meetingId, presId)
    boolean converted = isConvertedPdf(presDir, presId, presFilename)
    def governingFeature = converted ? "downloadPresentationConvertedToPdf" : "downloadPresentationOriginalFile"
    if (meetingService.isMeetingWithDisabledFeature(meetingId, governingFeature)) {
      log.warn "Download refused: ${governingFeature} disabled for meeting ${meetingId} (presId=${presId})"
      response.setStatus(403); return
    }

    log.debug "Controller: Download request for $presFilename"

    InputStream is = null;
    try {
      def pres = meetingService.getDownloadablePresentationFile(meetingId, presId, presFilename)
      if (pres != null && pres.exists()) {
        log.debug "Controller: Sending pdf reply for $presFilename"

        def bytes = pres.readBytes()
        def responseName = filename;
        def mimeType = grailsMimeUtility.getMimeTypeForURI(responseName)
        def mimeName = mimeType != null ? mimeType.name : 'application/octet-stream'

        def encoded = URLEncoder.encode(responseName, StandardCharsets.UTF_8).replace("+", "%20")

        response.contentType = mimeName
        response.addHeader(
                "content-disposition",
                "attachment; filename=\"" + responseName + "\"; " +
                "filename*=UTF-8''" + encoded
        )
        response.addHeader("Cache-Control", "no-cache")
        response.outputStream << bytes;
      } else {
        log.warn "$pres does not exist."
		response.status = 404
      }
    } catch (IOException e) {
      log.error("Error reading file.\n" + e.getMessage());
	  response.status = 404
    }
  }

  def thumbnail = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def filename = params.id.replace('###', '.')
    def presDir = confDir() + File.separatorChar + filename
    try {
      def pres = presentationService.showThumbnail(presDir, params.thumb)
      if (pres.exists()) {
        def bytes = pres.readBytes()

        response.contentType = 'image'
        response.outputStream << bytes;
      }
    } catch (IOException e) {
      log.error("Error reading file.\n" + e.getMessage());
    }
  }

  def numberOfSlides = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def presentationName = params.presentation_name
    def conf = params.conference
    def rm = params.room

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, presentationName)) return

    def numThumbs = presentationService.numberOfThumbnails(conf, rm, presentationName)
    response.addHeader("Cache-Control", "no-cache")
    withFormat {
      xml {
        render(contentType: "text/xml") {
          conference(id: conf, room: rm) {
            presentation(name: presentationName) {
              slides(count: numThumbs) {
                for(def i = 1; i <= numThumbs; i++) {
                  slide(number: "${i}", name: "slide/${i}", thumb: "thumbnail/${i}", textfile: "textfile/${i}")
                }
              }
            }
          }
        }
      }
    }
  }

  def numberOfThumbnails = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def filename = params.presentation_name
    def conf = params.conference
    def rm = params.room

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, filename)) return

    def numThumbs = presentationService.numberOfThumbnails(conf, rm, filename)
    withFormat {
      xml {
        render(contentType: "text/xml") {
          conference(id: f.conference, room: f.room) {
            presentation(name: filename) {
              thumbnails(count: numThumbs) {
                for(def i = 0; i < numThumbs; i++) {
                  thumb(name: "thumbnails/${i}")
                }
              }
            }
          }
        }
      }
    }
  }

  def numberOfSvgs = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def filename = params.presentation_name
    def conf = params.conference
    def rm = params.room

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, filename)) return

    def numSvgs = presentationService.numberOfSvgs(conf, rm, filename)
    withFormat {
      xml {
        render(contentType: "text/xml") {
          conference(id: f.conference, room: f.room) {
            presentation(name: filename) {
              svgs(count: numSvgs) {
                for(def i = 0; i < numSvgs; i++) {
                  svg(name: "svgs/${i}")
                }
              }
            }
          }
        }
      }
    }
  }

  def numberOfTextfiles = {
    def userSession = validateSession()
    if (userSession == null) { response.setStatus(401); return }

    def filename = params.presentation_name
    def conf = params.conference
    def rm = params.room

    if (conf != userSession.meetingID || rm != userSession.meetingID) { response.setStatus(403); return }
    if (rejectInvalidPresentationPath(conf, rm, filename)) return

    def numFiles = presentationService.numberOfTextfiles(conf, rm, filename)

    withFormat {
      xml {
        render(contentType: "text/xml") {
          conference(id: f.conference, room: f.room) {
            presentation(name: filename) {
              textfiles(count: numFiles) {
                for(def i = 0; i < numFiles; i++) {
                  textfile(name: "textfiles/${i}")
                }
              }
            }
          }
        }
      }
    }
  }
}

