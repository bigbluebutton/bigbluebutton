package org.bigbluebutton.core.db

import PostgresProfile.api._
import org.bigbluebutton.core.models.PresentationInPod

import scala.concurrent.ExecutionContext.Implicits.global
import spray.json._

case class PresPresentationDbModel(
    presentationId:         String,
    meetingId:              String,
    uploadUserId:           Option[String],
    uploadTemporaryId:      Option[String],
    uploadToken:            Option[String],
    name:                   String,
    filenameConverted:      String,
    isDefault:              Boolean,
    current:                Boolean,
    downloadable:           Boolean,
    downloadFileExtension:  Option[String],
    downloadFileUri:        Option[String],
    removable:              Boolean,
    uploadCompletionNotified:        Boolean,
    uploadInProgress:       Boolean,
    uploadCompleted:        Boolean,
    uploadErrorMsgKey:      Option[String],
    uploadErrorDetailsJson: Option[JsValue],
    totalPages:             Int,
    exportToChatStatus:     Option[String],
    exportToChatCurrentPage: Option[Int],
    exportToChatHasError:   Option[Boolean]
)

class PresPresentationDbTableDef(tag: Tag) extends Table[PresPresentationDbModel](tag, None, "pres_presentation") {
  val presentationId = column[String]("presentationId", O.PrimaryKey)
  val meetingId = column[String]("meetingId")
  val uploadUserId = column[Option[String]]("uploadUserId")
  val uploadTemporaryId = column[Option[String]]("uploadTemporaryId")
  val uploadToken = column[Option[String]]("uploadToken")
  val name = column[String]("name")
  val filenameConverted = column[String]("filenameConverted")
  val isDefault = column[Boolean]("isDefault")
  val current = column[Boolean]("current")
  val downloadable = column[Boolean]("downloadable")
  val downloadFileExtension = column[Option[String]]("downloadFileExtension")
  val downloadFileUri = column[Option[String]]("downloadFileUri")
  val uploadCompletionNotified = column[Boolean]("uploadCompletionNotified")
  val removable = column[Boolean]("removable")
  val uploadInProgress = column[Boolean]("uploadInProgress")
  val uploadCompleted = column[Boolean]("uploadCompleted")
  val uploadErrorMsgKey = column[Option[String]]("uploadErrorMsgKey")
  val uploadErrorDetailsJson = column[Option[JsValue]]("uploadErrorDetailsJson")
  val totalPages = column[Int]("totalPages")
  val exportToChatStatus = column[Option[String]]("exportToChatStatus")
  val exportToChatCurrentPage = column[Option[Int]]("exportToChatCurrentPage")
  val exportToChatHasError = column[Option[Boolean]]("exportToChatHasError")

  //  val meeting = foreignKey("meeting_fk", meetingId, Meetings)(_.meetingId, onDelete = ForeignKeyAction.Cascade)

  def * = (
    presentationId, meetingId, uploadUserId, uploadTemporaryId, uploadToken,  name, filenameConverted, isDefault, current,
    downloadable, downloadFileExtension, downloadFileUri, removable, uploadCompletionNotified,
    uploadInProgress, uploadCompleted, uploadErrorMsgKey, uploadErrorDetailsJson, totalPages,
    exportToChatStatus, exportToChatCurrentPage, exportToChatHasError
  ) <> (PresPresentationDbModel.tupled, PresPresentationDbModel.unapply)
}

object PresPresentationDAO {
  implicit val mapFormat: JsonWriter[Map[String, String]] = new JsonWriter[Map[String, String]] {
    def write(m: Map[String, String]): JsValue = {
      JsObject(m.map { case (k, v) => k -> JsString(v) })
    }
  }

