import { useEffect } from 'react';
import { gql } from '@apollo/client';
import logger from '/imports/startup/client/logger';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import { RoomConfig } from '/imports/ui/Types/meeting';

// Readable before the join: the middleware lets this operation through for users
// who are not in the meeting yet (AllowedSubscriptionsForNotInMeetingUsers).
export const PRE_FLIGHT_ROOM_CONFIG_SUBSCRIPTION = gql`
  subscription getPreFlightRoomConfig {
    meeting {
      roomConfig
    }
  }
`;

interface PreFlightRoomConfigResponse {
  meeting: { roomConfig: RoomConfig | null }[];
}

/**
 * What a moderator turned off in the room (meeting.roomConfig), for the pre-flight.
 * Subscribed to rather than taken from meetingStaticData, which is cached per
 * meeting from the first load and so holds the value of whoever loaded first.
 * Undefined until it arrives, and if it cannot be read.
 */
const usePreFlightRoomConfig = (): RoomConfig | undefined => {
  const { data, error } = useDeduplicatedSubscription<PreFlightRoomConfigResponse>(
    PRE_FLIGHT_ROOM_CONFIG_SUBSCRIPTION,
  );

  useEffect(() => {
    if (!error) return;
    logger.warn({
      logCode: 'pre_flight_room_config_read_failed',
      extraInfo: { error: error.message },
    }, 'Room config not read: the pre-flight offers what the create allows');
  }, [error]);

  return error ? undefined : data?.meeting?.[0]?.roomConfig ?? undefined;
};

export default usePreFlightRoomConfig;
