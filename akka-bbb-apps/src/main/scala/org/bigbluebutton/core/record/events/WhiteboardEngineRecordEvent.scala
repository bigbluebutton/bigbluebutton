/**
 * BigBlueButton open source conferencing system - http://www.bigbluebutton.org/
 *
 * Copyright (c) 2026 BigBlueButton Inc. and by respective authors (see below).
 *
 * This program is free software; you can redistribute it and/or modify it under the
 * terms of the GNU Lesser General Public License as published by the Free Software
 * Foundation; either version 3.0 of the License, or (at your option) any later
 * version.
 *
 * BigBlueButton is distributed in the hope that it will be useful, but WITHOUT ANY
 * WARRANTY; without even the implied warranty of MERCHANTABILITY or FITNESS FOR A
 * PARTICULAR PURPOSE. See the GNU Lesser General Public License for more details.
 *
 * You should have received a copy of the GNU Lesser General Public License along
 * with BigBlueButton; if not, see <http://www.gnu.org/licenses/>.
 *
 */

package org.bigbluebutton.core.record.events

// Which whiteboard the meeting draws on (always "excalidraw"), recorded once at meeting start.
// record-and-playback treats recordings without it as made with the pre-4.1 whiteboard.
class WhiteboardEngineRecordEvent extends AbstractWhiteboardRecordEvent {
  import WhiteboardEngineRecordEvent._

  setEvent("WhiteboardEngineEvent")

  def setEngine(engine: String) {
    eventMap.put(ENGINE, engine)
  }

  def setFormatVersion(version: Int) {
    eventMap.put(FORMAT_VERSION, version.toString)
  }
}

object WhiteboardEngineRecordEvent {
  protected final val ENGINE = "engine"
  protected final val FORMAT_VERSION = "formatVersion"
}
