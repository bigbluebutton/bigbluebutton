import { defineMessages, MessageDescriptor } from 'react-intl';
import {
  ALWAYS_ACCEPT_AUTH_OPTION,
  GUEST_POLICY_OPTIONS,
  PRESENTATION_POLICY_OPTIONS,
  type PolicyOption,
  type PresenterPolicy,
} from '/imports/ui/components/lock-viewers/policy-options';
import { RoomConfig } from '/imports/ui/Types/meeting';
import { isChatAvailable, isLockSettingsAvailable, isRoomConfigKeyAllowedAtCreate } from '../features';
import type { RoomModeDefinition } from './modes';

// The settings a moderator can change in the pre-flight: only what BBB can
// still apply once the room exists.
export interface RoomModeEditableValues {
  guestPolicy: string;
  joinMuted: boolean;
  // Allowed, as the lock viewers modal shows it: on means not locked.
  publicChat: boolean;
  presenterPolicy: PresenterPolicy;
  whiteboard: boolean;
  // Viewers' media, as the lock viewers modal shows it: on means not locked.
  shareMicrophone: boolean;
  shareWebcam: boolean;
  // The room's features, kept in meeting.roomConfig: on means allowed.
  virtualBackgrounds: boolean;
  reactions: boolean;
  raiseHand: boolean;
  polls: boolean;
  breakoutRooms: boolean;
  recording: boolean;
}

export type RoomFeatureId = 'virtualBackgrounds' | 'reactions' | 'raiseHand' | 'polls' | 'breakoutRooms' | 'recording';

// The roomConfig keys each feature switch stands for, the feature itself
// first. Recording is whether moderators can start and stop it.
export const ROOM_FEATURE_KEYS: Record<RoomFeatureId, string[]> = {
  virtualBackgrounds: ['virtualBackgrounds'],
  reactions: ['userReactions', 'reactions'],
  raiseHand: ['raiseHand'],
  polls: ['polls', 'quizzes'],
  breakoutRooms: ['breakoutRooms'],
  recording: ['allowStartStopRecording'],
};

export const ROOM_FEATURE_IDS = Object.keys(ROOM_FEATURE_KEYS) as RoomFeatureId[];

// The keys of a feature the create left on: the only ones its switch reads and
// writes. None once the create turned the feature itself off: quizzes, for one,
// are polls, which the server refuses with polls off.
export const roomFeatureKeysAllowedAtCreate = (id: RoomFeatureId): string[] => {
  const [feature] = ROOM_FEATURE_KEYS[id];
  if (!isRoomConfigKeyAllowedAtCreate(feature)) return [];
  return ROOM_FEATURE_KEYS[id].filter(isRoomConfigKeyAllowedAtCreate);
};

export type RoomModeEditableId = keyof RoomModeEditableValues;

export type RoomModeEdits = Partial<RoomModeEditableValues>;

// The mode a moderator picked before the join, with the edits made under it:
// what the join applies once the user is in.
export interface RoomModeChoice {
  modeId: string;
  edits: RoomModeEdits;
}

// What the summary shows and the applier will apply: one value per setting
// that something defines.
export type ResolvedRoomModeSettings = Partial<RoomModeEditableValues>;

// What the room has right now, as far as it can be read before the join: the
// editable values, plus what decides an automatic item.
export interface RoomModeRoomValues extends Partial<RoomModeEditableValues> {
  record: boolean;
  autoStartRecording: boolean;
}

/**
 * What a mode asserts. An editable setting left out stays as the room has it;
 * the automatic ones are applied without asking.
 */
export interface RoomModePreset {
  editable: Partial<RoomModeEditableValues>;
  automatic: {
    webcamsOnlyForModerator: boolean;
    lockOnJoin: boolean;
  };
}

