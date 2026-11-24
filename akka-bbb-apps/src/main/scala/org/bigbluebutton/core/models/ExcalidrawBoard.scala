package org.bigbluebutton.core.models

import scala.collection.mutable

/**
 * Which elements are on each page of an Excalidraw meeting's board, as bbb-whiteboard-server
 * reports them in its commit events. The elements themselves live in bbb-whiteboard-server;
 * akka only needs to know whether a page has any, to decide whether a breakout room has slides
 * worth capturing.
 */
class ExcalidrawBoard {
  private val pages = mutable.Map[String, mutable.Set[String]]()

  def applyCommit(pageId: String, elements: Seq[Map[String, Any]]): Unit = {
    val ids = pages.getOrElseUpdate(pageId, mutable.Set[String]())
    elements.foreach { element =>
      element.get("id") match {
        case Some(id: String) =>
          if (element.get("isDeleted").contains(true)) ids -= id else ids += id
        case _ =>
      }
    }
  }

  def elementCount(pageId: String): Int = pages.get(pageId).map(_.size).getOrElse(0)
}
