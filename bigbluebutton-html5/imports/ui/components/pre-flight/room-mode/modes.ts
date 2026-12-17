import React from 'react';
import { defineMessages, MessageDescriptor } from 'react-intl';
import SchoolIcon from '@mui/icons-material/School';
import GroupsIcon from '@mui/icons-material/Groups';
import GavelIcon from '@mui/icons-material/Gavel';
import CastForEducationIcon from '@mui/icons-material/CastForEducation';
import CoPresentIcon from '@mui/icons-material/CoPresent';
import RecordVoiceOverIcon from '@mui/icons-material/RecordVoiceOver';
import logger from '/imports/startup/client/logger';
import { GUEST_POLICY_OPTIONS, PRESENTATION_POLICY_OPTIONS } from '/imports/ui/components/lock-viewers/policy-options';
import type { RoomModeEditableValues, RoomModePreset } from './settings';

export interface RoomModeDefinition {
  // Stored as meeting.roomMode: the server accepts ^[a-z][a-z0-9-]{0,31}$.
  id: string;
  icon: React.ElementType;
  name: MessageDescriptor;
  hint: MessageDescriptor;
  // Appended to the data-test prefix of the place that lists the mode.
  testId: string;
  // What picking the mode applies.
  preset: RoomModePreset;
}

const ID_PATTERN = /^[a-z][a-z0-9-]{0,31}$/;

// Icons by name, so the settings never carry a URL.
const ICONS: Record<string, React.ElementType> = {
  school: SchoolIcon,
  groups: GroupsIcon,
  gavel: GavelIcon,
  'cast-for-education': CastForEducationIcon,
  'co-present': CoPresentIcon,
  'record-voice-over': RecordVoiceOverIcon,
};

const intlMessages = defineMessages({
  className: {
    id: 'app.preFlight.roomMode.modes.class.name',
    description: 'Name of the class room mode',
  },
  classHint: {
    id: 'app.preFlight.roomMode.modes.class.hint',
    description: 'One-line hint under the class room mode',
  },
  meetingName: {
    id: 'app.preFlight.roomMode.modes.meeting.name',
    description: 'Name of the meeting room mode',
  },
  meetingHint: {
    id: 'app.preFlight.roomMode.modes.meeting.hint',
    description: 'One-line hint under the meeting room mode',
  },
});

const BUILT_IN: Record<string, Pick<RoomModeDefinition, 'name' | 'hint' | 'testId'>> = {
  class: { name: intlMessages.className, hint: intlMessages.classHint, testId: 'Class' },
  meeting: { name: intlMessages.meetingName, hint: intlMessages.meetingHint, testId: 'Meeting' },
};
const BUILT_IN_ORDER = Object.keys(BUILT_IN);

const isBoolean = (value: unknown) => typeof value === 'boolean';
const oneOf = (values: string[]) => (value: unknown) => typeof value === 'string' && values.includes(value);
// Only the table's own entries: a name such as constructor must not reach
// Object.prototype.
const own = <T>(table: Record<string, T>, key: string): T | undefined => (
  Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined
);
const isPlainObject = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const EDITABLE_CHECKS: Record<keyof RoomModeEditableValues, (value: unknown) => boolean> = {
  guestPolicy: oneOf(GUEST_POLICY_OPTIONS.map((option) => option.value)),
  joinMuted: isBoolean,
  publicChat: isBoolean,
  presenterPolicy: oneOf(PRESENTATION_POLICY_OPTIONS.map((option) => option.value)),
  whiteboard: isBoolean,
  shareMicrophone: isBoolean,
  shareWebcam: isBoolean,
  virtualBackgrounds: isBoolean,
  reactions: isBoolean,
  raiseHand: isBoolean,
  polls: isBoolean,
  breakoutRooms: isBoolean,
  recording: isBoolean,
};
const AUTOMATIC_KEYS = ['webcamsOnlyForModerator', 'lockOnJoin'] as const;
const MODE_KEYS = ['enabled', 'icon', 'name', 'hint', 'preset'];

