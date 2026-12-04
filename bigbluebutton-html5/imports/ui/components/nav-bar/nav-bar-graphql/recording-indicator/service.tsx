import getFromUserSettings, { getBooleanFromUserSettings } from '/imports/ui/services/users-settings';

const mayIRecord = (amIModerator: boolean, allowStartStopRecording: boolean) => {
  const customRecord = getBooleanFromUserSettings('bbb_record_permission');
  if (!allowStartStopRecording) return false;
  if (customRecord !== undefined) {
    return customRecord;
  }
  return amIModerator;
};

export default {
  mayIRecord,
  getCustomRecordTooltip: (value: string) => getFromUserSettings('bbb_record_permission_tooltip', value),
};
