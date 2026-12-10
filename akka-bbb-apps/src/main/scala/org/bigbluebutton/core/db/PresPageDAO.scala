package org.bigbluebutton.core.db

import org.bigbluebutton.core.models.{PresentationInPod, PresentationPage}
import PostgresProfile.api._
import spray.json.JsValue
import spray.json._
import scala.util.{Success, Failure}
import scala.concurrent.ExecutionContext

// Kept as one nested value so the page row stays within Slick's 22-element tuple limit.
case class PresPageSpeakerNotesDbModel(
    speakerNotes:     String,
    speakerNotesJson: Option[JsValue],
    slideTitle:       String
)

case class PresPageDbModel(
    pageId:          String,
    presentationId:  String,
    num:             Int,
    urlsJson:        JsValue,
    content:         String,
    speakerNotes:    PresPageSpeakerNotesDbModel,
    slideRevealed:   Boolean,
    current:         Boolean,
    xOffset:         Double,
    yOffset:         Double,
    widthRatio:      Double,
    heightRatio:     Double,
    width:           Double,
    height:          Double,
    viewBoxWidth:    Double,
    viewBoxHeight:   Double,
    maxImageWidth:   Int,
    maxImageHeight:  Int,
    uploadCompleted: Boolean,
    infiniteWhiteboard:  Boolean,
    fitToWidth:  Boolean,

)

class PresPageDbTableDef(tag: Tag) extends Table[PresPageDbModel](tag, None, "pres_page") {
  val pageId = column[String]("pageId", O.PrimaryKey)
  val presentationId = column[String]("presentationId")
  val num = column[Int]("num")
  val urlsJson = column[JsValue]("urlsJson")
  val content = column[String]("content")
  val speakerNotes = column[String]("speakerNotes")
  val speakerNotesJson = column[Option[JsValue]]("speakerNotesJson")
  val slideTitle = column[String]("slideTitle")
  val slideRevealed = column[Boolean]("slideRevealed")
  val current = column[Boolean]("current")
  val xOffset = column[Double]("xOffset")
  val yOffset = column[Double]("yOffset")
  val widthRatio = column[Double]("widthRatio")
  val heightRatio = column[Double]("heightRatio")
  val width = column[Double]("width")
  val height = column[Double]("height")
  val viewBoxWidth = column[Double]("viewBoxWidth")
  val viewBoxHeight = column[Double]("viewBoxHeight")
  val maxImageWidth = column[Int]("maxImageWidth")
  val maxImageHeight = column[Int]("maxImageHeight")
  val uploadCompleted = column[Boolean]("uploadCompleted")
  val infiniteWhiteboard = column[Boolean]("infiniteWhiteboard")
  val fitToWidth = column[Boolean]("fitToWidth")

  def speakerNotesProjection = (speakerNotes, speakerNotesJson, slideTitle) <> (PresPageSpeakerNotesDbModel.tupled, PresPageSpeakerNotesDbModel.unapply)

  def * = (
    pageId, presentationId, num, urlsJson, content, speakerNotesProjection, slideRevealed, current, xOffset, yOffset, widthRatio, heightRatio, width, height, viewBoxWidth, viewBoxHeight, maxImageWidth, maxImageHeight, uploadCompleted, infiniteWhiteboard, fitToWidth
  ) <> (PresPageDbModel.tupled, PresPageDbModel.unapply)
}

object PresPageDAO {
  implicit val ec: ExecutionContext = scala.concurrent.ExecutionContext.global

  implicit val mapFormat: JsonWriter[Map[String, String]] = new JsonWriter[Map[String, String]] {
    def write(m: Map[String, String]): JsValue = {
      JsObject(m.map { case (k, v) => k -> JsString(v) })
    }
  }

