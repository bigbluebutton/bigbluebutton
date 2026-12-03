import { localUserSettings } from '../../core/local-states/useUserSettings';

// The stored value comes from the join userdata and is not validated, so the
// return type is an assertion: it is whatever type the caller gives the default.
export default function getFromUserSettings<T>(setting: string, defaultValue: T): T {
  const userSetting = localUserSettings()[setting];
  if (userSetting !== undefined) {
    return userSetting as T;
  }

  return defaultValue;
}
