import {
  useCallback,
  useEffect,
  useRef,
} from 'react';
import {
  useReactiveVar,
  useMutation,
} from '@apollo/client';
import Auth from '/imports/ui/services/auth';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { partition } from '/imports/utils/array-utils';
import { USER_AGGREGATE_COUNT_SUBSCRIPTION, UsersCountSubscriptionResponse } from '/imports/ui/core/graphql/queries/users';
import {
  getSortingMethod,
  sortVideoStreams,
  sortPin,
} from '/imports/ui/components/video-provider/stream-sorting';
import {
  useVideoState,
  getConnectingStream,
  setVideoState,
  useConnectingStream,
  getVideoState,
  expectStreamStop,
} from '/imports/ui/components/video-provider/state';
import {
  GRID_USERS_SUBSCRIPTION,
  GRID_USERS_COUNT_SUBSCRIPTION,
  GRID_AVATARS_COUNT_SUBSCRIPTION,
  VIDEO_STREAMS_SUBSCRIPTION,
  AUDIO_ONLY_USERS_SUBSCRIPTION,
  AudioOnlyUsersResponse,
} from '/imports/ui/components/video-provider/queries';
import videoService from '/imports/ui/components/video-provider/service';
import planGridPages, { AvatarRange, avatarFetchRange, GridPagesInput } from '/imports/ui/components/video-provider/grid-pages';
import { useIsWebcamGridEnabled } from '/imports/ui/services/features';
import { CAMERA_BROADCAST_STOP } from '/imports/ui/components/video-provider/mutations';
import {
  GridItem,
  StreamItem,
  AudioOnlyStream,
  GridUsersResponse,
  StreamSubscriptionData,
} from '/imports/ui/components/video-provider/types';
import { DesktopPageSizes, MobilePageSizes } from '/imports/ui/Types/meetingClientSettings';
import logger from '/imports/startup/client/logger';
import useDeduplicatedSubscription from '/imports/ui/core/hooks/useDeduplicatedSubscription';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import { useStorageKey } from '/imports/ui/services/storage/hooks';
import ConnectionStatus from '/imports/ui/core/graphql/singletons/connectionStatus';
import { VIDEO_TYPES } from '/imports/ui/components/video-provider/enums';
import { layoutSelect } from '/imports/ui/components/layout/context';
import { Layout } from '/imports/ui/components/layout/layoutTypes';
import { LAYOUT_TYPE } from '/imports/ui/components/layout/enums';
import createUseSubscription, { useCreateUseSubscription } from '/imports/ui/core/hooks/createUseSubscription';
import { filterByMeetingId } from '/imports/ui/core/utils/subscriptionFilters';
import useUserMediaGroupStateStream from '/imports/ui/components/livekit/selective-subscription/mediaGroupStateStream';
import {
  MediaGroupParticipant,
  MediaType,
  PUBLIC_GROUP_IDS,
} from '/imports/ui/components/livekit/selective-subscription/types';

const useVideoStreamsSubscription = createUseSubscription(
  VIDEO_STREAMS_SUBSCRIPTION,
  {},
  true,
);

export const useStreams = () => {
  const { data: meeting } = useMeeting((m) => ({ meetingId: m.meetingId }));
  const { data, loading, errors } = useVideoStreamsSubscription();

  if (loading) return [];

  if (errors) {
    errors.forEach((error) => {
      logger.error({
        logCode: 'video_stream_sub_error',
        extraInfo: {
          errorMessage: error.message,
        },
      }, 'Video streams subscription failed.');
    });
  }

  const filteredStreams = meeting?.meetingId
    ? filterByMeetingId(
      data as StreamSubscriptionData[],
      meeting.meetingId,
      VIDEO_STREAMS_SUBSCRIPTION,
      (s) => ({ mismatchedUserId: s.user?.userId, mismatchedName: s.user?.name }),
    )
    : [];

  const mappedStreams = filteredStreams.map(({ streamId, user, voice }) => {
    if (!streamId) {
      logger.warn({
        logCode: 'missing_stream_id',
        extraInfo: {
          userId: user?.userId || '',
          role: user?.role || '',
          clientType: user?.clientType || '',
        },
      }, 'Stream entry has no streamId.');
    }

    return {
      stream: streamId ?? '',
      deviceId: streamId?.split?.('_')?.[3] ?? '',
      name: user?.name || '',
      nameSortable: user?.nameSortable || '',
      userId: user?.userId || '',
      user,
      floor: voice?.floor ?? false,
      lastFloorTime: voice?.lastFloorTime ?? '0',
      voice,
      type: VIDEO_TYPES.STREAM,
    };
  });

  return mappedStreams.length > 0 ? mappedStreams : [];
};

export const useStatus = () => {
  const { isConnected, isConnecting } = useVideoState();
  if (isConnecting) return 'videoConnecting';
  if (isConnected) return 'connected';
  return 'disconnected';
};

export const useDisableReason = () => {
  const videoLocked = useIsCamSharingLocked();
  const hasCapReached = useHasCapReached();
  const hasVideoStream = useHasVideoStream();
  const connected = useReactiveVar(ConnectionStatus.getConnectedStatusVar());
  const locks = {
    videoLocked,
    camCapReached: hasCapReached && !hasVideoStream,
    disconnected: !connected,
  };
  const locksKeys = Object.keys(locks);
  const disableReason = locksKeys
    .filter((i) => locks[i as keyof typeof locks])
    .shift();
  return disableReason;
};

export const useIsCamSharingLocked = () => {
  const disableCam = useDisableCam();
  const { data: currentUser } = useCurrentUser((u) => ({
    locked: u.locked,
    isModerator: u.isModerator,
  }));
  return !!currentUser?.locked && !currentUser.isModerator && disableCam;
};

// Mirrors the webcam visibility lock enforced in video-provider/container.tsx: when
// webcamsOnlyForModerator is on and the user is locked, only moderator cameras (and the
// user's own) are visible. Used to drop non-moderators from the grid/audio-only queries.
export const useCanOnlySeeModeratorCameras = () => {
  const { data: meeting } = useMeeting((m) => ({
    usersPolicies: m.usersPolicies,
  }));
  const { data: currentUser } = useCurrentUser((u) => ({ locked: u.locked }));
  return !!meeting?.usersPolicies?.webcamsOnlyForModerator && !!currentUser?.locked;
};

// Only the set of streams matters for a count: the projection drops the user
// and voice fields, so floor changes and reactions do not re-render its readers.
const projectStreamIdentity = (s: Partial<StreamSubscriptionData>) => ({
  meetingId: s.meetingId,
  streamId: s.streamId,
});

