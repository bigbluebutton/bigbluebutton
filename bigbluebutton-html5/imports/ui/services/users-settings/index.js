import { localUserSettings } from '../../core/local-states/useUserSettings';

// The stored values come from the userdata-bbb_* join parameters: raw text
// sent by the integration, parsed as JSON when possible. A value of the wrong
// kind is ignored and the default is used.

const toBoolean = (value, defaultValue) => {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    // "True" and "FALSE" are not JSON, so they arrive as text
    const text = value.trim().toLowerCase();
    if (text === 'true') return true;
    if (text === 'false') return false;
  }
  return defaultValue;
};

const isTextList = (value) => (
  Array.isArray(value) && value.every((item) => typeof item === 'string')
);

const toList = (value, defaultValue) => {
  if (isTextList(value)) return value;
  if (typeof value === 'string') {
    // lists used to be documented with single quotes: ['draw', 'text']
    try {
      const parsed = JSON.parse(value.replace(/'/g, '"'));
      if (isTextList(parsed)) return parsed;
    } catch {
      // not a list
    }
  }
  return defaultValue;
};

const toText = (value, defaultValue) => {
  if (typeof value === 'string') return value;
  // text such as "2024" or "true" becomes a number or a boolean in the JSON parse
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return defaultValue;
};

/**
 * A boolean user setting, or undefined when it was not sent or is not a boolean.
 * @param {string} setting
 * @returns {boolean | undefined}
 */
export const getBooleanFromUserSettings = (setting) => (
  toBoolean(localUserSettings()[setting], undefined)
);

/**
 * A list user setting, or null when it was not sent or is not a list of text.
 * @param {string} setting
 * @returns {string[] | null}
 */
export const getListFromUserSettings = (setting) => toList(localUserSettings()[setting], null);

/**
 * A text user setting (a number or a boolean comes back as text), or null when
 * it was not sent or is of another type.
 * @param {string} setting
 * @returns {string | null}
 */
export const getTextFromUserSettings = (setting) => toText(localUserSettings()[setting], null);

export default function getFromUserSettings(setting, defaultValue) {
  const userSetting = localUserSettings()[setting];
  if (userSetting === undefined) return defaultValue;

  if (typeof defaultValue === 'boolean') return toBoolean(userSetting, defaultValue);
  if (typeof defaultValue === 'string') return toText(userSetting, defaultValue);
  if (Array.isArray(defaultValue)) return toList(userSetting, defaultValue);

  // no default to compare with
  return userSetting;
}
