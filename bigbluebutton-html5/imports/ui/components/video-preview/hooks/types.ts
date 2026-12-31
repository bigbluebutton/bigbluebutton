import React from 'react';
import { Constraints2 } from '/imports/ui/Types/meetingClientSettings';

export interface WebcamDevice {
  deviceId: string;
  label: string;
}

export interface VirtualBgService {
  brightness?: number;
  wholeImageBrightness?: boolean;
}

export interface BBBVideoStream {
  mediaStream: MediaStream;
  originalStream?: MediaStream;
  virtualBgService: VirtualBgService | null;
  virtualBgType: string | null;
  virtualBgName: string | null;
  virtualBgUniqueId: string | null;
  stopVirtualBackground: () => void;
  startVirtualBackground: (type: string, name?: string, customParams?: CustomBgParams) => Promise<void>;
  changeCameraBrightness: (brightness: number) => void;
  toggleCameraBrightnessArea: (wholeImage: boolean) => void;
  once: (event: 'inactive', callback: (event: { id: string }) => void) => void;
  removeListener: (event: 'inactive', callback: (event: { id: string }) => void) => void;
  stop: () => void;
}

export interface CustomBgParams {
  uniqueId?: string;
  file?: File | Blob;
}

export const VIEW_STATES = {
  finding: 'finding',
  found: 'found',
  error: 'error',
};

export const DEFAULT_BRIGHTNESS_STATE = {
  brightness: 100,
  wholeImageBrightness: false,
};

export interface UseVideoPreviewProps {
  initialDeviceId: string | null;
  initialProfileId: string;
  isCameraAsContent?: boolean;
  isCameraShared?: boolean;
  forceOpen?: boolean;
  // Per-instance skip of the preview UI, unlike the global
  // PreviewService.getSkipVideoPreview().
  skipPreview?: boolean;
  // Doesn't enumerate devices nor acquire a stream on mount; the consumer calls
  // initializeCameras() when the user asks for the camera.
  deferInitialization?: boolean;
  // Only open the camera on mount if the browser already granted access to it
  waitForCameraPermission?: boolean;
  cameraDisabled?: boolean;
  // Turned off during the session, the preview drops its background too.
  isVirtualBackgroundsEnabled?: boolean;
  startSharing?: (deviceId: string) => void;
  startSharingCameraAsContent?: (deviceId: string) => void;
  onStreamChange?: (stream: BBBVideoStream | null) => void;
}

export interface UseVideoPreviewReturn {
  webcamDeviceId: string | null;
  virtualBackgroundActive: boolean;
  availableWebcams: WebcamDevice[];
  selectedProfile: string;
  viewState: string;
  deviceError: string | null;
  previewError: string | null;
  // The browser refused the camera; cleared once a stream comes through.
  permissionDenied: boolean;
  isCameraLoading: boolean;
  isAwaitingCameraPermission: boolean;
  brightness: number;
  wholeImageBrightness: boolean;
  videoRef: React.RefObject<HTMLVideoElement>;
  currentVideoStream: React.MutableRefObject<BBBVideoStream | null>;
  getInitialCameraStream: (deviceId: string | null) => Promise<string | null>;
  // Drops whatever camera acquisition is in flight.
  invalidateCameraAcquisition: () => void;
  enumerateWebcams: () => Promise<void>;
  selectWebcamDevice: (deviceId: string | null) => void;
  initializeCameras: () => void;
  startPreview: () => void;
  displayPreview: () => void;
  handleSelectWebcam: (event: React.ChangeEvent<HTMLSelectElement>) => Promise<string | null>;
  handleSelectProfile: (event: React.ChangeEvent<HTMLSelectElement>) => Promise<void>;
  handleVirtualBgSelected: (
    type: string,
    name?: string,
    customParams?: CustomBgParams,
    deviceId?: string | null,
    stream?: BBBVideoStream | null,
  ) => Promise<boolean>;
  setCameraBrightness: (newBrightness: number, deviceId?: string | null) => Promise<void>;
  handleBrightnessAreaChange: () => Promise<void>;
  stopVirtualBackground: (bbbVideoStream: BBBVideoStream | null) => void;
  updateVirtualBackgroundInfo: (deviceId?: string | null, stream?: BBBVideoStream | null) => void;
  updateCameraBrightnessInfo: () => void;
  terminateCameraStream: (stream: BBBVideoStream | null) => void;
  cleanupStreamAndVideo: () => void;
  setCurrentVideoStream: (stream: BBBVideoStream | null) => void;
  handleStartSharing: (deviceId: string) => void;
  shouldSkipVideoPreview: () => boolean;
  applyStoredVirtualBg: (deviceId?: string | null, stream?: BBBVideoStream | null) => Promise<void>;
  VIEW_STATES: typeof VIEW_STATES;
}

export interface CameraProfileProps {
  id: string;
  name: string;
  default?: boolean;
  bitrate: number;
  hidden?: boolean;
  constraints?: Constraints2;
}
export interface CustomBackground {
  uniqueId: string;
  name: string;
  type: string;
  data?: File | Blob;
}
