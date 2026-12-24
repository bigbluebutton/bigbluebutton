package org.bigbluebutton.presentation.imp

import java.io.File
import java.nio.file.Files

import org.apache.commons.io.FileUtils
import org.bigbluebutton.api.util.UnitSpec

// Scripts stand in for qpdf and pdfseparate: each writes its name and arguments, after what its input holds.
class PageExtractorImpTest extends UnitSpec {

  private class Fixture(qpdfExit: Int = 0) {
    val dir: File = Files.createTempDirectory("extract").toFile
    val upload: File = file("deck.pdf", "deck")
    val output = new File(dir, "extracted-7.pdf")
    val extractor = new PageExtractorImp()
    private val qpdf = script("qpdf", s"""[ $qpdfExit = 0 ] && echo "$$(cat $$2)|qpdf $$1 $$3 $$4 $$5 $$6" > $$7; exit $qpdfExit""")
    private val separate = script("pdfseparate", """echo "$(cat $5)|pdfseparate $1 $2 $3 $4" > $6""")
    extractor.setCommands(qpdf, separate)

    def withoutQpdf(): Unit = extractor.setCommands(new File(dir, "none").getAbsolutePath, separate)
    def extract(): String = {
      assert(extractor.extractPage(upload, output, 7))
      val text = FileUtils.readFileToString(output, "UTF-8").trim
      assert(dir.list().toSet == Set("deck.pdf", "extracted-7.pdf", "qpdf", "pdfseparate"))
      FileUtils.deleteDirectory(dir)
      text
    }

    private def file(name: String, text: String): File = {
      val f = new File(dir, name)
      FileUtils.writeStringToFile(f, text, "UTF-8")
      f
    }
    private def script(name: String, body: String): String = {
      val f = file(name, "#!/bin/sh\n" + body + "\n")
      f.setExecutable(true)
      f.getAbsolutePath
    }
  }

  it should "extract with qpdf, then clean the single page with pdfseparate" in {
    assert(new Fixture().extract() == "deck|qpdf --warning-exit-0 --pages . 7 --|pdfseparate -f 1 -l 1")
  }

  it should "extract the page with pdfseparate alone when qpdf fails" in {
    assert(new Fixture(qpdfExit = 2).extract() == "deck|pdfseparate -f 7 -l 7")
  }

  it should "extract the page with pdfseparate alone when qpdf is not installed" in {
    val f = new Fixture()
    f.withoutQpdf()
    assert(f.extract() == "deck|pdfseparate -f 7 -l 7")
  }
}