// undefined while loading, for callers that must not read loading as "no camera".
export const useLoadedVideoStreamsCount = (): number | undefined => {
  const { data: meeting } = useMeeting((m) => ({ meetingId: m.meetingId }));
  const { data, loading } = useVideoStreamsSubscription(projectStreamIdentity);

  if (loading || !meeting?.meetingId) return undefined;

  return filterByMeetingId(
    data as StreamSubscriptionData[],
    meeting.meetingId,
    VIDEO_STREAMS_SUBSCRIPTION,
  ).length;
};

export const useVideoStreamsCount = () => useLoadedVideoStreamsCount() ?? 0;

export const useLocalVideoStreamsCount = () => {
  const streams = useStreams();
  const localStreams = streams.filter((vs) => videoService.isLocalStream(vs.stream));

  return localStreams.length;
};

export const useInfo = () => {
  const { data } = useMeeting((m) => ({
    voiceSettings: m.voiceSettings,
  }));
  const voiceBridge = data?.voiceSettings ? data.voiceSettings.voiceConf : null;
  return {
    userId: Auth.userID as string,
    userName: Auth.fullname as string,
    meetingId: Auth.meetingID as string,
    sessionToken: Auth.sessionToken as string,
    voiceBridge,
  };
};

export const useHasCapReached = () => {
  const { data: meeting } = useMeeting((m) => ({
    meetingCameraCap: m.meetingCameraCap,
    usersPolicies: m.usersPolicies,
  }));
  const videoStreamsCount = useVideoStreamsCount();
  const localVideoStreamsCount = useLocalVideoStreamsCount();

  // If the meeting prop data is unreachable, force a safe return
  if (
    meeting?.usersPolicies === undefined
    || meeting?.meetingCameraCap === undefined
  ) return true;
  const { meetingCameraCap } = meeting;
  const { userCameraCap } = meeting.usersPolicies;

  const meetingCap = meetingCameraCap !== 0 && videoStreamsCount >= (meetingCameraCap as number);
  const userCap = userCameraCap !== 0 && localVideoStreamsCount >= userCameraCap;

  return meetingCap || userCap;
};

// Meeting-wide cap only, so it holds for a subject other than the local user;
// the per-user cap is implied by that subject having no stream yet.
export const useHasMeetingCameraCapReached = () => {
  const { data: meeting } = useMeeting((m) => ({
    meetingCameraCap: m.meetingCameraCap,
  }));
  const videoStreamsCount = useVideoStreamsCount();

  // If the meeting prop data is unreachable, force a safe return
  if (meeting?.meetingCameraCap === undefined) return true;
  const { meetingCameraCap } = meeting;

  return meetingCameraCap !== 0 && videoStreamsCount >= (meetingCameraCap as number);
};

export const useDisableCam = () => {
  const { data: meeting } = useMeeting((m) => ({
    lockSettings: m.lockSettings,
  }));
  return meeting?.lockSettings ? meeting?.lockSettings.disableCam : false;
};

const getCountData = () => {
  const { data: countData } = useDeduplicatedSubscription<UsersCountSubscriptionResponse>(
    USER_AGGREGATE_COUNT_SUBSCRIPTION,
  );
  return countData?.user_aggregate?.aggregate?.count || 0;
};

type PageSizes = DesktopPageSizes | MobilePageSizes;
type PaginationThreshold = {
  users: number,
  desktopPageSizes?: DesktopPageSizes,
  mobilePageSizes?: MobilePageSizes,
};

// The thresholds sorted by user count and the entry matching the meeting's user count, if any.
// Null when pagination thresholds are disabled.
const usePaginationThresholds = () => {
  const userCount = getCountData();
  const {
    enabled,
    thresholds,
  } = window.meetingClientSettings.public.kurento.paginationThresholds;

  if (!enabled || thresholds.length <= 0) return null;

  const sorted: PaginationThreshold[] = [...thresholds].sort((t1, t2) => t1.users - t2.users);
  const active = sorted.filter((threshold) => threshold.users <= userCount).pop();

  return { thresholds: sorted, active };
};

export const usePageSizeDictionary = (): PageSizes => {
  const {
    desktopPageSizes: DESKTOP_PAGE_SIZES,
    mobilePageSizes: MOBILE_PAGE_SIZES,
  } = window.meetingClientSettings.public.kurento.pagination;
  const active = usePaginationThresholds()?.active;

  // A threshold entry doesn't have to set every page size (e.g. mobile), so a
  // missing one falls back to the stock value.
  if (!videoService.isMobile) {
    return active?.desktopPageSizes || DESKTOP_PAGE_SIZES;
  }
  return active?.mobilePageSizes || MOBILE_PAGE_SIZES;
};

export const useMeetingTilesPerPage = () => {
  const { data } = useMeeting((m) => ({
    layout: m.layout,
  }));

  return data?.layout?.tilesPerPage ?? null;
};

// The Layout view slider goes up to the desktop grid size of this user's role. videoCap is how
// many cameras a viewer's page plays while a pagination threshold applies, 0 when none does.
export const useTilesPerPageRange = () => {
  const myRole = useMyRole();
  const {
    desktopPageSizes,
    desktopGridSizes,
  } = window.meetingClientSettings.public.kurento.pagination;
  const active = usePaginationThresholds()?.active;
  const gridSize = myRole === videoService.getRoleModerator()
    ? desktopGridSizes.moderator
    : desktopGridSizes.viewer;
  const videoCap = active ? ((active.desktopPageSizes || desktopPageSizes)?.viewer ?? 0) : 0;

  return { max: Math.max(gridSize, 1), videoCap };
};

export const useMyRole = () => {
  const { data } = useCurrentUser((u) => ({ role: u.role }));
  return data?.role;
};

// This user's camera page size for a meeting value (null while unset).
export const useCameraPageSizeFor = () => {
  const myRole = useMyRole();
  const pageSizes = usePageSizeDictionary();
  const paginationThresholds = usePaginationThresholds();
  const ROLE_MODERATOR = videoService.getRoleModerator();
  const ROLE_VIEWER = videoService.getRoleViewer();
  let size;
  switch (myRole) {
    case ROLE_MODERATOR:
      size = pageSizes?.moderator;
      break;
    case ROLE_VIEWER:
    default:
      size = pageSizes?.viewer;
  }

  const configuredSize = size ?? 0;
  return (meetingPageSize: number | null) => {
    if (!meetingPageSize) return configuredSize;
    // The meeting's size replaces the configured one, except on mobile and when a pagination
    // threshold applies: those sizes still cap it.
    const isCapped = videoService.isMobile || !!paginationThresholds?.active;
    return isCapped && configuredSize > 0
      ? Math.min(meetingPageSize, configuredSize)
      : meetingPageSize;
  };
};

