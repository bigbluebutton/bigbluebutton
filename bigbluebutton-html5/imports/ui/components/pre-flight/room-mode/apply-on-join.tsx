import React, { useEffect, useMemo, useRef } from 'react';
import { defineMessages, IntlShape, useIntl } from 'react-intl';
import { toast } from 'react-toastify';
import { useReactiveVar } from '@apollo/client';
import { BBButton } from '@bigbluebutton/bbb-ui-components-react';
import logger from '/imports/startup/client/logger';
import { notify } from '/imports/ui/services/notification';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import {
  USER_AGGREGATE_COUNT_SUBSCRIPTION,
  UsersCountSubscriptionResponse,
} from '/imports/ui/components/user-list/user-list-participants/queries';
import { getRoomMode } from './modes';
import roomModeHandoffVar, { roomModeHandoffTakerVar } from './handoff';
import { ROOM_MODE_APPLY_TIMEOUT, RoomModeClaimLostError, useRoomModeApplier } from './applier';
import {
  ResolvedRoomModeSettings,
  RoomModeChoice,
  RoomModeRoomValues,
  settingsToApply,
} from './settings';

const intlMessages = defineMessages({
  notAppliedRoomRunning: {
    id: 'app.preFlight.roomMode.notAppliedRoomRunning',
    description: 'Toast when the picked room mode is not applied because another moderator is already in the room',
  },
  notAppliedModeSet: {
    id: 'app.preFlight.roomMode.notAppliedModeSet',
    description: 'Toast when the picked room mode is not applied because another moderator set one during the join',
  },
  notAppliedModeInUse: {
    id: 'app.preFlight.roomMode.notAppliedModeInUse',
    description: 'Toast when another moderator set the picked room mode during the join',
  },
  openRoomModes: {
    id: 'app.preFlight.roomMode.openRoomModes',
    description: 'Action in the room mode toast: opens the room modes tab with the pick pre-selected',
  },
});

const NOT_APPLIED_TOAST_ID = 'roomModeNotApplied';

interface RoomModeHandoffActionProps {
  label: string;
  handoff: RoomModeChoice;
}

// Shown only while something can take the pick: the notice comes before the
// room renders, and a layout may leave the settings button out.
const RoomModeHandoffAction: React.FC<RoomModeHandoffActionProps> = ({ label, handoff }) => {
  const hasTaker = useReactiveVar(roomModeHandoffTakerVar);
  if (!hasTaker) return null;

  return (
    <BBButton
      variant="subtle"
      size="sm"
      label={label}
      onClick={() => {
        roomModeHandoffVar(handoff);
        toast.dismiss(NOT_APPLIED_TOAST_ID);
      }}
      dataTest="roomModeHandoffButton"
    />
  );
};

const NOT_APPLIED_MESSAGES = {
  roomRunning: intlMessages.notAppliedRoomRunning,
  modeSet: intlMessages.notAppliedModeSet,
  modeInUse: intlMessages.notAppliedModeInUse,
};

// A pick for the mode in use is handed over only for its edits: without them
// there is nothing left to apply.
export const roomModeHandoff = (choice: RoomModeChoice, inUse: boolean): RoomModeChoice | undefined => (
  !inUse || Object.keys(choice.edits).length > 0 ? choice : undefined
);

/**
 * The pick never reaches the room, so the moderator is told why. Given a pick
 * to hand over, the notice also offers the Room modes tab with it pre-selected.
 */
export const notifyRoomModeNotApplied = (
  intl: IntlShape,
  reason: keyof typeof NOT_APPLIED_MESSAGES,
  handoff?: RoomModeChoice,
) => {
  // The server's notice for a lost claim carries no pick: it never replaces
  // the one that does.
  if (!handoff && toast.isActive(NOT_APPLIED_TOAST_ID)) return;
  const message = NOT_APPLIED_MESSAGES[reason];
  const action = handoff && (
    <RoomModeHandoffAction
      label={intl.formatMessage(intlMessages.openRoomModes)}
      handoff={handoff}
    />
  );
  notify(intl.formatMessage(message), 'info', 'settings', {
    toastId: NOT_APPLIED_TOAST_ID,
    // A notice that carries an action stays until it is used or closed, as the
    // other notices with an action do.
    ...(action && { autoClose: false, closeOnClick: false, draggable: false }),
  }, action);
};

interface RoomModeApplyOnJoinProps {
  choice: RoomModeChoice;
  roomValues: RoomModeRoomValues;
  // Called once, whatever the outcome: the room is shown either way.
  onDone: () => void;
}

