import { RedisMessage } from '../types';
import {isBreakout, throwErrorIfInvalidInput, throwErrorIfNotModerator} from "../imports/validation";
import {ValidationError} from "../types/ValidationError";

// Same shape check as SetRoomModeCmdMsgHdlr in akka-apps.
const ROOM_MODE_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

// Keep in step with RoomConfig.Keys in bbb-common-message.
const ROOM_CONFIG_FEATURES = [
  'virtualBackgrounds',
  'userReactions',
  'reactions',
  'raiseHand',
  'polls',
  'quizzes',
  'breakoutRooms',
  'allowStartStopRecording',
];

const GUEST_POLICIES = ['ALWAYS_ACCEPT', 'ALWAYS_DENY', 'ASK_MODERATOR', 'ALWAYS_ACCEPT_AUTH'];

// Named as in meetingLockSettingsSetProps.
const LOCK_SETTINGS_BOOLEANS = [
  'disableCam',
  'disableMic',
  'disablePrivChat',
  'disablePubChat',
  'disableNotes',
  'hideUserList',
  'lockOnJoin',
  'lockOnJoinConfigurable',
  'hideViewersCursor',
  'hideViewersAnnotation',
];

// Same list as meetingLockSettingsSetProps.
const PRESENTER_POLICIES = ['moderatorOnly', 'requireApproval', 'freeForAll'];

const SETTINGS = ['lockSettings', 'webcamsOnlyForModerator', 'guestPolicy', 'muteOnStart', 'multiUserWhiteboard', 'roomConfig'];

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const validLockSettings = (lockSettings: unknown) => {
  if (!isObject(lockSettings)) {
    throw new ValidationError('Invalid settings: lockSettings must be an object.', 400);
  }
  Object.keys(lockSettings).forEach((key) => {
    if (!LOCK_SETTINGS_BOOLEANS.includes(key) && key !== 'presenterPolicy') {
      throw new ValidationError(`Invalid settings: unknown lock setting ${key}.`, 400);
    }
  });
  const presenterPolicy = lockSettings.presenterPolicy ?? null;
  if (presenterPolicy !== null && !PRESENTER_POLICIES.includes(presenterPolicy as string)) {
    throw new ValidationError(`Invalid settings: unknown presenterPolicy ${presenterPolicy}.`, 400);
  }
  // As in the body: null for a lock left as the room has it.
  const locks: Record<string, unknown> = { presenterPolicy };
  LOCK_SETTINGS_BOOLEANS.forEach((key) => {
    locks[key] = optionalBoolean(lockSettings, key);
  });
  return locks;
};

const validRoomConfig = (roomConfig: unknown) => {
  if (!isObject(roomConfig)) {
    throw new ValidationError('Invalid settings: roomConfig must be an object.', 400);
  }
  Object.keys(roomConfig).forEach((feature) => {
    if (!ROOM_CONFIG_FEATURES.includes(feature)) {
      throw new ValidationError(`Invalid settings: unknown feature ${feature}.`, 400);
    }
    if (typeof roomConfig[feature] !== 'boolean') {
      throw new ValidationError(`Invalid settings: ${feature} must be true or false.`, 400);
    }
  });
  return roomConfig;
};

const optionalBoolean = (settings: Record<string, unknown>, name: string) => {
  if (settings[name] == null) return null;
  if (typeof settings[name] !== 'boolean') {
    throw new ValidationError(`Invalid settings: ${name} must be true or false.`, 400);
  }
  return settings[name];
};

export default function buildRedisMessage(sessionVariables: Record<string, unknown>, input: Record<string, unknown>): RedisMessage {
  throwErrorIfNotModerator(sessionVariables);
  // Akka refuses it too (ApplyRoomModeCmdMsgHdlr), but only after answering true,
  // and with ejectOnViolation on it ejects the moderator from the breakout.
  if (isBreakout(sessionVariables)) {
    throw new ValidationError('Room mode cannot be applied in a breakout room.', 400);
  }
  throwErrorIfInvalidInput(input,
      [
        {name: 'roomMode', type: 'string', required: true},
        {name: 'expectedRoomMode', type: 'string', required: false},
        {name: 'settings', type: 'json', required: true},
      ]
  )

  if (!ROOM_MODE_PATTERN.test(input.roomMode as string)) {
    throw new ValidationError('Invalid room mode: expected lowercase letters, digits and hyphens (up to 32), starting with a letter.', 400);
  }
  // "" claims a room that has no mode; leaving it out applies over any mode.
  const expectedRoomMode = (input.expectedRoomMode ?? null) as string | null;
  if (expectedRoomMode && !ROOM_MODE_PATTERN.test(expectedRoomMode)) {
    throw new ValidationError('Invalid expected room mode.', 400);
  }

  const settings = input.settings;
  if (!isObject(settings)) {
    throw new ValidationError('Invalid settings: expected an object.', 400);
  }
  Object.keys(settings).forEach((name) => {
    if (!SETTINGS.includes(name)) {
      throw new ValidationError(`Invalid settings: unknown setting ${name}.`, 400);
    }
  });
  if (settings.guestPolicy != null && !GUEST_POLICIES.includes(settings.guestPolicy as string)) {
    throw new ValidationError('Invalid settings: unknown guest policy.', 400);
  }

  const eventName = 'ApplyRoomModeCmdMsg';

  const routing = {
    meetingId: sessionVariables['x-hasura-meetingid'] as String,
    userId: sessionVariables['x-hasura-userid'] as String
  };

  const header = {
    name: eventName,
    meetingId: routing.meetingId,
    userId: routing.userId
  };

  // Every field is sent, null for a setting left as it is: akka reads null as nothing to change.
  const body = {
    roomMode: input.roomMode,
    expectedRoomMode,
    lockSettings: settings.lockSettings == null ? null : validLockSettings(settings.lockSettings),
    webcamsOnlyForModerator: optionalBoolean(settings, 'webcamsOnlyForModerator'),
    guestPolicy: settings.guestPolicy ?? null,
    muteOnStart: optionalBoolean(settings, 'muteOnStart'),
    multiUserWhiteboard: optionalBoolean(settings, 'multiUserWhiteboard'),
    roomConfig: settings.roomConfig == null ? null : validRoomConfig(settings.roomConfig),
    setBy: routing.userId,
  };

  return { eventName, routing, header, body };
}
