import { MutableRefObject, useCallback, useRef } from 'react';
import { useMutation } from '@apollo/client';
import logger from '/imports/startup/client/logger';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { lockSettingsVariables } from '/imports/ui/components/lock-viewers/service';
import { APPLY_ROOM_MODE } from './mutations';
import { getRoomMode, RoomModeDefinition } from './modes';
import {
  ResolvedRoomModeSettings,
  ROOM_FEATURE_IDS,
  RoomModeEditableId,
  roomFeatureKeysAllowedAtCreate,
} from './settings';
import useRoomModeBase from './base';
import { isLockSettingsAvailable } from '../features';

// How long the room waits for the mode after the apply.
export const ROOM_MODE_WAIT_TIMEOUT = 10000;
// The longest the room waits after the join, from the meeting data to the mode
// showing.
export const ROOM_MODE_APPLY_TIMEOUT = 15000;
const ROOM_MODE_POLL_INTERVAL = 100;

type LockSettingsVariables = ReturnType<typeof lockSettingsVariables>;

interface ApplyRoomModeSettings {
  lockSettings?: Partial<LockSettingsVariables>;
  webcamsOnlyForModerator?: boolean;
  guestPolicy?: string;
  muteOnStart?: boolean;
  multiUserWhiteboard?: boolean;
  roomConfig?: Record<string, boolean>;
}

// Another moderator set a mode first: the server leaves the room as they set it.
export class RoomModeClaimLostError extends Error {
  // The mode that won.
  roomMode: string | undefined;

  constructor(roomMode: string | undefined) {
    super('another moderator set the room mode first');
    this.name = 'RoomModeClaimLostError';
    this.roomMode = roomMode;
  }
}

// Names the step that failed, so the log says where the apply stopped.
const inStep = async (step: string, run: () => Promise<unknown>): Promise<void> => {
  try {
    await run();
  } catch (error) {
    if (error instanceof RoomModeClaimLostError) throw error;
    throw new Error(`${step}: ${(error as Error).message}`);
  }
};

const waitForRoomMode = (
  roomModeRef: MutableRefObject<string | undefined>,
  modeId: string,
  expectedRoomMode?: string,
) => new Promise<void>((resolve, reject) => {
  const deadline = Date.now() + ROOM_MODE_WAIT_TIMEOUT;
  const check = () => {
    const roomMode = roomModeRef.current;
    if (roomMode === modeId) {
      resolve();
    } else if (expectedRoomMode !== undefined && roomMode !== undefined && roomMode !== expectedRoomMode) {
      // Any other mode showing on a claimed room is the one that won.
      reject(new RoomModeClaimLostError(roomMode));
    } else if (Date.now() >= deadline) {
      reject(new Error('the room did not show the mode'));
    } else {
      setTimeout(check, ROOM_MODE_POLL_INTERVAL);
    }
  };
  check();
});

export interface RoomModeApplyOptions {
  // Read before sending: an apply already sent lands whole.
  isCancelled?: () => boolean;
  // Claims the room; RoomModeClaimLostError says another mode won.
  expectedRoomMode?: string;
  // Called as the apply is sent: from then on it can land, whatever the answer.
  onSent?: () => void;
}

export interface RoomModeApplier {
  ready: boolean;
  apply: (
    mode: RoomModeDefinition,
    settings: ResolvedRoomModeSettings,
    options?: RoomModeApplyOptions,
  ) => Promise<void>;
}

/**
 * Sets a room mode on a room that is already joined. It changes only what the
 * new mode and the edits set. A setting the previous mode's preset set and the
 * new mode's preset leaves out goes back to the room as it was created;
 * everything else stays as the room has it: a lock no mode sets, a change made
 * by hand, and an edit applied with the previous mode, which counts as one. A
 * room feature goes back to allowed, as every room is created. Only what
 * differs from the room is sent, in one command with the mode. The server
 * applies it all at once, the mode last, and notices the room only when the
 * mode changed. The mode showing on the user is the proof the apply landed.
 * In a room created before the server kept its base, what the previous mode
 * set stays as it is.
 */
