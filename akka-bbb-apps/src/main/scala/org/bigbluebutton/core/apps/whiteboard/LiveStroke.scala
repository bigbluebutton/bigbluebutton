package org.bigbluebutton.core.apps.whiteboard

/**
 * Checks a message about a stroke that is still being drawn. Nothing of it is stored, but every
 * viewer's whiteboard draws it, so only known keys with values of the expected kind are let
 * through. The format is described in bigbluebutton-html5, whiteboard/live-strokes/stroke.js.
 */
import org.bigbluebutton.core.models.UserState

object LiveStroke {
  val StrokeTypes: Set[String] = Set("draw", "highlight")

  private val SegmentTypes = Set("free", "straight")
  private val States = Set("ended", "cancelled")
  private val BackgroundIdPrefix = "shape:BG-"

  private val MaxValues = 5000 // tldraw starts a new shape after 500 points of 3 values
  private val MaxSegments = 500
  private val MaxCoordinate = 100000000

  private type Json = Map[String, Any]

  private def int(value: Any): Option[Int] = value match {
    case i: Int if i.abs <= MaxCoordinate => Some(i)
    case _                                => None
  }

  private def number(value: Any): Option[Double] = value match {
    case i: Int => Some(i.toDouble)
    case d: Double if !d.isNaN && Math.abs(d) <= MaxCoordinate => Some(d)
    case _ => None
  }

  private def string(pattern: String)(value: Any): Option[String] = value match {
    case s: String if s.matches(pattern) => Some(s)
    case _                               => None
  }

  private def list(value: Any, maxSize: Int): Option[List[Any]] = value match {
    case items: collection.Seq[_] if items.size <= maxSize => Some(items.toList)
    case _ => None
  }

  // None if any of the items is not valid
  private def all[A](items: List[Any])(check: Any => Option[A]): Option[List[A]] = {
    val valid = items.flatMap(item => check(item))
    if (valid.size == items.size) Some(valid) else None
  }

  private def segment(value: Any): Option[Json] = value match {
    case segment: Map[String, Any] @unchecked =>
      for {
        segmentType <- segment.get("type").collect { case t: String if SegmentTypes.contains(t) => t }
        values <- segment.get("points").flatMap(list(_, MaxValues))
        points <- all(values)(int)
        if points.size % 3 == 0
      } yield Map("type" -> segmentType, "points" -> points)
    case _ => None
  }

  private val shapeId = string("shape:[A-Za-z0-9_-]{1,80}") _
  private val style = string("[a-z-]{1,20}") _

  private def shape(value: Any, allowedTypes: Set[String]): Option[Json] = value match {
    case shape: Map[String, Any] @unchecked =>
      for {
        shapeType <- shape.get("type").collect { case t: String if StrokeTypes.contains(t) && allowedTypes.contains(t) => t }
        x <- shape.get("x").flatMap(number)
        y <- shape.get("y").flatMap(number)
        rotation <- shape.get("rotation").flatMap(number)
        opacity <- shape.get("opacity").flatMap(number)
        index <- shape.get("index").flatMap(string("[A-Za-z0-9]{1,100}"))
        props <- shape.get("props").collect { case props: Map[String, Any] @unchecked => props }
        color <- props.get("color").flatMap(style)
        size <- props.get("size").flatMap(style)
      } yield Map(
        "type" -> shapeType, "x" -> x, "y" -> y, "rotation" -> rotation, "opacity" -> opacity, "index" -> index,
        "props" -> (Map("color" -> color, "size" -> size)
          ++ props.get("dash").flatMap(style).map("dash" -> _)
          ++ props.get("fill").flatMap(style).map("fill" -> _)
          ++ props.get("isPen").collect { case isPen: Boolean => "isPen" -> isPen })
      ) ++ shape.get("parentId").flatMap(shapeId).map("parentId" -> _) // only a frame: a page is implied
    case _ => None
  }

  /**
   * Each message goes to everyone in the meeting, so strokes are only passed on while that is a
   * small cost: fewer than userLimit users (0: any number) and, with presenterOnly, nobody but
   * the presenter able to draw.
   */
  def isAffordable(users: Seq[UserState], userLimit: Int, presenterOnly: Boolean): Boolean = {
    val present = users.filter(user => !user.bot && !user.userLeftFlag.left)
    (userLimit <= 0 || present.size < userLimit) &&
      !(presenterOnly && present.exists(user => user.whiteboardWriteAccess && !user.presenter))
  }

  /** Says that a stroke is over: it is small, and takes a preview away. */
  def isEnd(stroke: Json): Boolean = stroke.contains("state")

  def sanitize(stroke: Json, allowedTypes: Set[String]): Option[Json] = {
    val identity = for {
      id <- stroke.get("id").flatMap(shapeId)
      if !id.startsWith(BackgroundIdPrefix)
      rev <- stroke.get("rev").flatMap(int)
      if rev > 0
    } yield Map[String, Any]("id" -> id, "rev" -> rev)

    identity.flatMap { identity =>
      stroke.get("state") match {
        case Some(state: String) if States.contains(state) => Some(identity + ("state" -> state))
        case Some(_) => None
        case None => content(stroke, allowedTypes).map(identity ++ _)
      }
    }
  }

  private def content(stroke: Json, allowedTypes: Set[String]): Option[Json] =
    for {
      base <- stroke.get("base").flatMap(int)
      if base >= 0
      segments <- stroke.get("segments").flatMap(list(_, MaxSegments)).flatMap(all(_)(segment))
      if segments.map(_("points").asInstanceOf[List[Int]].size).sum <= MaxValues
      start <- if (base == 0) {
        stroke.get("shape").flatMap(shape(_, allowedTypes)).map("shape" -> _)
      } else {
        stroke.get("from").flatMap(list(_, 2)).flatMap(all(_)(int))
          .filter(from => from.size == 2 && from.forall(_ >= 0)).map("from" -> _)
      }
    } yield Map("base" -> base, "segments" -> segments, start) ++
      stroke.get("isClosed").collect { case isClosed: Boolean => "isClosed" -> isClosed }
}