export const useMyPageSize = () => {
  const meetingPageSize = useMeetingTilesPerPage();
  const actualSize = useCameraPageSizeFor()(meetingPageSize);

  useEffect(() => {
    setVideoState({ pageSize: actualSize });
  }, [actualSize]);

  return actualSize;
};

export const useIsPaginationToggleAllowed = () => {
  const { data: currentUser } = useCurrentUser((u) => ({ isModerator: u.isModerator }));
  const {
    paginationToggleEnabled,
    paginationToggleModeratorOnly,
  } = window.meetingClientSettings.public.kurento.pagination;

  if (!paginationToggleEnabled) return false;

  return !paginationToggleModeratorOnly || !!currentUser?.isModerator;
};

export const useIsPaginationEnabled = () => {
  const myPageSize = useMyPageSize();
  const isToggleAllowed = useIsPaginationToggleAllowed();
  const { paginationEnabled } = useSettings(SETTINGS.APPLICATION) as { paginationEnabled?: boolean };
  // A user without the toggle can't change a value stored while they had it
  // (e.g. before being demoted), so the configured default applies instead.
  const {
    paginationEnabled: defaultPaginationEnabled,
  } = window.meetingClientSettings.public.app.defaultSettings.application;
  const enabled = isToggleAllowed ? paginationEnabled : defaultPaginationEnabled;
  const isGridEnabled = useIsGridEnabled();
  // The grid pages through every user, whatever the camera page size.
  const isEnabled = !!enabled && (isGridEnabled || myPageSize > 0);

  useEffect(() => {
    setVideoState({ paginationEnabled: isEnabled });
  }, [isEnabled]);

  return isEnabled;
};

const OVERFLOW_TILE_PREVIEW_LIMIT = 3;

// Grid rows with the range and the list they were fetched for.
interface FetchedRows extends AvatarRange {
  data: GridUsersResponse;
  moderatorOnly: boolean;
}

export const useGridUsers = (
  visibleStreamCount: number,
  visibleUserCount: number,
  page: AvatarRange | null = null,
) => {
  const gridSize = useGridSize();
  const blockSize = useGridBlockSize();
  const isGridEnabled = useIsGridEnabled();
  // Only the overflow tile reads it, and a page has none.
  const { data: countData } = useDeduplicatedSubscription<UsersCountSubscriptionResponse>(
    GRID_USERS_COUNT_SUBSCRIPTION,
    { skip: !isGridEnabled || !!page },
  );
  const userCount = countData?.user_aggregate?.aggregate?.count ?? 0;
  const canOnlySeeModeratorCameras = useCanOnlySeeModeratorCameras();
  const gridItems = useRef<GridItem[]>([]);
  const overflowCount = useRef<number>(0);
  const overflowUsers = useRef<GridItem[]>([]);

  const { data: meeting } = useMeeting((m) => ({
    meetingId: m.meetingId,
  }));

  // Used to re-inject the current user into the grid when the moderator-only filter drops
  // them (see below). Their own record is already subscribed, so this is free.
  const { data: currentUser } = useCurrentUser((u) => ({
    userId: u.userId,
    name: u.name,
    nameSortable: u.nameSortable,
    pinned: u.pinned,
    away: u.away,
    role: u.role,
    avatar: u.avatar,
    color: u.color,
    presenter: u.presenter,
    clientType: u.clientType,
    raiseHand: u.raiseHand,
    isModerator: u.isModerator,
    reactionEmoji: u.reactionEmoji,
    cameras: u.cameras,
    voice: u.voice,
    bot: u.bot,
  }));

  const baseGridUserLimit = Math.max(gridSize - visibleStreamCount, 0);
  const hasOverflow = userCount > gridSize;
  // A page fetches whole blocks around its avatars. The current user, re-added below, shifts
  // the moderator-only list by one, so that list is fetched from its first row.
  const fetchRange = page
    ? avatarFetchRange(page, blockSize, canOnlySeeModeratorCameras)
    : { offset: 0, limit: baseGridUserLimit + (hasOverflow ? OVERFLOW_TILE_PREVIEW_LIMIT : 0) };

  const {
    data: gridData,
    error: gridError,
    loading: gridLoading,
  } = useDeduplicatedSubscription<GridUsersResponse>(
    GRID_USERS_SUBSCRIPTION,
    {
      // When the user can only see moderator cameras, drop non-moderators ([true]);
      // otherwise keep everyone ([true, false]). The current user is re-added client-side
      // below (the query can't reference it without breaking Hasura multiplexing).
      variables: {
        limit: fetchRange.limit,
        offset: fetchRange.offset,
        moderatorValues: canOnlySeeModeratorCameras ? [true] : [true, false],
      },
      skip: !isGridEnabled,
    },
    true,
  );

  // Right after the range changes, the subscription still returns the previous rows, and
  // returns none while the new ones load: keep the latest with what they were fetched for.
  const rows = useRef<FetchedRows | null>(null);
  if (gridData && gridData !== rows.current?.data) {
    rows.current = { data: gridData, ...fetchRange, moderatorOnly: canOnlySeeModeratorCameras };
  }

  if (!isGridEnabled) {
    rows.current = null;
    gridItems.current = [];
    overflowCount.current = 0;
    overflowUsers.current = [];
    return {
      gridUsers: gridItems.current,
      overflowCount: overflowCount.current,
      overflowUsers: overflowUsers.current,
      pageLoading: false,
    };
  }

  if (gridError) {
    logger.error({
      logCode: 'grid_users_sub_error',
      extraInfo: {
        errorName: gridError.name,
        errorMessage: gridError.message,
      },
    }, 'Grid users subscription failed.');
  }

  // The fetched users as grid items. Fewer rows than fetchedLimit end the list, so the current
  // user, re-added below, may go after them; the non-paged grid passes Infinity to always add them.
  const toGridItems = (data: GridUsersResponse, meetingId: string, fetchedLimit: number) => {
    const filteredUsers = filterByMeetingId(
      data.user,
      meetingId,
      GRID_USERS_SUBSCRIPTION,
      (u) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
    );
    const newGridUsers: GridItem[] = filteredUsers.map((user) => ({
      ...user,
      type: VIDEO_TYPES.GRID,
    }));

    // The moderator-only grid filter (webcamsOnlyForModerator + locked) drops the current
    // user too, since they're a non-moderator. We will re-add current user.
    if (
      canOnlySeeModeratorCameras
      && currentUser?.userId
      && !currentUser.bot
      && !currentUser.isModerator
      && (currentUser.cameras?.length ?? 0) === 0
      && !newGridUsers.some((u) => u.userId === currentUser.userId)
    ) {
      const selfGridUser: GridItem = {
        userId: currentUser.userId,
        name: currentUser.name ?? '',
        nameSortable: currentUser.nameSortable ?? '',
        pinned: currentUser.pinned ?? false,
        pinnedTime: null,
        away: currentUser.away ?? false,
        disconnected: false,
        role: currentUser.role ?? '',
        avatar: currentUser.avatar ?? '',
        color: currentUser.color ?? '',
        presenter: currentUser.presenter ?? false,
        clientType: currentUser.clientType ?? '',
        raiseHand: currentUser.raiseHand ?? false,
        isModerator: currentUser.isModerator ?? false,
        reactionEmoji: currentUser.reactionEmoji ?? '',
        voice: {
          joined: currentUser.voice?.joined ?? false,
          listenOnly: currentUser.voice?.listenOnly ?? false,
          userId: currentUser.userId,
        },
        type: VIDEO_TYPES.GRID,
      };

      // Insert the current user at the position the query's ordering (nameSortable, then
      // userId) would have placed them, instead of appending last.
      const insertAt = newGridUsers.findIndex((u) => (
        u.nameSortable.localeCompare(selfGridUser.nameSortable) > 0
        || (u.nameSortable === selfGridUser.nameSortable
          && u.userId.localeCompare(selfGridUser.userId) > 0)
      ));
      if (insertAt === -1) {
        // Past the end of full rows, the user belongs to later ones.
        if (newGridUsers.length < fetchedLimit) newGridUsers.push(selfGridUser);
      } else {
        newGridUsers.splice(insertAt, 0, selfGridUser);
      }
    }

    return newGridUsers;
  };

  if (page) {
    // Every user has a page, so there is no overflow tile. The page shows the part of its
    // avatars that the latest rows cover, and waits for the rest.
    const fetched = rows.current;
    let complete = page.limit === 0;
    gridItems.current = [];
    if (fetched && meeting?.meetingId
      && fetched.moderatorOnly === canOnlySeeModeratorCameras && fetched.offset <= page.offset) {
      const start = page.offset - fetched.offset;
      gridItems.current = toGridItems(fetched.data, meeting.meetingId, fetched.limit)
        .slice(start, start + page.limit);
      complete ||= fetched.offset + fetched.limit >= page.offset + page.limit;
    }
    overflowUsers.current = [];
    overflowCount.current = 0;
    return {
      gridUsers: gridItems.current,
      overflowCount: overflowCount.current,
      overflowUsers: overflowUsers.current,
      // A failed subscription brings no more rows: show what is there, without empty cells.
      pageLoading: !complete && !gridError,
    };
  }

  // Without pages: the first avatars, and the overflow tile for everyone else. While new
  // rows load, the previous ones stay.
  if (!gridLoading) {
    if (gridData && meeting?.meetingId) {
      const newGridUsers = toGridItems(gridData, meeting.meetingId, Infinity);
      // The grid page shows at most baseGridUserLimit avatar users. When there is
      // overflow we over-fetch a few extra users (OVERFLOW_TILE_PREVIEW_LIMIT) purely
      // to preview their avatars inside the overflow tile — those extras must not
      // land in the grid itself, so keep the grid slice and the preview slice apart.
      gridItems.current = newGridUsers.slice(0, baseGridUserLimit);
      // The tile replaces the last grid avatar, so preview that user too
      overflowUsers.current = newGridUsers.slice(Math.max(gridItems.current.length - 1, 0));

      // Hidden users = grid participants not visible on this page. Count in USERS, not
      // stream tiles as a user with several cameras holds several tiles. The
      // overflow tile replaces the last avatar when avatars exist (+1: the
      // replaced user joins the count); on a full-camera page it takes a new
      // slot instead and replaces no one.
      const hidden = Math.max(userCount - visibleUserCount - gridItems.current.length, 0);
      const replacedAvatar = gridItems.current.length > 0 ? 1 : 0;
      overflowCount.current = hidden > 0 ? hidden + replacedAvatar : 0;
    } else {
      gridItems.current = [];
      overflowUsers.current = [];
      overflowCount.current = 0;
    }
  }

  return {
    gridUsers: gridItems.current,
    overflowCount: overflowCount.current,
    overflowUsers: overflowUsers.current,
    pageLoading: false,
  };
};

