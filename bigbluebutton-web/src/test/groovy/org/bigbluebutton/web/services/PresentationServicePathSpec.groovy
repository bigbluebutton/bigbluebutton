package org.bigbluebutton.web.services

import spock.lang.Specification
import spock.lang.TempDir

class PresentationServicePathSpec extends Specification {

  @TempDir
  File presentationDir

  PresentationService service

  def setup() {
    service = new PresentationService(presentationDir: presentationDir.absolutePath)
  }

  def "#method rejects a room path escape"() {
    when:
    invoke(method, 'meeting-1', '../meeting-2', 'slides')

    then:
    thrown(IllegalArgumentException)

    where:
    method << servingAndCountMethods()
  }

  def "#method rejects a presentation path escape"() {
    when:
    invoke(method, 'meeting-1', 'meeting-1', '../slides')

    then:
    thrown(IllegalArgumentException)

    where:
    method << servingAndCountMethods()
  }

  def "the room resolver rejects invalid conference and room segments"() {
    when:
    service.roomDirectory(conference, room)

    then:
    thrown(IllegalArgumentException)

    where:
    conference    | room
    '../meeting'  | 'room'
    '/meeting'    | 'room'
    'meeting/one' | 'room'
    'meeting'     | '..'
    'meeting'     | 'room\\other'
  }

  def "canonical containment rejects a symlinked room outside its conference"() {
    given:
    File conference = new File(presentationDir, 'meeting-1')
    File outside = new File(presentationDir.parentFile, 'outside-' + UUID.randomUUID())
    assert conference.mkdirs()
    assert outside.mkdirs()
    java.nio.file.Files.createSymbolicLink(new File(conference, 'linked-room').toPath(), outside.toPath())

    when:
    service.roomDirectory('meeting-1', 'linked-room')

    then:
    thrown(IllegalArgumentException)

    cleanup:
    outside.deleteDir()
  }

  private Object invoke(String method, String conference, String room, String presentation) {
    switch (method) {
      case 'showSvgImage': return service.showSvgImage(conference, room, presentation, '1')
      case 'showThumbnail': return service.showThumbnail(conference, room, presentation, '1')
      case 'showPng': return service.showPng(conference, room, presentation, '1')
      case 'showTextfile': return service.showTextfile(conference, room, presentation, '1')
      case 'numberOfThumbnails': return service.numberOfThumbnails(conference, room, presentation)
      case 'numberOfSvgs': return service.numberOfSvgs(conference, room, presentation)
      case 'numberOfTextfiles': return service.numberOfTextfiles(conference, room, presentation)
      default: throw new AssertionError("Unknown method: ${method}")
    }
  }

  private static List<String> servingAndCountMethods() {
    ['showSvgImage', 'showThumbnail', 'showPng', 'showTextfile',
     'numberOfThumbnails', 'numberOfSvgs', 'numberOfTextfiles']
  }
}
