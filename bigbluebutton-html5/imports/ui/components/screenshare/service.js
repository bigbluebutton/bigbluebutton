import { makeVar, useReactiveVar } from '@apollo/client';
import {
  sfuScreenShareBridge,
  liveKitScreenShareBridge,
} from '/imports/api/screenshare/client/bridge';
import BridgeService from '/imports/api/screenshare/client/bridge/service';
import logger from '/imports/startup/client/logger';
import AudioService from '/imports/ui/components/audio/service';
import MediaStreamUtils from '/imports/utils/media-stream-utils';
import browserInfo from '/imports/utils/browserInfo';
import deviceInfo from '/imports/utils/deviceInfo';
import { SCREENSHARE_SUBSCRIPTION } from './queries';
import useDeduplicatedSubscription from '../../core/hooks/useDeduplicatedSubscription';
import useMeeting from '../../core/hooks/useMeeting';
import { liveKitScreenshareHasAudioVar } from './livekit-screenshare-state';

let screenShareBridge = liveKitScreenShareBridge;

export const setBridge = (bridgeName) => {
  switch (bridgeName) {
    case 'bbb-webrtc-sfu':
      screenShareBridge = sfuScreenShareBridge;
      break;
    case 'livekit':
      screenShareBridge = liveKitScreenShareBridge;
      break;
    default:
      logger.warn({
        logCode: 'screenshare_unknown_bridge',
        extraInfo: {
          targetBridge: bridgeName,
        },
      }, `Unknown screenshare bridge: ${bridgeName}`);
      // Hardcoded default is livekit
      screenShareBridge = liveKitScreenShareBridge;
      break;
  }

  logger.debug({
    logCode: 'screenshare_bridge_set',
    extraInfo: {
      targetBridge: bridgeName,
      bridge: screenShareBridge?.bridgeName,
    },
  }, `Screenshare bridge set to ${screenShareBridge?.bridgeName}`);

  return screenShareBridge;
};

export const SCREENSHARE_MEDIA_ELEMENT_NAME = 'screenshareVideo';

export const CONTENT_TYPE_CAMERA = 'camera';
export const CONTENT_TYPE_SCREENSHARE = 'screenshare';

export const isSharingVar = makeVar(false);
export const sharingContentTypeVar = makeVar(false);
export const cameraAsContentDeviceIdTypeVar = makeVar('');

export const useScreenshare = () => {
  const {
    data: meeting,
    loading: meetingLoading,
  } = useMeeting((m) => ({
    componentsFlags: m.componentsFlags,
  }));

  const { data, loading, error } = useDeduplicatedSubscription(
    SCREENSHARE_SUBSCRIPTION,
    {
      skip: meetingLoading
      || !(meeting?.componentsFlags?.hasScreenshare
        || meeting?.componentsFlags?.hasCameraAsContent),
    },
  );

  return {
    data: data?.screenshare || [],
    loading,
    error,
  };
};

export const useIsSharing = () => useReactiveVar(isSharingVar);
export const useSharingContentType = () => useReactiveVar(sharingContentTypeVar);
export const useCameraAsContentDeviceIdType = () => useReactiveVar(cameraAsContentDeviceIdTypeVar);

export const isSharing = () => isSharingVar();

export const setIsSharing = (sharing) => {
  if (isSharing() !== sharing) {
    isSharingVar(sharing);
  }
};

export const getSharingContentType = () => sharingContentTypeVar();

export const setSharingContentType = (contentType) => {
  if (getSharingContentType() !== contentType) {
    sharingContentTypeVar(contentType);
  }
};

export const getCameraAsContentDeviceId = () => cameraAsContentDeviceIdTypeVar();

export const setCameraAsContentDeviceId = (deviceId) => {
  if (getCameraAsContentDeviceId() !== deviceId) {
    cameraAsContentDeviceIdTypeVar(deviceId);
  }
};

