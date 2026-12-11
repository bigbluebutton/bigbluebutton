import { RoomConfig } from '/imports/ui/Types/meeting';

// The keys named as in disabledFeatures, as RoomConfig.Features in bbb-common-message.
// allowStartStopRecording is not one of them.
const ROOM_CONFIG_FEATURES = [
  'virtualBackgrounds',
  'userReactions',
  'reactions',
  'raiseHand',
  'polls',
  'quizzes',
  'breakoutRooms',
];

// The features the room config has turned off, named as in disabledFeatures, so
// they add to the create's list: the room config can only restrict.
const roomConfigTurnedOff = (roomConfig?: RoomConfig | null): string[] => ROOM_CONFIG_FEATURES
  .filter((feature) => roomConfig?.[feature] === false);

export default roomConfigTurnedOff;
