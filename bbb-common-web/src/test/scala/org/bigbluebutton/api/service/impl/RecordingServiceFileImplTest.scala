package org.bigbluebutton.api.service.impl

import java.io.File
import java.nio.file.Files
import java.util

import org.apache.commons.io.FileUtils
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers
import org.springframework.data.domain.PageRequest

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

  private val threeRecordings = util.Arrays.asList("a", "b", "c")

  it should "page a list from the offset and keep the total of the whole list" in {
    val page = service.listToPage(threeRecordings, 1, PageRequest.ofSize(1))

    page.getContent shouldBe util.Arrays.asList("b")
    page.getTotalElements shouldBe 3
  }

  it should "keep the total of the whole list when the limit exceeds it and the offset is not 0" in {
    val page = service.listToPage(threeRecordings, 1, PageRequest.ofSize(100))

    page.getContent shouldBe util.Arrays.asList("b", "c")
    page.getTotalElements shouldBe 3
  }

  it should "return an empty page when the offset is at or past the end of the list" in {
    for (offset <- List(3, 4, Int.MaxValue)) {
      val page = service.listToPage(threeRecordings, offset, PageRequest.ofSize(10))

      page.getContent shouldBe empty
      page.getTotalElements shouldBe 3
    }
  }
}
