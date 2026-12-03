/* eslint-disable no-underscore-dangle */
import { useReactiveVar } from '@apollo/client';
import AudioManager from '/imports/ui/services/audio-manager';

export const useIsAudioConnected = ({ ignoreDeafened = false } = {}): boolean => {
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const isConnected = useReactiveVar(AudioManager._isConnected.value) as boolean;
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const isDeafened = useReactiveVar(AudioManager._isDeafened.value) as boolean;

  return isConnected && (!isDeafened || ignoreDeafened);
};

export default useIsAudioConnected;
