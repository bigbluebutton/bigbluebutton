package org.bigbluebutton.api.service.impl

import java.io.File
import java.nio.file.Files

import org.apache.commons.io.FileUtils
import org.bigbluebutton.api.domain.Recording
import org.bigbluebutton.api.util.RecordingMetadataReaderHelper
import org.bigbluebutton.api2.util.RecMetaXmlHelper
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class RecordingServiceFileImplTest extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private var statusDir: File = _
  private var service: RecordingServiceFileImpl = _

  override def beforeEach(): Unit = {
    statusDir = Files.createTempDirectory("recording-status").toFile
    new File(statusDir, "recorded").mkdir()
    new File(statusDir, "ended").mkdir()
    service = new RecordingServiceFileImpl()
    service.setRecordingStatusDir(new File(statusDir, "recorded").getPath)
  }

  override def afterEach(): Unit = {
    FileUtils.deleteDirectory(statusDir)
  }

  private def marker(path: String): File = new File(statusDir, path)

  it should "create the recorded marker when a recording is handed to the pipeline" in {
    service.startIngestAndProcessing("meeting-1")

    marker("recorded/meeting-1.done") should exist
  }

  it should "create a recorded marker per chapter break" in {
    service.kickOffRecordingChapterBreak("meeting-1", 1700000000000L)

    marker("recorded/meeting-1-1700000000000.done") should exist
  }

  it should "create the ended marker in the directory next to the recorded one" in {
    service.markAsEnded("meeting-1")

    marker("ended/meeting-1.done") should exist
  }

  it should "leave an existing marker in place" in {
    service.startIngestAndProcessing("meeting-1")

    noException should be thrownBy service.startIngestAndProcessing("meeting-1")
    marker("recorded/meeting-1.done") should exist
  }

  it should "not throw when the marker cannot be created" in {
    FileUtils.deleteDirectory(marker("ended"))

    noException should be thrownBy service.markAsEnded("meeting-1")
    marker("ended/meeting-1.done") should not(exist)
  }

  private val recordId = "b27af2f930d418879550e09c7548d1cdd0be25cf-1504122319984"

  // Lays out <base>/<state>/<format>/<recordId>/metadata.xml and points the service at it.
  private def setUpRecording(state: String, formats: String*): File = {
    val base = new File(statusDir, "recordings")
    for (format <- formats) {
      val dir = new File(base, s"$state/$format/$recordId")
      dir.mkdirs()
      FileUtils.copyFile(new File("src/test/resources/sample-metadata.xml"), new File(dir, "metadata.xml"))
    }
    val helper = new RecordingMetadataReaderHelper()
    helper.setRecordingServiceGW(new RecMetaXmlHelper(null))
    service.setRecordingServiceHelper(helper)
    service.setPublishedDir(new File(base, "published").getPath)
    service.setUnpublishedDir(new File(base, "unpublished").getPath)
    base
  }

  private def jset(formats: String*): java.util.Set[String] = new java.util.HashSet[String](java.util.Arrays.asList(formats: _*))

  it should "unpublish only the requested playback format" in {
    val base = setUpRecording("published", "presentation", "video")

    service.changeState(recordId, Recording.STATE_UNPUBLISHED, jset("presentation")) shouldBe true

    new File(base, s"unpublished/presentation/$recordId") should exist
    new File(base, s"published/presentation/$recordId") should not(exist)
    new File(base, s"published/video/$recordId") should exist
  }

  it should "change every playback format when no format is given" in {
    val base = setUpRecording("published", "presentation", "video")

    service.changeState(recordId, Recording.STATE_UNPUBLISHED, jset()) shouldBe true

    new File(base, s"unpublished/presentation/$recordId") should exist
    new File(base, s"unpublished/video/$recordId") should exist
  }

  it should "publish several requested formats and leave the others" in {
    val base = setUpRecording("unpublished", "presentation", "video", "podcast")

    service.changeState(recordId, Recording.STATE_PUBLISHED, jset("presentation", "podcast")) shouldBe true

    new File(base, s"published/presentation/$recordId") should exist
    new File(base, s"published/podcast/$recordId") should exist
    new File(base, s"unpublished/video/$recordId") should exist
  }

  it should "change nothing for a format the recording does not have" in {
    val base = setUpRecording("published", "presentation")

    service.changeState(recordId, Recording.STATE_UNPUBLISHED, jset("../presentation", "video")) shouldBe false

    new File(base, s"published/presentation/$recordId") should exist
  }
}