// Mounted only while the choice is applied, after the join: the meeting data
// is not subscribed to before it.
const RoomModeApplyOnJoin: React.FC<RoomModeApplyOnJoinProps> = ({
  choice,
  roomValues,
  onDone,
}) => {
  const intl = useIntl();
  const { ready, apply } = useRoomModeApplier();
  const startedRef = useRef(false);
  const doneRef = useRef(false);
  const unmountedRef = useRef(false);
  const sentRef = useRef(false);
  // The effects below run with partial deps, so they read the latest props here.
  const choiceRef = useRef(choice);
  choiceRef.current = choice;
  const roomValuesRef = useRef(roomValues);
  roomValuesRef.current = roomValues;
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const { data: currentUser } = useCurrentUser((u) => ({ userId: u.userId }));
  const userId = currentUser?.userId;
  // Another connected moderator means the room is running, and a mode would
  // undo what they changed. A closed connection (tab, reload, network) is not
  // counted, though listed until it expires.
  const otherModeratorsWhere = useMemo(() => ({
    isModerator: { _eq: true },
    bot: { _eq: false },
    disconnected: { _eq: false },
    userId: { _neq: userId },
  }), [userId]);
  const { data: otherModeratorsData } = useDeduplicatedSubscription<UsersCountSubscriptionResponse>(
    USER_AGGREGATE_COUNT_SUBSCRIPTION,
    { variables: { where: otherModeratorsWhere }, skip: !userId },
  );
  const otherModerators = otherModeratorsData?.user_aggregate?.aggregate?.count;

  // The first outcome counts: past the deadline, the apply sends nothing more.
  // Unmounted, it has no one left to report to.
  const settle = () => {
    if (doneRef.current || unmountedRef.current) return false;
    doneRef.current = true;
    return true;
  };

  const finish = (error?: string, settings?: ResolvedRoomModeSettings) => {
    if (!settle()) return;

    const { modeId } = choiceRef.current;
    if (error === undefined) {
      logger.info({
        logCode: 'pre_flight_room_mode_applied',
        extraInfo: { modeId, settings },
      }, 'Room mode applied after the join');
    } else {
      logger.warn({
        logCode: 'pre_flight_room_mode_apply_failed',
        extraInfo: { modeId, error },
      }, 'Room mode not applied after the join');
    }

    onDoneRef.current();
  };

  const skip = () => {
    if (!settle()) return;

    logger.info({
      logCode: 'pre_flight_room_mode_apply_skipped',
      extraInfo: { modeId: choiceRef.current.modeId, reason: 'another moderator is in the room' },
    }, 'Room mode not applied: the room is already running');
    // The room is running: the pick, with its edits, can still be applied
    // from the room.
    const { modeId, edits } = choiceRef.current;
    notifyRoomModeNotApplied(intl, 'roomRunning', { modeId, edits });
    onDoneRef.current();
  };

  // An apply already sent can land even when it is answered with an error or
  // does not show in time: logged apart from one that never left.
  const unconfirmed = (error: string) => {
    if (!settle()) return;

    logger.warn({
      logCode: 'pre_flight_room_mode_apply_unconfirmed',
      extraInfo: { modeId: choiceRef.current.modeId, error },
    }, 'Room mode sent after the join but not confirmed: it may still land');
    onDoneRef.current();
  };

  const lose = (winner: string | undefined) => {
    if (!settle()) return;

    const { modeId, edits } = choiceRef.current;
    const inUse = winner === modeId;
    logger.info({
      logCode: 'pre_flight_room_mode_apply_skipped',
      extraInfo: { modeId, reason: inUse ? 'same room mode already set' : 'room mode already set' },
    }, 'Room mode not applied: another moderator set one first');
    notifyRoomModeNotApplied(intl, inUse ? 'modeInUse' : 'modeSet', roomModeHandoff({ modeId, edits }, inUse));
    onDoneRef.current();
  };

  useEffect(() => {
    // Covers the meeting data that never arrives and a mutation that never answers.
    unmountedRef.current = false;
    const timer = setTimeout(() => {
      if (sentRef.current) unconfirmed('timed out');
      else finish('timed out');
    }, ROOM_MODE_APPLY_TIMEOUT);

    return () => {
      clearTimeout(timer);
      // Unmounted midway, the outcome is neither logged nor reported; a
      // command already sent still lands whole.
      unmountedRef.current = true;
    };
  }, []);

  useEffect(() => {
    if (!ready || otherModerators === undefined || startedRef.current) return;
    startedRef.current = true;

    if (otherModerators > 0) {
      skip();
      return;
    }

    const { modeId, edits } = choiceRef.current;
    const mode = getRoomMode(modeId);
    if (!mode) {
      finish('unknown room mode');
      return;
    }

    const settings = settingsToApply(mode, edits, roomValuesRef.current);
    // Claims the room without a mode: one claim lands, and the server leaves
    // the others out.
    apply(mode, settings, {
      isCancelled: () => doneRef.current || unmountedRef.current,
      expectedRoomMode: '',
      onSent: () => { sentRef.current = true; },
    })
      .then(() => finish(undefined, settings))
      .catch((error) => {
        const message = (error as Error).message || 'unknown error';
        if (error instanceof RoomModeClaimLostError) lose(error.roomMode);
        else if (sentRef.current) unconfirmed(message);
        else finish(message);
      });
  }, [ready, otherModerators]);

  return null;
};

export default RoomModeApplyOnJoin;
