package org.bigbluebutton.core.apps

import scala.collection.immutable.HashMap
import scala.jdk.CollectionConverters._
import scala.util.{ Failure, Success, Try }
import com.typesafe.config.{ Config, ConfigFactory, ConfigRenderOptions, ConfigValueType }
import org.bigbluebutton.common2.msgs.AnnotationVO
import org.bigbluebutton.core.apps.whiteboard.Whiteboard
import org.bigbluebutton.SystemConfiguration
import org.bigbluebutton.core.db.{ PresAnnotationDAO, PresAnnotationHistoryDAO }
import org.slf4j.LoggerFactory

object WhiteboardModel {
  private val logger = LoggerFactory.getLogger(getClass)

  val AllowedAnnotationTypesPath = "whiteboard.allowedAnnotationTypes"

  // Applied when whiteboard.allowedAnnotationTypes is unset. Keep identical to the list
  // shipped in src/universal/conf/application.conf.
  val DefaultAllowedAnnotationTypes: Set[String] =
    Set("draw", "geo", "arrow", "line", "text", "note", "highlight", "frame", "group", "poll")

  val ForbiddenAnnotationTypes: Set[String] =
    Set("embed", "bookmark", "image", "video")

  private val AllowedUrlPrefixes = Set("http://", "https://")

  private val Delete = 0x7f.toChar

  lazy val allowedAnnotationTypes: Set[String] = {
    val types = effectiveAllowedTypes(readConfiguredTypes(ConfigFactory.load()))

    if (types.isEmpty) {
      logger.warn("No whiteboard annotation type is enabled; all annotations will be rejected.")
    } else {
      logger.info("Whiteboard annotation types enabled: [{}]", types.toList.sorted.mkString(", "))
    }

    types
  }

  def readConfiguredTypes(config: Config): Set[String] = {
    if (!config.hasPath(AllowedAnnotationTypesPath)) {
      Set.empty
    } else {
      Try(config.getList(AllowedAnnotationTypesPath).asScala.toList) match {
        case Success(configuredValues) =>
          val nonStrings = configuredValues.filter(_.valueType() != ConfigValueType.STRING)

          if (nonStrings.nonEmpty) {
            logger.error(
              "Every [{}] entry must be a quoted string; falling back to the default list. Rejected entries: [{}]",
              AllowedAnnotationTypesPath, nonStrings.map(_.render(ConfigRenderOptions.concise())).mkString(", ")
            )
            Set.empty
          } else {
            configuredValues.map(_.unwrapped().asInstanceOf[String].trim).filter(_.nonEmpty).toSet
          }
        case Failure(ex) =>
          logger.error(
            "Could not read [{}] as a list of strings; falling back to the default list: {}",
            AllowedAnnotationTypesPath, ex.getMessage
          )
          Set.empty
      }
    }
  }

  def effectiveAllowedTypes(configuredTypes: Set[String]): Set[String] = {
    val requestedTypes = if (configuredTypes.isEmpty) DefaultAllowedAnnotationTypes else configuredTypes

    val forbidden = requestedTypes.intersect(ForbiddenAnnotationTypes)
    if (forbidden.nonEmpty) {
      logger.warn(
        "Ignoring [{}] entries that cannot be enabled: [{}]",
        AllowedAnnotationTypesPath, forbidden.toList.sorted.mkString(", ")
      )
    }

    requestedTypes -- ForbiddenAnnotationTypes
  }

  def isAllowedAnnotationType(annotationInfo: Map[String, _], allowedTypes: Set[String]): Boolean = {
    annotationInfo.get("type") match {
      case Some(annotationType: String) => allowedTypes.contains(annotationType)
      case _                            => false
    }
  }

  def hasSafeAnnotationUrl(annotationInfo: Map[String, _]): Boolean = {
    annotationInfo.get("props") match {
      case Some(props: Map[String, _] @unchecked) => props.get("url") match {
        case None              => true
        case Some(url: String) => isSafeAnnotationUrl(url)
        case Some(_)           => false
      }
      case _ => true
    }
  }

  private def isSafeAnnotationUrl(url: String): Boolean = {
    val normalized = url.filterNot(c => c <= ' ' || c == Delete).toLowerCase
    normalized.isEmpty || AllowedUrlPrefixes.exists(normalized.startsWith)
  }