export const useSharedDevices = () => {
  const streams = useStreams();
  const devices = streams
    .filter((s) => videoService.isLocalStream(s.stream))
    .map((vs) => vs.deviceId);

  return devices;
};

export const useNumberOfPages = () => {
  const { numberOfPages } = useVideoState();
  return numberOfPages;
};

export const useCurrentVideoPageIndex = () => {
  const { currentVideoPageIndex } = useVideoState();
  return currentVideoPageIndex;
};

export const useGridSize = () => {
  let size;
  const myRole = useMyRole();
  const ROLE_MODERATOR = videoService.getRoleModerator();
  const ROLE_VIEWER = videoService.getRoleViewer();
  const {
    desktopGridSizes: DESKTOP_GRID_SIZES,
    mobileGridSizes: MOBILE_GRID_SIZES,
  } = window.meetingClientSettings.public.kurento.pagination;

  const gridSizes = !videoService.isMobile
    ? DESKTOP_GRID_SIZES
    : MOBILE_GRID_SIZES;

  switch (myRole) {
    case ROLE_MODERATOR:
      size = gridSizes.moderator;
      break;
    case ROLE_VIEWER:
    default:
      size = gridSizes.viewer;
  }

  return size;
};

// Tiles a grid page holds: the meeting's value, or the grid size while it has none.
export const useTilesPerPage = () => {
  const gridSize = useGridSize();
  const meetingValue = useMeetingTilesPerPage();
  return meetingValue ? Math.min(meetingValue, gridSize) : gridSize;
};

// Rows in a block of the paged grid's avatar query: the most tiles a page can hold on this kind
// of device (see useTilesPerPage). Clients that derive the same size share the query.
export const useGridBlockSize = () => {
  const meetingValue = useMeetingTilesPerPage();
  const { desktopGridSizes, mobileGridSizes } = window.meetingClientSettings.public.kurento.pagination;
  const gridSizes = videoService.isMobile ? mobileGridSizes : desktopGridSizes;
  const largest = Math.max(gridSizes.moderator, gridSizes.viewer);
  return meetingValue ? Math.min(meetingValue, largest) : largest;
};

