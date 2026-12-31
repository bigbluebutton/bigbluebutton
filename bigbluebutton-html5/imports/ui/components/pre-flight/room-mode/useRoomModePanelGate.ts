import { useMemo } from 'react';
import { isRoomModePanelEnabled } from '../service';
import usePreFlightRoomConfig from '../room-config';
import { roomFeatureValues, RoomModeRoomValues } from './settings';

interface RoomModePanelGate {
  show: boolean;
  // The room's current values for what a mode leaves out.
  roomValues: RoomModeRoomValues;
}

/**
 * The panel is for a moderator entering a room nobody has configured: an empty
 * room mode. The mode comes from user_current.meeting, in the same payload as
 * the moderator flag, and the screen waits for that payload, so the mode is
 * there whenever the gate runs. Should it ever be missing (no meeting row),
 * the regular join step is the fallback rather than a wait with no way out.
 * The room's recording policy, fixed at creation, comes from the meeting's
 * static data. Its guest policy is read only while the panel is shown
 * (guestPolicy.ts, in the presence manager). Its room config is read only
 * while the panel can show.
 */
const useRoomModePanelGate = (
  roomMode: string | undefined,
  record: boolean,
  autoStartRecording: boolean,
  isModerator: boolean,
  isBot: boolean,
  active: boolean,
): RoomModePanelGate => {
  const enabled = active && isModerator && !isBot && isRoomModePanelEnabled();
  const roomConfig = usePreFlightRoomConfig(!enabled);
  const roomValues = useMemo<RoomModeRoomValues>(
    () => ({ ...roomFeatureValues(roomConfig), record, autoStartRecording }),
    [roomConfig, record, autoStartRecording],
  );

  return { show: enabled && roomMode === '', roomValues };
};

export default useRoomModePanelGate;