  // Merges an update into the stored annotation: maps key by key, anything else replaced.
  def deepMerge(test: Map[String, _], that: Map[String, _]): Map[String, _] =
    (for (k <- test.keys ++ that.keys) yield {
      val newValue =
        (test.get(k), that.get(k)) match {
          case (Some(v), None) => v
          case (None, Some(v)) => v
          case (Some(v1), Some(v2)) =>
            if (v1.isInstanceOf[Map[String, _]] && v2.isInstanceOf[Map[String, _]])
              deepMerge(v1.asInstanceOf[Map[String, _]], v2.asInstanceOf[Map[String, _]])
            else v2
          case (_, _) => ???
        }
      k -> newValue
    }).toMap

  // An update lists the keys the shape no longer has as paths under this key, beside the values
  // to set: a merge alone cannot delete.
  val RemovedKeys = "removedKeys"

  // Only what a shape type or its metadata defines can be removed, and never its creator.
  private def isRemovablePath(path: List[String]): Boolean = path match {
    case "props" :: _ :: _          => true
    case "meta" :: "createdBy" :: _ => false
    case "meta" :: _ :: _           => true
    case _                          => false
  }

  def removedKeyPaths(annotationInfo: Map[String, Any]): List[List[String]] =
    annotationInfo.get(RemovedKeys) match {
      case Some(paths: collection.Seq[_]) =>
        paths.toList.collect {
          case path: collection.Seq[_] if path.forall(_.isInstanceOf[String]) => path.toList.map(_.toString)
        }.filter(isRemovablePath)
      case _ => Nil
    }

  private def removePath(info: Map[String, Any], path: List[String]): Map[String, Any] = path match {
    case key :: Nil => info - key
    case key :: rest => info.get(key) match {
      case Some(child: Map[String, Any] @unchecked) => info.updated(key, removePath(child, rest))
      case _                                        => info
    }
    case Nil => info
  }

  private def cleanArrowAnnotationProps(annotationInfo: Map[String, Any]): Map[String, Any] = {
    annotationInfo.get("props") match {
      case Some(props: Map[String, _]) =>
        val cleanedProps = props.map {
          case ("end", endProps: Map[String, _])     => "end" -> cleanEndOrStartProps(endProps)
          case ("start", startProps: Map[String, _]) => "start" -> cleanEndOrStartProps(startProps)
          case other                                 => other
        }
        annotationInfo + ("props" -> cleanedProps)
      case _ => annotationInfo
    }
  }

  private def cleanEndOrStartProps(props: Map[String, _]): Map[String, _] = {
    props.get("type") match {
      case Some("binding") => props - ("x", "y") // Remove 'x' and 'y' for 'binding' type
      case Some("point")   => props - ("boundShapeId", "normalizedAnchor", "isExact", "isPrecise") // Remove unwanted properties for 'point' type
      case _               => props
    }
  }

  // The annotation after an update: values merged, removed keys deleted, the list itself dropped.
  def mergeUpdate(stored: Map[String, Any], update: Map[String, Any]): Map[String, Any] = {
    val merged = removedKeyPaths(update).foldLeft(deepMerge(stored, update - RemovedKeys): Map[String, Any])(removePath)

    // Clients that send whole shapes do not list removed keys, and an arrow's ends change shape.
    if (stored.get("type").contains("arrow")) cleanArrowAnnotationProps(merged) else merged
  }

  // Bind the annotation author to the authenticated requester rather than
  // trusting the client-supplied annotation.userId. Without this a participant
  // could submit an annotation carrying another participant's (or a fabricated)
  // userId and have it stored and broadcast under that identity. The requester
  // id is the server-side session identity resolved by the handler, so it is
  // the authoritative owner. Lives in the companion object so it is unit
  // testable without instantiating the model.
  def bindAnnotationAuthor(annotation: AnnotationVO, requesterId: String): AnnotationVO =
    annotation.copy(userId = requesterId)

  // The tldraw shape also carries its own creator marker in
  // annotationInfo.meta.createdBy, which the client uses to decide who may
  // select and edit the shape. Bind it to the requester on creation for the
  // same reason as the top-level userId; a legitimate client always sends its
  // own id, so this is a no-op for real drawing. Left untouched when absent.
  def bindAnnotationCreator(annotationInfo: Map[String, Any], requesterId: String): Map[String, Any] =
    annotationInfo.get("meta") match {
      case Some(meta: Map[String, Any] @unchecked) if meta.contains("createdBy") =>
        annotationInfo.updated("meta", meta.updated("createdBy", requesterId))
      case _ => annotationInfo
    }

