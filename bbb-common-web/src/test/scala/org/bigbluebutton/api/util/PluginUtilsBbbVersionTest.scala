package org.bigbluebutton.api.util

import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

class PluginUtilsBbbVersionTest extends AnyFlatSpec with Matchers {

  private val url = "https://plugins.example.com/%%BBB_VERSION%%/%%BBB_MAIN_VERSION%%/%%HTML5_PLUGIN_SDK_MAIN_VERSION%%/manifest.json?m=%%MEETING_ID%%"

  private def resolve(bbbVersion: String, manifestUrl: String): String = {
    PluginUtils.setBbbVersion(bbbVersion)
    val pluginUtils = new PluginUtils()
    pluginUtils.setHtml5PluginSdkVersion("1.0.0-beta.3")
    pluginUtils.replaceAllPlaceholdersInManifestUrls(manifestUrl, "meeting-1")
  }

  "replaceAllPlaceholdersInManifestUrls" should "put the BigBlueButton version and its major.minor in the URL" in {
    resolve("4.1.0-alpha.1", url) shouldBe "https://plugins.example.com/4.1.0-alpha.1/4.1/1/manifest.json?m=meeting-1"
  }

  it should "resolve the version placeholders to empty strings when the version is unknown" in {
    resolve("", url) shouldBe "https://plugins.example.com///1/manifest.json?m=meeting-1"
    resolve(null, url) shouldBe "https://plugins.example.com///1/manifest.json?m=meeting-1"
  }

  it should "leave a URL without version placeholders as it is when the version is unknown" in {
    resolve("", "https://plugins.example.com/plugin/manifest.json") shouldBe "https://plugins.example.com/plugin/manifest.json"
  }

  it should "keep a version that is not a semantic version, without a major.minor" in {
    resolve("4.1", url) shouldBe "https://plugins.example.com/4.1//1/manifest.json?m=meeting-1"
  }
}
