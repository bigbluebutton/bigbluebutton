/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 *
 * Copyright (c) 2014 BigBlueButton Inc. and by respective authors (see below).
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
package org.bigbluebutton.web.services

import org.bigbluebutton.api.domain.Meeting
import org.bigbluebutton.api.service.ServiceUtils
import org.bigbluebutton.presentation.DocumentConversionService
import org.bigbluebutton.presentation.UploadedPresentation
import org.bigbluebutton.api2.IBbbWebApiGWApp
import org.bigbluebutton.presentation.imp.InsertPagesDeliveryService
import org.bigbluebutton.presentation.imp.PageArtifacts
import org.springframework.beans.factory.annotation.Autowired
import jakarta.annotation.PostConstruct
import jakarta.annotation.PreDestroy
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.RejectedExecutionException
import java.util.concurrent.ThreadFactory
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger

class PresentationService {

	static transactional = false
	@Autowired
	DocumentConversionService documentConversionService
	def presentationDir
	def testConferenceMock
	def testRoomMock
	def testPresentationName
	def testUploadedPresentation
	def defaultUploadedPresentation
	def presentationBaseUrl
	def preUploadedPresentationOverrideDefault
	def scanUploadedPresentationFiles
	// Not read: PresentationController checks page tokens with the pageTokenKey bean. It stays
	// as the target of a leftover beans.presentationService.pageTokenSecret line, which Grails
	// applies to this bean.
	def pageTokenSecret
	def numDownloadThreads
	// The upload of an insert of pages fails through them when its conversion throws.
	InsertPagesDeliveryService insertPagesDeliveryService
	IBbbWebApiGWApp bbbWebApiGWApp

	// Bounds how many tasks may wait for a free download thread, as a multiple of
	// the pool size. Keeps a burst of create/insertDocument requests from queueing
	// without limit (each raw-bytes task can hold a whole file in memory).
	private static final int DOWNLOAD_QUEUE_CAPACITY_PER_THREAD = 20

	private ExecutorService downloadExecutor

	@PostConstruct
	void initDownloadExecutor() {
		// Clamp to at least 1: a configured 0 or negative would make the
		// ThreadPoolExecutor constructor throw and fail bean initialization.
		// (numDownloadThreads is injected as a String, so "0" is truthy here and
		// slips past the Elvis default — only null/empty falls back to 5.)
		int threads = Math.max(1, (numDownloadThreads ?: 5) as int)
		AtomicInteger threadSeq = new AtomicInteger()
		ThreadFactory threadFactory = { Runnable r ->
			Thread t = new Thread(r, "pres-download-" + threadSeq.incrementAndGet())
			t.daemon = true
			return t
		} as ThreadFactory
		// Fixed pool with a *bounded* queue. Executors.newFixedThreadPool would use an
		// unbounded queue, letting bursts pile up until the heap is exhausted; here
		// excess tasks are rejected (see submitPresentationTask) instead.
		downloadExecutor = new ThreadPoolExecutor(
				threads, threads,
				0L, TimeUnit.MILLISECONDS,
				new LinkedBlockingQueue<Runnable>(threads * DOWNLOAD_QUEUE_CAPACITY_PER_THREAD),
				threadFactory,
				new ThreadPoolExecutor.AbortPolicy())
	}

	@PreDestroy
	void shutdownDownloadExecutor() {
		downloadExecutor?.shutdownNow()
	}

	/**
	 * Runs presentation download/processing off the request thread so API responses
	 * are not delayed by it. The pool is bounded (numPresentationDownloadThreads) and
	 * backed by a bounded queue; if it is saturated the task is rejected and logged
	 * rather than queued without limit. Any failure escaping the work closure is
	 * logged with meeting context. Returns false when the task could not be accepted.
	 */
	boolean submitPresentationTask(String meetingId, String source, Closure work) {
		try {
			downloadExecutor.submit({
				try {
					work()
				} catch (Throwable t) {
					log.error("Failed to process pre-uploaded presentation for meeting [${meetingId}], source [${source}]", t)
				}
			} as Runnable)
			return true
		} catch (RejectedExecutionException e) {
			log.error("Rejected pre-uploaded presentation task, download pool saturated for meeting [${meetingId}], source [${source}]", e)
			return false
		}
	}

	def deletePresentation = {conf, room, filename ->
		def directory = presentationDirectory(conf, room, filename)
		deleteDirectory(directory)
	}

	def deleteDirectory = {directory ->
		log.debug "delete {}" directory
		/**
		 * Go through each directory and check if it's not empty.
		 * We need to delete files inside a directory before a
		 * directory can be deleted.
		 **/
		File[] files = directory.listFiles();
		for (int i = 0; i < files.length; i++) {
			if (files[i].isDirectory()) {
				deleteDirectory(files[i])
			} else {
				files[i].delete()
			}
		}
		// Now that the directory is empty. Delete it.
		directory.delete()
	}

	def listPresentations = {conf, room ->
		def presentationsList = []
		def directory = roomDirectory(conf, room)
		log.debug "directory ${directory.absolutePath}"
		if( directory.exists() ){
			directory.eachFile(){ file->
				if( file.isDirectory() )
					presentationsList.add( file.name )
			}
		}
		return presentationsList
	}

	def getPresentationDir = {
		return presentationDir
	}