  def insert(presentationId: String, page: PresentationPage) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPageDbTableDef].insertOrUpdate(
        PresPageDbModel(
          pageId = page.id,
          presentationId = presentationId,
          num = page.num,
          urlsJson = page.urls.toJson,
          content = page.content,
          speakerNotes = PresPageSpeakerNotesDbModel(
            speakerNotes = page.speakerNotes,
            speakerNotesJson = scala.util.Try(page.speakerNotesJson.parseJson).toOption,
            slideTitle = page.slideTitle
          ),
          slideRevealed = page.current,
          current = page.current,
          xOffset = page.xOffset,
          yOffset = page.yOffset,
          widthRatio = page.widthRatio,
          heightRatio = page.heightRatio,
          width = page.width,
          height = page.height,
          viewBoxWidth = 1,
          viewBoxHeight = 1,

          // These values should be kept in sync across all BBB components.
          // See the values under "process" in bbb-export-annotations/config/default.json
          maxImageWidth = 1440,
          maxImageHeight = 1080,

          uploadCompleted = page.converted,
          infiniteWhiteboard = page.infiniteWhiteboard,
          fitToWidth = page.fitToWidth,
        )
      )
    )
  }

  private def toDbModel(presentationId: String, page: PresentationPage): PresPageDbModel = PresPageDbModel(
    pageId = page.id,
    presentationId = presentationId,
    num = page.num,
    urlsJson = page.urls.toJson,
    content = page.content,
    speakerNotes = PresPageSpeakerNotesDbModel(page.speakerNotes, scala.util.Try(page.speakerNotesJson.parseJson).toOption, page.slideTitle),
    slideRevealed = page.current,
    current = page.current,
    xOffset = page.xOffset,
    yOffset = page.yOffset,
    widthRatio = page.widthRatio,
    heightRatio = page.heightRatio,
    width = page.width,
    height = page.height,
    viewBoxWidth = 1,
    viewBoxHeight = 1,
    maxImageWidth = 1440,
    maxImageHeight = 1080,
    uploadCompleted = page.converted,
    infiniteWhiteboard = page.infiniteWhiteboard,
    fitToWidth = page.fitToWidth,
  )

  /**
   * An insert of pages into a presentation, in one transaction: the pages from insertedAt on move forward,
   * the inserted pages are added (a plain INSERT: an existing page id fails, it is never overwritten), the
   * total changes, the first inserted page becomes current when the insert navigates, and the row of the
   * insert in progress is deleted. Only num of the existing pages changes; their other columns stay.
   */
  def insertPages(meetingId: String, presentationId: String, totalPages: Int, insertedAt: Int,
                  inserted: Seq[PresentationPage], currentPageId: Option[String], progressRowId: String) = {
    val count = inserted.size
    val actions = DBIO.seq(
      sqlu"""UPDATE pres_page SET "num" = "num" + $count
                WHERE "presentationId" = $presentationId AND "num" >= $insertedAt""",
      TableQuery[PresPageDbTableDef] ++= inserted.map(toDbModel(presentationId, _)),
      sqlu"""UPDATE pres_presentation SET "totalPages" = $totalPages WHERE "presentationId" = $presentationId""",
      currentPageId match {
        case Some(pageId) =>
          sqlu"""UPDATE pres_page SET
                "current" = (case when "pageId" = $pageId then true else false end),
                "slideRevealed" = (case when "pageId" = $pageId then true else "slideRevealed" end)
                WHERE "presentationId" = $presentationId"""
        case None => DBIO.successful(0)
      },
      sqlu"""DELETE FROM pres_presentation WHERE "meetingId" = $meetingId AND "presentationId" = $progressRowId"""
    ).transactionally

    DatabaseConnection.enqueue(actions.asTry.map {
      case Failure(e) =>
        DatabaseConnection.logger.error(s"Insert of $count page(s) into presentation $presentationId of meeting $meetingId " +
          s"at position $insertedAt failed in the database; the meeting state is ahead of it", e)
      case Success(_) =>
    })
  }

  def setCurrentPage(presentation: PresentationInPod, pageId: String) = {
    DatabaseConnection.enqueue(
      sqlu"""UPDATE pres_page SET
                "current" = (case when "pageId" = $pageId then true else false end),
                "slideRevealed" = (case when "pageId" = $pageId then true else "slideRevealed" end)
                WHERE "presentationId" = ${presentation.id}"""
    )
  }

  def resizeAndMovePage(presentation: PresentationPage) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPageDbTableDef]
        .filter(_.pageId === presentation.id)
        .map(p => (p.xOffset, p.yOffset, p.widthRatio, p.heightRatio))
        .update((presentation.xOffset, presentation.yOffset, presentation.widthRatio, presentation.heightRatio))
    )
  }

  def updateSlidePosition(pageId: String, width: Double, height: Double, xOffset: Double, yOffset: Double,
                          widthRatio: Double, heightRatio: Double) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPageDbTableDef]
        .filter(_.pageId === pageId)
        .map(p => (p.width, p.height, p.xOffset, p.yOffset, p.viewBoxWidth, p.viewBoxHeight))
        .update((width, height, xOffset, yOffset, widthRatio, heightRatio))
    )
  }

  def updateInfiniteWhiteboard(pageId: String, infiniteWhiteboard: Boolean) = {
    DatabaseConnection.db.run(
      TableQuery[PresPageDbTableDef]
        .filter(_.pageId === pageId)
        .map(p => p.infiniteWhiteboard)
        .update(infiniteWhiteboard)
    ).onComplete {
      case Success(rowsAffected) => DatabaseConnection.logger.debug(s"$rowsAffected row(s) updated infiniteWhiteboard on PresPage table")
      case Failure(e)            => DatabaseConnection.logger.debug(s"Error updating infiniteWhiteboard on PresPage: $e")
    }
  }

  def updateFitToWidth(pageId: String, fitToWidth: Boolean): Unit = {
    DatabaseConnection.db.run(
      TableQuery[PresPageDbTableDef]
        .filter(_.pageId === pageId)
        .map(p => p.fitToWidth)
        .update(fitToWidth)
    ).onComplete {
      case Success(rowsAffected) => DatabaseConnection.logger.debug(s"$rowsAffected row(s) updated fitToWidth on PresPage table")
      case Failure(e)            => DatabaseConnection.logger.debug(s"Error updating fitToWidth on PresPage: $e")
    }
  }
}