export const _trackStreamTermination = (stream, handler) => {
  if (typeof stream !== 'object' || typeof handler !== 'function') {
    throw new TypeError('Invalid trackStreamTermination arguments');
  }
  let _handler = handler;

  // Dirty, but effective way of checking whether the browser supports the 'inactive'
  // event. If the oninactive interface is null, it can be overridden === supported.
  // If undefined, it's not; so we fallback to the track 'ended' event.
  // The track ended listener should probably be reviewed once we create
  // thin wrapper classes for MediaStreamTracks as well, because we'll want a single
  // media stream holding multiple tracks in the future
  if (stream.oninactive !== undefined) {
    if (typeof stream.oninactive === 'function') {
      const oldHandler = stream.oninactive;
      _handler = () => {
        oldHandler();
        handler();
      };
    }
    stream.addEventListener('inactive', handler, { once: true });
  } else {
    const track = MediaStreamUtils.getVideoTracks(stream)[0];
    if (track) {
      track.addEventListener('ended', handler, { once: true });
      if (typeof track.onended === 'function') {
        const oldHandler = track.onended;
        _handler = () => {
          oldHandler();
          handler();
        };
      }
      track.onended = _handler;
    }
  }
};

export const _isStreamActive = (stream) => {
  const tracksAreActive = !stream.getTracks().some((track) => track.readyState === 'ended');

  return tracksAreActive && stream.active;
};

export const useIsScreenGloballyBroadcasting = () => {
  const { data, loading } = useScreenshare();

  return {
    screenIsShared: Boolean(
      data
    && data[0]
    && data[0].contentType === CONTENT_TYPE_SCREENSHARE
    && data[0].stream,
    ),
    loading,
  };
};

export const useIsCameraAsContentGloballyBroadcasting = () => {
  const { data } = useScreenshare();

  return Boolean(data && data[0] && data[0].contentType === CONTENT_TYPE_CAMERA && data[0].stream);
};

export const useIsScreenBroadcasting = () => {
  const active = useIsSharing();
  const sharingContentType = useSharingContentType();
  const { screenIsShared } = useIsScreenGloballyBroadcasting();
  const sharing = active && sharingContentType === CONTENT_TYPE_SCREENSHARE;

  return sharing || screenIsShared;
};

export const useIsCameraAsContentBroadcasting = () => {
  const active = useIsSharing();
  const sharingContentType = useSharingContentType();
  const sharing = active && sharingContentType === CONTENT_TYPE_CAMERA;
  const cameraAsContentIsShared = useIsCameraAsContentGloballyBroadcasting();

  return sharing || cameraAsContentIsShared;
};

export const useScreenshareHasAudio = () => {
  const { data } = useScreenshare();

  return Boolean(data && data[0] && data[0].hasAudio);
};

export const useBroadcastContentType = () => {
  const { data } = useScreenshare();

  if (!data || !data[0]) {
    // defaults to contentType: "camera"
    return CONTENT_TYPE_CAMERA;
  }

  return data[0].contentType;
};

export const useScreenshareStreamId = () => {
  const { data } = useScreenshare();

  return data?.[0]?.stream;
};

// Ignore end and error callbacks from captures the presenter has already replaced.
let presenterCaptureStream = null;

export const screenshareHasEnded = ({ isReplacingStream = false } = {}) => {
  if (!isReplacingStream) {
    presenterCaptureStream = null;
    if (isSharingVar()) setIsSharing(false);
  }
  if (getSharingContentType() === CONTENT_TYPE_CAMERA) {
    setCameraAsContentDeviceId('');
  }

  // The replacement waits for LiveKit to finish unpublishing the previous tracks.
  const bridgeStopResult = screenShareBridge.stop({ isReplacingStream });

  if (window.bbbMobileApp && window.bbbMobileApp.onScreenshareStopRequest) {
    window.bbbMobileApp.onScreenshareStopRequest();
  }

  return bridgeStopResult;
};

export const _handleStreamTermination = () => {
  screenshareHasEnded();
};

export const getMediaElement = () => document.getElementById(SCREENSHARE_MEDIA_ELEMENT_NAME);

export const getMediaElementDimensions = () => {
  const element = getMediaElement();
  return {
    width: element?.videoWidth ?? 0,
    height: element?.videoHeight ?? 0,
  };
};

