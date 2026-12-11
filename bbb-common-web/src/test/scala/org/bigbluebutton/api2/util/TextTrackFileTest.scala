package org.bigbluebutton.api2.util

import java.io.File
import java.nio.file.Files

import org.bigbluebutton.api.util.UnitSpec

/**
 * Covers the name of the file a getRecordingTextTracks link asks for: what
 * the recording's captions directory holds for each track of captions.json.
 */
class TextTrackFileTest extends UnitSpec {

  def recordingDir(files: String*): File = {
    val dir = Files.createTempDirectory("captions").toFile
    dir.deleteOnExit()
    files.foreach { name =>
      val f = new File(dir, name)
      Files.write(f.toPath, "WEBVTT\n".getBytes("UTF-8"))
      f.deleteOnExit()
    }
    dir
  }

  it should "name an uploaded track <kind>_<lang>.vtt" in {
    val dir = recordingDir("subtitles_en.vtt")
    assert(RecMetaXmlHelper.textTrackFile(dir, "subtitles", "en", "upload") == "subtitles_en.vtt")
  }

  it should "name a live track the file the captions step writes" in {
    val dir = recordingDir("caption_en-US.vtt")
    assert(RecMetaXmlHelper.textTrackFile(dir, "captions", "en-US", "live") == "caption_en-US.vtt")
  }

  it should "name a live track <kind>_<lang>.vtt when the directory has that file" in {
    val dir = recordingDir("captions_en-US.vtt", "caption_en-US.vtt")
    assert(RecMetaXmlHelper.textTrackFile(dir, "captions", "en-US", "live") == "captions_en-US.vtt")
  }

  it should "name a live track <kind>_<lang>.vtt when the directory has neither file" in {
    val dir = recordingDir()
    assert(RecMetaXmlHelper.textTrackFile(dir, "captions", "en-US", "live") == "captions_en-US.vtt")
  }

  it should "not give an uploaded track the live file's name" in {
    val dir = recordingDir("caption_en-US.vtt")
    assert(RecMetaXmlHelper.textTrackFile(dir, "captions", "en-US", "upload") == "captions_en-US.vtt")
  }
}
