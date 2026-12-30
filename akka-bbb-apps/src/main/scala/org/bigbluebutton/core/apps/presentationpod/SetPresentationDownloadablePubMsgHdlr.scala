package org.bigbluebutton.core.apps.presentationpod

import org.bigbluebutton.common2.msgs._
import org.bigbluebutton.core.apps.{ PermissionCheck, RightsManagementTrait }
import org.bigbluebutton.core.bus.MessageBus
import org.bigbluebutton.core.db.{ NotificationDAO, PresPresentationDAO }
import org.bigbluebutton.core.domain.MeetingState2x
import org.bigbluebutton.core.running.LiveMeeting
import org.bigbluebutton.core2.message.senders.MsgBuilder

trait SetPresentationDownloadablePubMsgHdlr extends RightsManagementTrait {
  this: PresentationPodHdlrs =>

  def handle(
      msg: SetPresentationDownloadablePubMsg, state: MeetingState2x,
      liveMeeting: LiveMeeting, bus: MessageBus
  ): MeetingState2x = {

    val meetingId = liveMeeting.props.meetingProp.intId
    val disabledFeatures = liveMeeting.props.meetingProp.disabledFeatures

    def eject(reason: String): MeetingState2x = {
      PermissionCheck.ejectUserForFailedPermission(meetingId, msg.header.userId, reason, bus.outGW, liveMeeting)
      state
    }

    if (permissionFailed(
      PermissionCheck.GUEST_LEVEL,
      PermissionCheck.PRESENTER_LEVEL, liveMeeting.users2x, msg.header.userId
    )) {
      eject("No permission to make presentation downloadable for meeting.")
    } else {
      // This action accepts only Original and Converted.
      PresentationDownloadPolicy.parse(msg.body.fileStateType) match {
        case Some(t) if t == PresentationDownloadPolicy.Original || t == PresentationDownloadPolicy.Converted =>
          val podId = msg.body.podId
          val presentationId = msg.body.presentationId
          val downloadable = msg.body.downloadable

          val found = for {
            pod <- PresentationPodsApp.getPresentationPod(state, podId)
            pres <- pod.getPresentation(presentationId)
          } yield (pod, pres)

          // Disabling always resolves to a file to clear; enabling needs a concrete
          // file of the requested state.
          val resolved = found.flatMap {
            case (pod, pres) =>
              val ext =
                if (downloadable) PresentationDownloadPolicy.downloadableExtension(t, pres.name, pres.filenameConverted)
                else Some(PresentationDownloadPolicy.extensionToClear(pres.name, pres.downloadFileExtension))
              ext.map(e => (pod, pres, e))
          }

          resolved match {
            case None =>
              if (found.isEmpty) log.warning(s"Presentation ${presentationId} not found in pod ${podId} of meeting ${meetingId}")
              else log.warning(s"Presentation ${presentationId} in meeting ${meetingId} has no ${t} file to make downloadable")
              state
            case Some((pod, pres, downloadableExtension)) =>
              // The policy is enforced against the file actually exposed; turning
              // a download OFF only reduces exposure and is always allowed.
              val effective = PresentationDownloadPolicy.effectiveType(t, pres.name, pres.filenameConverted)
              PresentationDownloadPolicy.denialReason(effective, disabledFeatures) match {
                case Some(reason) if downloadable => eject(reason)
                case _ =>
                  PresentationSender.broadcastSetPresentationDownloadableEvtMsg(bus, meetingId, pod.id,
                    msg.header.userId, presentationId, downloadable, pres.name, downloadableExtension)

                  val pods = state.presentationPodManager.setPresentationDownloadableInPod(pod.id, presentationId, downloadable, downloadableExtension)

                  PresPresentationDAO.updateDownloadable(presentationId, downloadable, downloadableExtension)

                  if (downloadable && pres.current) {
                    val notifyEvent = MsgBuilder.buildNotifyAllInMeetingEvtMsg(
                      liveMeeting.props.meetingProp.intId,
                      "info",
                      "presentation",
                      "app.presentation.downloadEnabledNotification",
                      "Notification when the download of the presentation has been enabled",
                      Map("presentationName" -> s"${pres.name}")
                    )
                    bus.outGW.send(notifyEvent)
                    NotificationDAO.insert(notifyEvent)
                  }

                  state.update(pods)
              }
          }

        case _ =>
          eject("Invalid presentation download request.")
      }
    }

  }
}
