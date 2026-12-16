import { User as CurrentUser } from '/imports/ui/Types/user';
import { StreamSubscriptionData } from '/imports/ui/components/video-provider/types';

// VIDEO_STREAMS_SUBSCRIPTION is answered once for the whole meeting, so it never depends on who
// is asking: while a lock hides the viewers' cameras (or their voice state), it hides those of the
// current user too. They are taken from user_current, which is always per user.

export const projectOwnCameras = (user: Partial<CurrentUser>): Partial<CurrentUser> => (
  user.cameras?.length
    ? {
      userId: user.userId,
      name: user.name,
      nameSortable: user.nameSortable,
      pinned: user.pinned,
      away: user.away,
      role: user.role,
      avatar: user.avatar,
      color: user.color,
      presenter: user.presenter,
      clientType: user.clientType,
      raiseHand: user.raiseHand,
      isModerator: user.isModerator,
      reactionEmoji: user.reactionEmoji,
      cameras: user.cameras,
      voice: user.voice,
    }
    // Who shares no camera is not re-rendered by changes of their own user
    : { userId: user.userId }
);

export const mergeOwnCameras = (
  streams: StreamSubscriptionData[],
  currentUser: Partial<CurrentUser> | null | undefined,
  meetingId: string,
): StreamSubscriptionData[] => {
  if (!currentUser?.userId || !currentUser.cameras?.length) return streams;

  const { userId } = currentUser;
  const voice: StreamSubscriptionData['voice'] = currentUser.voice ? {
    userId,
    joined: currentUser.voice.joined ?? false,
    listenOnly: currentUser.voice.listenOnly ?? false,
    deafened: currentUser.voice.deafened ?? false,
    floor: currentUser.voice.floor ?? false,
    lastFloorTime: currentUser.voice.lastFloorTime ?? '0',
  } : undefined;

  const listedStreamIds = new Set(streams.map((s) => s.streamId));
  const hiddenOwnStreams = currentUser.cameras
    .filter(({ streamId }) => !listedStreamIds.has(streamId))
    .map(({ streamId }) => ({
      meetingId,
      streamId,
      user: {
        userId,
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
        reactionEmoji: currentUser.reactionEmoji ?? 'none',
      },
      voice,
    }));

  return [
    ...streams.map((s) => (s.user?.userId === userId && !s.voice ? { ...s, voice } : s)),
    ...hiddenOwnStreams,
  ];
};
