import {
  useState, useEffect, useRef, useContext, useCallback,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { isEqual } from 'radash';
import logger from '/imports/startup/client/logger';
import deviceInfo from '/imports/utils/deviceInfo';
import PreviewService from '../service';
import VideoService from '/imports/ui/components/video-provider/service';
import { notify } from '/imports/ui/services/notification';
import {
  EFFECT_TYPES,
  setSessionVirtualBackgroundInfo,
  getSessionVirtualBackgroundInfo,
  removeSessionVirtualBackgroundInfo,
  isVirtualBackgroundSupported,
  setCameraBrightnessInfo,
  getCameraBrightnessInfo,
} from '/imports/ui/services/virtual-background/service';
import { CustomVirtualBackgroundsContext } from '/imports/ui/components/video-preview/virtual-background/context';
import VBGSelectorService from '/imports/ui/components/video-preview/virtual-background/service';
import {
  BBBVideoStream,
  CustomBgParams,
  UseVideoPreviewProps,
  UseVideoPreviewReturn,
  VIEW_STATES,
  WebcamDevice,
  DEFAULT_BRIGHTNESS_STATE,
  CameraProfileProps,
  CustomBackground,
} from './types';

const intlMessages: { [key: string]: { id: string; description?: string } } = defineMessages({
  permissionError: {
    id: 'app.video.permissionError',
    description: 'Error message for webcam permission',
  },
  AbortError: {
    id: 'app.video.abortError',
    description: 'Some problem occurred which prevented the device from being used',
  },
  OverconstrainedError: {
    id: 'app.video.overconstrainedError',
    description: 'No candidate devices which met the criteria requested',
  },
  SecurityError: {
    id: 'app.video.securityError',
    description: 'Media support is disabled on the Document',
  },
  TypeError: {
    id: 'app.video.typeError',
    description: 'List of constraints specified is empty, or has all constraints set to false',
  },
  NotFoundError: {
    id: 'app.video.notFoundError',
    description: 'error message when can not get webcam video',
  },
  NotAllowedError: {
    id: 'app.video.notAllowed',
    description: 'error message when webcam had permission denied',
  },
  NotSupportedError: {
    id: 'app.video.notSupportedError',
    description: 'error message when origin do not have ssl valid',
  },
  NotReadableError: {
    id: 'app.video.notReadableError',
    description: 'error message When the webcam is being used by other software',
  },
  TimeoutError: {
    id: 'app.video.timeoutError',
    description: 'error message when promise did not return',
  },
  iOSError: {
    id: 'app.audioModal.iOSBrowser',
    description: 'Audio/Video Not supported warning',
  },
  iOSErrorDescription: {
    id: 'app.audioModal.iOSErrorDescription',
    description: 'Audio/Video not supported description',
  },
  iOSErrorRecommendation: {
    id: 'app.audioModal.iOSErrorRecommendation',
    description: 'Audio/Video recommended action',
  },
  genericError: {
    id: 'app.video.genericError',
    description: 'error message for when the webcam sharing fails with unknown error',
  },
  camCapReached: {
    id: 'app.video.camCapReached',
    description: 'message for when the camera cap has been reached',
  },
  virtualBgGenericError: {
    id: 'app.video.virtualBackground.genericError',
    description: 'Failed to apply camera effect',
  },
  inactiveError: {
    id: 'app.video.inactiveError',
    description: 'Camera stopped unexpectedly',
  },
});

// Resolves into null when the browser can't tell, e.g. it lacks the Permissions API
// or doesn't know the 'camera' permission name
const queryCameraPermission = async (): Promise<PermissionStatus | null> => {
  if (navigator?.permissions?.query == null) return null;

  try {
    return await navigator.permissions.query({ name: 'camera' as PermissionName });
  } catch (error) {
    logger.warn({
      logCode: 'video_preview_camera_permission_query_failure',
      extraInfo: {
        errorName: (error as Error).name,
        errorMessage: (error as Error).message,
      },
    }, 'Could not query the camera permission');
    return null;
  }
};

export const useVideoPreview = ({
  initialDeviceId,
  initialProfileId,
  isCameraAsContent = false,
  isCameraShared = false,
  forceOpen,
  skipPreview = false,
  deferInitialization = false,
  waitForCameraPermission = false,
  cameraDisabled = false,
  isVirtualBackgroundsEnabled = true,
  onStreamChange,
  startSharing,
  startSharingCameraAsContent,
}: UseVideoPreviewProps): UseVideoPreviewReturn => {
  const intl = useIntl();
  const isMounted = useRef(true);
  const customVirtualBackgroundsContext = useContext(CustomVirtualBackgroundsContext);

  const [virtualBackgroundActive, setVirtualBackgroundActive] = useState<boolean>(false);
  const [availableWebcams, setAvailableWebcams] = useState<WebcamDevice[]>([]);
  const [selectedProfile, setSelectedProfile] = useState<string>(initialProfileId);
  const [viewState, setViewState] = useState<string>(VIEW_STATES.finding);
  const [deviceError, setDeviceError] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [skipPreviewFailed, setSkipPreviewFailed] = useState(false);
  const [isCameraLoading, setIsCameraLoading] = useState<boolean>(true);
  const [isAwaitingCameraPermission, setIsAwaitingCameraPermission] = useState<boolean>(false);
  const isPreviewStarted = useRef(false);
  const isFirstCameraDisabledRun = useRef(true);
  const [brightness, setBrightness] = useState<number>(DEFAULT_BRIGHTNESS_STATE.brightness);
  const [wholeImageBrightness, setWholeImageBrightness] = useState<boolean>(
    DEFAULT_BRIGHTNESS_STATE.wholeImageBrightness,
  );
  // The brightness callbacks are captured by the sharing path before the user
  // touches the slider: read the current state through a ref so the chosen
  // brightness is the one carried into the session.
  const brightnessState = useRef(DEFAULT_BRIGHTNESS_STATE);

  useEffect(() => {
    brightnessState.current = { brightness, wholeImageBrightness };
  }, [brightness, wholeImageBrightness]);

  const webcamDeviceId = useRef<string | null>(initialDeviceId);
  const [previewDeviceId, setPreviewDeviceId] = useState<string | null>(initialDeviceId);
  const videoRef = useRef<HTMLVideoElement>(null);
  const currentVideoStream = useRef<BBBVideoStream | null>(null);
  // Bumped by every getCameraStream call so a slower, superseded call knows it lost the race
  const cameraStreamRequestId = useRef(0);
  const cameraLoadCount = useRef(0);
  // Bumped whenever the caller gives up on the camera, so a stream still being
  // acquired at that point is stopped instead of installed and displayed.
  const acquisitionId = useRef(0);
  // Bumped per enumerateWebcams call, so only the latest listing lands.
  const enumerationId = useRef(0);

  const invalidateCameraAcquisition = useCallback(() => {
    acquisitionId.current += 1;
  }, []);
  // Read by the async camera flows, which may outlive the render that started them
  const isCameraDisabled = useRef(cameraDisabled);
  isCameraDisabled.current = cameraDisabled;
  const virtualBackgroundsEnabled = useRef(isVirtualBackgroundsEnabled);
  virtualBackgroundsEnabled.current = isVirtualBackgroundsEnabled;

  const handleGUMError = useCallback((error: Error & { name: string }) => {
    logger.error({
      logCode: 'video_preview_gum_failure',
      extraInfo: {
        errorName: error.name,
        errorMessage: error.message,
        errorStack: error.stack,
      },
    }, `getUserMedia failed in video-preview: ${error.name} - ${error.message}`);

    const intlError = intlMessages[error.name] || intlMessages[error.message];
    if (intlError) {
      return intl.formatMessage(intlError);
    }

    return intl.formatMessage(intlMessages.genericError,
      { error: `${error.name}: ${error.message}` });
  }, [intl]);

  const handlePreviewError = useCallback((logCode: string, error: Error & { name: string }, description: string) => {
    logger.warn({
      logCode: `video_preview_${logCode}_error`,
      extraInfo: { errorName: error.name, errorMessage: error.message },
    }, `Error ${description}`);
    setPermissionDenied(error.name === 'NotAllowedError');
    setPreviewError(handleGUMError(error));
  }, [handleGUMError]);

  const handleDeviceError = useCallback((logCode: string, error: Error & { name: string }, description: string) => {
    logger.warn({
      logCode: `video_preview_${logCode}_error`,
      extraInfo: { errorName: error.name, errorMessage: error.message },
    }, `Error ${description}`);
    // Not reset otherwise: an empty enumeration after a refused gUM is still
    // the refusal.
    if (error.name === 'NotAllowedError') setPermissionDenied(true);
    setViewState(VIEW_STATES.error);
    setDeviceError(handleGUMError(error));
  }, [handleGUMError]);

  const handleLocalStreamInactive = useCallback(({ id }: { id: string }) => {
    if (currentVideoStream.current && typeof id === 'string' && currentVideoStream.current.mediaStream?.id === id) {
      setIsCameraLoading(true);
      handlePreviewError('stream_inactive', new Error('inactiveError') as Error & { name: string }, '- preview camera stream inactive');
    }
  }, [handlePreviewError]);

  const setCurrentVideoStream = useCallback((bbbVideoStream: BBBVideoStream | null) => {
    // Stream is being unset - remove gUM revocation handler to avoid false negatives
    if (currentVideoStream.current) {
      currentVideoStream.current.removeListener('inactive', handleLocalStreamInactive);
    }
    // Set up inactivation handler for the new stream (to, eg, detect gUM revocation)
    if (bbbVideoStream) {
      bbbVideoStream.once('inactive', handleLocalStreamInactive);
    }
    currentVideoStream.current = bbbVideoStream;
    if (onStreamChange) onStreamChange(bbbVideoStream);
  }, [handleLocalStreamInactive, onStreamChange]);

  const cleanupStreamAndVideo = useCallback(() => {
    setCurrentVideoStream(null);
    if (videoRef.current) videoRef.current.srcObject = null;
  }, [setCurrentVideoStream]);

  const terminateCameraStream = useCallback((stream: BBBVideoStream | null) => {
    if (stream) {
      // Stream is being destroyed - remove gUM revocation handler to avoid false negatives
      stream.removeListener('inactive', handleLocalStreamInactive);
      PreviewService.terminateCameraStream(stream);
    }
  }, [handleLocalStreamInactive]);

  // Camera loads overlap (a background restore runs inside a camera switch), so the
  // loading flag is refcounted: clearing it on the first one to finish would unlock
  // the camera controls while another getUserMedia is still pending
  const beginCameraLoad = useCallback(() => {
    cameraLoadCount.current += 1;
    setIsCameraLoading(true);
  }, []);

  const endCameraLoad = useCallback(() => {
    cameraLoadCount.current = Math.max(cameraLoadCount.current - 1, 0);
    if (cameraLoadCount.current === 0) setIsCameraLoading(false);
  }, []);

  const displayPreview = useCallback(() => {
    if (currentVideoStream.current && videoRef.current) {
      videoRef.current.srcObject = currentVideoStream.current.mediaStream;
    }
  }, []);

  const handleVirtualBgError = useCallback((error: Error, type: string, name?: string) => {
    logger.error({
      logCode: 'video_preview_virtualbg_error',
      extraInfo: {
        errorName: (error as Error & { name: string }).name,
        errorMessage: error.message,
        errorStack: error.stack,
        virtualBgType: type,
        virtualBgName: name,
      },
    }, `Failed to toggle virtual background: ${error.message}`);
    notify(intl.formatMessage(intlMessages.virtualBgGenericError), 'error', 'video');
  }, [intl]);

  const updateVirtualBackgroundInfo = useCallback((
    deviceId?: string | null,
    stream?: BBBVideoStream | null,
  ) => {
    // Store what the stream the effect was applied to carries, not whichever stream
    // happens to be current once the effect finishes loading
    const targetStream = stream || currentVideoStream.current;
    if (targetStream) {
      setSessionVirtualBackgroundInfo(
        deviceId || webcamDeviceId.current,
        targetStream.virtualBgType,
        targetStream.virtualBgName,
        // @ts-ignore
        targetStream.virtualBgUniqueId,
      );
    }
  }, [webcamDeviceId.current]);

  const stopVirtualBackground = useCallback((bbbVideoStream: BBBVideoStream | null) => {
    if (bbbVideoStream) {
      bbbVideoStream.stopVirtualBackground();
      displayPreview();
    }
  }, [displayPreview]);

  const startVirtualBackground = useCallback(async (
    bbbVideoStream: BBBVideoStream | null,
    type: string,
    name?: string,
    customParams?: CustomBgParams,
  ): Promise<boolean> => {
    if (bbbVideoStream == null) return false;
    const wasEnabled = virtualBackgroundsEnabled.current;
    beginCameraLoad();

    try {
      await bbbVideoStream.startVirtualBackground(type, name, customParams);
      // The camera was switched while the effect was loading: it belongs to a stream
      // nobody is watching anymore, so release it instead of leaving its worker running
      if (currentVideoStream.current !== bbbVideoStream) {
        bbbVideoStream.stopVirtualBackground();
        return false;
      }
      // Backgrounds were turned off while this one was loading
      if (type !== EFFECT_TYPES.NONE_TYPE && wasEnabled && !virtualBackgroundsEnabled.current) {
        bbbVideoStream.stopVirtualBackground();
        displayPreview();
        return false;
      }
      displayPreview();
      return true;
    } catch (error) {
      handleVirtualBgError(error as Error, type, name);
      return false;
    } finally {
      endCameraLoad();
    }
  }, [displayPreview, handleVirtualBgError, beginCameraLoad, endCameraLoad]);

  // Resolves into true if the background switch is successful, false otherwise
  const handleVirtualBgSelected = useCallback(async (
    type: string,
    name?: string,
    customParams?: CustomBgParams,
    deviceId?: string | null,
    stream?: BBBVideoStream | null,
  ): Promise<boolean> => {
    // @ts-ignore
    const ENABLE_CAMERA_BRIGHTNESS = window.meetingClientSettings.public.app.enableCameraBrightness;
    const CAMERA_BRIGHTNESS_AVAILABLE = ENABLE_CAMERA_BRIGHTNESS && isVirtualBackgroundSupported();
    // Callers that name a stream want the effect on that one: the camera may have been
    // switched while this background was being fetched, and the new one is not theirs
    if (stream && stream !== currentVideoStream.current) return false;
    const targetStream = stream || currentVideoStream.current;

    if (type !== EFFECT_TYPES.NONE_TYPE || (CAMERA_BRIGHTNESS_AVAILABLE && brightness !== 100)) {
      const switched = await startVirtualBackground(targetStream, type, name, customParams);
      if (switched) {
        updateVirtualBackgroundInfo(deviceId, targetStream);
        if (type !== EFFECT_TYPES.NONE_TYPE) setVirtualBackgroundActive(true);
      }
      return switched;
    }
    stopVirtualBackground(targetStream);
    updateVirtualBackgroundInfo(deviceId, targetStream);
    return true;
  }, [brightness, startVirtualBackground, stopVirtualBackground, updateVirtualBackgroundInfo]);

  const applyCustomVirtualBg = useCallback(async (
    type: string,
    name: string,
    uniqueId: string,
    webcamDeviceIdToUse: string | null,
    stream?: BBBVideoStream | null,
  ) => {
    const { backgrounds, loaded } = customVirtualBackgroundsContext;
    let customParams: CustomBgParams | undefined;

    const getCustomParams = (bgs: { [key: string]: CustomBackground }): CustomBgParams => {
      const background = bgs[uniqueId] || Object.values(bgs).find((bg) => bg.uniqueId === uniqueId);
      if (background?.data) {
        return { uniqueId, file: background.data };
      }
      throw new Error('Missing virtual background data');
    };

    if (backgrounds[uniqueId]) {
      customParams = getCustomParams(backgrounds as { [key: string]: CustomBackground });
    } else if (!loaded) {
      // Virtual BG context might not be loaded yet (in case this is
      // skipping the video preview). Load it manually.
      customParams = await new Promise<CustomBgParams>((resolve, reject) => {
        VBGSelectorService.load(
          reject,
          (loadedBgs: { [key: string]: CustomBackground }) => resolve(getCustomParams(loadedBgs)),
        );
      });
      // Backgrounds were turned off while the custom ones were loading
      if (!virtualBackgroundsEnabled.current) return;
    } else {
      throw new Error('Missing virtual background');
    }

    await handleVirtualBgSelected(type, name, customParams, webcamDeviceIdToUse, stream);
  }, [customVirtualBackgroundsContext, handleVirtualBgSelected]);

  const applyStoredVirtualBg = useCallback(async (
    deviceId: string | null = null,
    stream: BBBVideoStream | null = null,
  ) => {
    const webcamDeviceIdToUse = deviceId || webcamDeviceId.current;

    // Apply the virtual background stored in Local/Session Storage, if any
    // If it fails, remove the stored background.
    const virtualBackground = getSessionVirtualBackgroundInfo(webcamDeviceIdToUse as string) as {
      type: string, name: string, uniqueId: string
    };

    try {
      if (virtualBackground) {
        const { type, name, uniqueId } = virtualBackground;
        // Chosen before backgrounds were turned off: there is no control left to remove it
        if (type !== EFFECT_TYPES.NONE_TYPE && !virtualBackgroundsEnabled.current) return;
        // If uniqueId is defined, this is a custom background. Fetch the custom
        // params from the context and apply them
        if (uniqueId) {
          await applyCustomVirtualBg(type, name, uniqueId, webcamDeviceIdToUse, stream);
        } else {
          // Built-in background, just apply it.
          await handleVirtualBgSelected(type, name, undefined, webcamDeviceIdToUse, stream);
        }
        return;
      }

      const { webcamBackgroundURL } = customVirtualBackgroundsContext.backgrounds;
      if (webcamBackgroundURL) {
        // Apply custom background from JOIN URL parameter automatically
        // only if there's not any session background yet.
        const {
          filename, data, type, uniqueId,
        } = webcamBackgroundURL;
        const customParams = { file: data, uniqueId };
        await handleVirtualBgSelected(type, filename, customParams, webcamDeviceIdToUse, stream);
      }
    } catch (error) {
      const { type, name } = virtualBackground || customVirtualBackgroundsContext.backgrounds.webcamBackgroundURL || {};
      handleVirtualBgError(error as Error, type, name);
      removeSessionVirtualBackgroundInfo(webcamDeviceIdToUse);
      throw error;
    }
  }, [
    webcamDeviceId.current,
    customVirtualBackgroundsContext,
    handleVirtualBgSelected,
    handleVirtualBgError,
    applyCustomVirtualBg,
  ]);

  // Turned off during the session: useVirtualBackgroundsTurnedOff only reaches the
  // shared cameras, so the one in the preview drops its background here.
  useEffect(() => {
    if (isVirtualBackgroundsEnabled) return;
    setVirtualBackgroundActive(false);
    const stream = currentVideoStream.current;
    if (!stream) return;
    if (stream.virtualBgType !== EFFECT_TYPES.NONE_TYPE) {
      handleVirtualBgSelected(EFFECT_TYPES.NONE_TYPE);
      removeSessionVirtualBackgroundInfo(webcamDeviceId.current);
    } else {
      // A shared camera may have just dropped it, which swaps the stream to show.
      displayPreview();
    }
  }, [isVirtualBackgroundsEnabled]);

  const updateDeviceId = useCallback((deviceId: string | null) => {
    // Trust the stream over the request: the browser may have handed over another camera
    const actualDeviceId = PreviewService.getVideoStreamDeviceId(currentVideoStream.current) || deviceId;
    webcamDeviceId.current = actualDeviceId;
    // Consumers must render when the captured camera changes, even if other state is unchanged.
    setPreviewDeviceId(actualDeviceId);
    return actualDeviceId;
  }, []);

  const updateCameraBrightnessInfo = useCallback(() => {
    if (currentVideoStream.current) {
      setCameraBrightnessInfo(
        webcamDeviceId.current,
        brightnessState.current.brightness,
        brightnessState.current.wholeImageBrightness,
      );
    }
  }, [webcamDeviceId.current]);

  const startCameraBrightness = useCallback(async (initialState = DEFAULT_BRIGHTNESS_STATE) => {
    // @ts-ignore
    const ENABLE_CAMERA_BRIGHTNESS = window.meetingClientSettings.public.app.enableCameraBrightness;
    const CAMERA_BRIGHTNESS_AVAILABLE = ENABLE_CAMERA_BRIGHTNESS && isVirtualBackgroundSupported();

    if (CAMERA_BRIGHTNESS_AVAILABLE && currentVideoStream.current) {
      const applyStreamBrightnessState = () => {
        if (!currentVideoStream.current) return;
        currentVideoStream.current.changeCameraBrightness(initialState.brightness);
        currentVideoStream.current.toggleCameraBrightnessArea(initialState.wholeImageBrightness);
      };

      if (!currentVideoStream.current?.virtualBgService) {
        // Only start the VB engine if we are applying a non-default brightness
        if (!isEqual(initialState, DEFAULT_BRIGHTNESS_STATE)) {
          const switched = await startVirtualBackground(
            currentVideoStream.current,
            EFFECT_TYPES.NONE_TYPE,
          );
          if (switched) {
            applyStreamBrightnessState();
          }
        }
      } else {
        applyStreamBrightnessState();
      }
    }
  }, [startVirtualBackground]);

  const setCameraBrightnessCb = useCallback(async (newBrightness: number, deviceId?: string | null) => {
    // @ts-ignore
    const ENABLE_CAMERA_BRIGHTNESS = window.meetingClientSettings.public.app.enableCameraBrightness;
    const CAMERA_BRIGHTNESS_AVAILABLE = ENABLE_CAMERA_BRIGHTNESS && isVirtualBackgroundSupported();

    if (CAMERA_BRIGHTNESS_AVAILABLE && currentVideoStream.current) {
      if (currentVideoStream.current?.virtualBgService == null) {
        await startCameraBrightness({ brightness: newBrightness, wholeImageBrightness });
      }
      currentVideoStream.current.changeCameraBrightness(newBrightness);
      setBrightness(newBrightness);
      if (isCameraShared) {
        setCameraBrightnessInfo(deviceId || webcamDeviceId.current, newBrightness, wholeImageBrightness);
      }
    }
  }, [startCameraBrightness, wholeImageBrightness, isCameraShared, webcamDeviceId.current]);

  const handleBrightnessAreaChange = useCallback(async () => {
    // @ts-ignore
    const ENABLE_CAMERA_BRIGHTNESS = window.meetingClientSettings.public.app.enableCameraBrightness;
    const CAMERA_BRIGHTNESS_AVAILABLE = ENABLE_CAMERA_BRIGHTNESS && isVirtualBackgroundSupported();

    if (CAMERA_BRIGHTNESS_AVAILABLE && currentVideoStream.current) {
      setWholeImageBrightness((prev) => {
        const newWholeImageBrightness = !prev;
        if (currentVideoStream.current?.virtualBgService == null) {
          startCameraBrightness({ brightness, wholeImageBrightness: newWholeImageBrightness });
        }
        currentVideoStream.current?.toggleCameraBrightnessArea(newWholeImageBrightness);
        if (isCameraShared) {
          setCameraBrightnessInfo(webcamDeviceId.current, brightness, newWholeImageBrightness);
        }
        return newWholeImageBrightness;
      });
    }
  }, [startCameraBrightness, brightness, isCameraShared, webcamDeviceId.current]);

  const applyStoredBrightness = useCallback(async (deviceId: string | null = null) => {
    const webcamDeviceIdToUse = deviceId || webcamDeviceId.current;
    const cameraBrightness = getCameraBrightnessInfo(webcamDeviceIdToUse) as {
      brightness: number, wholeImageBrightness: boolean
    };
    const stateToApply = (cameraBrightness && !isEqual(cameraBrightness, DEFAULT_BRIGHTNESS_STATE))
      ? cameraBrightness
      : DEFAULT_BRIGHTNESS_STATE;

    setBrightness(stateToApply.brightness);
    setWholeImageBrightness(stateToApply.wholeImageBrightness);
    await startCameraBrightness(stateToApply);
  }, [startCameraBrightness]);

  const getCameraStream = useCallback(async (
    deviceId: string | null,
    profile: CameraProfileProps,
  ) => {
    if (isCameraDisabled.current) return null;

    cameraStreamRequestId.current += 1;
    const requestId = cameraStreamRequestId.current;
    // A newer call terminates this call's stream when it starts, so once superseded
    // this call must not touch the preview state nor report back a device
    const isSuperseded = () => requestId !== cameraStreamRequestId.current;

    setSelectedProfile(profile.id);
    setPreviewError(null);
    beginCameraLoad();

    terminateCameraStream(currentVideoStream.current);
    cleanupStreamAndVideo();

    const acquisition = acquisitionId.current;
    const isStale = () => acquisition !== acquisitionId.current;

    let bbbVideoStream;
    let finalDeviceId: string | null = null;
    try {
      // The return of doGUM is an instance of BBBVideoStream (a thin wrapper over a MediaStream)
      bbbVideoStream = await PreviewService.doGUM(deviceId, profile);
      if (isSuperseded() || isStale()) {
        terminateCameraStream(bbbVideoStream);
        endCameraLoad();
        return null;
      }
      setCurrentVideoStream(bbbVideoStream);
      setDeviceError(null);
      setViewState(VIEW_STATES.found);
      setPermissionDenied(false);
      const updatedDevice = updateDeviceId(deviceId);

      // The camera we got is already shared: reuse its stream instead of capturing it twice
      if (updatedDevice !== deviceId && updatedDevice && PreviewService.hasStream(updatedDevice)) {
        terminateCameraStream(bbbVideoStream);
        bbbVideoStream = PreviewService.getStream(updatedDevice);
        setCurrentVideoStream(bbbVideoStream);
      }
      finalDeviceId = updatedDevice;
    } catch (error) {
      if (isSuperseded()) {
        endCameraLoad();
        return null;
      }
      // When video preview is set to skip, we need some way to bubble errors
      // up to users; so re-throw the error
      if (!shouldSkipVideoPreview()) {
        handlePreviewError('do_gum_preview', error as Error & { name: string }, 'displaying final selection');
      } else {
        endCameraLoad();
        throw error;
      }
    }

    // Restore virtual background and brightness if it was stored in Local/Session Storage
    try {
      if (!isCameraAsContent) {
        await applyStoredVirtualBg(finalDeviceId, bbbVideoStream);
        // Brightness is applied to the current stream, which now belongs to the newer call
        if (isSuperseded()) {
          endCameraLoad();
          return null;
        }
        await applyStoredBrightness(finalDeviceId);
      }
    } catch (error) {
      // Only bubble up errors in this case if we're skipping the video preview
      // This is because virtual background failures are deemed critical when
      // skipping the video preview, but not otherwise
      if (shouldSkipVideoPreview() && !isSuperseded()) {
        endCameraLoad();
        throw error;
      }
    }

    if (isSuperseded()) {
      endCameraLoad();
      return null;
    }

    // Late VBG resolve, or the camera was given up on meanwhile: clean up
    // tracks, stop.
    if (!isMounted.current || isStale()) {
      terminateCameraStream(bbbVideoStream);
      cleanupStreamAndVideo();
      endCameraLoad();
      return null;
    }

    endCameraLoad();
    return finalDeviceId;
  }, [
    isCameraAsContent,
    terminateCameraStream, cleanupStreamAndVideo, setCurrentVideoStream,
    updateDeviceId, handlePreviewError, applyStoredVirtualBg, applyStoredBrightness,
    beginCameraLoad, endCameraLoad,
  ]);

  const getInitialCameraStream = useCallback((deviceId: string | null) => {
    const defaultProfile = !isCameraAsContent
      ? PreviewService.getDefaultProfile()
      : PreviewService.getCameraAsContentProfile();
    if (!defaultProfile) {
      logger.warn({
        logCode: 'video_preview_profile_missing',
        extraInfo: { defaultProfile, isCameraAsContent },
      }, 'Camera profile not found for selected webcam change');
      return Promise.resolve(null);
    }
    return getCameraStream(deviceId, defaultProfile);
  }, [isCameraAsContent, getCameraStream]);

  const populatePreview = useCallback(async ({
    digestedWebcams = [],
    devices,
    areLabelled,
    areIdentified,
    acquisition,
  }: {
    digestedWebcams?: WebcamDevice[];
    devices?: MediaDeviceInfo[];
    areLabelled?: boolean;
    areIdentified?: boolean;
    acquisition?: number;
  } = {}) => {
    const isAcquisitionStale = () => acquisition !== undefined && acquisition !== acquisitionId.current;
    if (devices) VideoService.updateNumberOfDevices(devices);
    // Video preview skip is activated, short circuit via a simpler procedure
    if ((skipPreview || PreviewService.getSkipVideoPreview()) && !forceOpen) {
      try {
        await skipVideoPreview();
        return;
      } catch {
        // The skip already flagged itself as failed and cleaned up: carry on
        // through the regular initialization so the UI is usable again.
      }
    }
    // Late enumerateDevices resolution or acquisition cancelled, stop.
    if (!isMounted.current || isAcquisitionStale()) return;

    let processedCamerasList = digestedWebcams;
    const initialDeviceId = processedCamerasList[0]?.deviceId || webcamDeviceId.current;

    await getInitialCameraStream(initialDeviceId);
    // Late gUM resolve or acquisition cancelled, stop.
    if (!isMounted.current || isAcquisitionStale()) return;

    if (!areLabelled || !areIdentified) {
      // If they aren't labelled or have nullish deviceIds, run
      // enumeration again and get their full versions
      // Why: fingerprinting countermeasures obfuscate those when
      // no permission was granted via gUM
      try {
        const {
          devices: newDevices,
          digestedWebcams: newDigestedWebcams,
        } = await PreviewService.doEnumerateDevices({ priorityDeviceId: webcamDeviceId.current });
        processedCamerasList = newDigestedWebcams;
        VideoService.updateNumberOfDevices(newDevices);
      } catch (error) {
        // Not a critical error beucase it should only affect UI; log it
        // and go ahead
        logger.error({
          logCode: 'video_preview_enumerate_relabel_failure',
          extraInfo: {
            errorName: (error as Error & { name: string }).name, errorMessage: (error as Error).message,
          },
        }, 'enumerateDevices for relabelling failed');
      }
    }

    if (processedCamerasList.length > 0) {
      setAvailableWebcams(processedCamerasList);
      setViewState(VIEW_STATES.found);
      displayPreview();
    } else {
      // There were no webcams coming from enumerateDevices. Throw an error.
      const noWebcamsError = new Error('NotFoundError');
      handleDeviceError('enumerate', noWebcamsError, ': no webcams found');
    }
  }, [
    isMounted,
    webcamDeviceId.current,
    isCameraAsContent,
    skipPreview,
    getCameraStream,
    handleDeviceError,
    setAvailableWebcams,
    setViewState,
    displayPreview,
  ]);

  const selectWebcamDevice = useCallback((deviceId: string | null) => {
    webcamDeviceId.current = deviceId;
    setPreviewDeviceId(deviceId);
  }, []);

  const enumerateWebcams = useCallback(async () => {
    if (!deviceInfo.hasMediaDevices) return;

    // A camera acquisition (or a newer listing) started meanwhile owns the list.
    enumerationId.current += 1;
    const enumeration = enumerationId.current;
    const acquisition = acquisitionId.current;

    try {
      const {
        devices,
        digestedWebcams,
        areIdentified,
      } = await PreviewService.doEnumerateDevices({ priorityDeviceId: webcamDeviceId.current });

      if (!isMounted.current
        || enumeration !== enumerationId.current
        || acquisition !== acquisitionId.current) return;

      VideoService.updateNumberOfDevices(devices);
      // Some browsers hide ids and labels again once every track stops: keep
      // the identified list rather than fall back to an anonymous entry.
      setAvailableWebcams((current: WebcamDevice[]) => {
        const currentIdentified = current.length > 0 && current.every((d) => !!d.deviceId);
        if (!areIdentified && currentIdentified) return current;
        return digestedWebcams;
      });

      if (!currentVideoStream.current && areIdentified) {
        const hasCurrent = !!webcamDeviceId.current
          && digestedWebcams.some((d: WebcamDevice) => d.deviceId === webcamDeviceId.current);
        if (!hasCurrent) {
          const fallbackId = digestedWebcams[0]?.deviceId ?? null;
          webcamDeviceId.current = fallbackId;
          setPreviewDeviceId(fallbackId);
        }
      }
    } catch (error) {
      logger.warn({
        logCode: 'video_preview_enumerate_devices_error',
        extraInfo: {
          errorName: (error as Error & { name: string }).name,
          errorMessage: (error as Error).message,
        },
      }, `Error enumerating video devices: ${(error as Error).message}`);
    }
  }, []);

  const initializeCameras = useCallback(() => {
    if (deviceInfo.hasMediaDevices) {
      const acquisition = acquisitionId.current;
      // @ts-ignore
      const SKIP_INITIAL_ENUM = window.meetingClientSettings.public.media.skipInitialCamEnumeration;
      if (SKIP_INITIAL_ENUM) {
        populatePreview({
          digestedWebcams: [],
          devices: [],
          areLabelled: false,
          areIdentified: false,
          acquisition,
        });
      } else {
        PreviewService.doEnumerateDevices({ priorityDeviceId: webcamDeviceId.current })
          .then((result) => populatePreview({ ...result, acquisition }))
          .catch((error) => {
            // Late enumerateDevices rejection, stop.
            logger.error({
              logCode: 'video_preview_enumerate_failure',
              extraInfo: {
                errorName: error.name,
                errorMessage: error.message,
                errorStack: error.stack,
              },
            }, 'video-preview: enumerateDevices failed');
            // Try populating the preview anyways after an initial gUM is run.
            populatePreview({ acquisition });
          });
      }
    } else {
      // Top-level navigator.mediaDevices is not supported.
      // The session went through the version checking, but somehow ended here.
      // Nothing we can do.
      const error = new Error('NotSupportedError');
      handleDeviceError('mount', error, ': navigator.mediaDevices unavailable');
    }
  }, [populatePreview, webcamDeviceId.current, handleDeviceError]);

  // Opens the camera, so the browser prompts for access if it wasn't granted yet
  const startPreview = useCallback(() => {
    // Read once on purpose: an entry-state decision, not a reactive one.
    if (deferInitialization) return;
    if (isPreviewStarted.current) return;
    isPreviewStarted.current = true;
    setIsAwaitingCameraPermission(false);
    // A disabled camera is opened once it gets enabled
    if (!isCameraDisabled.current) initializeCameras();
  }, [initializeCameras]);

  useEffect(() => {
    isMounted.current = true;
    let permissionStatus: PermissionStatus | null = null;

    // Access may be granted elsewhere while waiting, e.g. by sharing a webcam
    const handlePermissionChange = () => {
      if (isMounted.current && permissionStatus?.state === 'granted') startPreview();
    };

    if (!waitForCameraPermission) {
      startPreview();
    } else {
      // Don't prompt for camera access out of the blue: open the camera right away
      // only if access was already granted, otherwise wait for startPreview
      queryCameraPermission().then((status) => {
        if (!isMounted.current) return;

        if (status?.state === 'granted') {
          startPreview();
          return;
        }

        permissionStatus = status;
        permissionStatus?.addEventListener('change', handlePermissionChange);
        setIsAwaitingCameraPermission(true);
      });
    }

    return () => {
      isMounted.current = false;
      permissionStatus?.removeEventListener('change', handlePermissionChange);
      terminateCameraStream(currentVideoStream.current);
      cleanupStreamAndVideo();
    };
  }, []);

  // A disabled camera (e.g. locked webcam sharing) must not be opened, and is
  // released if it gets disabled while open
  useEffect(() => {
    if (cameraDisabled) {
      isFirstCameraDisabledRun.current = false;
      // Supersede a pending getCameraStream, so it drops the camera it's still opening
      cameraStreamRequestId.current += 1;
      terminateCameraStream(currentVideoStream.current);
      cleanupStreamAndVideo();
      return;
    }

    // The camera is opened by startPreview, so it's only reopened here once the
    // preview has started and the camera gets enabled again
    if (isFirstCameraDisabledRun.current || !isPreviewStarted.current) {
      isFirstCameraDisabledRun.current = false;
      return;
    }

    // Clear a device error from a previous attempt, so a successful retry recovers
    setDeviceError(null);
    setViewState(VIEW_STATES.finding);
    initializeCameras();
  }, [cameraDisabled]);

  useEffect(() => {
    if (viewState === VIEW_STATES.found && !videoRef.current?.srcObject) {
      displayPreview();
    }
  }, [viewState, displayPreview]);

  const handleSelectWebcam = useCallback(async (event: React.ChangeEvent<HTMLSelectElement>) => {
    const deviceId = event.target.value;
    // Resolves into the camera actually streaming, which may not be the requested one
    const finalDeviceId = await getInitialCameraStream(deviceId);
    displayPreview();
    return finalDeviceId;
  }, [getInitialCameraStream, displayPreview]);

  const handleSelectProfile = useCallback(async (event: React.ChangeEvent<HTMLSelectElement>) => {
    const profileId = event.target.value;
    const profile = PreviewService.getCameraProfile(profileId);
    if (!profile) {
      logger.warn({
        logCode: 'video_preview_profile_missing',
        extraInfo: { selectedProfile, isCameraAsContent },
      }, 'Camera profile not found for selected webcam change');
      return;
    }
    await getCameraStream(webcamDeviceId.current, profile);
    displayPreview();
  }, [webcamDeviceId.current, getCameraStream, displayPreview]);

  const handleStartSharing = useCallback(async (deviceId: string) => {
    if (!currentVideoStream.current) return;

    // Only streams that will be shared should be stored in the service.
    // If the store call returns false, we're duplicating stuff. So clean this one
    // up because it's an impostor.
    if (!PreviewService.storeStream(deviceId, currentVideoStream.current)) {
      currentVideoStream.current.stop();
    }

    if (
      currentVideoStream.current?.virtualBgService
        && brightnessState.current.brightness === 100
        && currentVideoStream.current?.virtualBgType === EFFECT_TYPES.NONE_TYPE
    ) {
      stopVirtualBackground(currentVideoStream.current);
    }

    if (!isCameraAsContent) {
      // Store selected profile, camera ID and virtual background in the storage for future use
      PreviewService.changeProfile(selectedProfile);
      PreviewService.changeWebcam(deviceId);
      updateVirtualBackgroundInfo();
      updateCameraBrightnessInfo();
      cleanupStreamAndVideo();
      if (startSharing) startSharing(deviceId);
    } else {
      cleanupStreamAndVideo();
      if (startSharingCameraAsContent) startSharingCameraAsContent(deviceId);
    }
  }, [
    currentVideoStream,
    isCameraAsContent,
    selectedProfile,
    stopVirtualBackground,
    updateVirtualBackgroundInfo,
    updateCameraBrightnessInfo,
    cleanupStreamAndVideo,
    startSharing,
    startSharingCameraAsContent,
  ]);

  const skipVideoPreview = useCallback(() => {
    return getInitialCameraStream(webcamDeviceId.current)
      .then((newDeviceId) => {
        if (isMounted.current && newDeviceId) {
          handleStartSharing(newDeviceId);
        }
      })
      .catch((error) => {
        logger.warn({
          logCode: 'video_preview_skip_failure',
          extraInfo: { errorName: (error as Error & { name: string }).name, errorMessage: error.message },
        }, 'Skipping video preview failed');
        PreviewService.clearWebcamDeviceId();
        PreviewService.clearWebcamProfileId();
        removeSessionVirtualBackgroundInfo(webcamDeviceId.current);
        cleanupStreamAndVideo();
        // Mark the skip as failed so that the component will override any option
        // to skip the video preview and display the default UI
        if (isMounted.current) setSkipPreviewFailed(true);
        throw error;
      });
  }, [getInitialCameraStream, handleStartSharing, cleanupStreamAndVideo]);

  const shouldSkipVideoPreview = useCallback(() => {
    return (skipPreview || PreviewService.getSkipVideoPreview())
      && !forceOpen && !skipPreviewFailed && !isCameraShared;
  }, [skipPreview, forceOpen, skipPreviewFailed, isCameraShared]);

  return {
    // state
    webcamDeviceId: previewDeviceId,
    virtualBackgroundActive,
    availableWebcams,
    selectedProfile,
    viewState,
    deviceError,
    previewError,
    permissionDenied,
    isCameraLoading,
    isAwaitingCameraPermission,
    brightness,
    wholeImageBrightness,
    videoRef,
    currentVideoStream,
    // functions
    enumerateWebcams,
    selectWebcamDevice,
    initializeCameras,
    startPreview,
    displayPreview,
    handleSelectWebcam,
    handleSelectProfile,
    handleVirtualBgSelected,
    setCameraBrightness: setCameraBrightnessCb,
    handleBrightnessAreaChange,
    stopVirtualBackground,
    updateVirtualBackgroundInfo,
    updateCameraBrightnessInfo,
    terminateCameraStream,
    cleanupStreamAndVideo,
    setCurrentVideoStream,
    getInitialCameraStream,
    invalidateCameraAcquisition,
    shouldSkipVideoPreview,
    handleStartSharing,
    applyStoredVirtualBg,
    VIEW_STATES,
  };
};

export default useVideoPreview;
