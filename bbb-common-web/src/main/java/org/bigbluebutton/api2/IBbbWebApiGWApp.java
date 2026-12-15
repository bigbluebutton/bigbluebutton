package org.bigbluebutton.api2;

import java.util.ArrayList;
import java.util.Map;

import org.bigbluebutton.api.domain.BreakoutRoomsParams;
import org.bigbluebutton.api.domain.LockSettingsParams;
import org.bigbluebutton.api.domain.Group;
import org.bigbluebutton.api.messaging.converters.messages.DestroyMeetingMessage;
import org.bigbluebutton.api.messaging.converters.messages.EndMeetingMessage;
import org.bigbluebutton.api.messaging.converters.messages.PublishedRecordingMessage;
import org.bigbluebutton.api.messaging.converters.messages.UnpublishedRecordingMessage;
import org.bigbluebutton.api.messaging.converters.messages.DeletedRecordingMessage;
import org.bigbluebutton.api.messaging.messages.ChatMessageFromApi;
import org.bigbluebutton.presentation.messages.IDocConversionMsg;

public interface IBbbWebApiGWApp {
  void send(String channel, String message);
  void createMeeting(String meetingID, String externalMeetingID,
                     String parentMeetingID, String meetingName, Boolean recorded,
                     String voiceBridge, Integer duration, Boolean autoStartRecording,
                     Boolean allowStartStopRecording,
                     ArrayList<Object> sharedNotesInitialContentJson,
                     String sharedNotesInitialContentMarkdown,
                     Boolean recordFullDurationMedia,
                     Boolean webcamsOnlyForModerator,
                     Boolean multiUserWhiteboardEnabled,
                     Integer meetingCameraCap,
                     Integer userCameraCap,
                     Integer maxPinnedCameras,
                     String cameraBridge,
                     String screenShareBridge,
                     String audioBridge,
                     String moderatorPass,
                     String viewerPass,
                     String learningDashboardAccessToken,
                     Long createTime,
                     String createDate,
                     Boolean isBreakout,
                     Integer sequence,
                     Boolean freejoin,
                     Map<String, String> metadata,
                     String guestPolicy,
                     Boolean authenticatedGuest,
                     Boolean allowPromoteGuestToModerator,
                     Long waitingGuestUsersTimeout,
                     String meetingLayout,
                     Boolean hideUsersWithoutCamera,
                     String welcomeMsgTemplate,
                     String welcomeMsg,
                     String welcomeMsgForModerators,
                     String dialNumber,
                     Integer maxUsers,
                     Integer maxUserConcurrentAccesses,
                     Integer meetingExpireIfNoUserJoinedInMinutes,
                     Integer meetingExpireWhenLastUserLeftInMinutes,
                     Integer userInactivityInspectTimerInMinutes,
                     Integer userInactivityThresholdInMinutes,
                     Integer userActivitySignResponseDelayInMinutes,
                     Boolean endWhenNoModerator,
                     Integer endWhenNoModeratorDelayInMinutes,
                     Boolean muteOnStart,
                     Boolean allowModsToUnmuteUsers,
                     Boolean requireUserConsentBeforeUnmuting,
                     Boolean allowModsToEjectCameras,
                     Boolean allowModsToRequestCameraShare,
                     Boolean keepEvents,
                     BreakoutRoomsParams breakoutParams,
                     LockSettingsParams lockSettingsParams,
                     String loginUrl,
                     String logoutUrl,
                     String customLogoURL,
                     String customDarkLogoURL,
                     String bannerText,
                     String bannerColor,
                     ArrayList<Group> groups,
                     ArrayList<String> disabledFeatures,
                     Boolean notifyRecordingIsOn,
                     String notifyRecordingAppend,
                     String presentationUploadExternalDescription,
                     String presentationUploadExternalUrl,
                     String persistentStateUrl,
                     Map<String, Object> plugins,
                     String html5PluginSdkVersion,
                     String overrideClientSettings);

  void registerUser(String meetingID, String internalUserId, String fullname, String firstName, String lastName, String role,
                    String externUserID, String authToken, String sessionToken, String avatarURL, String webcamBackgroundURL,
                    Boolean bot, Boolean guest, Boolean authed, String guestStatus, Boolean excludeFromDashboard,
                    String enforceLayout, String logoutUrl, Map<String, String> joinRequestMetadata, Map<String, String> userMetadata);
  void registerUserSessionToken(String meetingID, String internalUserId, String sessionToken, String sessionName,
                                String replaceSessionToken, String enforceLayout, Map<String, String> userSessionMetadata);

  void destroyMeeting(DestroyMeetingMessage msg);
  void endMeeting(EndMeetingMessage msg);
  void sendKeepAlive(String system, Long bbbWebTimestamp, Long akkaAppsTimestamp);
  void publishedRecording(PublishedRecordingMessage msg);
  void unpublishedRecording(UnpublishedRecordingMessage msg);
  void deletedRecording(DeletedRecordingMessage msg);
  void sendDocConversionMsg(IDocConversionMsg msg);
  // Publishes to bbb-apps-akka the messages of the upload of an insert of pages, in order.
  void sendInsertPagesMessages(java.util.List<org.bigbluebutton.common2.msgs.BbbCommonEnvCoreMsg> messages);
  void sendChatMessage(ChatMessageFromApi msg);
}
