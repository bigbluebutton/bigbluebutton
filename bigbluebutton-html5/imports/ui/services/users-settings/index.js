import logger from '/imports/startup/client/logger';
import { localUserSettings } from '../../core/local-states/useUserSettings';

// The stored values come from the userdata-bbb_* join parameters: raw text
// sent by the integration, parsed as JSON when possible. A value of the wrong
// kind is ignored and the default is used. The converters return undefined
// for a value they do not accept.

const toBoolean = (value) => {
  if (typeof value === 'boolean') return value;
  // integrations have always sent 1 and 0, which arrive as numbers
  if (value === 1) return true;
  if (value === 0) return false;
  if (typeof value === 'string') {
    // "True" and "FALSE" are not JSON, so they arrive as text
    const text = value.trim().toLowerCase();
    if (text === 'true') return true;
    if (text === 'false') return false;
  }
  return undefined;
};

const isTextList = (value) => (
  Array.isArray(value) && value.every((item) => typeof item === 'string')
);

const toList = (value) => {
  if (isTextList(value)) return value;
  if (typeof value === 'string' && value.includes("'")) {
    // lists used to be documented with single quotes: ['draw', 'text']
    try {
      const parsed = JSON.parse(value.replace(/'/g, '"'));
      if (isTextList(parsed)) return parsed;
    } catch {
      // not a list
    }
  }
  return undefined;
};

const toText = (value) => {
  if (typeof value === 'string') return value;
  // text such as "2024" or "true" becomes a number or a boolean in the JSON
  // parse: it is returned as text, which may not be the text that was sent
  // ("1e3" comes back as "1000")
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return undefined;
};

const CONVERTERS = {
  boolean: toBoolean,
  list: toList,
  text: toText,
};

const typeName = (value) => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
};

const warnedSettings = new Set();

// once per parameter, and without the value: it is sent by the integration
export const warnIgnored = (setting, value, expectedType) => {
  if (warnedSettings.has(setting)) return;
  warnedSettings.add(setting);
  logger.warn({
    logCode: 'user_settings_ignored_value',
    extraInfo: {
      setting,
      expectedType,
      receivedType: typeName(value),
    },
  }, `User setting ${setting} ignored: expected ${expectedType}, received ${typeName(value)}`);
};

const read = (setting, expectedType, defaultValue, invalidValue = defaultValue) => {
  const userSetting = localUserSettings()[setting];
  if (userSetting === undefined) return defaultValue;

  const value = CONVERTERS[expectedType](userSetting);
  if (value !== undefined) return value;

  warnIgnored(setting, userSetting, expectedType);
  return invalidValue;
};

/**
 * A boolean user setting, or undefined when it was not sent or is not a boolean.
 * @param {string} setting
 * @returns {boolean | undefined}
 */
export const getBooleanFromUserSettings = (setting) => read(setting, 'boolean', undefined);

/**
 * A boolean user setting that akka-apps reads as well (the recording ones),
 * and refuses when it is not a boolean: a value that was sent but is not a
 * boolean counts as false instead of falling back to the default.
 * @template T
 * @param {string} setting
 * @param {T} defaultValue returned when the setting was not sent
 * @returns {boolean | T}
 */
export const getRestrictiveBooleanFromUserSettings = (setting, defaultValue) => (
  read(setting, 'boolean', defaultValue, false)
);

/**
 * A list user setting, or null when it was not sent or is not a list of text.
 * @param {string} setting
 * @returns {string[] | null}
 */
export const getListFromUserSettings = (setting) => read(setting, 'list', null);

/**
 * A text user setting (a number or a boolean comes back as text), or null when
 * it was not sent or is of another type.
 * @param {string} setting
 * @returns {string | null}
 */
export const getTextFromUserSettings = (setting) => read(setting, 'text', null);

export default function getFromUserSettings(setting, defaultValue) {
  if (typeof defaultValue === 'boolean') return read(setting, 'boolean', defaultValue);
  if (typeof defaultValue === 'string') return read(setting, 'text', defaultValue);
  if (Array.isArray(defaultValue)) return read(setting, 'list', defaultValue);

  // no default to compare with
  const userSetting = localUserSettings()[setting];
  return userSetting === undefined ? defaultValue : userSetting;
}
