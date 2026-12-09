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

import org.bigbluebutton.common2.util.JsonUtil

// One element of the Excalidraw whiteboard as bbb-whiteboard-server accepted it: the full
// element, so publishing replays states instead of merging diffs. A deleted element is
// recorded as its tombstone (isDeleted = true).
class ExcalidrawElementRecordEvent extends AbstractWhiteboardRecordEvent {
  import ExcalidrawElementRecordEvent._

  setEvent("ExcalidrawElementEvent")

  def setUserId(id: String) {
    eventMap.put(USER_ID, id)
  }

  def setElement(element: Map[String, Any]) {
    eventMap.put(ELEMENT_ID, element.get("id").map(_.toString).getOrElse(""))
    eventMap.put(VERSION, element.get("version").map(_.toString).getOrElse("0"))
    eventMap.put(IS_DELETED, element.get("isDeleted").contains(true).toString)
    eventMap.put(ELEMENT_DATA, JsonUtil.toJson(element))
  }
}

object ExcalidrawElementRecordEvent {
  protected final val USER_ID = "userId"
  protected final val ELEMENT_ID = "elementId"
  protected final val VERSION = "version"
  protected final val IS_DELETED = "isDeleted"
  protected final val ELEMENT_DATA = "elementData"
}