export const setStreamEnabled = (enabled) => {
  screenShareBridge.setStreamEnabled(enabled);
};

export const setVolume = (volume) => {
  screenShareBridge.setVolume(volume);
};

export const getVolume = () => screenShareBridge.getVolume();

export const useShouldEnableVolumeControl = () => {
  const SCREENSHARE_CONFIG = window.meetingClientSettings.public.kurento.screenshare;
  const VOLUME_CONTROL_ENABLED = SCREENSHARE_CONFIG.enableVolumeControl;
  const hasAudio = useScreenshareHasAudio();
  // When LiveKit is the screenshare bridge, server-side hasAudio is unreliable
  // (always true because it can't be determined at signaling time).
  // Use client-side ScreenShareAudio track detection instead.
  const liveKitHasAudio = useReactiveVar(liveKitScreenshareHasAudioVar);
  const isLiveKit = screenShareBridge?.bridgeName === 'livekit';

  return VOLUME_CONTROL_ENABLED && hasAudio && (!isLiveKit || liveKitHasAudio);
};

export const useShowButtonForNonPresenters = () => {
  const MEDIA_CONFIG = window.meetingClientSettings.public.kurento;

  return MEDIA_CONFIG.screenshare.showButtonForNonPresenters;
};

export const useIsScreenshareAllowedOnDevice = () => {
  const SCREENSHARE_CONFIG = window.meetingClientSettings.public.media.screenshare;

  return !deviceInfo.isMobile
    || browserInfo.isTabletApp
    || (SCREENSHARE_CONFIG.enableOnMobile && BridgeService.HAS_DISPLAY_MEDIA);
};

export const attachLocalPreviewStream = (mediaElement) => {
  const { isTabletApp } = browserInfo;
  if (isTabletApp) {
    // We don't show preview for mobile app, as the stream is only available in native code
    return;
  }
  const stream = screenShareBridge.gdmStream;
  if (stream && mediaElement && mediaElement.srcObject !== stream) {
    // Always muted, presenter preview.
    BridgeService.screenshareLoadAndPlayMediaStream(stream, mediaElement, true);
  }
};

export const setOutputDeviceId = (outputDeviceId) => {
  const screenShareElement = document.getElementById(SCREENSHARE_MEDIA_ELEMENT_NAME);
  const sinkIdSupported = screenShareElement && typeof screenShareElement.setSinkId === 'function';
  const srcStream = screenShareElement?.srcObject;

  if (typeof outputDeviceId === 'string'
    && sinkIdSupported
    && screenShareElement.sinkId !== outputDeviceId
    && srcStream
    && srcStream.getAudioTracks().length > 0) {
    try {
      screenShareElement.setSinkId(outputDeviceId);
      logger.debug({
        logCode: 'screenshare_output_device_change',
        extraInfo: {
          newDeviceId: outputDeviceId,
        },
      }, `Screenshare output device changed: to ${outputDeviceId || 'default'}`);
    } catch (error) {
      logger.error({
        logCode: 'screenshare_output_device_change_failure',
        extraInfo: {
          errorName: error.name,
          errorMessage: error.message,
          newDeviceId: outputDeviceId,
        },
      }, `Error changing screenshare output device - {${error.name}: ${error.message}}`);
    }
  }
};

