package org.bigbluebutton.web

import spock.lang.Specification

import java.nio.charset.StandardCharsets
import java.security.MessageDigest

class BootStrapSpec extends Specification {

  def "startup rejects an unusable API secret"() {
    given:
    def bootstrap = new BootStrap(securitySalt: apiSecret)

    when:
    bootstrap.init(null)

    then:
    def error = thrown(IllegalStateException)
    error.message.contains('bbb-conf --setsecret')
    !error.message.contains(apiSecret ?: 'value-not-present')

    where:
    apiSecret << ['', 'CHANGE_ME_API_SECRET']
  }

  def "startup accepts a usable API secret whatever an old pageTokenSecret holds"() {
    given:
    def bootstrap = new BootStrap(securitySalt: 'proper-api-secret', pageTokenSecret: pageSecret)

    when:
    bootstrap.init(null)

    then:
    noExceptionThrown()

    where:
    pageSecret << ['', 'CHANGE_ME_PAGE_TOKEN_SECRET', 'proper-page-secret']
  }

  def "startup rejects a value matching the configured retired fingerprint"() {
    given:
    String retiredValue = 'synthetic-retired-value'
    def bootstrap = new BootStrap(
      securitySalt: retiredValue,
      pageTokenSecret: 'proper-page-secret',
      retiredDefaultSha256: sha256(retiredValue)
    )

    when:
    bootstrap.init(null)

    then:
    thrown(IllegalStateException)
  }

  def "startup checks the fingerprint of the value shipped by earlier releases by default"() {
    expect:
    new BootStrap().retiredDefaultSha256 == 'f85c8c2934b5a89cea99f26c887ecef1216d900e8652bba4ac9a7982d68ec96a'
  }

  def "source properties ship the unusable API secret default and no pageTokenSecret"() {
    given:
    Properties properties = new Properties()
    new File('grails-app/conf/bigbluebutton.properties').withInputStream { properties.load(it) }

    expect:
    properties.getProperty('securitySalt') == 'CHANGE_ME_API_SECRET'
    properties.getProperty('pageTokenSecret') == null
  }

  private static String sha256(String value) {
    MessageDigest.getInstance('SHA-256')
      .digest(value.getBytes(StandardCharsets.UTF_8))
      .collect { String.format('%02x', it) }
      .join()
  }
}
