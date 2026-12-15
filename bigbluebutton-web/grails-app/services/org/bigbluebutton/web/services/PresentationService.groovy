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
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.util.Comparator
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
		def scheduler = Executors.newSingleThreadScheduledExecutor()
		def startTime = System.currentTimeMillis()
		def timeout = 10000 // 10 secs

		scheduler.scheduleWithFixedDelay({
			long elapsedTime = System.currentTimeMillis() - startTime
			if (elapsedTime >= timeout) {
				log.error "It was not able to find the meeting within 10 seconds. [meetingId: ${uploadedPres.getMeetingId()}]"
				scheduler.shutdown()
				return
			}

			// Check if meeting is already started
			Meeting meeting = ServiceUtils.findMeetingFromMeetingID(uploadedPres.getMeetingId())
			boolean isStarted = meeting != null && meeting.getStartTime() != 0

			if (isStarted) {
				log.debug "Meeting is already started, it will proceed with presentation upload"
				try {
					documentConversionService.processDocument(uploadedPres, Boolean.parseBoolean(scanUploadedPresentationFiles))
				} catch (Throwable e) {
					log.error "Error in Presentation service:", e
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

	def showSvgImage(String conf, String room, String presentationName, String id) {
		resolvePresentationFile(conf, room, presentationName, "svgs", "slide${id}.svg")
	}

	def showNote(String conf, String room, String presentationName, String id) {
		 new File(roomDirectory(conf, room).absolutePath + File.separatorChar + presentationName + File.separatorChar + "notes" + File.separatorChar + "${id}.txt")
	}

	def uploadNotesPptx(String conf, String room, String presentationId, file) {
		def presDir = new File(
			roomDirectory(conf, room).absolutePath
				+ File.separatorChar
				+ presentationId
		)

		if (!presDir.exists()) {
			throw new RuntimeException("Presentation directory does not exist: ${presDir.absolutePath}")
		}

		def timestamp = System.currentTimeMillis()

			def pptxTmpFile = new File(
				presDir.absolutePath
					+ File.separatorChar
					+ "notes.${timestamp}.pptx"
			)

			try {
				file.transferTo(pptxTmpFile)

				log.info("Saved notes pptx temporarily to ${pptxTmpFile.absolutePath}")

				extractNotesFromPptxFile(presDir, pptxTmpFile)

				if (pptxTmpFile.exists()) {
					pptxTmpFile.delete()
				}

				return true
			} catch (Exception e) {
				log.error("Failed to upload/extract notes pptx. meetingId=${conf}, room=${room}, pres=${presentationId}", e)

				if (pptxTmpFile.exists()) {
					pptxTmpFile.delete()
				}

				throw e
			}
		}

		def extractNotesFromExistingPptx(String conf, String room, String presentationId) {
			def presDir = new File(
				roomDirectory(conf, room).absolutePath
					+ File.separatorChar
					+ presentationId
			)

			if (!presDir.exists()) {
				throw new FileNotFoundException("Presentation directory does not exist: ${presDir.absolutePath}")
			}

			def pptxFile = new File(
				presDir.absolutePath
					+ File.separatorChar
					+ "${presentationId}.pptx"
			)

			if (!pptxFile.exists()) {
				throw new FileNotFoundException("Existing pptx file not found: ${pptxFile.absolutePath}")
			}

			log.info("Extracting notes from existing pptx: ${pptxFile.absolutePath}")

			extractNotesFromPptxFile(presDir, pptxFile)

			return true
		}

		private void extractNotesFromPptxFile(File presDir, File pptxFile) {
			// We need to change the path if the script is copied in other locations.
			//  Is there a better place to copy?
			def script = new File("/usr/local/bin/extract_pptx_notes.py")

			if (!script.exists()) {
				throw new RuntimeException("Notes extraction script does not exist: ${script.absolutePath}")
			}

			def timestamp = System.currentTimeMillis()

			def notesDir = new File(
				presDir.absolutePath
					+ File.separatorChar
					+ "notes"
			)

			def notesTmpDir = new File(
				presDir.absolutePath
					+ File.separatorChar
					+ "notes.tmp.${timestamp}"
			)

			try {
				if (!notesTmpDir.mkdirs() && !notesTmpDir.exists()) {
					throw new RuntimeException("Failed to create notes tmp dir: ${notesTmpDir.absolutePath}")
				}

				def cmd = [
					"python3",
					script.absolutePath,
					pptxFile.absolutePath,
					"--output",
					notesTmpDir.absolutePath
				]

				log.info("Running notes extraction: ${cmd.join(' ')}")

				def proc = new ProcessBuilder(cmd)
					.redirectErrorStream(false)
					.start()

				def stdout = new StringBuffer()
				def stderr = new StringBuffer()

				proc.consumeProcessOutput(stdout, stderr)

				boolean finished = proc.waitFor(120, TimeUnit.SECONDS)

				if (!finished) {
					proc.destroyForcibly()
					throw new RuntimeException("Notes extraction timed out")
				}

				if (proc.exitValue() != 0) {
					throw new RuntimeException(
					"Notes extraction failed. exit=${proc.exitValue()}, stderr=${stderr.toString()}"
				)
			}

			log.info("Notes extraction stdout: ${stdout.toString()}")

			if (notesDir.exists()) {
				deleteRecursively(notesDir)
			}

			Files.move(
				notesTmpDir.toPath(),
				notesDir.toPath(),
				StandardCopyOption.REPLACE_EXISTING
			)

			log.info("Updated presentation notes: notesDir=${notesDir.absolutePath}")
		} catch (Exception e) {
			log.error("Failed to extract notes. pptx=${pptxFile.absolutePath}", e)

			if (notesTmpDir.exists()) {
				deleteRecursively(notesTmpDir)
			}

			throw e
		}
	}

	def showThumbnail = {conf, room, presentationName, thumb ->
		def thumbFile = resolvePresentationFile(conf, room, presentationName, "thumbnails", "thumb-${thumb}.png")
		log.debug "showing ${thumbFile.absolutePath}"

		thumbFile
	}

	def showPng = {conf, room, presentationName, page ->
		def pngFile = resolvePresentationFile(conf, room, presentationName, "pngs", "slide-${page}.png")
		log.debug "showing ${pngFile.absolutePath}"

		pngFile
	}

	def showTextfile = {conf, room, presentationName, textfile ->
		def txt = resolvePresentationFile(conf, room, presentationName, "textfiles", "slide-${textfile}.txt")
		log.debug "showing ${txt.absolutePath}"

		txt
	}

	def numberOfThumbnails = {conf, room, name ->
		def thumbDir = resolvePresentationFile(conf, room, name, "thumbnails")
		thumbDir.listFiles().length
	}

	def numberOfSvgs = {conf, room, name ->
		def SvgsDir = resolvePresentationFile(conf, room, name, "svgs")
		SvgsDir.listFiles().length
	}

	def numberOfTextfiles = {conf, room, name ->
		def textfilesDir = resolvePresentationFile(conf, room, name, "textfiles")
		log.debug textfilesDir.absolutePath
		textfilesDir.listFiles().length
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

	private void deleteRecursively(File file) {
		if (file == null || !file.exists()) {
			return
		}

		def stream = Files.walk(file.toPath())

		try {
			stream
				.sorted(Comparator.reverseOrder())
				.forEach { path ->
					Files.deleteIfExists(path)
				}
		} finally {
			stream.close()
		}
	}
}

/*** Helper classes **/
class SvgFilter implements FilenameFilter {
	public boolean accept(File dir, String name) {
		return (name.endsWith(".svg"));
	}
}
