import React, {
  useCallback, useEffect, useId, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import VideocamIcon from '@mui/icons-material/Videocam';
import VideocamOffIcon from '@mui/icons-material/VideocamOff';
import ProfileStyled from '/imports/ui/components/profile-settings/styles';
import CameraPreview from '/imports/ui/components/media-setup/camera-preview/component';
import Styled from '../../styles';
import {
  CameraBrightnessInput,
  CameraDeviceSelector,
  CameraQualitySelector,
  CameraVirtualBackground,
} from '/imports/ui/components/camera-settings/component';
import { usePreFlight } from '../../context';
import PreviewService from '/imports/ui/components/video-preview/service';
import useVideoPreview from '/imports/ui/components/video-preview/hooks/useVideoPreview';
import {
  EFFECT_TYPES,
  getSessionVirtualBackgroundInfo,
} from '/imports/ui/services/virtual-background/service';
import getVirtualBackgroundAvailability from '../../features';
import usePreFlightRoomConfig from '../../room-config';
import { useStorageKey } from '/imports/ui/services/storage/hooks';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import deviceInfo from '/imports/utils/deviceInfo';

const intlMessages: { [key: string]: { id: string; description?: string } } = defineMessages({
  cameraLabel: {
    id: 'app.videoPreview.cameraLabel',
    description: 'Camera dropdown label',
  },
  findingWebcamsLabel: {
    id: 'app.videoPreview.findingWebcamsLabel',
    description: 'Finding webcams label',
  },
  enableCameraLabel: {
    id: 'app.preFlight.enableCameraLabel',
    description: 'Label for the camera toggle when the camera is disabled',
  },
  disableCameraLabel: {
    id: 'app.preFlight.disableCameraLabel',
    description: 'Label for the camera toggle when the camera is enabled',
  },
  cameraDisabledLabel: {
    id: 'app.preFlight.cameraDisabledLabel',
    description: 'Placeholder shown in the preview when the camera is disabled',
  },
  permissionPending: {
    id: 'app.preFlight.devicePermissionPending',
    description: 'Shown under a device selector whose permission the browser refused',
  },
});

interface CameraSetupProps {
  micControl: React.ReactNode;
  // Rendered above the camera sections: preview, username, audio, then camera.
  children: React.ReactNode;
}

const CameraSetup: React.FC<CameraSetupProps> = ({ micControl, children }) => {
  const { formatMessage } = useIntl();
  const {
    shareCamera,
    setShareCamera,
    cameraFailed,
    setCameraFailed,
    setCameraDenied,
    setCameraPending,
    permissionRetry,
    commitCameraRef,
  } = usePreFlight();
  const cameraErrorId = useId();
  // Bumped when the browser's own camera permission changes, so a grant made
  // in the site settings clears the denial without a retry, as the
  // microphone's does.
  const [permissionChanges, setPermissionChanges] = useState(0);

  const roomConfig = usePreFlightRoomConfig();
  const {
    isVirtualBackgroundsEnabled,
    isCustomVirtualBackgroundsEnabled,
  } = getVirtualBackgroundAvailability(roomConfig);

  const settingsStorage = window.meetingClientSettings.public.app.userSettingsStorage;
  const lastUsedWebcamDeviceId = useStorageKey('WebcamDeviceId', settingsStorage) as string || null;

  // Enumerating on mount would light up the camera behind a toggle reading "off".
  const camerasInitialized = useRef(shareCamera);
  const [hasEnumeratedWebcams, setHasEnumeratedWebcams] = useState(shareCamera);
  // The camera picked in this panel, if any. With the camera off,
  // webcamDeviceId may be enumerateWebcams' fallback, the first camera
  // listed, which is not a choice: the join saves it only when it is the pick.
  const pickedWebcamDeviceId = useRef<string | null>(null);

  const {
    webcamDeviceId,
    virtualBackgroundActive,
    availableWebcams,
    selectedProfile,
    viewState,
    deviceError,
    previewError,
    permissionDenied,
    isCameraLoading,
    brightness,
    videoRef,
    currentVideoStream,
    VIEW_STATES,
    enumerateWebcams,
    selectWebcamDevice,
    handleSelectWebcam,
    handleSelectProfile,
    handleVirtualBgSelected,
    setCameraBrightness,
    stopVirtualBackground,
    applyStoredVirtualBg,
    updateVirtualBackgroundInfo,
    updateCameraBrightnessInfo,
    getInitialCameraStream,
    invalidateCameraAcquisition,
    terminateCameraStream,
    cleanupStreamAndVideo,
    displayPreview,
    initializeCameras,
  } = useVideoPreview({
    initialDeviceId: lastUsedWebcamDeviceId,
    initialProfileId: PreviewService.getDefaultProfile()?.id ?? '',
    isCameraShared: false,
    forceOpen: true,
    deferInitialization: !camerasInitialized.current,
    isVirtualBackgroundsEnabled,
  });

  const [virtualBackgroundChecked, setVirtualBackgroundChecked] = useState(() => {
    const vbgInfo = lastUsedWebcamDeviceId ? getSessionVirtualBackgroundInfo(lastUsedWebcamDeviceId) : null;
    return !!vbgInfo && vbgInfo.type !== EFFECT_TYPES.NONE_TYPE;
  });

  useEffect(() => {
    if (virtualBackgroundActive !== virtualBackgroundChecked) {
      setVirtualBackgroundChecked(virtualBackgroundActive);
    }
  }, [virtualBackgroundActive]);

  useEffect(() => {
    commitCameraRef.current = (sharing) => {
      if (!webcamDeviceId) return;
      if (!sharing && webcamDeviceId !== pickedWebcamDeviceId.current) return;
      PreviewService.changeWebcam(webcamDeviceId);
      if (!sharing) return;
      if (selectedProfile) PreviewService.changeProfile(selectedProfile);
      updateVirtualBackgroundInfo();
      updateCameraBrightnessInfo();
    };

    return () => {
      commitCameraRef.current = null;
    };
  }, [webcamDeviceId, selectedProfile, updateVirtualBackgroundInfo, updateCameraBrightnessInfo]);

  // A failed preview reads as off on the toggle, so a click retries it
  // instead of turning off a camera the user cannot see. A refused one reads
  // as on, still flagged, and a click turns it off: asking again is the
  // permission screen's retry.
  const cameraOn = shareCamera && (!cameraFailed || permissionDenied);

  const handleToggleCamera = useCallback(() => {
    if (cameraOn) {
      invalidateCameraAcquisition();
      terminateCameraStream(currentVideoStream.current);
      cleanupStreamAndVideo();
      setShareCamera(false);
      return;
    }

    setShareCamera(true);

    // First enable: the enumeration deferred at mount runs now and acquires the
    // stream itself.
    if (!camerasInitialized.current) {
      camerasInitialized.current = true;
      initializeCameras();
      return;
    }

    // A null device means the acquisition was dropped meanwhile.
    getInitialCameraStream(webcamDeviceId).then((deviceId) => {
      if (!deviceId) return;
      displayPreview();
      if (availableWebcams.length === 0 || availableWebcams.some((d) => !d.deviceId || !d.label)) {
        enumerateWebcams();
      }
    });
  }, [
    cameraOn,
    webcamDeviceId,
    availableWebcams,
    enumerateWebcams,
    invalidateCameraAcquisition,
    terminateCameraStream,
    cleanupStreamAndVideo,
    getInitialCameraStream,
    initializeCameras,
    displayPreview,
    setShareCamera,
  ]);

  useEffect(() => {
    if (shareCamera || isCameraLoading || !currentVideoStream.current) return;
    terminateCameraStream(currentVideoStream.current);
    cleanupStreamAndVideo();
  }, [
    shareCamera,
    isCameraLoading,
    viewState,
    webcamDeviceId,
    terminateCameraStream,
    cleanupStreamAndVideo,
  ]);

  const refreshWebcams = useCallback(() => {
    enumerateWebcams().finally(() => setHasEnumeratedWebcams(true));
  }, [enumerateWebcams]);

  useEffect(() => {
    if (!shareCamera) refreshWebcams();
  }, [shareCamera, permissionChanges, refreshWebcams]);

  useEffect(() => {
    if (!deviceInfo.hasMediaDevices) return undefined;

    navigator.mediaDevices.addEventListener('devicechange', refreshWebcams);

    return () => {
      navigator.mediaDevices.removeEventListener('devicechange', refreshWebcams);
    };
  }, [refreshWebcams]);

  const hasCameraError = shareCamera && (viewState === VIEW_STATES.error || !!previewError);

  // An empty device list only means "no webcam" once enumeration has run.
  let emptyDeviceLabel;
  if ((!shareCamera && !hasEnumeratedWebcams) || (shareCamera && viewState === VIEW_STATES.finding)) {
    emptyDeviceLabel = formatMessage(intlMessages.findingWebcamsLabel);
  }

  useEffect(() => {
    setCameraFailed(hasCameraError);
  }, [hasCameraError]);

  useEffect(() => {
    setCameraDenied(permissionDenied);
  }, [permissionDenied]);

  // Any load while the toggle is on, its permission prompt included; a failed
  // acquisition ends it.
  const cameraPending = shareCamera && isCameraLoading && !hasCameraError;

  useEffect(() => {
    setCameraPending(cameraPending);
  }, [cameraPending]);

  useEffect(() => () => setCameraPending(false), []);

  useEffect(() => {
    let permission: PermissionStatus | null = null;
    let cancelled = false;
    const handleChange = () => setPermissionChanges((count) => count + 1);

    navigator.permissions?.query({ name: 'camera' as PermissionName })
      .then((status) => {
        if (cancelled) return;
        permission = status;
        permission.addEventListener('change', handleChange);
      })
      // Not every browser names the camera here; the retry still works.
      .catch(() => null);

    return () => {
      cancelled = true;
      permission?.removeEventListener('change', handleChange);
    };
  }, []);

  // The retry runs the whole initialization again: a refused gUM leaves the
  // device list obfuscated, and only a fresh enumeration relabels it.
  useEffect(() => {
    if ((!permissionRetry && !permissionChanges) || !shareCamera || !permissionDenied) return;
    initializeCameras();
  }, [permissionRetry, permissionChanges]);

  const resolvedWebcamDeviceId = availableWebcams.some((d) => d.deviceId === webcamDeviceId)
    ? (webcamDeviceId ?? '')
    : (availableWebcams[0]?.deviceId ?? '');
  const selectedWebcamDeviceId = (!shareCamera || !previewError) ? resolvedWebcamDeviceId : '';

  const handleSelectCameraDevice = useCallback((deviceId: string) => {
    if (!deviceId) return;
    pickedWebcamDeviceId.current = deviceId;

    if (shareCamera) {
      handleSelectWebcam({
        target: { value: deviceId },
      } as React.ChangeEvent<HTMLSelectElement>);
      return;
    }

    // Saved on join through commitCameraRef, like the rest of the setup.
    selectWebcamDevice(deviceId);
  }, [shareCamera, handleSelectWebcam, selectWebcamDevice]);

  const showPermissionError = shareCamera && permissionDenied;

  const handleVirtualBgChange = useCallback((checked: boolean) => {
    setVirtualBackgroundChecked(checked);

    if (!checked) {
      stopVirtualBackground(currentVideoStream.current);
      return;
    }

    applyStoredVirtualBg(webcamDeviceId);
  }, [stopVirtualBackground, applyStoredVirtualBg, webcamDeviceId]);

  const renderWebcamPreview = () => {
    const Settings = getSettingsSingletonInstance();
    const { animations } = Settings.application;

    return (
      <CameraPreview
        viewState={viewState}
        videoRef={videoRef}
        findingLabel={formatMessage(intlMessages.findingWebcamsLabel)}
        animations={animations}
        statusContainer={Styled.PreviewPlaceholder}
        deviceError={deviceError}
        previewError={previewError}
        placeholder={!shareCamera ? formatMessage(intlMessages.cameraDisabledLabel) : null}
      >
        <Styled.PreviewControls>
          {micControl}
          <Styled.PreviewControlButton
            $active={cameraOn}
            onClick={handleToggleCamera}
            aria-label={formatMessage(cameraOn
              ? intlMessages.disableCameraLabel
              : intlMessages.enableCameraLabel)}
            data-test="preFlightCameraToggle"
          >
            {cameraOn ? <VideocamIcon /> : <VideocamOffIcon />}
          </Styled.PreviewControlButton>
        </Styled.PreviewControls>
      </CameraPreview>
    );
  };

  return (
    <>
      {renderWebcamPreview()}
      <ProfileStyled.ProfileSettings>
        {children}
        <ProfileStyled.Separator />
        <ProfileStyled.DevicesSettingsContainer>
          <ProfileStyled.DeviceContainer>
            <ProfileStyled.IconCamera />
            <CameraDeviceSelector
              devices={availableWebcams}
              value={selectedWebcamDeviceId}
              onChange={handleSelectCameraDevice}
              emptyLabel={emptyDeviceLabel}
              placeholder={formatMessage(intlMessages.cameraLabel)}
              error={showPermissionError}
              describedBy={showPermissionError ? cameraErrorId : undefined}
              dataTest="preFlightCameraDevice"
            />
          </ProfileStyled.DeviceContainer>
          {showPermissionError && (
            <ProfileStyled.DeviceFieldError id={cameraErrorId} data-test="preFlightCameraDeviceError">
              {formatMessage(intlMessages.permissionPending)}
            </ProfileStyled.DeviceFieldError>
          )}
          <ProfileStyled.DeviceContainer>
            <ProfileStyled.WbSunnyIcon />
            <CameraBrightnessInput
              brightness={brightness}
              onChange={(value) => setCameraBrightness(value, webcamDeviceId)}
              disabled={!shareCamera || isCameraLoading}
            />
          </ProfileStyled.DeviceContainer>
          <ProfileStyled.DeviceContainer>
            <CameraQualitySelector
              value={selectedProfile || ''}
              onChange={handleSelectProfile}
              disabled={!shareCamera}
              dataTest="preFlightCameraQuality"
            />
          </ProfileStyled.DeviceContainer>
        </ProfileStyled.DevicesSettingsContainer>
        {isVirtualBackgroundsEnabled && shareCamera && (
          <ProfileStyled.VirtualBackgroundContainer>
            <CameraVirtualBackground
              checked={virtualBackgroundChecked}
              onCheckedChange={handleVirtualBgChange}
              onSelected={(type, name, customParams) => handleVirtualBgSelected(
                type, name, customParams, webcamDeviceId,
              )}
              initialState={(webcamDeviceId && getSessionVirtualBackgroundInfo(webcamDeviceId))
                || { type: EFFECT_TYPES.NONE_TYPE, name: 'None' }}
              isCustomVirtualBackgroundsEnabled={isCustomVirtualBackgroundsEnabled}
              locked={isCameraLoading}
              hideNotificationToasts
            />
          </ProfileStyled.VirtualBackgroundContainer>
        )}
      </ProfileStyled.ProfileSettings>
    </>
  );
};

export default CameraSetup;
