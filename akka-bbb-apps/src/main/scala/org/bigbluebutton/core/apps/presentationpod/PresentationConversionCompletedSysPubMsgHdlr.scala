package org.bigbluebutton.core.apps.presentationpod

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.{NotificationDAO, PresPresentationDAO}
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.models.PresentationInPod
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core2.message.senders.MsgBuilder

import java.time.{Instant, Duration}

trait PresentationConversionCompletedSysPubMsgHdlr {
  this: PresentationPodHdlrs =>

  def handle(
      msg: PresentationConversionCompletedSysPubMsg,
      state: MeetingState2x,
      liveMeeting: LiveMeeting,
      bus: MessageBus
  ): MeetingState2x = {

    val meetingId = liveMeeting.props.meetingProp.intId
    val temporaryPresentationId = msg.body.presentation.temporaryPresentationId

    val newState = for {
      pod <- PresentationPodsApp.getPresentationPod(state, msg.body.podId)
      pres <- pod.getPresentation(msg.body.presentation.id)
    } yield {
      val presVO = PresentationPodsApp.translatePresentationToPresentationVO(pres, temporaryPresentationId,
        msg.body.presentation.defaultPresentation, msg.body.presentation.filenameConverted)
      PresentationSender.broadcastPresentationConversionCompletedEvtMsg(
        bus,
        meetingId,
        pod.id,
        msg.header.userId,
        msg.body.messageKey,
        msg.body.code,
        presVO,
      )

      // The completion marker follows the file that was recorded as downloadable
      // (the original unless a converted file was chosen), and only if the
      // meeting's download policy allows that file.
      val filenameConverted = msg.body.presentation.filenameConverted
      val recordedType = PresentationDownloadPolicy.recordedFileState(pres.name, filenameConverted, pres.downloadFileExtension)
      val downloadableExtension = PresentationDownloadPolicy.downloadableExtension(recordedType, pres.name, filenameConverted)
        .getOrElse(pres.name.split("\\.").last)
      val denial = PresentationDownloadPolicy.denialReason(
        PresentationDownloadPolicy.effectiveType(recordedType, pres.name, filenameConverted),
        liveMeeting.props.meetingProp.disabledFeatures
      )
      val downloadable = pres.downloadable && denial.isEmpty
      if (pres.downloadable && denial.isDefined) {
        log.warning(s"Presentation ${pres.id} in meeting ${meetingId} not made downloadable: ${denial.get}")
      }

      PresentationSender.broadcastSetPresentationDownloadableEvtMsg(
        bus,
        meetingId,
        pod.id,
        msg.header.userId,
        pres.id,
        downloadable,
        pres.name,
        downloadableExtension
      )

      val presWithConvertedName = PresentationInPod(pres.id, pres.name, default = msg.body.presentation.defaultPresentation,
        pres.current, pres.pages, downloadable, if (downloadable) downloadableExtension else pres.downloadFileExtension, pres.removable, filenameConverted,
        uploadCompleted = true, numPages = pres.numPages, errorDetails = Map.empty)
      var pods = state.presentationPodManager.addPod(pod)
      pods = pods.addPresentationToPod(pod.id, presWithConvertedName)

      PresPresentationDAO.updatePages(presWithConvertedName)
      if (downloadable) {
        val downloadFilename = if (recordedType == PresentationDownloadPolicy.Converted) filenameConverted else pres.name
        val fileURI = PresentationDownloadUrlBuilder.buildFileUri(
          meetingId, pres.id, downloadableExtension, downloadFilename
        )
        PresPresentationDAO.updateDownloadUri(pres.id, fileURI)
      } else if (pres.downloadable) {
        PresPresentationDAO.updateDownloadable(pres.id, false, downloadableExtension)
      }
      if(pres.current) {
        val notifyEvent = MsgBuilder.buildNotifyAllInMeetingEvtMsg(
          meetingId,
          "info",
          "presentation",
          "app.presentation.newCurrentPresentationNotification",
          "Notification when a new presentation is set as current",
          Map("presentationName"->s"${pres.name}")
        )
        bus.outGW.send(notifyEvent)
        NotificationDAO.insert(notifyEvent)
      }

      val stateWithPods = state.update(pods)

      val conversion = stateWithPods.presentationConversions.find(pres.id)
      conversion match {
        case Some(pc) =>
          val start = Instant.ofEpochMilli(pc.startTime)
          val duration = Duration.between(start, Instant.now())
          log.info(s"Presentation ${pres.id} with ${pres.pages.size} pages finished converting after $duration")
          val presentationConversions = stateWithPods.presentationConversions.remove(pres.id)
          stateWithPods.update(presentationConversions)
        case None =>
          stateWithPods
      }
    }

    newState match {
      case Some(ns) => ns
      case None     => state
    }

  }
}
