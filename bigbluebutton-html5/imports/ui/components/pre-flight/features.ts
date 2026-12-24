import meetingStaticData from '/imports/ui/core/singletons/meetingStaticData';
import { RoomConfig } from '/imports/ui/Types/meeting';
import roomConfigTurnedOff from '/imports/ui/services/features/roomConfig';

interface VirtualBackgroundAvailability {
  isVirtualBackgroundsEnabled: boolean;
  isCustomVirtualBackgroundsEnabled: boolean;
}

/**
 * Same rules as useIsVirtualBackgroundsEnabled, read from meetingStaticData: the
 * pre-join role (bbb_client_not_in_meeting) cannot run the meeting subscription
 * useDisabledFeatures relies on. The caller passes roomConfig.
 */
const getVirtualBackgroundAvailability = (roomConfig?: RoomConfig | null): VirtualBackgroundAvailability => {
  const disabledFeatures = [
    ...(meetingStaticData.getMeetingData()?.disabledFeatures ?? []),
    ...roomConfigTurnedOff(roomConfig),
  ];

  return {
    isVirtualBackgroundsEnabled: !disabledFeatures.includes('virtualBackgrounds')
      && window.meetingClientSettings.public.virtualBackgrounds.enabled,
    isCustomVirtualBackgroundsEnabled: !disabledFeatures.includes('customVirtualBackgrounds'),
  };
};

/**
 * Same rule as services/features' useIsChatEnabled, read from meetingStaticData
 * for the same reason.
 */
export const isChatAvailable = (): boolean => {
  const disabledFeatures = meetingStaticData.getMeetingData()?.disabledFeatures ?? [];

  return !disabledFeatures.includes('chat') && window.meetingClientSettings.public.chat.enabled;
};

/**
 * Same rule as services/features' useIsLockSettingsEnabled, read from
 * meetingStaticData for the same reason.
 */
export const isLockSettingsAvailable = (): boolean => {
  const disabledFeatures = meetingStaticData.getMeetingData()?.disabledFeatures ?? [];

  return !disabledFeatures.includes('lockSettings');
};

/**
 * Whether the create left a roomConfig key on. Each key follows its
 * services/features hook (disabledFeatures and settings.yml), read from
 * meetingStaticData for the same reason; allowStartStopRecording follows the
 * recording policies. A key the create left off stays off whatever roomConfig
 * says. A room created to record on its own counts as off too: turning the key
 * off there would stop a recording no moderator started.
 */
export const isRoomConfigKeyAllowedAtCreate = (key: string): boolean => {
  const data = meetingStaticData.getMeetingData();
  const settings = window.meetingClientSettings.public;
  const allowed = !(data?.disabledFeatures ?? []).includes(key);
  switch (key) {
    case 'virtualBackgrounds':
      return allowed && settings.virtualBackgrounds.enabled;
    case 'userReactions':
      return allowed && settings.app.reactionsButton.enabled && settings.userReaction.enabled;
    case 'reactions':
      return allowed && settings.userReaction.enabled;
    case 'polls':
      return allowed && settings.poll.enabled;
    case 'quizzes':
      return allowed && settings.poll.quiz.enabled;
    case 'allowStartStopRecording':
      return !!data?.recordingPolicies?.record
        && !!data?.recordingPolicies?.allowStartStopRecording
        && !data?.recordingPolicies?.autoStartRecording;
    default:
      return allowed;
  }
};

export default getVirtualBackgroundAvailability;
