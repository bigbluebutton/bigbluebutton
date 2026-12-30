package org.bigbluebutton.core.db

import PostgresProfile.api._
import slick.lifted.ProvenShape
import java.util.UUID

case class UserFileUploadTokenDbModel(meetingId: String, userId: String, requestId: UUID,
                                      token: String, errorCode: String)

class UserFileUploadTokenDbTableDef(tag: Tag) extends Table[UserFileUploadTokenDbModel](tag, "user_fileUploadToken") {
  val meetingId = column[String]("meetingId")
  val userId = column[String]("userId")
  val requestId = column[UUID]("requestId")
  val token = column[String]("token")
  val errorCode = column[String]("errorCode")
  override def * : ProvenShape[UserFileUploadTokenDbModel] =
    (meetingId, userId, requestId, token, errorCode) <> (UserFileUploadTokenDbModel.tupled, UserFileUploadTokenDbModel.unapply)
  def pk = primaryKey("user_fileUploadToken_pkey", (meetingId, userId, requestId))
}

object UserFileUploadTokenDAO {
  private val table = TableQuery[UserFileUploadTokenDbTableDef]
  def insert(meetingId: String, userId: String, requestId: String, token: String, errorCode: String): Unit =
    DatabaseConnection.enqueue(table.insertOrUpdate(UserFileUploadTokenDbModel(meetingId, userId, UUID.fromString(requestId), token, errorCode)))

  def delete(meetingId: String, userId: String, requestId: String): Unit =
    DatabaseConnection.enqueue(
      table
        .filter(row => row.meetingId === meetingId && row.userId === userId && row.requestId === UUID.fromString(requestId))
        .delete
    )
}
