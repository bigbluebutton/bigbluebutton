package org.bigbluebutton.api

import java.io.File
import java.nio.file.Files

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

// NOTE: extends AnyFlatSpec directly rather than the shared UnitSpec, which does
// not compile against the resolved ScalaTest 3.2.x.
class UtilDownloadMarkerTest extends AnyFlatSpec with Matchers {

  private val PresId = "d2d9a672040fbde2a47a10bf6c37b6a4b5ae187f-1531155809613"

  private def presDirWith(files: String*): File = {
    val dir = Files.createTempDirectory("pres-markers").toFile
    dir.deleteOnExit()
    files.foreach { name =>
      val f = new File(dir, name)
      f.createNewFile()
      f.deleteOnExit()
    }
    dir
  }

  private def markers(dir: File): Set[String] =
    dir.listFiles().map(_.getName).filter(_.endsWith(".downloadable")).toSet

  "makePresentationDownloadable" should "clear the presentation's marker on disable, whichever extension is named" in {
    val dir = presDirWith(s"$PresId.docx", s"$PresId.pdf", s"$PresId.docx.downloadable")
    Util.makePresentationDownloadable(dir, PresId, false, "pdf")
    markers(dir) shouldBe empty
  }

  it should "leave the presentation's files in place on disable" in {
    val dir = presDirWith(s"$PresId.docx", s"$PresId.pdf", s"$PresId.docx.downloadable")
    Util.makePresentationDownloadable(dir, PresId, false, "docx")
    new File(dir, s"$PresId.docx").exists() shouldBe true
    new File(dir, s"$PresId.pdf").exists() shouldBe true
  }

  it should "leave exactly one marker, for the requested extension, on enable" in {
    val dir = presDirWith(s"$PresId.docx", s"$PresId.pdf", s"$PresId.docx.downloadable")
    Util.makePresentationDownloadable(dir, PresId, true, "pdf")
    markers(dir) shouldBe Set(s"$PresId.pdf.downloadable")
  }

  it should "do nothing on disable when there is no presentation directory" in {
    noException should be thrownBy Util.makePresentationDownloadable(null, PresId, false, "pdf")
  }
}
