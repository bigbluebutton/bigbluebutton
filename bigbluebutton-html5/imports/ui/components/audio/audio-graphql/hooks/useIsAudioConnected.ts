import { useReactiveVar } from '@apollo/client';
import audioManagerVar from '/imports/ui/services/audio-manager/reactive';

export const useIsAudioConnected = ({ ignoreDeafened = false } = {}): boolean => {
  const isConnected = useReactiveVar(audioManagerVar('isConnected'));
  const isDeafened = useReactiveVar(audioManagerVar('isDeafened'));

  return isConnected && (!isDeafened || ignoreDeafened);
};

export default useIsAudioConnected;
