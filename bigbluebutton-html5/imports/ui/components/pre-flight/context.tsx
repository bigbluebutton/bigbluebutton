import React from 'react';
import type { NetworkTest } from './network-test/useNetworkTest';
import { RoomModeEditableId, RoomModeEditableValues, RoomModeEdits } from './room-mode/settings';

export const AUDIO_MODES = {
  MICROPHONE: 'microphone',
  LISTEN_ONLY: 'listenOnly',
} as const;

export type AudioMode = typeof AUDIO_MODES[keyof typeof AUDIO_MODES];

export interface PreFlightContextValue {
  audioMode: AudioMode;
  setAudioMode: (mode: AudioMode) => void;
  joinMuted: boolean;
  setJoinMuted: (muted: boolean) => void;
  shareCamera: boolean;
  setShareCamera: (share: boolean) => void;
  // Set by the camera setup when the preview degrades to an error state: the
  // camera toggle then reads as off and the join does not try to share it.
  cameraFailed: boolean;
  setCameraFailed: (failed: boolean) => void;
  // Set by the audio selectors and the camera setup when the browser refuses
  // the device: the join waits on the device permission screen meanwhile.
  microphoneDenied: boolean;
  setMicrophoneDenied: (denied: boolean) => void;
  cameraDenied: boolean;
  setCameraDenied: (denied: boolean) => void;
  // Set while the browser has yet to answer for the device, its prompt
  // possibly open: the join waits for the answer. The camera's covers any
  // load of a camera the user turned on, not only its prompt.
  setMicrophonePending: (pending: boolean) => void;
  setCameraPending: (pending: boolean) => void;
  // A pending device the user is about to join with.
  devicesPending: boolean;
  // Bumped by the permission screen's retry: the audio selectors and the
  // camera setup ask the browser again whenever it changes.
  permissionRetry: number;
  // The user passed over a denied microphone where listen only is off: the
  // join carries no audio, and the microphone controls read as such.
  joiningWithoutAudio: boolean;
  // The room mode a moderator picked in the room mode panel, null for none.
  // Only staged here: nothing reaches the room before the join.
  roomMode: string | null;
  // Picking a different mode drops the edits made under the previous one.
  setRoomMode: (roomMode: string | null) => void;
  // The phone layout: a phone, and a tablet while the room mode panel is up,
  // since the panel does not fit beside the setup there.
  phoneLayout: boolean;
  // The moderator's changes to the picked mode's settings, staged the same way.
  roomModeEdits: RoomModeEdits;
  setRoomModeEdit: <K extends RoomModeEditableId>(id: K, value: RoomModeEditableValues[K]) => void;
  // Shared with SetupPanel so the microphone activity preview opens the same
  // device the user picked and waits for the permission check to settle.
  inputDeviceId: string;
  setInputDeviceId: React.Dispatch<React.SetStateAction<string>>;
  microphoneReady: boolean;
  setMicrophoneReady: (ready: boolean) => void;
  // Set by the setup panel so the join can persist the camera selections
  // right before joining: the device when the camera is shared or was picked
  // in the panel, so a camera picked while off is there when it is shared
  // later; profile and virtual background only with the camera shared.
  commitCameraRef: React.MutableRefObject<((sharing: boolean) => void) | null>;
  commit: () => void;
  // The test of the network against the server, run on demand.
  networkTest: NetworkTest;
}

const PreFlightContext = React.createContext<PreFlightContextValue | null>(null);

export const usePreFlight = (): PreFlightContextValue => {
  const context = React.useContext(PreFlightContext);

  if (!context) {
    throw new Error('usePreFlight must be used within a PreFlight component');
  }

  return context;
};

export default PreFlightContext;