const intlMessages = defineMessages({
  guestPolicy: {
    id: 'app.preFlight.roomMode.settings.guestPolicy',
    description: 'Room mode setting: how guests get into the room',
  },
  joinMuted: {
    id: 'app.preFlight.roomMode.settings.joinMuted',
    description: 'Room mode setting: participants join with the microphone muted',
  },
  joinMutedOnHelper: {
    id: 'app.userList.userOptions.usersJoinMutedEnableDesc',
    description: 'Description of the join muted setting while it is on',
  },
  joinMutedOffHelper: {
    id: 'app.userList.userOptions.usersJoinMutedDisableDesc',
    description: 'Description of the join muted setting while it is off',
  },
  publicChat: {
    id: 'app.lock-viewers.PublicChatLabel',
    description: 'Label for the public chat lock setting',
  },
  presenterPolicy: {
    id: 'app.lock-viewers.presentationPermissions.title',
    description: 'Presentation policy title',
  },
  whiteboard: {
    id: 'app.preFlight.roomMode.settings.whiteboardForEveryone',
    description: 'Room mode setting: everyone can draw on the whiteboard',
  },
  shareMicrophone: {
    id: 'app.lock-viewers.microphoneLabel',
    description: 'Label for the share microphone lock setting',
  },
  shareWebcam: {
    id: 'app.lock-viewers.webcamLabel',
    description: 'Label for the share webcam lock setting',
  },
  webcams: {
    id: 'app.lock-viewers.otherViewersWebcamLabel',
    description: 'Label for the see other participants webcam setting',
  },
  lockOnJoin: {
    id: 'app.preFlight.roomMode.settings.lockOnJoin',
    description: 'Room mode setting applied automatically: locks also reach people who join later',
  },
  virtualBackgrounds: {
    id: 'app.preFlight.roomMode.settings.virtualBackgrounds',
    description: 'Room mode setting: participants can use virtual backgrounds',
  },
  reactions: {
    id: 'app.preFlight.roomMode.settings.reactions',
    description: 'Room mode setting: participants can send reactions',
  },
  raiseHand: {
    id: 'app.preFlight.roomMode.settings.raiseHand',
    description: 'Room mode setting: participants can raise their hand',
  },
  polls: {
    id: 'app.preFlight.roomMode.settings.polls',
    description: 'Room mode setting: moderators can start polls and quizzes',
  },
  breakoutRooms: {
    id: 'app.preFlight.roomMode.settings.breakoutRooms',
    description: 'Room mode setting: moderators can create breakout rooms',
  },
  recordingAllowed: {
    id: 'app.preFlight.roomMode.settings.recordingAllowed',
    description: 'Room mode setting: moderators can start and stop the recording',
  },
  recording: {
    id: 'app.preFlight.roomMode.settings.recordingNotAutomatic',
    description: 'Room mode statement: no room mode starts the recording',
  },
});

export type SettingOption<V extends string = string> = Omit<PolicyOption<V>, 'dataTest'>;

interface BaseEditableSetting {
  label: MessageDescriptor;
  // Appended to the data-test prefix of the summary that lists it.
  testId: string;
  // Kept in the lock settings, which a room created with them disabled ignores.
  lockSetting?: true;
  // Listed only for a mode whose preset sets it.
  onlyWhenPresetSets?: true;
}

export interface SwitchSetting extends BaseEditableSetting {
  id: 'joinMuted' | 'publicChat' | 'whiteboard' | 'shareMicrophone' | 'shareWebcam' | RoomFeatureId;
  kind: 'switch';
  // Describes the current state, so it follows the switch.
  helper?: { on: MessageDescriptor; off: MessageDescriptor };
}

interface SelectSettingOf<K extends 'guestPolicy' | 'presenterPolicy'> extends BaseEditableSetting {
  id: K;
  kind: 'select';
  options: SettingOption<RoomModeEditableValues[K]>[];
  // Offered only while it is the room's value: never picked from here.
  hiddenOptions?: SettingOption<RoomModeEditableValues[K]>[];
}

export type SelectSetting = SelectSettingOf<'guestPolicy'> | SelectSettingOf<'presenterPolicy'>;

export type EditableSetting = SwitchSetting | SelectSetting;

export interface AutomaticSetting {
  id: string;
  label: MessageDescriptor;
  // Appended to the data-test prefix of the summary that lists it.
  testId: string;
  // As in BaseEditableSetting.
  lockSetting?: true;
  // Whether the mode applies it; listed only then.
  appliesTo: (preset: RoomModePreset, room: RoomModeRoomValues) => boolean;
}

// In the order the summary lists them.
export const EDITABLE_SETTINGS: EditableSetting[] = [
  {
    id: 'guestPolicy',
    kind: 'select',
    label: intlMessages.guestPolicy,
    testId: 'GuestPolicy',
    options: GUEST_POLICY_OPTIONS,
    hiddenOptions: [ALWAYS_ACCEPT_AUTH_OPTION],
  },
  {
    id: 'joinMuted',
    kind: 'switch',
    label: intlMessages.joinMuted,
    helper: { on: intlMessages.joinMutedOnHelper, off: intlMessages.joinMutedOffHelper },
    testId: 'JoinMuted',
  },
  {
    id: 'publicChat',
    kind: 'switch',
    label: intlMessages.publicChat,
    testId: 'PublicChat',
    lockSetting: true,
  },
  {
    id: 'presenterPolicy',
    kind: 'select',
    label: intlMessages.presenterPolicy,
    testId: 'PresenterPolicy',
    options: PRESENTATION_POLICY_OPTIONS,
    lockSetting: true,
  },
  {
    id: 'whiteboard',
    kind: 'switch',
    label: intlMessages.whiteboard,
    testId: 'Whiteboard',
  },
  {
    id: 'shareMicrophone',
    kind: 'switch',
    label: intlMessages.shareMicrophone,
    testId: 'ShareMicrophone',
    lockSetting: true,
    onlyWhenPresetSets: true,
  },
  {
    id: 'shareWebcam',
    kind: 'switch',
    label: intlMessages.shareWebcam,
    testId: 'ShareWebcam',
    lockSetting: true,
    onlyWhenPresetSets: true,
  },
  {
    id: 'virtualBackgrounds',
    kind: 'switch',
    label: intlMessages.virtualBackgrounds,
    testId: 'VirtualBackgrounds',
  },
  {
    id: 'reactions',
    kind: 'switch',
    label: intlMessages.reactions,
    testId: 'Reactions',
  },
  {
    id: 'raiseHand',
    kind: 'switch',
    label: intlMessages.raiseHand,
    testId: 'RaiseHand',
  },
  {
    id: 'polls',
    kind: 'switch',
    label: intlMessages.polls,
    testId: 'Polls',
  },
  {
    id: 'breakoutRooms',
    kind: 'switch',
    label: intlMessages.breakoutRooms,
    testId: 'BreakoutRooms',
  },
  {
    id: 'recording',
    kind: 'switch',
    label: intlMessages.recordingAllowed,
    testId: 'Recording',
  },
];