// The users without a camera that the grid can show this user, the user included.
export const useGridAvatarCount = (isSkipped = false) => {
  const isGridEnabled = useIsGridEnabled();
  const canOnlySeeModeratorCameras = useCanOnlySeeModeratorCameras();
  const { data: currentUser } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
    bot: u.bot,
    cameras: u.cameras,
  }));
  const { data } = useDeduplicatedSubscription<UsersCountSubscriptionResponse>(
    GRID_AVATARS_COUNT_SUBSCRIPTION,
    {
      variables: { moderatorValues: canOnlySeeModeratorCameras ? [true] : [true, false] },
      skip: !isGridEnabled || isSkipped,
    },
  );
  const count = data?.user_aggregate?.aggregate?.count ?? 0;
  // useGridUsers re-adds such a user to the moderator-only list.
  const isReAdded = canOnlySeeModeratorCameras
    && !!currentUser
    && !currentUser.bot
    && !currentUser.isModerator
    && (currentUser.cameras?.length ?? 0) === 0;
  return count + (isReAdded ? 1 : 0);
};

export const useHideUsersWithoutCamera = () => {
  const { data } = useMeeting((m) => ({
    layout: m.layout,
  }));

  return !!data?.layout?.hideUsersWithoutCamera;
};

export const useIsGridEnabled = () => {
  const isGridLayout = useStorageKey('isGridEnabled');
  const isWebcamGridEnabled = useIsWebcamGridEnabled();
  const hideUsersWithoutCamera = useHideUsersWithoutCamera();

  return !!isGridLayout && isWebcamGridEnabled && !hideUsersWithoutCamera;
};

export const useAudioOnlyUsers = (): AudioOnlyStream[] => {
  const { data: meeting } = useMeeting((m) => ({ meetingId: m.meetingId }));
  const canOnlySeeModeratorCameras = useCanOnlySeeModeratorCameras();
  const hideUsersWithoutCamera = useHideUsersWithoutCamera();
  const layoutType = layoutSelect((i: Layout) => i.layoutType);
  const {
    showAudioOnlyOnFirstPage,
  } = window.meetingClientSettings.public.kurento.cameraSortingModes;

  const isUnifiedLayout = layoutType === LAYOUT_TYPE.UNIFIED_LAYOUT;
  // Gate on the layout, not isGridEnabled: audio-only tiles must still appear alongside a real
  // webcam over an open presentation in the unified layout (issues #25235/#25359).
  const showAudioOnlyTiles = showAudioOnlyOnFirstPage && isUnifiedLayout && !hideUsersWithoutCamera;

  // When the user can only see moderator cameras, drop non-moderators ([true]); otherwise
  // keep everyone ([true, false]).
  const useAudioOnlySubscription = useCreateUseSubscription(
    AUDIO_ONLY_USERS_SUBSCRIPTION,
    { moderatorValues: canOnlySeeModeratorCameras ? [true] : [true, false] },
    true,
  );
  // Skipped when the tiles aren't shown, so the client doesn't receive a result it discards.
  const { data, loading, errors } = useAudioOnlySubscription((u) => u, !showAudioOnlyTiles);

  if (!showAudioOnlyTiles) return [];
  if (loading) return [];

  if (errors) {
    errors.forEach((error) => {
      logger.error({
        logCode: 'audio_only_users_sub_error',
        extraInfo: {
          errorMessage: error.message,
        },
      }, 'Audio-only users subscription failed.');
    });
  }

  const filteredUsers = meeting?.meetingId
    ? filterByMeetingId(
      data as AudioOnlyUsersResponse['user'],
      meeting.meetingId,
      AUDIO_ONLY_USERS_SUBSCRIPTION,
      (u) => ({ mismatchedUserId: u.userId, mismatchedName: u.name }),
    )
    : [];

  const mappedAudioStreams: AudioOnlyStream[] = filteredUsers
    .filter((u) => u.voice && u.voice.joined && !u.voice.listenOnly)
    .map((user) => ({
      stream: `audio-only-${user.userId}`,
      name: user.name || '',
      nameSortable: user.nameSortable || '',
      userId: user.userId || '',
      user,
      floor: user.voice?.floor ?? false,
      lastFloorTime: user.voice?.lastFloorTime ?? '0',
      voice: user.voice!,
      type: VIDEO_TYPES.AUDIO_ONLY,
    }));

  return mappedAudioStreams;
};

const useVideoSenders = () => {
  const { data, error } = useUserMediaGroupStateStream();

  if (error) {
    logger.error({
      logCode: 'video_provider_media_group_sub_error',
      extraInfo: {
        errorMessage: error.message,
        mediaType: MediaType.CAMERA,
      },
    }, `VideoProvider: ${MediaType.CAMERA} group participants subscription failed.`);
  }

  const mediaGroupParticipants = (data as MediaGroupParticipant[] || []).filter(
    (mgp) => mgp.mediaType === MediaType.CAMERA,
  );

  // Groups where I am a receiver - I see the union of senders from all of these
  const myInboundGroupIds = mediaGroupParticipants.filter(
    (mgp) => mgp.userId === Auth.userID && mgp.receiver === true,
  ).map((mgp) => mgp.groupId);

  const inAnyGroup = myInboundGroupIds.length > 0;

  // No explicit group membership = treat as public receiver.
  // Public receivers receive from: groupless senders + public group senders.
  // Exclude only senders in non-public mediaGroupParticipants.
  if (!inAnyGroup) {
    const senderIdsInPublicGroup = new Set(mediaGroupParticipants
      .filter((mgp) => mgp.sender === true && mgp.active
        && mgp.groupId === PUBLIC_GROUP_IDS[MediaType.CAMERA])
      .map((mgp) => mgp.userId));
    const senderIdsInNonPublicGroups = new Set(mediaGroupParticipants
      .filter((mgp) => mgp.sender === true && mgp.active
        && mgp.groupId !== PUBLIC_GROUP_IDS[MediaType.CAMERA])
      .map((mgp) => mgp.userId));
    // Exclude only senders who are active in non-public groups but NOT in the public group.
    // Users concurrently sending in both public and non-public groups should still be
    // visible to public receivers.
    const senderIdsOnlyInNonPublic = new Set(
      [...senderIdsInNonPublicGroups].filter((id) => !senderIdsInPublicGroup.has(id)),
    );

    return { senderIds: null, senderIdsInGroups: senderIdsOnlyInNonPublic, inAnyGroup: false };
  }

  // Union of senders from all mediaGroupParticipants where I am a receiver (public + explicit groups)
  const senderIds = new Set(mediaGroupParticipants
    .filter((mgp) => myInboundGroupIds.includes(mgp.groupId))
    .filter((participant) => participant.sender === true && participant.active)
    .map((participant) => participant.userId));

  return { senderIds, senderIdsInGroups: null, inAnyGroup: true };
};

