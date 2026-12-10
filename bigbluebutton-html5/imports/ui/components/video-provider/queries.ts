import { gql } from '@apollo/client';
import { User } from '/imports/ui/components/video-provider/types';

export interface AudioOnlyUsersResponse {
  user: Array<User & {
    voice: {
      floor: boolean;
      lastFloorTime: string;
      joined: boolean;
      listenOnly: boolean;
      userId: string;
      deafened: boolean;
    };
  }>;
}

export const VIDEO_STREAMS_SUBSCRIPTION = gql`
  subscription VideoStreams {
    user_camera(
      order_by: {
        userId: asc,
      }
    ) {
      meetingId
      streamId
      user {
        name
        userId
        nameSortable
        pinned
        pinnedTime
        away
        disconnected
        role
        avatar
        color
        presenter
        clientType
        raiseHand
        isModerator
        reactionEmoji
      }
      voice {
        floor
        lastFloorTime
        joined
        listenOnly
        userId
        deafened
      }
    }
  }
`;

// Bots without cameras do not have grid avatars. Count camera users once, even
// when they share several cameras, using the permitted camera relationship.
export const GRID_USERS_COUNT_SUBSCRIPTION = gql`
  subscription GridUsersCount {
    user_aggregate(where: {
      _or: [
        { bot: { _eq: false } },
        { cameras_aggregate: { count: { predicate: { _gt: 0 } } } },
      ],
    }) {
      aggregate {
        count
      }
    }
  }
`;

// Grid shows users who aren't displayed as a video tile for the current user.
// Camera-sharers are excluded (isSharingCamera = camerasCount > 0). When the user can
// only see moderator cameras (webcamsOnlyForModerator + locked), non-moderators are
// dropped too via $moderatorValues = [true]; otherwise [true, false] keeps everyone.
// NOTE: isSharingCamera is global and ignores per-viewer locks, so it is trusted only for
// moderators (their cameras reach everyone); non-moderator visibility is handled by role.
// The current user is intentionally NOT special-cased here (no per-user variable, so
// Hasura can still multiplex this subscription); self is re-added client-side instead.
export const GRID_USERS_SUBSCRIPTION = gql`
  subscription GridUsers($limit: Int!, $offset: Int!, $moderatorValues: [Boolean!]) {
    user(
      where: {
        bot:{ _eq: false },
        isSharingCamera: { _eq: false },
        isModerator: { _in: $moderatorValues },
      },
      limit: $limit,
      offset: $offset,
      order_by: [{ nameSortable: asc }, { userId: asc }],
    ) {
      meetingId
      name
      userId
      nameSortable
      pinned
      pinnedTime
      away
      disconnected
      role
      avatar
      color
      presenter
      clientType
      raiseHand
      isModerator
      reactionEmoji
      voice {
        joined
        listenOnly
        userId
      }
    }
  }
`;

// How many users GRID_USERS_SUBSCRIPTION can return, with the same filter.
export const GRID_AVATARS_COUNT_SUBSCRIPTION = gql`
  subscription GridAvatarsCount($moderatorValues: [Boolean!]) {
    user_aggregate(
      where: {
        bot:{ _eq: false },
        isSharingCamera: { _eq: false },
        isModerator: { _in: $moderatorValues },
      },
    ) {
      aggregate {
        count
      }
    }
  }
`;

// Audio-only shows users with floor time who aren't displayed as a video tile for the current user.
// Same camera-sharer/role filtering as GRID_USERS_SUBSCRIPTION (see note there).

// Keep the order_by as a list of single-key objects: Hasura does not preserve key
// order within a single order_by object, so a multi-key object form
// ({ lastFloorTime: desc, userId: asc }) can drop the lastFloorTime sort
// and fall back to userId (issue #25703).
export const AUDIO_ONLY_USERS_SUBSCRIPTION = gql`
  subscription AudioOnlyUsers($moderatorValues: [Boolean!]) {
    user(
      where: {
        bot: { _eq: false },
        isSharingCamera: { _eq: false },
        isModerator: { _in: $moderatorValues },
        lastFloorTime: { _neq: "0" },
      },
      order_by: [{ lastFloorTime: desc }, { userId: asc }],
    ) {
      meetingId
      name
      userId
      nameSortable
      pinned
      pinnedTime
      away
      disconnected
      role
      avatar
      color
      presenter
      clientType
      raiseHand
      isModerator
      reactionEmoji
      voice {
        floor
        lastFloorTime
        joined
        listenOnly
        userId
        deafened
      }
    }
  }
`;

export default {
  VIDEO_STREAMS_SUBSCRIPTION,
  GRID_USERS_COUNT_SUBSCRIPTION,
  GRID_USERS_SUBSCRIPTION,
  GRID_AVATARS_COUNT_SUBSCRIPTION,
  AUDIO_ONLY_USERS_SUBSCRIPTION,
};
