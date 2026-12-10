import React, {
  useEffect,
  useRef,
  useCallback,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { toast } from 'react-toastify';
import {
  type LocalTrack,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type LocalTrackPublication,
  ConnectionState,
  RoomEvent,
  Track,
} from 'livekit-client';
import { useConnectionState, useTracks } from '@livekit/components-react';
import VideoService from '/imports/ui/components/video-provider/service';
import { getCameraPublishOptions } from './service';
import VideoListContainer from '/imports/ui/components/video-provider/video-list/container';
import logger from '/imports/startup/client/logger';
import { notifyStreamStateChange } from '/imports/ui/services/bbb-webrtc-sfu/stream-state-service';
import BBBVideoStream from '/imports/ui/services/webrtc-base/bbb-video-stream';
import { GridItem, VideoItem } from '/imports/ui/components/video-provider/types';
import { Output } from '/imports/ui/components/layout/layoutTypes';
import { VIDEO_TYPES } from '/imports/ui/components/video-provider/enums';
import {
  lkIsCameraSource,
  liveKitRoomRegistry,
} from '/imports/ui/services/livekit';
import useMeetingSettings from '/imports/ui/core/local-states/useMeetingSettings';
import { notify } from '/imports/ui/services/notification';
import {
  expectStreamStop,
  consumeExpectedStreamStop,
} from '/imports/ui/components/video-provider/state';

const intlClientErrors = defineMessages({
  permissionError: {
    id: 'app.video.permissionError',
    description: 'Webcam permission error',
  },
  iceConnectionStateError: {
    id: 'app.video.iceConnectionStateError',
    description: 'Ice connection state failed',
  },
  virtualBgGenericError: {
    id: 'app.video.virtualBackground.genericError',
    description: 'Failed to apply camera effect',
  },
  inactiveError: {
    id: 'app.video.inactiveError',
    description: 'Camera stopped unexpectedly',
  },
  mediaTimedOutError: {
    id: 'app.video.mediaTimedOutError',
    description: 'Camera stream was interrupted',
  },
});

const CAMERA_STOPPED_TOAST_ID = 'livekit-camera-stopped';
// Cameras that appear within this window subscribe in one batch, so the server
// renegotiates once for them; renders cannot hold a connect past the cap.
const CONNECT_COALESCE_MS = 150;
const CONNECT_MAX_WAIT_MS = 1000;
// A pending subscribe request is re-sent only after this long, in case it was lost.
const SUBSCRIBE_RETRY_MS = 5000;

const intlSFUErrors = defineMessages({
  2000: {
    id: 'app.sfu.mediaServerConnectionError2000',
    description: 'SFU connection to the media server',
  },
  2001: {
    id: 'app.sfu.mediaServerOffline2001',
    description: 'SFU is offline',
  },
});

interface LiveKitCameraBridgeProps {
  cameraDock: Output['cameraDock'];
  focusedId: string;
  handleVideoFocus: (id: string) => void;
  isGridEnabled: boolean;
  isClientConnected: boolean;
  isUserLocked: boolean;
  currentVideoPageIndex: number;
  streams: VideoItem[];
  playStart: (cameraId: string) => void;
  exitVideo: (expected?: boolean) => void;
  lockUser: () => void;
  stopVideo: (cameraId?: string, expected?: boolean) => void;
  overflowCount: number;
  overflowUsers: GridItem[];
  pendingAvatarCount: number;
}

interface LiveKitCameraBridgeRefs {
  connectingStreams: Record<string, boolean>;
  remoteTracks: Record<string, RemoteTrack<Track.Kind>>;
  localTracks: Record<string, LocalTrack<Track.Kind>>;
  localVideoStreams: Record<string, BBBVideoStream>;
  videoTags: Record<string, HTMLVideoElement>;
  publications: Map<string, RemoteTrackPublication | LocalTrackPublication>;
  subscriptions: Map<string, {
    track: RemoteTrack;
    publication: RemoteTrackPublication;
  }>;
}

const LiveKitCameraBridge: React.FC<LiveKitCameraBridgeProps> = ({
  cameraDock,
  focusedId,
  handleVideoFocus,
  isGridEnabled,
  isClientConnected,
  isUserLocked,
  currentVideoPageIndex,
  streams,
  playStart,
  exitVideo,
  lockUser,
  stopVideo,
  overflowCount,
  overflowUsers,
  pendingAvatarCount,
}) => {
  const intl = useIntl();
  const room = liveKitRoomRegistry.getPrimary();
  const connectionState = useConnectionState(room);
  const cameraTracks = useTracks([Track.Source.Camera], {
    room,
    onlySubscribed: false,
    updateOnlyOn: [
      RoomEvent.TrackPublished, RoomEvent.TrackUnpublished,
      RoomEvent.TrackSubscribed, RoomEvent.TrackUnsubscribed,
      RoomEvent.TrackSubscriptionStatusChanged, RoomEvent.TrackSubscriptionPermissionChanged,
      RoomEvent.TrackSubscriptionFailed,
      RoomEvent.ConnectionStateChanged,
    ],
  });
  const [meetingSettings] = useMeetingSettings();
  const watchedRemoteTracks = useRef(new WeakSet<MediaStreamTrack>());
  const bridgeRefs = useRef<LiveKitCameraBridgeRefs>({
    remoteTracks: {},
    localTracks: {},
    connectingStreams: {},
    localVideoStreams: {},
    videoTags: {},
    publications: new Map(),
    subscriptions: new Map(),
  });
  // This is a hacky way to break circular deps between some effects and callbacks - prlanzarin
  const streamsRef = useRef(streams);
  streamsRef.current = streams;

  const withSelectiveSubscription = meetingSettings.public.media?.livekit?.selectiveSubscription?.enabled ?? true;

  // Streams whose failures were already surfaced to the end user. Avoids trailing toasts.
  const announcedFailures = useRef(new Set<string>());
  // When each pending camera subscription was last requested, by track sid.
  const subscribeRequestedAt = useRef(new Map<string, number>());

  const handleStreamFailure = useCallback((error: Error, stream: string, isLocal: boolean) => {
    const { name: errorName, message: errorMessage } = error;
    const errorLocale = intlClientErrors[errorName as keyof typeof intlClientErrors]
      || intlClientErrors[errorMessage as keyof typeof intlClientErrors]
      || intlSFUErrors[error as unknown as keyof typeof intlSFUErrors];

    logger.error({
      logCode: 'livekit_camera_failure',
      extraInfo: {
        cameraId: stream,
        role: VideoService.getRole(isLocal),
        errorName: error.name,
        errorMessage: error.message,
        errorStack: error.stack,
      },
    }, `LiveKit: camera failure ${errorName} - ${errorMessage}`);

    if (isLocal) {
      if (errorLocale) announcedFailures.current.add(stream);

      stopStream(stream, false);

      if (errorLocale) VideoService.notify(intl.formatMessage(errorLocale));
    } else {
      const stillExists = streamsRef.current.some(
        (item) => item.type === VIDEO_TYPES.STREAM && item.stream === stream,
      );
      stopStream(stream, stillExists);
    }
  }, [intl]);

  const handleLocalStreamInactive = useCallback((stream: string) => {
    const track = bridgeRefs.current.localTracks[stream];
    const isLocal = VideoService.isLocalStream(stream);

    if (track == null || !isLocal) return;

    handleStreamFailure(
      new Error('inactiveError'),
      stream,
      isLocal,
    );
  }, [handleStreamFailure]);

  const stopStream = useCallback((stream: string, restarting = false) => {
    const isLocal = VideoService.isLocalStream(stream);
    const role = VideoService.getRole(isLocal);

    logger.info({
      logCode: 'livekit_camera_feed_stop_requested',
      extraInfo: { role, cameraId: stream, restarting },
    }, `LiveKit: camera stop requested. Role ${role}, restarting ${restarting}`);

    if (isLocal) {
      if (restarting) expectStreamStop(stream);

      stopVideo(stream, restarting);
    }

    destroyStream(stream);
  }, [stopVideo]);

  const unsubscribeFromRemotePub = (
    stream: string,
    publication: RemoteTrackPublication,
  ) => {
    const track = bridgeRefs.current.remoteTracks[stream];

    if (track) track.detach();
    if (publication?.isSubscribed && withSelectiveSubscription) {
      publication.setSubscribed(false);
    }
  };

  const destroyStream = (stream: string) => {
    const localStream = bridgeRefs.current.localVideoStreams[stream];
    const publication = bridgeRefs.current.publications.get(stream);
    const isLocal = VideoService.isLocalStream(stream);

    if (localStream) {
      if (typeof localStream.inactivationHandler === 'function') {
        localStream.removeListener('inactive', localStream.inactivationHandler);
      }

      localStream.stop();
    }

    if (isLocal) {
      const wasPublished = !!bridgeRefs.current.localTracks[stream];
      const alreadyAnnounced = announcedFailures.current.delete(stream);

      // Bubble up the unexpect camera stop to the end user
      if (wasPublished && !alreadyAnnounced && !consumeExpectedStreamStop(stream)) {
        logger.warn({
          logCode: 'livekit_camera_stopped_unexpectedly',
          extraInfo: { cameraId: stream },
        }, 'LiveKit: camera stopped without the user asking');
        notify(
          intl.formatMessage(intlClientErrors.mediaTimedOutError),
          'error',
          'video',
          { autoClose: false, toastId: CAMERA_STOPPED_TOAST_ID },
        );
      }

      const track = bridgeRefs.current.localTracks[stream];
      const localRoom = liveKitRoomRegistry.getPrimary();
      const { videoTrackPublications } = localRoom?.localParticipant ?? {};

      if (!videoTrackPublications || !track || !localRoom) return;

      videoTrackPublications.forEach((publication: LocalTrackPublication) => {
        if (lkIsCameraSource(publication) && publication.track && track.sid === publication.track.sid) {
          localRoom.localParticipant.unpublishTrack(publication.track)
            .then(() => {
              logger.debug({
                logCode: 'livekit_camera_unpublished',
                extraInfo: {
                  cameraId: stream,
                  trackName: publication.trackName,
                  trackSid: publication?.trackSid,
                },
              }, `LiveKit: camera unpublished - ${publication.trackSid}`);
            })
            .catch((error) => {
              logger.error({
                logCode: 'livekit_camera_unpublish_error',
                extraInfo: {
                  cameraId: stream,
                  trackName: publication.trackName,
                  trackSid: publication.trackSid,
                  errorMessage: error.message,
                  errorStack: error.stack,
                },
              }, `LiveKit: failed to unpublish track: ${error.message}`);
            }).finally(() => {
              bridgeRefs.current.publications.delete(publication.trackName);
            });
        }
      });
      delete bridgeRefs.current.localTracks[stream];
      delete bridgeRefs.current.localVideoStreams[stream];
    } else if (publication) {
      unsubscribeFromRemotePub(stream, publication as RemoteTrackPublication);
    }
  };

  const attachLiveKitStream = (stream: string) => {
    const videoElement = bridgeRefs.current.videoTags[stream];
    const isLocal = VideoService.isLocalStream(stream);

    if (!videoElement) return;

    if (isLocal) {
      const localStream = bridgeRefs.current.localVideoStreams[stream];

      if (localStream?.mediaStream) {
        videoElement.pause();
        videoElement.srcObject = localStream.mediaStream;
        videoElement.load();
        notifyStreamStateChange(stream, 'completed');
      }
    } else {
      const track = bridgeRefs.current.remoteTracks[stream];

      if (track?.attach) {
        track.attach(videoElement);
        notifyStreamStateChange(stream, 'completed');
      }
    }
  };

  const findRemoteCameraPublication = (stream: string): RemoteTrackPublication | undefined => {
    let found: RemoteTrackPublication | undefined;

    liveKitRoomRegistry.getPrimary()?.remoteParticipants.forEach((participant: RemoteParticipant) => {
      participant.videoTrackPublications.forEach((publication: RemoteTrackPublication) => {
        if (!found && lkIsCameraSource(publication) && publication.trackName === stream) found = publication;
      });
    });

    return found;
  };

  const subscribeToRemotePub = (stream: string) => {
    // Pull the remote publish fresh to avoid staleness during reconnects
    const remotePub = findRemoteCameraPublication(stream);
    const publication = remotePub
      ?? (bridgeRefs.current.publications.get(stream) as RemoteTrackPublication | undefined);

    if (remotePub) bridgeRefs.current.publications.set(stream, remotePub);

    // If a publication is not present yet, it will be added when we receive
    // the publish event from the server and this function will be called again
    if (publication) {
      if (publication.isSubscribed) {
        attachLiveKitStream(stream);
        notifyStreamStateChange(stream, 'completed');
        return;
      }

      if (withSelectiveSubscription) {
        const requestedAt = subscribeRequestedAt.current.get(publication.trackSid);
        const now = Date.now();

        if (!publication.isDesired || requestedAt === undefined || now - requestedAt > SUBSCRIBE_RETRY_MS) {
          subscribeRequestedAt.current.set(publication.trackSid, now);
          publication.setSubscribed(true);
        }
      }
    }
  };

  const startStream = useCallback(async (stream: string, isLocal: boolean) => {
    if (bridgeRefs.current.localTracks[stream] || bridgeRefs.current.connectingStreams[stream]) return;

    if (!isLocal) {
      subscribeToRemotePub(stream);
      return;
    }

    bridgeRefs.current.connectingStreams[stream] = true;

    try {
      const localBBBStream = VideoService.getPreloadedStream();

      if (!localBBBStream) throw new Error('LiveKit: no preloaded camera stream to publish');

      bridgeRefs.current.localVideoStreams[stream] = localBBBStream;
      const { mediaStream } = localBBBStream;
      const publishRoom = liveKitRoomRegistry.getPrimary();

      if (!publishRoom) throw new Error('LiveKit room not available');

      const LIVEKIT_SETTINGS = meetingSettings.public.media.livekit?.camera;
      const basePubOptions = {
        dtx: true,
        videoCodec: 'vp8' as const,
        degradationPreference: publishRoom.options.publishDefaults?.degradationPreference ?? 'balanced',
        ...LIVEKIT_SETTINGS?.publishOptions,
      };
      const simulcastOptions = getCameraPublishOptions(mediaStream);
      const publishOptions = {
        ...basePubOptions,
        ...simulcastOptions,
        source: Track.Source.Camera,
        name: stream,
      };

      const publishers: Promise<LocalTrackPublication>[] = mediaStream
        .getTracks()
        .map((track: MediaStreamTrack) => {
          return publishRoom.localParticipant.publishTrack(track, publishOptions).then((publication) => {
            if (!publication || !publication.track) {
              throw new Error('Failed to publish track: publication or track is missing');
            }

            logger.debug({
              logCode: 'livekit_camera_published',
              extraInfo: {
                cameraId: stream,
                trackName: publication?.trackName,
                trackSid: publication?.trackSid,
              },
            }, `LiveKit: camera published - ${publication?.trackSid}`);
            return publication;
          });
        });

      const trackPublications = await Promise.all(publishers);
      const [publication] = trackPublications;

      if (publication == null || publication?.track == null) {
        throw new Error('Failed to publish track: publication or track is missing');
      }

      bridgeRefs.current.localTracks[stream] = publication.track;
      consumeExpectedStreamStop(stream);
      announcedFailures.current.delete(stream);
      toast.dismiss(CAMERA_STOPPED_TOAST_ID);
      localBBBStream.on('streamSwapped', ({ newStream }: { oldStream: MediaStream, newStream: MediaStream }) => {
        if (newStream) replaceVideoTracks(stream, newStream);
      });
      localBBBStream.inactivationHandler = () => handleLocalStreamInactive(stream);
      localBBBStream.once('inactive', localBBBStream.inactivationHandler);

      playStart(stream);
      attachLiveKitStream(stream);
      notifyStreamStateChange(stream, 'completed');
    } catch (error) {
      handleStreamFailure(error as Error, stream, isLocal);
    } finally {
      bridgeRefs.current.connectingStreams[stream] = false;
    }
  }, [handleLocalStreamInactive, handleStreamFailure, playStart]);

  const watchRemoteTrackEnd = (mediaStreamTrack: MediaStreamTrack) => {
    if (mediaStreamTrack == null) return;
    if (watchedRemoteTracks.current.has(mediaStreamTrack)) return;

    watchedRemoteTracks.current.add(mediaStreamTrack);

    const onEnded = () => {
      const carried = Object.entries(bridgeRefs.current.remoteTracks)
        .find(([, track]) => track.mediaStreamTrack === mediaStreamTrack);

      if (!carried) return;

      const [stream, track] = carried;
      logger.debug({
        logCode: 'livekit_camera_track_ended',
        extraInfo: { cameraId: stream, trackSid: track.sid },
      }, `LiveKit: camera track ended - ${track.sid}`);

      // Failed makes the camera container render the placeholder instead
      notifyStreamStateChange(stream, 'failed');
    };

    if (mediaStreamTrack.readyState === 'ended') {
      onEnded();
      return;
    }

    mediaStreamTrack.addEventListener('ended', onEnded, { once: true });
  };

  const handleTrackSubscribed = (
    track: RemoteTrack,
    publication: RemoteTrackPublication,
  ) => {
    const { trackSid } = publication;

    if (!lkIsCameraSource(track)) return;

    bridgeRefs.current.subscriptions.set(trackSid, { track, publication });
    subscribeRequestedAt.current.delete(trackSid);

    if (track?.kind === 'video' && publication) {
      const stream = publication.trackName;
      bridgeRefs.current.remoteTracks[stream] = track;
      attachLiveKitStream(stream);
      watchRemoteTrackEnd(track?.mediaStreamTrack);
      logger.info({
        logCode: 'livekit_camera_subscribed',
        extraInfo: {
          cameraId: stream,
          trackName: publication.trackName,
          trackSid: publication.trackSid,
        },
      }, `LiveKit: camera subscribed - ${trackSid}`);
    }
  };

  const handleTrackUnsubscribed = (
    track: RemoteTrack,
    publication: RemoteTrackPublication,
  ) => {
    const { trackSid } = publication;

    if (!lkIsCameraSource(track)) return;

    bridgeRefs.current.subscriptions.delete(trackSid);
    const stream = publication?.trackName;

    logger.info({
      logCode: 'livekit_camera_unsubscribed',
      extraInfo: {
        cameraId: stream,
        trackName: publication.trackName,
        trackSid: publication.trackSid,
      },
    }, `LiveKit: camera unsubscribed - ${trackSid}`);

    // Failed makes the camera container render the placeholder instead
    notifyStreamStateChange(stream, 'failed');

    delete bridgeRefs.current.remoteTracks[stream];
  };

  const handleTrackPublished = useCallback((publication: RemoteTrackPublication) => {
    const { trackName, trackSid } = publication;

    if (!lkIsCameraSource(publication)) return;
    // A republished stream carries a new sid; let it replace the cached entry.
    if (bridgeRefs.current.publications.get(trackName)?.trackSid === trackSid) return;

    bridgeRefs.current.publications.set(trackName, publication);

    if (publication.track) bridgeRefs.current.remoteTracks[trackName] = publication.track;

    const isLocal = VideoService.isLocalStream(trackName);
    // If the track is remote, should be subscribed to and is not already,
    // subscribe to it
    if (!isLocal
      && !publication.isSubscribed
      && streamsRef.current.some(
        (item) => item.type === VIDEO_TYPES.STREAM && item.stream === trackName,
      )) {
      subscribeToRemotePub(trackName);
    }
  }, []);

  const handleTrackUnpublished = (publication: RemoteTrackPublication) => {
    const { trackSid, trackName } = publication;

    if (!lkIsCameraSource(publication)) return;

    bridgeRefs.current.publications.delete(trackName);
    bridgeRefs.current.subscriptions.delete(trackSid);
    subscribeRequestedAt.current.delete(trackSid);
  };

  const syncLiveKitRefs = useCallback((clearRefs = true) => {
    if (clearRefs) {
      bridgeRefs.current.publications.clear();
      bridgeRefs.current.subscriptions.clear();
    }

    liveKitRoomRegistry.getPrimary()?.remoteParticipants.forEach((participant: RemoteParticipant) => {
      participant.trackPublications.forEach((publication: RemoteTrackPublication) => {
        if (lkIsCameraSource(publication)) {
          handleTrackPublished(publication);

          if (publication.isSubscribed && publication.track) {
            handleTrackSubscribed(publication.track, publication);
          }
        }
      });
    });
  }, [handleTrackPublished]);

  useEffect(() => {
    if (connectionState === ConnectionState.Connected) {
      // On reconnection, clear refs to start fresh as old refs
      // might be stale and won't work for subscriptions anymore
      const isReconnection = bridgeRefs.current.publications.size > 0
        || bridgeRefs.current.subscriptions.size > 0;
      syncLiveKitRefs(isReconnection);
    }
  }, [connectionState, syncLiveKitRefs]);

  useEffect(() => {
    const evtRoom = liveKitRoomRegistry.getPrimary();

    if (!evtRoom) return undefined;

    evtRoom.on(RoomEvent.TrackPublished, handleTrackPublished);

    return () => {
      evtRoom.off(RoomEvent.TrackPublished, handleTrackPublished);
    };
  }, [handleTrackPublished]);

  useEffect(() => {
    const evtRoom = liveKitRoomRegistry.getPrimary();
    const handleBeforeUnload = () => exitVideo();

    window.addEventListener('beforeunload', handleBeforeUnload);
    evtRoom?.on(RoomEvent.TrackUnpublished, handleTrackUnpublished);
    evtRoom?.on(RoomEvent.TrackSubscribed, handleTrackSubscribed);
    evtRoom?.on(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);

    return () => {
      window.removeEventListener('beforeunload', handleBeforeUnload);
      evtRoom?.off(RoomEvent.TrackUnpublished, handleTrackUnpublished);
      evtRoom?.off(RoomEvent.TrackSubscribed, handleTrackSubscribed);
      evtRoom?.off(RoomEvent.TrackUnsubscribed, handleTrackUnsubscribed);

      VideoService.updatePeerDictionaryReference({});
      exitVideo(false);
      Object.keys(bridgeRefs.current.localTracks).forEach((stream) => {
        stopStream(stream, false);
      });
      Object.keys(bridgeRefs.current.remoteTracks).forEach((stream) => {
        stopStream(stream, false);
      });
      bridgeRefs.current.publications.clear();
      bridgeRefs.current.subscriptions.clear();
    };
  }, []);

  const connectStreams = useCallback((streamsToConnect: string[]) => {
    streamsToConnect.forEach((stream) => {
      const isLocal = VideoService.isLocalStream(stream);
      startStream(stream, isLocal);
    });
  }, [startStream]);

  const destroyStreams = (streamsToDisconnect: string[]) => {
    streamsToDisconnect.forEach(destroyStream);
  };

  // Connects run from one timer. A page change waits the page change delay,
  // restarted by further page changes, so quick paging does not subscribe to the
  // pages flipped past; nothing else postpones it. Other passes wait the
  // coalescing window. The flush connects the streams current when it fires.
  const connectTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const connectTimerForPageChange = useRef(false);
  const connectDeadline = useRef(0);
  const lastPageIndex = useRef(currentVideoPageIndex);
  const connectStreamsRef = useRef(connectStreams);
  connectStreamsRef.current = connectStreams;

  const getConnectedStreamIds = () => [
    ...Object.keys(bridgeRefs.current.localTracks),
    ...Object.keys(bridgeRefs.current.remoteTracks),
  ];

  const flushConnects = () => {
    connectTimer.current = null;
    connectTimerForPageChange.current = false;
    const [pendingStreams] = VideoService.getStreamsToConnectAndDisconnect(
      streamsRef.current,
      getConnectedStreamIds(),
    );
    connectStreamsRef.current(pendingStreams);
  };

  const updateStreams = useCallback((streamsList: VideoItem[], pageChanged = false) => {
    const [
      streamsToConnect,
      streamsToDisconnect,
    ] = VideoService.getStreamsToConnectAndDisconnect(streamsList, getConnectedStreamIds());

    if (pageChanged) {
      if (connectTimer.current) clearTimeout(connectTimer.current);
      connectTimerForPageChange.current = true;
      connectTimer.current = setTimeout(flushConnects, VideoService.getPageChangeDebounceTime());
    } else if (streamsToConnect.length > 0 && !connectTimerForPageChange.current) {
      const now = Date.now();

      if (connectTimer.current) {
        clearTimeout(connectTimer.current);
      } else {
        connectDeadline.current = now + CONNECT_MAX_WAIT_MS;
      }

      connectTimer.current = setTimeout(
        flushConnects,
        Math.max(0, Math.min(CONNECT_COALESCE_MS, connectDeadline.current - now)),
      );
    }

    destroyStreams(streamsToDisconnect);
  }, [connectStreams]);

  useEffect(() => () => {
    if (connectTimer.current) clearTimeout(connectTimer.current);
  }, []);

  const replaceVideoTracks = (streamId: string, mediaStream: MediaStream) => {
    const track = bridgeRefs.current.localTracks[streamId];
    const videoElement = bridgeRefs.current.videoTags[streamId];

    if (track && track.replaceTrack && videoElement) {
      const newTracks = mediaStream.getVideoTracks();
      track.replaceTrack(newTracks[0]).then(() => {
        attachLiveKitStream(streamId);
      }).catch((error) => {
        logger.error({
          logCode: 'livekit_camera_replace_track_error',
          extraInfo: {
            cameraId: streamId,
            trackSid: track?.sid,
            errorMessage: error.message,
            errorStack: error.stack,
          },
        }, `LiveKit: failed to replace camera track - ${error.message}`);
      });
    }
  };

  // Downstream prop - useCallback to make it stable
  const createVideoTag = useCallback((stream: string, video: HTMLVideoElement) => {
    const isLocal = VideoService.isLocalStream(stream);
    const track = isLocal
      ? bridgeRefs.current.localTracks[stream]
      : bridgeRefs.current.remoteTracks[stream];

    bridgeRefs.current.videoTags[stream] = video;

    if (track) attachLiveKitStream(stream);
  }, []);

  // Downstream prop - useCallback to make it stable
  const destroyVideoTag = useCallback((stream: string) => {
    const videoElement = bridgeRefs.current.videoTags[stream];

    if (videoElement == null) return;

    if (typeof videoElement.pause === 'function') {
      videoElement.pause();
      videoElement.srcObject = null;
    }

    delete bridgeRefs.current.videoTags[stream];
  }, []);

  const startVirtualBackgroundByDrop = useCallback(async (
    stream: string,
    backgroundType: string,
    name: string,
    data: string,
  ) => {
    try {
      const bbbVideoStream = bridgeRefs.current.localVideoStreams[stream];
      await VideoService.startVirtualBackground(bbbVideoStream, backgroundType, name, data);
    } catch (error) {
      const errorLocale = intlClientErrors.virtualBgGenericError;
      if (errorLocale) VideoService.notify(intl.formatMessage(errorLocale));
    }
  }, [intl]);

  useEffect(() => {
    const isLiveKitConnected = connectionState === ConnectionState.Connected;
    const pageChanged = currentVideoPageIndex !== lastPageIndex.current;
    lastPageIndex.current = currentVideoPageIndex;

    if (isClientConnected && isLiveKitConnected) {
      updateStreams(streams, pageChanged && VideoService.isPaginationEnabled());
    }
  }, [
    connectionState,
    isClientConnected,
    streams,
    currentVideoPageIndex,
    updateStreams,
    // cameraTracks is used to trigger a re-render when the camera tracks change,
    // even if not used explicitly. Not ideal, but it works (_for now_) - prlanzarin
    cameraTracks,
    overflowCount,
    overflowUsers,
  ]);

  useEffect(() => {
    if (!isUserLocked) return;
    lockUser();
  }, [isUserLocked, lockUser]);

  return (
    <VideoListContainer
      streams={streams}
      currentVideoPageIndex={currentVideoPageIndex}
      cameraDock={cameraDock}
      focusedId={focusedId}
      handleVideoFocus={handleVideoFocus}
      isGridEnabled={isGridEnabled}
      onVideoItemMount={createVideoTag}
      onVideoItemUnmount={destroyVideoTag}
      onVirtualBgDrop={startVirtualBackgroundByDrop}
      overflowCount={overflowCount}
      overflowUsers={overflowUsers}
      pendingAvatarCount={pendingAvatarCount}
    />
  );
};

export default React.memo(LiveKitCameraBridge);