// Paginates `others` (camera streams) and reserves first-page slots for audio-only
// tiles (camera-less users that hold the audio floor). Shared by both pagination modes
// so attendees and moderators surface audio-only tiles consistently (issue 25242).
// `reservedCount` is the number of always-on-page privileged streams (pinned + local
// cameras), which is 0 when streams are paginated equally (!partitionPrivilegedStreams).
const reserveAudioOnlyTiles = ({
  others,
  sortingMethod,
  moderatorFirst,
  audioOnlyUsers,
  excludeStreams,
  pageSize,
  currentVideoPageIndex,
  chunkIndex,
  maxAudioOnlyUsers,
  showAudioOnlyOnFirstPage,
  reservedCount,
}: {
  others: StreamItem[];
  sortingMethod: string;
  moderatorFirst: boolean;
  audioOnlyUsers: AudioOnlyStream[];
  excludeStreams: StreamItem[];
  pageSize: number;
  currentVideoPageIndex: number;
  chunkIndex: number;
  maxAudioOnlyUsers: number;
  showAudioOnlyOnFirstPage: boolean;
  reservedCount: number;
}): { paginatedStreams: StreamItem[]; audioOnlyStreams: StreamItem[]; totalNumberOfOtherStreams: number } => {
  const availableSlots = Math.max(0, pageSize - reservedCount);
  const uniqueAudioOnly = (showAudioOnlyOnFirstPage && audioOnlyUsers.length > 0)
    ? audioOnlyUsers.filter((audioUser) => !excludeStreams.find((s) => s.userId === audioUser.userId))
    : [];
  // Caps maxAudioOnlyUsers below its configured value on a small page: the two slots
  // of a mobile page hold one audio-only tile, not two.
  const cameraSlotFloor = reservedCount === 0 && others.length > 0 ? 1 : 0;
  const audioOnlySlots = Math.max(0, Math.min(availableSlots - cameraSlotFloor, maxAudioOnlyUsers));
  const audioOnlySlotsUsedOnPage1 = uniqueAudioOnly.length > 0
    ? Math.min(uniqueAudioOnly.length, audioOnlySlots)
    : 0;

  let totalNumberOfOtherStreams: number;
  if (audioOnlySlotsUsedOnPage1 > 0 && reservedCount > 0) {
    // Privileged streams occupy slots on every page, so audio-only tiles on page 1 push
    // remote cameras to later pages — size the page count accordingly.
    const othersOnPage0 = Math.max(0, pageSize - reservedCount - audioOnlySlotsUsedOnPage1);
    const remainingOthers = Math.max(0, others.length - othersOnPage0);
    const additionalPages = remainingOthers > 0 ? Math.ceil(remainingOthers / pageSize) : 0;
    totalNumberOfOtherStreams = (1 + additionalPages) * pageSize;
  } else {
    totalNumberOfOtherStreams = others.length + audioOnlySlotsUsedOnPage1;
  }

  // Page 1 reserves slots for the audio-only tiles, so later pages start after the
  // remote cameras already shown on the first page.
  const effectiveChunkIndex = currentVideoPageIndex > 0 && audioOnlySlotsUsedOnPage1 > 0
    ? Math.max(0, pageSize - reservedCount - audioOnlySlotsUsedOnPage1) + (currentVideoPageIndex - 1) * pageSize
    : chunkIndex;

  let paginatedStreams = sortVideoStreams(others, sortingMethod, moderatorFirst)
    .slice(effectiveChunkIndex, effectiveChunkIndex + pageSize);

  let audioOnlyStreams: StreamItem[] = [];
  if (currentVideoPageIndex === 0 && audioOnlySlotsUsedOnPage1 > 0) {
    const audioOnlyToAdd = uniqueAudioOnly.slice(0, audioOnlySlotsUsedOnPage1);
    if (paginatedStreams.length + audioOnlyToAdd.length > availableSlots) {
      paginatedStreams = paginatedStreams.slice(0, Math.max(0, availableSlots - audioOnlyToAdd.length));
    }
    audioOnlyStreams = audioOnlyToAdd;
  }

  return { paginatedStreams, audioOnlyStreams, totalNumberOfOtherStreams };
};