// The settings' text as a message: a locale key for the mode wins, the text is
// the fallback. Escaped, since the fallback is read as an ICU message.
const textMessage = (id: string, key: 'name' | 'hint', text: string): MessageDescriptor => ({
  id: `app.preFlight.roomMode.modes.${id}.${key}`,
  defaultMessage: text.replace(/'/g, "''").replace(/[{}<>]/g, (char) => `'${char}'`),
});

const toTestId = (id: string) => id.split('-').map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join('');

const readPreset = (preset: unknown): RoomModePreset | string => {
  if (!isPlainObject(preset) || !isPlainObject(preset.editable) || !isPlainObject(preset.automatic)) {
    return 'preset needs editable and automatic';
  }
  const editable: Partial<RoomModeEditableValues> = {};
  const invalid = Object.entries(preset.editable).find(([key, value]) => {
    const check = own<(value: unknown) => boolean>(EDITABLE_CHECKS, key);
    if (!check) return true;
    // null skips the setting, so the room keeps its value. An override is
    // merged into the shipped preset and cannot remove a key from it.
    if (value === null) return false;
    if (!check(value)) return true;
    Object.assign(editable, { [key]: value });
    return false;
  });
  if (invalid) return `invalid setting ${invalid[0]}`;
  const { automatic } = preset;
  const automaticKeys = Object.keys(automatic);
  if (automaticKeys.length !== AUTOMATIC_KEYS.length
    || !AUTOMATIC_KEYS.every((key) => isBoolean(automatic[key]))) {
    return 'automatic needs webcamsOnlyForModerator and lockOnJoin';
  }
  return {
    editable,
    automatic: {
      webcamsOnlyForModerator: automatic.webcamsOnlyForModerator as boolean,
      lockOnJoin: automatic.lockOnJoin as boolean,
    },
  };
};

// A mode from the settings, null when it is turned off, or why it is left out.
const readMode = (id: string, entry: unknown): RoomModeDefinition | null | string => {
  if (!ID_PATTERN.test(id)) return 'invalid id';
  if (!isPlainObject(entry)) return 'not an object';
  const unknownKey = Object.keys(entry).find((key) => !MODE_KEYS.includes(key));
  if (unknownKey) return `unknown key ${unknownKey}`;
  if (entry.enabled !== undefined && !isBoolean(entry.enabled)) return 'enabled is not a boolean';
  if (entry.enabled === false) return null;
  const wrongText = (['name', 'hint'] as const).find((key) => (
    entry[key] !== undefined && typeof entry[key] !== 'string'
  ));
  if (wrongText) return `${wrongText} is not a string`;
  const icon = typeof entry.icon === 'string' ? own(ICONS, entry.icon) : undefined;
  if (!icon) return 'unknown icon';
  const preset = readPreset(entry.preset);
  if (typeof preset === 'string') return preset;

  const builtIn = own(BUILT_IN, id);
  if (builtIn) {
    return {
      id, icon, preset, ...builtIn,
    };
  }
  if (typeof entry.name !== 'string' || !entry.name.trim()) return 'no name';
  if (typeof entry.hint !== 'string' || !entry.hint.trim()) return 'no hint';
  return {
    id,
    icon,
    preset,
    name: textMessage(id, 'name', entry.name),
    hint: textMessage(id, 'hint', entry.hint),
    testId: toTestId(id),
  };
};

let cache: { source: unknown; modes: RoomModeDefinition[] } | null = null;

/**
 * The modes a moderator can pick, from public.app.preFlight.roomModes.modes:
 * the shipped ones first, then the others by id. A broken entry is left out
 * with a warning; the others stay. Read once per settings object, so the
 * pre-flight, the settings tab, the applier and the notices all see the same
 * list.
 */
export const getRoomModes = (): RoomModeDefinition[] => {
  const source = window.meetingClientSettings?.public?.app?.preFlight?.roomModes?.modes;
  if (cache && cache.source === source) return cache.modes;

  const modes: RoomModeDefinition[] = [];
  if (source !== undefined && !isPlainObject(source)) {
    logger.warn({
      logCode: 'room_mode_invalid',
      extraInfo: { reason: 'modes is not an object' },
    }, 'Room modes left out of the settings: modes is not an object');
  }
  Object.entries(isPlainObject(source) ? source : {}).forEach(([id, entry]) => {
    let mode: ReturnType<typeof readMode>;
    try {
      mode = readMode(id, entry);
    } catch (error) {
      mode = `unreadable: ${(error as Error).message}`;
    }
    if (typeof mode === 'string') {
      logger.warn({
        logCode: 'room_mode_invalid',
        extraInfo: { modeId: id, reason: mode },
      }, `Room mode ${id} left out of the settings: ${mode}`);
    } else if (mode) {
      modes.push(mode);
    }
  });
  const rank = (id: string) => {
    const index = BUILT_IN_ORDER.indexOf(id);
    return index === -1 ? BUILT_IN_ORDER.length : index;
  };
  modes.sort((a, b) => rank(a.id) - rank(b.id) || (a.id < b.id ? -1 : 1));
  // Two ids can make one data-test (a1 and a-1): the later one is left out.
  const testIds = new Set<string>();
  const unique = modes.filter((mode) => {
    if (!testIds.has(mode.testId)) {
      testIds.add(mode.testId);
      return true;
    }
    logger.warn({
      logCode: 'room_mode_invalid',
      extraInfo: { modeId: mode.id, reason: 'same data-test as another mode' },
    }, `Room mode ${mode.id} left out of the settings: same data-test as another mode`);
    return false;
  });

  cache = { source, modes: unique };
  return unique;
};

export const getRoomMode = (id: string | null): RoomModeDefinition | undefined => (
  getRoomModes().find((mode) => mode.id === id)
);
