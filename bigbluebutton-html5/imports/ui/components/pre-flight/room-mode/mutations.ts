import { gql } from '@apollo/client';

// The mode and every setting it changes, in one command: the server applies
// them together and notices the room only when the mode changes. settings
// carries only what changes; expectedRoomMode, when sent, is the mode the room
// must still have for the apply to land.
export const APPLY_ROOM_MODE = gql`
  mutation ApplyRoomMode($roomMode: String!, $expectedRoomMode: String, $settings: json!) {
    meetingApplyRoomMode(roomMode: $roomMode, expectedRoomMode: $expectedRoomMode, settings: $settings)
  }
`;

export default { APPLY_ROOM_MODE };