const isRoomFeature = (id: string): id is RoomFeatureId => id in ROOM_FEATURE_KEYS;

// Shown as applied, never as switches. Recording is a statement, not a value:
// whether the room may record is fixed at its creation.
export const AUTOMATIC_SETTINGS: AutomaticSetting[] = [
  {
    // Listed with lock settings disabled too: such a room is created with every webcam visible.
    id: 'webcams',
    label: intlMessages.webcams,
    testId: 'AutomaticWebcams',
    appliesTo: (preset) => !preset.automatic.webcamsOnlyForModerator,
  },
  {
    id: 'lockOnJoin',
    label: intlMessages.lockOnJoin,
    testId: 'AutomaticLockOnJoin',
    lockSetting: true,
    appliesTo: (preset) => preset.automatic.lockOnJoin,
  },
  {
    id: 'recording',
    label: intlMessages.recording,
    testId: 'AutomaticRecording',
    // No mode starts the recording. Said only in a room that may record and is
    // not set to start recording as the moderator enters; a recording already
    // running cannot be read before the join.
    appliesTo: (_preset, room) => room.record && !room.autoStartRecording,
  },
];

// As in the lock viewers modal, a room with lock settings disabled does not list them.
export const isHiddenWithoutLockSettings = (setting: { lockSetting?: true }): boolean => (
  !!setting.lockSetting && !isLockSettingsAvailable()
);

// The viewers' media locks are offered only by a mode that sets them, so the
// modes that leave them out keep their summary.
export const isLeftOutOfMode = (
  setting: { id: RoomModeEditableId; onlyWhenPresetSets?: true },
  preset: RoomModePreset,
): boolean => !!setting.onlyWhenPresetSets && preset.editable[setting.id] === undefined;

// A feature the create turned off is not offered: no switch can bring it back.
export const isTurnedOffAtCreate = (setting: { id: string }): boolean => (
  isRoomFeature(setting.id) && roomFeatureKeysAllowedAtCreate(setting.id).length === 0
);

/**
 * The room's features as the room has them now, for what a mode leaves out.
 * A feature is on while every key the create left on is allowed. None until
 * the room config is read, so the summary shows no value it does not know;
 * null reads as all allowed.
 */
export const roomFeatureValues = (roomConfig?: RoomConfig | null): Partial<RoomModeEditableValues> => {
  const values: Partial<RoomModeEditableValues> = {};
  if (roomConfig === undefined) return values;
  ROOM_FEATURE_IDS.forEach((id) => {
    const keys = roomFeatureKeysAllowedAtCreate(id);
    if (keys.length > 0) values[id] = keys.every((key) => roomConfig?.[key] !== false);
  });
  return values;
};

/**
 * The value each editable setting will have once the mode is applied: the
 * moderator's edit, else what the mode asserts, else what the room has. A
 * setting none of them knows is left out.
 */
export const resolveRoomModeSettings = (
  preset: RoomModePreset,
  edits: RoomModeEdits,
  room: RoomModeRoomValues,
): ResolvedRoomModeSettings => {
  const resolved: ResolvedRoomModeSettings = {};
  EDITABLE_SETTINGS.forEach(({ id }) => {
    const value = edits[id] ?? preset.editable[id] ?? room[id];
    if (value !== undefined) Object.assign(resolved, { [id]: value });
  });
  return resolved;
};

// The guest policy and the room's features go only when edited or set by the
// mode. A value read earlier could undo another moderator's change. A
// room without chat has no public chat to unlock, and a room with lock
// settings disabled ignores them.
export const settingsToApply = (
  mode: RoomModeDefinition,
  edits: RoomModeEdits,
  roomValues: RoomModeRoomValues,
): ResolvedRoomModeSettings => {
  const settings = resolveRoomModeSettings(mode.preset, edits, roomValues);
  const leftAsIs: RoomModeEditableId[] = ['guestPolicy', ...ROOM_FEATURE_IDS];
  leftAsIs.forEach((id) => {
    if (edits[id] === undefined && mode.preset.editable[id] === undefined) delete settings[id];
  });
  EDITABLE_SETTINGS.filter((setting) => isLeftOutOfMode(setting, mode.preset))
    .forEach(({ id }) => delete settings[id]);
  EDITABLE_SETTINGS.filter(isTurnedOffAtCreate).forEach(({ id }) => delete settings[id]);
  if (!isChatAvailable()) delete settings.publicChat;
  EDITABLE_SETTINGS.filter(isHiddenWithoutLockSettings).forEach(({ id }) => delete settings[id]);
  return settings;
};
