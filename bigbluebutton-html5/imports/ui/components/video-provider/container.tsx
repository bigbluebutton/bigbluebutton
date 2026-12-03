import React, {
  useCallback, useEffect, useMemo, useRef,
} from 'react';
import { useMutation, useReactiveVar } from '@apollo/client';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useMeetingSettings from '/imports/ui/core/local-states/useMeetingSettings';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import {
  useCurrentVideoPageIndex,
  useExitVideo,
  useInfo,
  useIsGridEnabled,
  useIsPaginationEnabled,
  useIsCamSharingLocked,
  useLockUser,
  useMyPageSize,
  useStopVideo,
  useVideoStreams,
} from './hooks';
import { CAMERA_BROADCAST_START } from './mutations';
import VideoProvider from './component';
import LiveKitCameraBridge from '/imports/ui/components/video-provider/livekit-camera-bridge/component';
import VideoService from './service';
import { Output } from '/imports/ui/components/layout/layoutTypes';
import { VideoItem } from './types';
import { debounce } from '/imports/utils/debounce';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import ConnectionStatus from '/imports/ui/core/graphql/singletons/connectionStatus';
import {
  useConnectingStream,
  setConnectingStream,
  setVideoState,
  useVideoState,
} from './state';
import { VIDEO_TYPES } from './enums';

interface VideoProviderContainerProps {
  focusedId: string;
  cameraDock: Output['cameraDock'];
  handleVideoFocus:(id: string) => void;
}

type MeetingProjectionArg = Parameters<NonNullable<Parameters<typeof useMeeting>[0]>>[0];
type CurrentUserProjectionArg = Parameters<NonNullable<Parameters<typeof useCurrentUser>[0]>>[0];

const projectMeetingForVideoProvider = (m: MeetingProjectionArg) => ({
  usersPolicies: m.usersPolicies
    ? { webcamsOnlyForModerator: m.usersPolicies.webcamsOnlyForModerator }
    : m.usersPolicies,
  cameraBridge: m.cameraBridge,
});

const projectCurrentUserForVideoProvider = (user: CurrentUserProjectionArg) => ({
  locked: user.locked,
  userId: user.userId,
});

