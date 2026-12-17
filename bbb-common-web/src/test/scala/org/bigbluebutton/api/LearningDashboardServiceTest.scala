package org.bigbluebutton.api

import java.io.File
import java.nio.file.Files
import java.util.Arrays

import org.apache.commons.io.FileUtils
import org.scalatest.BeforeAndAfterEach
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

// The Learning Dashboard data of a recorded meeting is copied into the recording when it is
// archived, so the cleanup scheduled at the end of the meeting must not delete it before then.
class LearningDashboardServiceTest extends AnyFlatSpec with Matchers with BeforeAndAfterEach {

  private val WaitMs = 10000L
  private val SettleMs = 500L

  private var root: File = _
  private var service: LearningDashboardService = _
  private var testCount = 0

  override def beforeEach(): Unit = {
    root = Files.createTempDirectory("learning-dashboard-cleanup").toFile
    new File(root, "learning-dashboard").mkdirs()
    Seq("recorded", "archived").foreach(d => new File(root, s"recording/status/$d").mkdirs())
    new File(root, "recording/raw").mkdirs()
    service = new LearningDashboardService()
    service.setLearningDashboardFilesDir(new File(root, "learning-dashboard").getPath)
    service.setRecordStatusDir(new File(root, "recording/status/recorded").getPath)
    testCount += 1
  }

  override def afterEach(): Unit = {
    FileUtils.deleteDirectory(root)
  }

  // Unique per test: the cleanup timer of a kept meeting keeps rechecking after the test ends.
  private def meetingId(name: String): String = s"$name-$testCount-${System.nanoTime()}"

  private def dashboardDir(meetingId: String): File = new File(root, s"learning-dashboard/$meetingId")

  private def writeDashboard(meetingId: String): File = {
    service.writeJsonDataFile(meetingId, "access-token", "{}")
    val dir = dashboardDir(meetingId)
    dir should exist
    dir
  }

  private def touch(path: String): Unit = new File(root, path).createNewFile()

  private def markRecorded(meetingId: String): Unit = touch(s"recording/status/recorded/$meetingId.done")

  // Runs the cleanup with no delay. The control meeting is not recorded, so it is deleted on the
  // first run: once it is gone, that run is under way for every meeting of the batch. The short
  // settle lets it finish the rest of the batch before the test looks at what was kept.
  private def cleanUp(meetingIds: String*): Unit = {
    val control = meetingId("control")
    val controlDir = writeDashboard(control)
    service.removeJsonDataFiles(Arrays.asList((control +: meetingIds): _*), 0)
    awaitDeleted(controlDir)
    Thread.sleep(SettleMs)
  }

  private def awaitDeleted(dir: File): Unit = {
    val deadline = System.currentTimeMillis() + WaitMs
    while (dir.exists() && System.currentTimeMillis() < deadline) Thread.sleep(50)
    dir should not(exist)
  }

  "removeJsonDataFiles" should "keep the data of a recorded meeting that has not been archived yet" in {
    val id = meetingId("recorded")
    val dir = writeDashboard(id)
    markRecorded(id)

    cleanUp(id)

    dir should exist
  }

  it should "keep the data while the recording is queued for archiving (raw directory created)" in {
    val id = meetingId("queued")
    val dir = writeDashboard(id)
    new File(root, s"recording/raw/$id").mkdirs()

    cleanUp(id)

    dir should exist
  }

  Seq("done", "norecord", "fail").foreach { status =>
    it should s"delete the data once the archive step wrote archived/<id>.$status" in {
      val id = meetingId(s"archived-$status")
      val dir = writeDashboard(id)
      markRecorded(id)
      touch(s"recording/status/archived/$id.$status")

      cleanUp(id)

      awaitDeleted(dir)
    }
  }

  it should "delete the data of a meeting that was not recorded" in {
    val id = meetingId("not-recorded")
    val dir = writeDashboard(id)

    cleanUp(id)

    awaitDeleted(dir)
  }

  it should "wait for each breakout room's own archive step" in {
    val parent = meetingId("parent")
    val breakout = meetingId("breakout")
    val parentDir = writeDashboard(parent)
    val breakoutDir = writeDashboard(breakout)
    markRecorded(parent)

    cleanUp(parent, breakout)

    awaitDeleted(breakoutDir)
    parentDir should exist
  }
}