export const useVideoStreams = () => {
  const { viewParticipantsWebcams } = useSettings(SETTINGS.DATA_SAVING) as { viewParticipantsWebcams?: boolean };
  const { currentVideoPageIndex, numberOfPages } = useVideoState();
  const { data: currentUser } = useCurrentUser((u) => ({ isModerator: u.isModerator }));
  // Viewers should see pinned moderators ahead of pinned non-moderators; moderators keep
  // a purely pinnedTime-based order.
  const moderatorFirst = !currentUser?.isModerator;
  const videoStreams = useStreams();
  const connectingStream = useConnectingStream(videoStreams);
  const audioOnlyUsers = useAudioOnlyUsers();
  const myPageSize = useMyPageSize();
  const isPaginationEnabled = useIsPaginationEnabled();
  const isGridEnabled = useIsGridEnabled();
  const tilesPerPage = useTilesPerPage();
  const isGridPaging = isPaginationEnabled && isGridEnabled;
  const gridAvatarCount = useGridAvatarCount(!isGridPaging);
  const { senderIds, senderIdsInGroups, inAnyGroup } = useVideoSenders();
  let streams: StreamItem[] = [...videoStreams];
  let totalNumberOfOtherStreams: number | undefined;
  let gridPage: AvatarRange | null = null;
  let gridPageCount: number | undefined;
  let gridPagesInput: Omit<GridPagesInput, 'tilesPerPage' | 'cameraCap'> | null = null;
  // Own and pinned cameras on every page of camera paging.
  let pagedPrivilegedCount = 0;

  const layoutType = layoutSelect((i: Layout) => i.layoutType);
  const isUnifiedLayout = layoutType === LAYOUT_TYPE.UNIFIED_LAYOUT;
  const {
    paginationSorting: PAGINATION_SORTING,
    defaultSorting: DEFAULT_SORTING,
    showAudioOnlyOnFirstPage: showAudioOnlyOnFirstPageSetting,
    maxAudioOnlyUsers: maxAudioOnlyUsersSetting,
    partitionPrivilegedStreams,
  } = window.meetingClientSettings.public.kurento.cameraSortingModes;

  const showAudioOnlyOnFirstPage = showAudioOnlyOnFirstPageSetting && isUnifiedLayout;
  const maxAudioOnlyUsers = isUnifiedLayout ? maxAudioOnlyUsersSetting : 0;

  if (connectingStream) streams.push(connectingStream);

  if (!viewParticipantsWebcams) {
    streams = streams.filter((vs) => videoService.isLocalStream(vs.stream));
  } else if (inAnyGroup) {
    streams = streams.filter((vs) => videoService.isLocalStream(vs.stream)
      || (senderIds?.has(vs.userId)));
  } else if (senderIdsInGroups) {
    streams = streams.filter((vs) => videoService.isLocalStream(vs.stream)
      || !senderIdsInGroups.has(vs.userId));
  }

  // Snapshot of all streams the viewer may see, before pagination trims to the current
  // page — used to recover off-page webcam users for the overflow preview below.
  const allowedStreams = [...streams];

  if (isGridPaging) {
    const [privileged, others] = partitionPrivilegedStreams
      ? partition(
        streams,
        (vs: StreamItem) => videoService.isLocalStream(vs.stream)
          || (vs.type === VIDEO_TYPES.STREAM && vs.user?.pinned),
      )
      : [[] as StreamItem[], streams];
    const [pin, mine] = partition(
      privileged,
      (vs: StreamItem) => vs.type === VIDEO_TYPES.STREAM && vs.user?.pinned,
    );
    pin.sort((a, b) => sortPin(a, b, moderatorFirst));
    const uniqueAudioOnly = showAudioOnlyOnFirstPage
      ? audioOnlyUsers.filter((audioUser) => !streams.find((s) => s.userId === audioUser.userId))
      : [];

    gridPagesInput = {
      privilegedCount: privileged.length,
      cameraCount: others.length,
      audioOnlyCount: uniqueAudioOnly.length,
      maxAudioOnly: maxAudioOnlyUsers,
      avatarCount: gridAvatarCount,
    };
    const plan = planGridPages({ ...gridPagesInput, tilesPerPage, cameraCap: myPageSize });
    // As in camera paging, the cameras follow who speaks only once they span pages.
    const sortingMethod = plan.cameraPageCount > 1 ? PAGINATION_SORTING : DEFAULT_SORTING;
    const sortingConfig = getSortingMethod(sortingMethod);
    const sortedOthers = sortVideoStreams(others, sortingMethod, moderatorFirst);
    const page = plan.pageAt(currentVideoPageIndex);
    const pageStreams = sortedOthers.slice(page.cameraStart, page.cameraStart + page.cameraCount);
    const audioOnlyStreams = uniqueAudioOnly.slice(0, page.audioOnlyCount);
    const localStreamsWithRenderFlag = others
      .filter((vs) => videoService.isLocalStream(vs.stream)
        && !pageStreams.find((ps) => ps.stream === vs.stream))
      .map((stream) => ({ ...stream, render: false }));

    streams = sortingConfig.localFirst
      ? [...pin, ...mine, ...pageStreams, ...audioOnlyStreams, ...localStreamsWithRenderFlag]
      : [...pin, ...pageStreams, ...mine, ...audioOnlyStreams, ...localStreamsWithRenderFlag];
    gridPage = { offset: page.avatarOffset, limit: page.avatarCount };
    gridPageCount = plan.pageCount;
  } else if (isPaginationEnabled) {
    const chunkIndex = currentVideoPageIndex * myPageSize;
    const sortingMethod = (numberOfPages > 1) ? PAGINATION_SORTING : DEFAULT_SORTING;
    const sortingConfig = getSortingMethod(sortingMethod);

    if (!partitionPrivilegedStreams) {
      // Paginate all streams equally — local/pinned cameras only appear on their own page.
      const { paginatedStreams, audioOnlyStreams, totalNumberOfOtherStreams: total } = reserveAudioOnlyTiles({
        others: streams,
        sortingMethod,
        moderatorFirst,
        audioOnlyUsers,
        excludeStreams: streams,
        pageSize: myPageSize,
        currentVideoPageIndex,
        chunkIndex,
        maxAudioOnlyUsers,
        showAudioOnlyOnFirstPage,
        reservedCount: 0,
      });
      totalNumberOfOtherStreams = total;

      // Keep local cameras that fell off the current page publishing (render: false).
      const localStreamsWithRenderFlag = streams
        .filter((vs) => videoService.isLocalStream(vs.stream)
          && !paginatedStreams.find((ps) => ps.stream === vs.stream))
        .map((stream) => ({ ...stream, render: false }));

      streams = [...paginatedStreams, ...audioOnlyStreams, ...localStreamsWithRenderFlag];
    } else {
      // Show pinned/local cameras on every page; paginate the remaining (other) streams.
      const [filtered, others] = partition(
        streams,
        (vs: StreamItem) => videoService.isLocalStream(vs.stream)
          || (vs.type === VIDEO_TYPES.STREAM && vs.user?.pinned),
      );
      const [pin, mine] = partition(
        filtered,
        (vs: StreamItem) => vs.type === VIDEO_TYPES.STREAM && vs.user?.pinned,
      );
      // partition keeps subscription order (userId asc); reorder pinned tiles (moderators first
      // for viewers, then most recently pinned).
      pin.sort((a, b) => sortPin(a, b, moderatorFirst));

      const { paginatedStreams, audioOnlyStreams, totalNumberOfOtherStreams: total } = reserveAudioOnlyTiles({
        others,
        sortingMethod,
        moderatorFirst,
        audioOnlyUsers,
        excludeStreams: streams,
        pageSize: myPageSize,
        currentVideoPageIndex,
        chunkIndex,
        maxAudioOnlyUsers,
        showAudioOnlyOnFirstPage,
        reservedCount: pin.length + mine.length,
      });
      totalNumberOfOtherStreams = total;
      pagedPrivilegedCount = pin.length + mine.length;

      if (sortingConfig.localFirst) {
        streams = [...pin, ...mine, ...paginatedStreams, ...audioOnlyStreams];
      } else {
        streams = [...pin, ...paginatedStreams, ...mine, ...audioOnlyStreams];
      }
    }
  } else {
    streams = sortVideoStreams(streams, DEFAULT_SORTING, moderatorFirst);

    // Add up to maxAudioOnlyUsers when pagination is disabled
    if (showAudioOnlyOnFirstPage && audioOnlyUsers.length > 0) {
      const uniqueAudioOnly = audioOnlyUsers.filter(
        (audioUser) => !streams.find((s) => s.userId === audioUser.userId),
      );

      if (uniqueAudioOnly.length > 0) {
        const audioOnlyToAdd = uniqueAudioOnly.slice(0, maxAudioOnlyUsers);
        streams = [...streams, ...audioOnlyToAdd];
      }
    }
  }

  // Off-page local cameras stay in the array with render: false. Count only
  // what actually renders on this page. Slots are tiles (stream count); the
  // hidden math is per-user (distinct userIds).
  const renderedStreams = streams.filter((s) => !('render' in s) || s.render !== false);
  const renderedUserIds = new Set(renderedStreams.map((s) => s.userId));
  const {
    gridUsers, overflowCount, overflowUsers, pageLoading,
  } = useGridUsers(
    renderedStreams.length,
    renderedUserIds.size,
    gridPage,
  );

  // GRID_USERS_SUBSCRIPTION excludes camera-sharers, so hidden webcam users never reach
  // `overflowUsers`. Recover them from allowedStreams (deduped by userId) as grid-shaped items.
  const seenPreviewUserId = new Set<string>();
  const hiddenCameraUsers: GridItem[] = [];
  allowedStreams.forEach((s) => {
    if (
      s.type !== VIDEO_TYPES.STREAM
      || renderedUserIds.has(s.userId)
      || seenPreviewUserId.has(s.userId)
    ) return;
    seenPreviewUserId.add(s.userId);
    hiddenCameraUsers.push({
      ...s.user,
      voice: {
        joined: s.voice?.joined ?? false,
        listenOnly: s.voice?.listenOnly ?? false,
        userId: s.userId,
      },
      type: VIDEO_TYPES.GRID,
    });
  });

  // Preview the first few hidden users' avatars: merge hidden grid + webcam users, order
  // them like the grid subscription (nameSortable, userId), and drop anyone already on-page.
  const overflowPreviewUsers = [...overflowUsers, ...hiddenCameraUsers]
    .filter((u) => !renderedUserIds.has(u.userId))
    .sort((a, b) => (
      a.nameSortable.localeCompare(b.nameSortable) || a.userId.localeCompare(b.userId)
    ))
    .slice(0, Math.min(overflowCount, OVERFLOW_TILE_PREVIEW_LIMIT));

  const cameraStreams = allowedStreams.filter((s) => s.type === VIDEO_TYPES.STREAM);
  let pageTotalKind: 'participants' | 'cameras' | null = null;
  let pageTotal = 0;
  if (isGridPaging) {
    pageTotalKind = 'participants';
    pageTotal = new Set(cameraStreams.map((s) => s.userId)).size + gridAvatarCount;
  } else if (isPaginationEnabled) {
    pageTotalKind = 'cameras';
    pageTotal = cameraStreams.length;
  }

  const pageGridUsers = gridUsers.filter((u) => !streams.find((s) => s.userId === u.userId));

  return {
    streams,
    gridUsers: pageGridUsers,
    overflowCount,
    overflowUsers: overflowPreviewUsers,
    totalNumberOfStreams: streams.length,
    totalNumberOfOtherStreams,
    gridPageCount,
    gridPagesInput,
    // Cells kept for this page's avatars while they load.
    pendingAvatarCount: pageLoading && gridPage
      ? Math.max(gridPage.limit - pageGridUsers.length, 0)
      : 0,
    pagedPrivilegedCount,
    pageTotalKind,
    pageTotal,
  };
};

