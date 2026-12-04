import { ReactiveVar } from '@apollo/client';
import AudioManager from '/imports/ui/services/audio-manager';

// The reactive state AudioManager keeps. Its class is still JS and creates most
// of these fields dynamically (defineProperties), so the types are stated here.
export interface AudioManagerState {
  isMuted: boolean;
  isConnected: boolean;
  isConnecting: boolean;
  isHangingUp: boolean;
  isListenOnly: boolean;
  isEchoTest: boolean;
  isTalking: boolean;
  isDeafened: boolean;
  isWaitingPermissions: boolean;
  error: boolean | null;
  autoplayBlocked: boolean;
  isReconnecting: boolean;
  bypassGUM: boolean;
  permissionStatus: PermissionState | null;
  transparentListenOnlySupported: boolean;
  isUsingLiveKit: boolean;
  inputDeviceId: string | null;
  outputDeviceId: string | null;
  inputStream: MediaStream | null;
}

type Holder<T> = { value: ReactiveVar<T> };

/**
 * Returns the reactive variable behind a field of AudioManager, to be used
 * with useReactiveVar.
 */
const audioManagerVar = <K extends keyof AudioManagerState>(key: K): ReactiveVar<AudioManagerState[K]> => {
  const fields = AudioManager as unknown as Record<string, unknown>;
  // inputStream is the only field stored as the variable itself
  const field = fields[`_${key}`];
  if (key === 'inputStream') return field as ReactiveVar<AudioManagerState[K]>;
  return (field as Holder<AudioManagerState[K]>).value;
};

export default audioManagerVar;
