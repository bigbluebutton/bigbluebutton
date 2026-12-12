package org.bigbluebutton.api2.util

import scala.xml.XML

import org.bigbluebutton.api.domain.RecordingMetadata
import org.bigbluebutton.api.util.UnitSpec
import org.bigbluebutton.api2.domain.RecMeta

/**
 * Covers the breakout info getRecordings gives for a recording published in
 * several formats, whichever format the published directory lists first.
 */
class GetRecordingsBreakoutTest extends UnitSpec {

  val presentationMetadata = "src/test/resources/sample-metadata.xml"
  val videoMetadata = "src/test/resources/video-format-metadata.xml"

  def recording(path: String): RecordingMetadata = {
    val rec = new RecordingMetadata()
    rec.setRecMeta(RecMeta.getRecMeta(XML.loadFile(path)).get)
    rec
  }

  def getRecordings(paths: String*): scala.xml.NodeSeq = {
    val recs = new java.util.ArrayList[RecordingMetadata]()
    paths.foreach(p => recs.add(recording(p)))
    XML.loadString(new RecMetaXmlHelper(null).getRecordings2x(recs)) \ "recordings" \ "recording"
  }

  def assertBreakoutInfo(rec: scala.xml.NodeSeq): Unit = {
    assert(rec.length == 1)
    assert((rec \ "playback" \ "format" \ "type").map(_.text).sorted == Seq("presentation", "video"))
    assert((rec \ "breakout" \ "parentId").text == "f3ffe06acedf425565cc024c8ebe89a6552e8782-1489172964374")
    assert((rec \ "breakout" \ "sequence").text == "2")
    assert((rec \ "breakoutRooms" \ "breakoutRoom").map(_.text) == Seq(
      "32ee8bcccfad34f85c58a12f87fc4268130a4fd3-1489173065780",
      "721d83a3907548734d4a505992ebb94ec1454a91-1489173065780"
    ))
  }

  it should "keep the breakout info when the format listed first has none" in {
    assertBreakoutInfo(getRecordings(videoMetadata, presentationMetadata))
  }

  it should "keep the breakout info when the format listed first has it" in {
    assertBreakoutInfo(getRecordings(presentationMetadata, videoMetadata))
  }
}