  // On update the creator marker is immutable: any client-supplied
  // meta.createdBy is rebound to the original creator (or the stored author
  // when the original had none), so an editor cannot re-attribute a shape.
  def preserveAnnotationCreator(oldAnnotation: AnnotationVO, newInfo: Map[String, Any]): Map[String, Any] = {
    val originalCreator = oldAnnotation.annotationInfo.get("meta") match {
      case Some(meta: Map[String, Any] @unchecked) => meta.get("createdBy").map(_.toString)
      case _                                       => None
    }
    bindAnnotationCreator(newInfo, originalCreator.getOrElse(oldAnnotation.userId))
  }
}

class WhiteboardModel extends SystemConfiguration {
  import WhiteboardModel.{ bindAnnotationAuthor, bindAnnotationCreator, hasSafeAnnotationUrl, isAllowedAnnotationType, logger, mergeUpdate, preserveAnnotationCreator, removedKeyPaths, RemovedKeys }

  private val allowedAnnotationTypes = WhiteboardModel.allowedAnnotationTypes

  private var _whiteboards = new HashMap[String, Whiteboard]()

  private def saveWhiteboard(wb: Whiteboard) {
    _whiteboards += wb.id -> wb
  }

  def getWhiteboard(id: String): Whiteboard = {
    _whiteboards.get(id).getOrElse(createWhiteboard(id))
  }

  def hasWhiteboard(id: String): Boolean = {
    _whiteboards.contains(id)
  }

  private def createWhiteboard(wbId: String): Whiteboard = {
    Whiteboard(
      wbId,
      new HashMap[String, AnnotationVO]
    )
  }

  def addAnnotations(wbId: String, meetingId: String, userId: String, annotations: Array[AnnotationVO], isPresenter: Boolean, isModerator: Boolean): Array[AnnotationVO] = {

    val wb = getWhiteboard(wbId)

    var annotationsAdded = Array[AnnotationVO]()
    // What viewers stream and what is recorded: whole shapes, under the id of who changed them.
    // Consumers of the recorded events merge in their own ways, so they never get a partial one.
    var annotationsChanged = Array[AnnotationVO]()
    // The same for the recording, which is replayed by merging and so also needs the removed keys.
    var annotationsRecorded = Array[AnnotationVO]()
    var newAnnotationsMap = wb.annotationsMap

    for (rawAnnotation <- annotations) {
      // Author is always the authenticated requester, never the client-supplied
      // annotation.userId (see WhiteboardModel.bindAnnotationAuthor).
      val annotation = bindAnnotationAuthor(rawAnnotation, userId)
      val oldAnnotation = newAnnotationsMap.get(annotation.id)
      if (oldAnnotation.isDefined) {
        val hasPermission = isPresenter || isModerator || oldAnnotation.get.userId == userId
        if (hasPermission) {
          val mergedAnnotationInfo = mergeUpdate(oldAnnotation.get.annotationInfo, annotation.annotationInfo)
          val finalAnnotationInfo = preserveAnnotationCreator(oldAnnotation.get, mergedAnnotationInfo)

          if (!isAllowedAnnotationType(finalAnnotationInfo, allowedAnnotationTypes)) {
            logger.warn("Rejected update of annotation {} with disallowed type on page [{}], ignoring...", annotation.id, wb.id)
          } else if (!hasSafeAnnotationUrl(finalAnnotationInfo)) {
            logger.warn("Rejected update of annotation {} with disallowed url on page [{}], ignoring...", annotation.id, wb.id)
          } else {
            val newAnnotation = oldAnnotation.get.copy(annotationInfo = finalAnnotationInfo)
            newAnnotationsMap += (annotation.id -> newAnnotation)
            annotationsAdded :+= newAnnotation
            val changedAnnotation = annotation.copy(annotationInfo = finalAnnotationInfo)
            annotationsChanged :+= changedAnnotation
            annotationsRecorded :+= (removedKeyPaths(annotation.annotationInfo) match {
              case Nil   => changedAnnotation
              case paths => changedAnnotation.copy(annotationInfo = finalAnnotationInfo.updated(RemovedKeys, paths))
            })
            println(s"Updated annotation on page [${wb.id}]. After numAnnotations=[${newAnnotationsMap.size}].")
          }
        } else {
          println(s"User $userId doesn't have permission to edit annotation ${annotation.id}, ignoring...")
        }
      } else if (annotation.annotationInfo.contains("type")) {
        if (!isAllowedAnnotationType(annotation.annotationInfo, allowedAnnotationTypes)) {
          logger.warn("Rejected annotation {} with disallowed type on page [{}], ignoring...", annotation.id, wb.id)
        } else if (!hasSafeAnnotationUrl(annotation.annotationInfo)) {
          logger.warn("Rejected annotation {} with disallowed url on page [{}], ignoring...", annotation.id, wb.id)
        } else {
          val newAnnotation = annotation.copy(annotationInfo = bindAnnotationCreator(annotation.annotationInfo - RemovedKeys, userId))
          newAnnotationsMap += (annotation.id -> newAnnotation)
          annotationsAdded :+= newAnnotation
          annotationsChanged :+= newAnnotation
          annotationsRecorded :+= newAnnotation
          println(s"Adding annotation to page [${wb.id}]. After numAnnotations=[${newAnnotationsMap.size}].")
        }
      } else {
        println(s"New annotation [${annotation.id}] with no type, ignoring...")
      }
    }

    val annotationUpdatedAt = System.currentTimeMillis()
    PresAnnotationHistoryDAO.insertOrUpdateMap(meetingId, annotationsChanged, annotationUpdatedAt)
    PresAnnotationDAO.insertOrUpdateMap(meetingId, annotationsAdded, annotationUpdatedAt)

    val newWb = wb.copy(annotationsMap = newAnnotationsMap)
    saveWhiteboard(newWb)
    annotationsRecorded
  }