export const shareScreen = async (
  isCameraAsContentBroadcasting,
  onStarted,
  isPresenter,
  onFail,
  options = {},
) => {
  // Remember the existing share so cancelling the capture picker keeps it running.
  const isReplacingStream = isCameraAsContentBroadcasting || isSharing();
  let stream;

  try {
    let contentType = CONTENT_TYPE_SCREENSHARE;
    if (options.stream == null) {
      const isLiveKit = screenShareBridge.bridgeName === 'livekit';
      const constraints = isLiveKit
        ? window.meetingClientSettings.public.media?.livekit?.screenshare?.constraints
        : undefined;
      stream = await BridgeService.getScreenStream(constraints);
    } else {
      contentType = CONTENT_TYPE_CAMERA;
      stream = options.stream;
    }
    if (!isPresenter) {
      MediaStreamUtils.stopMediaStreamTracks(stream);
      return;
    }

    presenterCaptureStream = stream;
    if (isReplacingStream) {
      // Keep the presenter's player mounted while the new publication negotiates.
      await screenshareHasEnded({ isReplacingStream });
      if (presenterCaptureStream !== stream) {
        MediaStreamUtils.stopMediaStreamTracks(stream);
        return;
      }
    }
    _trackStreamTermination(stream, () => {
      if (presenterCaptureStream === stream) _handleStreamTermination();
    });

    await screenShareBridge.share(stream, (error) => {
      if (presenterCaptureStream === stream) onFail(error);
    }, contentType);
    if (presenterCaptureStream !== stream) return;

    // Stream might have been disabled in the meantime. I love badly designed
    // async components like this screen sharing bridge :) - prlanzarin 09 May 22
    if (!_isStreamActive(stream)) {
      _handleStreamTermination();
      return;
    }

    // eject other presentation area content (external video, pinned notes, ...)
    onStarted();

    setSharingContentType(contentType);
    setIsSharing(true);
    attachLocalPreviewStream(getMediaElement());
  } catch (error) {
    if (!stream) {
      onFail(error, !isReplacingStream);
    } else if (presenterCaptureStream === stream) {
      MediaStreamUtils.stopMediaStreamTracks(stream);
      onFail(error);
    }
  }
};

export const viewScreenshare = (streamId, hasAudio, options = {}) => {
  screenShareBridge.view(streamId, { hasAudio, outputDeviceId: options.outputDeviceId })
    .catch((error) => {
      logger.error({
        logCode: 'screenshare_view_failed',
        extraInfo: {
          errorName: error.name,
          errorMessage: error.message,
        },
      }, 'Screenshare viewer failure');
    });
};

export const screenshareHasStarted = (streamId, hasAudio, isPresenter, options = {}) => {
  // Presenter's screen preview is local, so skip
  if (!isPresenter && streamId) {
    if (options.isReplacingStream) screenShareBridge.stop({ isReplacingStream: true });
    viewScreenshare(streamId, hasAudio, { outputDeviceId: options.outputDeviceId });
  }
};

export const screenShareEndAlert = () => AudioService
  .playAlertSound(`${window.meetingClientSettings.public.app.cdn
    + window.meetingClientSettings.public.app.basename}`
    + '/resources/sounds/ScreenshareOff.mp3');

/**
   * Get stats about all active screenshare peers.
   *
   * For more information see:
   *  - https://developer.mozilla.org/en-US/docs/Web/API/RTCPeerConnection/getStats
   *  - https://developer.mozilla.org/en-US/docs/Web/API/RTCStatsReport
   * @param {Array} [additionalStatsTypes] - A list of additional stats types to be included
   * in the parsing.
   *
   * @returns {Object} The information about each active screen sharing peer.
   *          The returned format follows the format returned by video's service
   *          getStats, which considers more than one peer connection to be returned.
   *          The format is given by:
   *          {
   *            peerIdString: RTCStatsReport
   *          }
   */
export const getStats = (additionalStatsTypes = []) => (
  screenShareBridge.getStats(additionalStatsTypes));

export default {
  SCREENSHARE_MEDIA_ELEMENT_NAME,
  screenshareHasEnded,
  screenshareHasStarted,
  shareScreen,
  screenShareEndAlert,
  isSharing,
  setIsSharing,
  setSharingContentType,
  getSharingContentType,
  getMediaElement,
  getMediaElementDimensions,
  attachLocalPreviewStream,
  getStats,
  setVolume,
  getVolume,
  setCameraAsContentDeviceId,
  getCameraAsContentDeviceId,
  setBridge,
  setOutputDeviceId,
  useCameraAsContentDeviceIdType,
  useIsSharing,
  useSharingContentType,
  useIsScreenGloballyBroadcasting,
  useIsCameraAsContentGloballyBroadcasting,
  useShouldEnableVolumeControl,
  useShowButtonForNonPresenters,
  useIsScreenBroadcasting,
  useIsCameraAsContentBroadcasting,
  useScreenshareHasAudio,
  useBroadcastContentType,
  useScreenshareStreamId,
};