const VideoProviderContainer: React.FC<VideoProviderContainerProps> = (props) => {
  const {
    cameraDock,
    focusedId,
    handleVideoFocus,
  } = props;
  const [cameraBroadcastStart] = useMutation(CAMERA_BROADCAST_START);
  const [meetingSettings] = useMeetingSettings();
  const connectingStream = useConnectingStream();

  const sendUserShareWebcam = useCallback(
    (cameraId: string) => cameraBroadcastStart({ variables: { cameraId, contentType: 'camera' } }),
    [cameraBroadcastStart],
  );

  const playStart = useCallback((cameraId: string) => {
    if (VideoService.isLocalStream(cameraId)) {
      sendUserShareWebcam(cameraId).then(() => {
        VideoService.joinedVideo();
      });
    }
  }, [sendUserShareWebcam]);

  const {
    debounceTime: CAMERA_QUALITY_THR_DEBOUNCE = 2500,
  } = meetingSettings.public.kurento.cameraQualityThresholds;

  // A fresh debounce instance per render (as before memoization) keeps the original
  // timing: each render's call applies 2.5 s later instead of being postponed by
  // later updates, and pending calls still run after unmount. Only the function
  // handed to VideoProvider is stable.
  const applyCameraProfileRef = useRef<typeof VideoService.applyCameraProfile | null>(null);
  applyCameraProfileRef.current = debounce(
    VideoService.applyCameraProfile,
    CAMERA_QUALITY_THR_DEBOUNCE,
    { leading: false, trailing: true },
  ) as typeof VideoService.applyCameraProfile;

  const applyCameraProfile = useCallback(
    (...args: Parameters<typeof VideoService.applyCameraProfile>) => {
      applyCameraProfileRef.current?.(...args);
    },
    [],
  );

  const { data: currentMeeting } = useMeeting(projectMeetingForVideoProvider);

  const { data: currentUser } = useCurrentUser(projectCurrentUserForVideoProvider);

  const currentUserId = currentUser?.userId ?? '';
  // @ts-ignore Untyped object
  const { viewParticipantsWebcams } = useSettings(SETTINGS.DATA_SAVING);

  const isClientConnected = useReactiveVar(ConnectionStatus.getConnectedStatusVar());

  const {
    streams,
    gridUsers,
    overflowCount,
    overflowUsers,
    totalNumberOfStreams,
    totalNumberOfOtherStreams,
  } = useVideoStreams();

  const webcamsOnlyForModerator = currentMeeting?.usersPolicies?.webcamsOnlyForModerator;
  const isCurrentUserLocked = currentUser?.locked;

  const usersVideo: VideoItem[] = useMemo(() => {
    let combined: VideoItem[] = streams;

    if (gridUsers.length > 0) {
      combined = combined.concat(gridUsers);
    }

    if (webcamsOnlyForModerator && isCurrentUserLocked) {
      combined = combined.filter(
        (uv) => (
          (
            (uv.type === VIDEO_TYPES.STREAM && uv.user.isModerator)
            || (uv.type === VIDEO_TYPES.GRID && uv.isModerator)
          )
          || uv.userId === currentUserId
        ),
      );
    }

    return combined;
  }, [streams, gridUsers, webcamsOnlyForModerator, isCurrentUserLocked, currentUserId]);

  const isUserLocked = useIsCamSharingLocked();
  const currentVideoPageIndex = useCurrentVideoPageIndex();
  const exitVideo = useExitVideo();
  const lockUser = useLockUser();
  const stopVideo = useStopVideo();
  const info = useInfo();
  const myPageSize = useMyPageSize();
  const { numberOfPages } = useVideoState();
  const isPaginationEnabled = useIsPaginationEnabled();
  const isGridEnabled = useIsGridEnabled();

  useEffect(() => {
    if (isPaginationEnabled) {
      const total = totalNumberOfOtherStreams ?? 0;
      const nOfPages = Math.ceil(total / myPageSize);

      if (nOfPages !== numberOfPages) {
        setVideoState({ numberOfPages: nOfPages });

        if (nOfPages === 0) {
          setVideoState({ currentVideoPageIndex: 0 });
        } else if (currentVideoPageIndex + 1 > nOfPages) {
          VideoService.getPreviousVideoPage();
        }
      }
    } else {
      setVideoState({
        numberOfPages: 0,
        currentVideoPageIndex: 0,
      });
    }
  }, [myPageSize, numberOfPages, totalNumberOfOtherStreams, isPaginationEnabled]);

  // Clean up local connecting stream state if the stream is connected
  useEffect(() => {
    if (!connectingStream) return;

    const streamIsConnected = streams && streams.some(
      (s) => s.type === VIDEO_TYPES.STREAM && s.stream === connectingStream.stream,
    );

    if (streamIsConnected) setConnectingStream(null);
  }, [streams, connectingStream]);

  if (!usersVideo.length && !isGridEnabled) return null;

  const providerProps = {
    cameraDock,
    focusedId,
    handleVideoFocus,
    isGridEnabled,
    isClientConnected,
    currentUserId,
    viewParticipantsWebcams,
    totalNumberOfStreams,
    overflowCount,
    overflowUsers,
    isUserLocked,
    currentVideoPageIndex,
    streams: usersVideo,
    info,
    playStart,
    exitVideo,
    lockUser,
    stopVideo,
    applyCameraProfile,
  };

  switch (currentMeeting?.cameraBridge) {
    case 'bbb-webrtc-sfu':
      return (
        // eslint-disable-next-line react/jsx-props-no-spreading
        <VideoProvider {...providerProps} />
      );
    case 'livekit':
    default:
      return (
        // eslint-disable-next-line react/jsx-props-no-spreading
        <LiveKitCameraBridge {...providerProps} />
      );
  }
};

export default React.memo(VideoProviderContainer);