  private def overwriteLineShapeHandles(oldProps: Map[String, Any], newProps: Map[String, Any]): Map[String, Any] = {
    val newHandles = newProps.get("handles")
    val updatedProps = oldProps ++ newProps.filter {
      case ("handles", _) => false // Remove the old handles
      case _              => true
    }
    updatedProps ++ newHandles.map("handles" -> _)
  }

  // The rule addAnnotations applies to a change, for a user who has write access to the page.
  def canChangeAnnotation(wbId: String, annotationId: String, userId: String, isPresenter: Boolean, isModerator: Boolean): Boolean =
    _whiteboards.get(wbId).flatMap(_.annotationsMap.get(annotationId))
      .forall(annotation => isPresenter || isModerator || annotation.userId == userId)

  def getHistory(wbId: String): Array[AnnotationVO] = {
    val wb = getWhiteboard(wbId)
    wb.annotationsMap.values.toArray
  }

  def deleteAnnotations(wbId: String, meetingId: String, userId: String, annotationsIds: Array[String], isPresenter: Boolean, isModerator: Boolean): Array[String] = {
    val wb = getWhiteboard(wbId)

    var annotationsIdsRemoved = Array[String]()
    var newAnnotationsMap = wb.annotationsMap

    for (annotationId <- annotationsIds) {
      val annotation = wb.annotationsMap.get(annotationId)

      if (annotation.isDefined) {
        val hasPermission = isPresenter || isModerator || annotation.get.userId == userId
        if (hasPermission) {
          newAnnotationsMap -= annotationId
          println(s"Removed annotation $annotationId on page [${wb.id}]. After numAnnotations=[${newAnnotationsMap.size}].")
          annotationsIdsRemoved :+= annotationId
        } else {
          println(s"User $userId doesn't have permission to remove annotation $annotationId, ignoring...")
        }
      } else {
        println(s"Annotation $annotationId not found while trying to delete it.")
      }
    }

    // Update whiteboard and save
    val updatedWb = wb.copy(annotationsMap = newAnnotationsMap)
    saveWhiteboard(updatedWb)

    val annotationUpdatedAt = System.currentTimeMillis()
    PresAnnotationHistoryDAO.deleteAnnotations(meetingId, wb.id, userId, annotationsIdsRemoved, annotationUpdatedAt)
    PresAnnotationDAO.deleteAnnotations(meetingId, wb.id, userId, annotationsIdsRemoved, annotationUpdatedAt)

    annotationsIdsRemoved
  }
}