	def processUploadedPresentation = { uploadedPres ->
		// Run conversion on another thread to allow multiple conversions to run simultaneously
		whenMeetingStarted(uploadedPres.getMeetingId()) {
			documentConversionService.processDocument(uploadedPres, Boolean.parseBoolean(scanUploadedPresentationFiles))
		}
	}

	// Runs work on its own thread once the meeting has started (checked every second, for up to 10 s).
	// akka-apps drops a message for a meeting it hasn't made yet, and create's documents are handled
	// while the meeting's own create message is still on its way there.
	void whenMeetingStarted(String meetingId, Closure work) {
		def scheduler = Executors.newSingleThreadScheduledExecutor()
		def startTime = System.currentTimeMillis()
		def timeout = 10000 // 10 secs

		scheduler.scheduleWithFixedDelay({
			long elapsedTime = System.currentTimeMillis() - startTime
			if (elapsedTime >= timeout) {
				log.error "It was not able to find the meeting within 10 seconds. [meetingId: ${meetingId}]"
				scheduler.shutdown()
				return
			}

			// Check if meeting is already started
			Meeting meeting = ServiceUtils.findMeetingFromMeetingID(meetingId)
			boolean isStarted = meeting != null && meeting.getStartTime() != 0

			if (isStarted) {
				log.debug "Meeting is already started, it will proceed with presentation upload"
				try {
					work()
				} catch (Throwable e) {
					log.error "Error in Presentation service:", e
					if (insertPagesDeliveryService != null && bbbWebApiGWApp != null) {
						def failure = insertPagesDeliveryService.failureFor(uploadedPres.getId(), e.toString())
						if (failure != null) bbbWebApiGWApp.sendInsertPagesMessages(failure)
					}
				} finally {
					scheduler.shutdown()
				}
			} else {
				log.debug "Meeting is not started, waiting"
			}
		}, 0, 1, TimeUnit.SECONDS)
	}

	def sendDocConversionFailedOnMimeType(UploadedPresentation pres, String fileMime, String fileExtension) {
		documentConversionService.sendDocConversionFailedOnMimeType(pres, fileMime, fileExtension)
	}

	// Page artifacts are named by page id (PageArtifacts); the callers check the id format first.
	def showSvgImage(String conf, String room, String presentationName, String pageId) {
		pageArtifact(conf, room, presentationName, PageArtifacts.Type.SVG, pageId)
	}

	def showThumbnail = {conf, room, presentationName, pageId ->
		pageArtifact(conf, room, presentationName, PageArtifacts.Type.THUMBNAIL, pageId)
	}

	def showPng = {conf, room, presentationName, pageId ->
		pageArtifact(conf, room, presentationName, PageArtifacts.Type.PNG, pageId)
	}

	def showTextfile = {conf, room, presentationName, pageId ->
		pageArtifact(conf, room, presentationName, PageArtifacts.Type.TEXT, pageId)
	}

	private File pageArtifact(Object conf, Object room, Object presentationName, PageArtifacts.Type type, String pageId) {
		resolvePresentationFile(conf, room, presentationName, type.directory, type.fileName(pageId))
	}

	def roomDirectory = {conf, room ->
		File conferenceDirectory = resolveContained(new File(presentationDir as String), conf, "conference")
		resolveContained(conferenceDirectory, room, "room")
	}

	File presentationDirectory(Object conf, Object room, Object presentationName) {
		resolveContained(roomDirectory(conf, room), presentationName, "presentation_name")
	}

	private File resolvePresentationFile(Object conf, Object room, Object presentationName, Object... path) {
		File current = presentationDirectory(conf, room, presentationName)
		path.each { segment -> current = resolveContained(current, segment, "presentation path") }
		current
	}

	private static File resolveContained(File parent, Object segment, String name) {
		String value = segment?.toString()
		if (!value || value == "." || value == ".." || value.contains('/') || value.contains('\\') || new File(value).isAbsolute()) {
			throw new IllegalArgumentException("Invalid ${name}")
		}

		File canonicalParent = parent.canonicalFile
		File canonicalTarget = new File(canonicalParent, value).canonicalFile
		String prefix = canonicalParent.path + File.separator
		if (!canonicalTarget.path.startsWith(prefix)) {
			throw new IllegalArgumentException("Invalid ${name}")
		}
		canonicalTarget
	}

	def testConversionProcess() {
		File presDir = presentationDirectory(testConferenceMock, testRoomMock, testPresentationName)

		if (presDir.exists()) {
			File pres = new File(presDir.getAbsolutePath() + File.separatorChar + testUploadedPresentation)
			if (pres.exists()) {
				// TODO add podId
				UploadedPresentation uploadedPres = new UploadedPresentation("B", testConferenceMock, testRoomMock, testPresentationName);
				uploadedPres.setUploadedFile(pres);
				// Run conversion on another thread.
				new Timer().runAfter(1000)
				{
					documentConversionService.processDocument(uploadedPres)
				}
			} else {
				log.error "${pres.absolutePath} does NOT exist"
			}
		} else {
			log.error "${presDir.absolutePath} does NOT exist."
		}

	}

}

/*** Helper classes **/
class SvgFilter implements FilenameFilter {
	public boolean accept(File dir, String name) {
		return (name.endsWith(".svg"));
	}
}
