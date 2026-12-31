import { RoomConfig } from '/imports/ui/Types/meeting';

// The features the room config has turned off, named as in disabledFeatures, so
// they add to the create's list: the room config can only restrict.
const roomConfigTurnedOff = (roomConfig?: RoomConfig | null): string[] => Object.entries(roomConfig ?? {})
  .filter(([, allowed]) => allowed === false)
  .map(([feature]) => feature);

export default roomConfigTurnedOff;
