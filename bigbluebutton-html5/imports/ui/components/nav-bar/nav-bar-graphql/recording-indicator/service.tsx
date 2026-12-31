import getFromUserSettings, { getRestrictiveBooleanFromUserSettings } from '/imports/ui/services/users-settings';

const mayIRecord = (amIModerator: boolean, allowStartStopRecording: boolean) => {
  const customRecord = getRestrictiveBooleanFromUserSettings('bbb_record_permission', undefined);
  if (!allowStartStopRecording) return false;
  if (customRecord !== undefined) {
    return customRecord;
  }
  return amIModerator;
};

// The create's allowStartStopRecording, narrowed by what a moderator turned off in the room (meeting.roomConfig).
const isStartStopRecordingAllowed = (
  recordingPolicies?: { allowStartStopRecording?: boolean } | null,
  roomConfig?: { allowStartStopRecording?: boolean } | null,
) => (recordingPolicies?.allowStartStopRecording ?? false) && roomConfig?.allowStartStopRecording !== false;

export default {
  mayIRecord,
  isStartStopRecordingAllowed,
  getCustomRecordTooltip: (value: string) => getFromUserSettings('bbb_record_permission_tooltip', value),
};