  def insertUploadTokenIfNotExists(meetingId: String, userId: String, temporaryId: String, presentationId: String, uploadToken: String, filename: String) = {
    DatabaseConnection.enqueue(
      sqlu"""
          insert into "pres_presentation"("meetingId","presentationId","uploadUserId","uploadTemporaryId","uploadToken","name",
          "filenameConverted","isDefault","current","downloadable","removable","uploadCompletionNotified","uploadInProgress","uploadCompleted","totalPages")
           select
             ${meetingId} as "meetingId",
             ${presentationId} as "presentationId",
             ${userId} as "uploadUserId",
             ${temporaryId} as "uploadTemporaryId",
             ${uploadToken} as "uploadToken",
             ${filename} as "name",
             '' as "filenameConverted",
             false as "isDefault",
             false as "current", --Set after pages were inserted
             false as "downloadable",
             false as "removable",
             false as "uploadCompletionNotified",
             false as "uploadInProgress",
             false as "uploadCompleted",
             0 as "totalPages"
             where NOT EXISTS (
                select 1
                from "pres_presentation" pp
                where pp."meetingId" = ${meetingId}
                and pp."presentationId" = ${presentationId}
             )
          """
    )
  }

  def updateConversionStarted(meetingId: String, presentation: PresentationInPod) = {
    insertUploadTokenIfNotExists(meetingId, "", "", presentation.id, "", presentation.name)

    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentation.id)
        .map(p => (
          p.name,
          p.filenameConverted,
          p.isDefault,
          p.downloadable,
          p.downloadFileExtension,
          p.removable,
          p.uploadInProgress,
          p.uploadCompleted,
          p.totalPages,
          p.uploadErrorMsgKey,
          p.uploadErrorDetailsJson
        ))
        .update((
          presentation.name,
          presentation.filenameConverted,
          presentation.default,
          presentation.downloadable,
          if (presentation.downloadFileExtension.isEmpty) None else Some(presentation.downloadFileExtension),
          presentation.removable,
          !presentation.uploadCompleted,
          presentation.uploadCompleted,
          presentation.numPages,
          if (presentation.errorMsgKey.isEmpty) None else Some(presentation.errorMsgKey),
          if (presentation.errorDetails.isEmpty) None else Some(presentation.errorDetails.toJson)
        ))
    )
  }


  // As updateConversionStarted, but leaves uploadErrorMsgKey and uploadErrorDetailsJson untouched.
  def updateConversionProgress(meetingId: String, presentation: PresentationInPod) = {
    insertUploadTokenIfNotExists(meetingId, "", "", presentation.id, "", presentation.name)

    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentation.id)
        .map(p => (
          p.name,
          p.filenameConverted,
          p.isDefault,
          p.downloadable,
          p.downloadFileExtension,
          p.removable,
          p.uploadInProgress,
          p.uploadCompleted,
          p.totalPages
        ))
        .update((
          presentation.name,
          presentation.filenameConverted,
          presentation.default,
          presentation.downloadable,
          if (presentation.downloadFileExtension.isEmpty) None else Some(presentation.downloadFileExtension),
          presentation.removable,
          !presentation.uploadCompleted,
          presentation.uploadCompleted,
          presentation.numPages
        ))
    )
  }

  def updatePages(presentation: PresentationInPod) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentation.id)
        .map(p => (p.downloadFileExtension, p.uploadInProgress, p.uploadCompleted, p.totalPages))
        .update((
          presentation.downloadFileExtension match {
            case "" => None
            case downloadFileExtension => Some(downloadFileExtension)
          },
          !presentation.uploadCompleted,
          presentation.uploadCompleted,
          presentation.numPages,
        ))
    )

    DatabaseConnection.enqueue(DBIO.sequence(
        for {
          page <- presentation.pages
        } yield {
          TableQuery[PresPageDbTableDef].insertOrUpdate(
            PresPageDbModel(
              pageId = page._2.id,
              presentationId = presentation.id,
              num = page._2.num,
              urlsJson = page._2.urls.toJson,
              content = page._2.content,
              speakerNotes = PresPageSpeakerNotesDbModel(
                speakerNotes = page._2.speakerNotes,
                speakerNotesJson = scala.util.Try(page._2.speakerNotesJson.parseJson).toOption,
                slideTitle = page._2.slideTitle
              ),
              slideRevealed = page._2.current,
              current = page._2.current,
              xOffset = page._2.xOffset,
              yOffset = page._2.yOffset,
              widthRatio = page._2.widthRatio,
              heightRatio = page._2.heightRatio,
              width = page._2.width,
              height = page._2.height,
              viewBoxWidth = 1,
              viewBoxHeight = 1,
              maxImageWidth = 1440,
              maxImageHeight = 1080,
              uploadCompleted = page._2.converted,
              infiniteWhiteboard = page._2.infiniteWhiteboard,
              fitToWidth = page._2.fitToWidth,
            )
          )
        }
      ).transactionally)

    //Set current
    if (presentation.current) {
      setCurrentPres(presentation.id)
    }
  }

  def setCurrentPres(presentationId: String) = {
    DatabaseConnection.enqueue(
      sqlu"""UPDATE pres_presentation SET
                "current" = (case when "presentationId" = ${presentationId} then true else false end)
                WHERE "meetingId" = (select "meetingId" from pres_presentation where "presentationId" = ${presentationId})
                AND exists (select 1 from pres_page where "presentationId" = ${presentationId} AND "current" IS true)"""
    )
  }

  def setPresentationUploadCompletionNotified(meetingId: String, presentationId: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .filter(_.meetingId === meetingId)
        .map(p => p.uploadCompletionNotified)
        .update(true)
    )
  }

  def updateDownloadable(presentationId: String, downloadable : Boolean, downloadableExtension: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => (p.downloadable, p.downloadFileExtension))
        .update((downloadable, Some(downloadableExtension)))
    )
  }

  def updateDownloadUri(presentationId: String, downloadFileUri: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => p.downloadFileUri)
        .update(Some(downloadFileUri))
    )
  }

  // As insertUploadTokenIfNotExists with an empty token followed by updateErrors, in one statement,
  // so the row never appears without its reason.
  def insertRejectedUpload(meetingId: String, userId: String, temporaryId: String, presentationId: String,
                           filename: String, errorMsgKey: String,
                           errorDetails: scala.collection.immutable.Map[String, String]) = {
    val errorDetailsJson = errorDetails.toJson.compactPrint
    DatabaseConnection.enqueue(
      sqlu"""
          insert into "pres_presentation"("meetingId","presentationId","uploadUserId","uploadTemporaryId","uploadToken","name",
          "filenameConverted","isDefault","current","downloadable","removable","uploadCompletionNotified","uploadInProgress","uploadCompleted","totalPages",
          "uploadErrorMsgKey","uploadErrorDetailsJson")
          values (${meetingId}, ${presentationId}, ${userId}, ${temporaryId}, '', ${filename},
          '', false, false, false, false, false, false, false, 0,
          ${errorMsgKey}, cast(${errorDetailsJson} as jsonb))
          on conflict do nothing
          """
    )
  }

  // The row of a refused request to insert pages, in one statement. It is born notified, so it never shows in
  // the upload toast: the refusal is a notification; the row only tells the client that requested the token
  // (by user and temporary id) that the server reported it.
  def insertRefusedInsertRequest(meetingId: String, userId: String, temporaryId: String, presentationId: String,
                                 filename: String, errorMsgKey: String) = {
    DatabaseConnection.enqueue(
      sqlu"""
          insert into "pres_presentation"("meetingId","presentationId","uploadUserId","uploadTemporaryId","uploadToken","name",
          "filenameConverted","isDefault","current","downloadable","removable","uploadCompletionNotified","uploadInProgress","uploadCompleted","totalPages",
          "uploadErrorMsgKey")
          values (${meetingId}, ${presentationId}, ${userId}, ${temporaryId}, '', ${filename},
          '', false, false, false, false, true, false, false, 0,
          ${errorMsgKey})
          on conflict do nothing
          """
    )
  }

  // Only an UPDATE: the row of an insert in progress must not be recreated (updateConversionStarted would).
  def setUploadInProgress(presentationId: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => p.uploadInProgress)
        .update(true)
    )
  }

  def updateErrors(presentationId: String, errorMsgKey: String, errorDetails: scala.collection.immutable.Map[String, String]) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => (p.uploadErrorMsgKey, p.uploadErrorDetailsJson))
        .update(Some(errorMsgKey), Some(errorDetails.toJson))
    )
  }

  def updateExportToChat(presentationId: String, exportToChatStatus: String, exportToChatCurrentPage: Int, exportToChatHasError: Boolean) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => (p.exportToChatStatus, p.exportToChatCurrentPage, p.exportToChatHasError))
        .update(Some(exportToChatStatus), Some(exportToChatCurrentPage), Some(exportToChatHasError))
    )
  }

  def updateExportToChatStatus(presentationId: String, exportToChatStatus: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(_.presentationId === presentationId)
        .map(p => p.exportToChatStatus)
        .update(Some(exportToChatStatus))
    )
  }

  // A presentation whose upload token was issued but whose file never arrived: not converting,
  // not completed and without an error. A converting presentation has uploadInProgress set,
  // and a refused request has no token and carries its error.
  private def isAwaitingUpload(p: PresPresentationDbTableDef) = {
    p.uploadToken =!= "" &&
      !p.uploadInProgress &&
      !p.uploadCompleted &&
      p.uploadErrorMsgKey.isEmpty
  }

  // Presentations of this user that are still waiting for their file.
  def awaitingUploadQuery(meetingId: String, userId: String) = {
    TableQuery[PresPresentationDbTableDef]
      .filter(p => p.meetingId === meetingId &&
        p.uploadUserId === userId &&
        isAwaitingUpload(p))
  }

  def awaitingUploadOfPresentationQuery(meetingId: String, presentationId: String) = {
    TableQuery[PresPresentationDbTableDef]
      .filter(p => p.meetingId === meetingId &&
        p.presentationId === presentationId &&
        isAwaitingUpload(p))
  }

  // Records why the upload of a presentation failed, if it is still waiting for its file. One
  // that is converting, done or already failed keeps its state, and one removed in the meantime
  // is not brought back: the report of a failed upload can arrive after any of those.
  def updateErrorsOfAwaitingUpload(meetingId: String, presentationId: String, errorMsgKey: String,
                                   errorDetails: scala.collection.immutable.Map[String, String]) = {
    DatabaseConnection.enqueue(
      awaitingUploadOfPresentationQuery(meetingId, presentationId)
        .map(p => (p.uploadErrorMsgKey, p.uploadErrorDetailsJson))
        .update(Some(errorMsgKey), Some(errorDetails.toJson))
    )
  }

  // Called when the uploader has left the meeting, so nothing will finish or cancel these uploads
  // and every presenter would otherwise see them as uploading until the meeting ends. The rows
  // are kept: should a file still arrive, updateConversionStarted clears the error and the
  // presentation still has its uploader.
  def updateErrorsOfAwaitingUploadsOfUser(meetingId: String, userId: String, errorMsgKey: String,
                                          errorDetails: scala.collection.immutable.Map[String, String]) = {
    DatabaseConnection.enqueue(
      awaitingUploadQuery(meetingId, userId)
        .map(p => (p.uploadErrorMsgKey, p.uploadErrorDetailsJson))
        .update(Some(errorMsgKey), Some(errorDetails.toJson))
    )
  }

  def delete(meetingId: String, presentationId: String) = {
    DatabaseConnection.enqueue(
      TableQuery[PresPresentationDbTableDef]
        .filter(p => p.meetingId === meetingId && p.presentationId === presentationId)
        .delete
    )
  }

}
