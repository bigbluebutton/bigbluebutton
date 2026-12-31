import { gql } from '@apollo/client';

export const SET_ROOM_MODE = gql`
  mutation SetRoomMode($roomMode: String!) {
    meetingSetRoomMode(roomMode: $roomMode)
  }
`;

// Takes only the keys to change; the server keeps the others.
export const UPDATE_ROOM_CONFIG = gql`
  mutation UpdateRoomConfig($roomConfig: json!) {
    meetingUpdateRoomConfig(roomConfig: $roomConfig)
  }
`;

export default { SET_ROOM_MODE, UPDATE_ROOM_CONFIG };
