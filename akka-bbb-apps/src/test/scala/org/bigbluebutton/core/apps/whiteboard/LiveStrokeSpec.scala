package org.bigbluebutton.core.apps.whiteboard

import org.bigbluebutton.common2.util.JsonUtil
import org.bigbluebutton.core.models.{ UserLeftFlag, UserState }
import org.scalatest.flatspec.AnyFlatSpec
import org.scalatest.matchers.should.Matchers

import java.io.File

class LiveStrokeSpec extends AnyFlatSpec with Matchers {
  private val types = Set("draw", "highlight", "geo")

  private val segment = Map("type" -> "free", "points" -> List(0, 0, 50, 120, -30, 50))
  private val shape = Map(
    "type" -> "draw", "x" -> 1, "y" -> 2.5, "rotation" -> 0, "opacity" -> 1, "index" -> "a1V",
    "props" -> Map("color" -> "light-blue", "size" -> "m", "dash" -> "draw", "fill" -> "none", "isPen" -> false)
  )
  private val first = Map("id" -> "shape:a_B-1", "rev" -> 1, "base" -> 0, "segments" -> List(segment), "shape" -> shape)
  private val next = Map("id" -> "shape:a_B-1", "rev" -> 2, "base" -> 1, "from" -> List(0, 2), "segments" -> List(segment))

  private def accepted(stroke: Map[String, Any]) = LiveStroke.sanitize(stroke, types)

  "sanitize" should "let the messages of the client through unchanged" in {
    accepted(first) shouldBe Some(first)
    accepted(next) shouldBe Some(next)
    val inFrame = first.updated("shape", shape + ("parentId" -> "shape:frame"))
    accepted(inFrame) shouldBe Some(inFrame)
    accepted(next + ("isClosed" -> true)) shouldBe Some(next + ("isClosed" -> true))
    accepted(Map("id" -> "shape:a", "rev" -> 3, "state" -> "ended")) shouldBe defined

    // written by bigbluebutton-html5 (live-strokes/stroke.test.js)
    val file = new File("../bbb-graphql-middleware/internal/streaming_server/testdata/strokes.json")
    val cases = JsonUtil.toMap[Any](s"""{"cases": ${scala.io.Source.fromFile(file, "UTF-8").mkString}}""")
      .get("cases").asInstanceOf[Seq[Map[String, Any]]]
    val messages = cases.flatMap(_("messages").asInstanceOf[Seq[Map[String, Any]]])
    messages.size should be > 100
    messages.foreach(message => accepted(message) shouldBe Some(message))
  }

  it should "drop keys it does not know" in {
    accepted(first ++ Map("userId" -> "w_other", "meta" -> Map("createdBy" -> "w_other"))) shouldBe Some(first)
    val withUrl = shape.updated("props", shape("props").asInstanceOf[Map[String, Any]] + ("url" -> "javascript:alert(1)"))
    accepted(first.updated("shape", withUrl + ("parentId" -> "page:other"))) shouldBe Some(first)
  }

  it should "refuse the background of the slide and ids that are not of a shape" in {
    List("shape:BG-1", "page:1", "asset:1", "shape:", "shape:a b", "shape:" + "a" * 81, 5).foreach { id =>
      accepted(first.updated("id", id)) shouldBe None
    }
  }

  it should "refuse types that are not strokes or not allowed" in {
    List("geo", "embed", "image", 1).foreach(t => accepted(first.updated("shape", shape.updated("type", t))) shouldBe None)
    LiveStroke.sanitize(first, Set("geo")) shouldBe None
  }

  it should "refuse malformed or oversized content" in {
    val points = List(List(1, 2), List(1.5, 2, 3), List("1", 2, 3), List(Int.MaxValue, 0, 0), List.fill(5001)(0), "123")
    points.foreach(p => accepted(first.updated("segments", List(segment.updated("points", p)))) shouldBe None)
    accepted(first.updated("segments", List.fill(3)(segment.updated("points", List.fill(3000)(0))))) shouldBe None
    accepted(first.updated("segments", List.fill(501)(segment))) shouldBe None
    accepted(first.updated("segments", List(segment.updated("type", "curve")))) shouldBe None
    accepted(first - "shape") shouldBe None
    accepted(first.updated("shape", shape.updated("x", Double.NaN))) shouldBe None
    accepted(first.updated("shape", shape.updated("props", Map("color" -> "<b>", "size" -> "m")))) shouldBe None
    accepted(next - "from") shouldBe None
    accepted(next.updated("from", List(0, -1))) shouldBe None
    accepted(next.updated("rev", 0)) shouldBe None
    accepted(next.updated("base", -1)) shouldBe None
    accepted(next + ("state" -> "other")) shouldBe None
    accepted(Map.empty) shouldBe None
  }

  private def user(id: Int, presenter: Boolean = false, canDraw: Boolean = false, bot: Boolean = false, left: Boolean = false) =
    UserState(
      intId = s"w_$id", extId = s"$id", meetingId = "m", name = s"User $id", role = "VIEWER", bot = bot, guest = false,
      pin = false, mobile = false, authed = true, guestStatus = "ALLOW", reactionEmoji = "none", raiseHand = false,
      away = false, locked = false, presenter = presenter, whiteboardWriteAccess = canDraw, avatar = "",
      webcamBackground = "", color = "#fff", clientType = "HTML5", userLeftFlag = UserLeftFlag(left, 0)
    )
  private val presenter = user(0, presenter = true, canDraw = true)
  private def viewers(count: Int) = (1 to count).map(user(_))

  "isAffordable" should "need fewer users than the limit" in {
    LiveStroke.isAffordable(presenter +: viewers(48), 50, presenterOnly = true) shouldBe true
    LiveStroke.isAffordable(presenter +: viewers(49), 50, presenterOnly = true) shouldBe false
    LiveStroke.isAffordable(presenter +: viewers(500), 0, presenterOnly = true) shouldBe true
  }

  it should "not count bots and those who left" in {
    val others = Seq(user(98, bot = true), user(99, left = true, canDraw = true))
    LiveStroke.isAffordable((presenter +: viewers(48)) ++ others, 50, presenterOnly = true) shouldBe true
  }

  it should "need the presenter to be the only one who can draw, if set so" in {
    val users = Seq(presenter, user(1, canDraw = true))
    LiveStroke.isAffordable(users, 50, presenterOnly = true) shouldBe false
    LiveStroke.isAffordable(users, 50, presenterOnly = false) shouldBe true
  }

  "isEnd" should "tell the end of a stroke from its points" in {
    LiveStroke.isEnd(accepted(first).get) shouldBe false
    LiveStroke.isEnd(accepted(Map("id" -> "shape:a", "rev" -> 3, "state" -> "ended")).get) shouldBe true
  }
}