export const useRoomModeApplier = (): RoomModeApplier => {
  const { data: meeting } = useMeeting((m) => ({
    lockSettings: m.lockSettings,
    usersPolicies: m.usersPolicies,
    isBreakout: m.isBreakout,
    roomConfig: m.roomConfig,
  }));
  const { data: currentUser } = useCurrentUser((u) => ({ meeting: u.meeting }));
  const { loading: baseLoading, base } = useRoomModeBase();
  const roomModeRef = useRef<string | undefined>(undefined);
  roomModeRef.current = currentUser?.meeting?.roomMode;

  const [applyRoomMode] = useMutation(APPLY_ROOM_MODE);

  const lockSettings = meeting?.lockSettings;
  // The static snapshot carries usersPolicies too, without the whiteboard flag:
  // wait for the subscription's, which has it and is live.
  const usersPolicies = meeting?.usersPolicies && 'multiUserWhiteboardEnabled' in meeting.usersPolicies
    ? meeting.usersPolicies
    : undefined;
  const isBreakout = !!meeting?.isBreakout;
  const roomConfig = meeting?.roomConfig;
  // Null on a row the server wrote before it kept one: read as all allowed.
  const ready = !!lockSettings && !!usersPolicies && roomConfig !== undefined && !baseLoading;

  const apply = useCallback(async (
    mode: RoomModeDefinition,
    settings: ResolvedRoomModeSettings,
    { isCancelled = () => false, expectedRoomMode, onSent }: RoomModeApplyOptions = {},
  ) => {
    const step = (name: string, run: () => Promise<unknown>) => {
      if (isCancelled()) throw new Error(`${name}: cancelled`);
      return inStep(name, run);
    };

    if (isBreakout) throw new Error('room modes do not apply to breakout rooms');
    if (!lockSettings || !usersPolicies) throw new Error('the meeting data has not arrived');
    // The server would refuse it: nothing is sent.
    if (expectedRoomMode !== undefined && roomModeRef.current !== expectedRoomMode) {
      throw new RoomModeClaimLostError(roomModeRef.current);
    }
    const applySettings: ApplyRoomModeSettings = {};

    // A setting the mode and the edits leave out goes back to the base only
    // when the previous mode set it and the new one does not (one it sets but
    // that is left out, such as public chat in a room without chat, stays).
    const previousId = roomModeRef.current;
    const previous = getRoomMode(previousId ?? null);
    // The modes are fixed when the meeting is created. An undeclared one only
    // comes from the create's roomMode, or a request the client never sends.
    // No preset of it was applied, so there is nothing to bring back.
    if (previousId && !previous) {
      logger.warn({
        logCode: 'room_mode_previous_unknown',
        extraInfo: { previousId, modeId: mode.id },
      }, 'Unknown previous room mode: nothing it set is brought back');
    }
    const restores = (id: RoomModeEditableId) => (
      !!base
      && previous?.preset.editable[id] !== undefined
      && mode.preset.editable[id] === undefined
    );
    const guestPolicy = settings.guestPolicy
      ?? (restores('guestPolicy') ? base?.usersPolicies.guestPolicy : undefined);
    const joinMuted = settings.joinMuted
      ?? (restores('joinMuted') ? base?.voiceSettings.muteOnStart : undefined);
    const whiteboard = settings.whiteboard
      ?? (restores('whiteboard') ? base?.usersPolicies.multiUserWhiteboardEnabled : undefined);

    const current = lockSettingsVariables(lockSettings);
    const baseLock = base ? lockSettingsVariables(base.lockSettings) : current;
    let { disablePubChat, presenterPolicy } = current;
    if (settings.publicChat !== undefined) disablePubChat = !settings.publicChat;
    else if (restores('publicChat')) disablePubChat = baseLock.disablePubChat;
    if (settings.presenterPolicy !== undefined) presenterPolicy = settings.presenterPolicy;
    else if (restores('presenterPolicy')) presenterPolicy = baseLock.presenterPolicy;
    let { disableMic, disableCam } = current;
    if (settings.shareMicrophone !== undefined) disableMic = !settings.shareMicrophone;
    else if (restores('shareMicrophone')) disableMic = baseLock.disableMic;
    if (settings.shareWebcam !== undefined) disableCam = !settings.shareWebcam;
    else if (restores('shareWebcam')) disableCam = baseLock.disableCam;
    const next: LockSettingsVariables = {
      ...current,
      disablePubChat,
      presenterPolicy,
      disableMic,
      disableCam,
      lockOnJoin: mode.preset.automatic.lockOnJoin,
    };
    // Only the locks that change: the server keeps the others as it has them, so one changed
    // meanwhile by another moderator is not undone.
    const lockChanges: Partial<LockSettingsVariables> = Object.fromEntries(
      Object.entries(next).filter(([key, value]) => value !== current[key as keyof LockSettingsVariables]),
    );
    // A room with lock settings disabled ignores them, webcams only for moderator included.
    const lockSettingsAvailable = isLockSettingsAvailable();
    if (Object.keys(lockChanges).length > 0 && lockSettingsAvailable) applySettings.lockSettings = lockChanges;

    const { webcamsOnlyForModerator } = mode.preset.automatic;
    if (lockSettingsAvailable && webcamsOnlyForModerator !== usersPolicies.webcamsOnlyForModerator) {
      applySettings.webcamsOnlyForModerator = webcamsOnlyForModerator;
    }

    if (guestPolicy !== undefined && guestPolicy !== usersPolicies.guestPolicy) {
      applySettings.guestPolicy = guestPolicy;
    }

    // Always sent: the server changes it only when it differs from the room's.
    if (joinMuted !== undefined) applySettings.muteOnStart = joinMuted;

    if (whiteboard !== undefined && whiteboard !== usersPolicies.multiUserWhiteboardEnabled) {
      applySettings.multiUserWhiteboard = whiteboard;
    }

    // Only the keys the create left on, and only those that differ from the room's.
    const roomConfigChanges: Record<string, boolean> = {};
    ROOM_FEATURE_IDS.forEach((id) => {
      const previousSets = previous?.preset.editable[id] !== undefined;
      const value = settings[id] ?? (previousSets && mode.preset.editable[id] === undefined ? true : undefined);
      if (value === undefined) return;
      roomFeatureKeysAllowedAtCreate(id).forEach((key) => {
        if ((roomConfig?.[key] ?? true) !== value) roomConfigChanges[key] = value;
      });
    });
    if (Object.keys(roomConfigChanges).length > 0) applySettings.roomConfig = roomConfigChanges;

    await step('apply room mode', () => {
      onSent?.();
      return applyRoomMode({
        variables: { roomMode: mode.id, expectedRoomMode, settings: applySettings },
      });
    });
    await step('wait for room mode', () => waitForRoomMode(roomModeRef, mode.id, expectedRoomMode));
  }, [
    isBreakout,
    lockSettings,
    usersPolicies,
    base,
    roomConfig,
    applyRoomMode,
  ]);

  return { ready, apply };
};
