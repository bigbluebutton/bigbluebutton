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

export default getVirtualBackgroundAvailability;