export const useHasVideoStream = () => {
  const streams = useStreams();
  const connectingStream = useConnectingStream();
  return !!connectingStream || streams.some((s) => videoService.isLocalStream(s.stream));
};

// Returns the current user's own camera streams from the live VIDEO_STREAMS_SUBSCRIPTION.
// streamId is prefixed with `${userId}_${sessionUUID}`, so isLocalStream reproduces the
// old OWN_VIDEO_STREAMS_QUERY filter (userId _eq + streamId _like prefix). The streams are
// kept in a ref so the exit/stop callbacks stay stable while always reading the freshest
// list at call time — the subscription is live, so there is no cache staleness to bust.
const useOwnStreamsRef = () => {
  const streams = useStreams();
  const ownStreamsRef = useRef<string[]>([]);
  ownStreamsRef.current = streams
    .filter((s) => videoService.isLocalStream(s.stream))
    .map((s) => s.stream);
  return ownStreamsRef;
};

export const useExitVideo = (forceExit = false) => {
  const [cameraBroadcastStop] = useMutation(CAMERA_BROADCAST_STOP);
  const ownStreamsRef = useOwnStreamsRef();

  const exitVideo = useCallback(async (expected = true) => {
    const { isConnected } = getVideoState();

    if (isConnected || forceExit) {
      const sendUserUnshareWebcam = (cameraId: string) => {
        return cameraBroadcastStop({ variables: { cameraId } });
      };

      const results = ownStreamsRef.current.map((streamId) => {
        if (expected) expectStreamStop(streamId);

        return sendUserUnshareWebcam(streamId);
      });

      return Promise.all(results).then(() => {
        videoService.exitedVideo();
        return true;
      }).catch((e) => {
        logger.warn({
          logCode: 'exit_video_error',
          extraInfo: {
            errorMessage: e.message,
            errorStack: e.stack,
          },
        }, `Failed to exit video: ${e.message}`);
        return false;
      });
    }
    return true;
  }, [cameraBroadcastStop]);

  return exitVideo;
};

export const useViewersInWebcamCount = (): number => {
  const streams = useStreams();
  const ROLE_VIEWER = videoService.getRoleViewer();

  // Mirror the VIEWERS_IN_WEBCAM_COUNT aggregate: count camera streams whose
  // owner is a non-presenter viewer. Each stream maps to one user_camera row.
  return streams.filter(
    (s) => s.user?.role === ROLE_VIEWER && s.user?.presenter === false,
  ).length;
};

export const useLockUser = () => {
  const exitVideo = useExitVideo();
  return useCallback(() => {
    const { isConnected } = getVideoState();
    if (isConnected) {
      exitVideo();
    }
  }, [exitVideo]);
};

export const useStopVideo = () => {
  const [cameraBroadcastStop] = useMutation(CAMERA_BROADCAST_STOP);
  const ownStreamsRef = useOwnStreamsRef();

  return useCallback(async (cameraId?: string, expected = true) => {
    const streams = ownStreamsRef.current;
    const connectingStream = getConnectingStream();
    const hasTargetStream = streams.some((streamId) => streamId === cameraId);
    const hasOtherStream = streams.some((streamId) => streamId !== cameraId);

    if (hasTargetStream && cameraId) {
      if (expected) expectStreamStop(cameraId);
      cameraBroadcastStop({ variables: { cameraId } });
    }

    if (!hasOtherStream && !connectingStream) {
      videoService.exitedVideo();
    } else {
      videoService.stopConnectingStream();
    }
  }, [cameraBroadcastStop]);
};

export const useIsVideoPinEnabledForCurrentUser = (isModerator: boolean) => {
  const isPinEnabled = videoService.isPinEnabled();

  return !!(isModerator && isPinEnabled);
};
