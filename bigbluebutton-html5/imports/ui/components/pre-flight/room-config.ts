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
 * What a moderator turned off in the room (meeting.roomConfig), for the pre-flight,
 * subscribed to: meetingStaticData is cached from the meeting's first load.
 * Undefined until it arrives, if it cannot be read, and while skipped; null on a
 * row written before the server kept one.
 */
const usePreFlightRoomConfig = (skip = false): RoomConfig | null | undefined => {
  const { data, error } = useDeduplicatedSubscription<PreFlightRoomConfigResponse>(
    PRE_FLIGHT_ROOM_CONFIG_SUBSCRIPTION,
    { skip },
  );

  useEffect(() => {
    if (!error) return;
    logger.warn({
      logCode: 'pre_flight_room_config_read_failed',
      extraInfo: { error: error.message },
    }, 'Room config not read: the pre-flight goes by what the create allows');
  }, [error]);

  return error || skip ? undefined : data?.meeting?.[0]?.roomConfig;
};

export default usePreFlightRoomConfig;
