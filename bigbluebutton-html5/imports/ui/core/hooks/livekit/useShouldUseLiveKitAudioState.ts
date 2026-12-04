import { useMemo } from 'react';
import { useReactiveVar } from '@apollo/client';
import useMeetingSettings from '/imports/ui/core/local-states/useMeetingSettings';
import audioManagerVar from '/imports/ui/services/audio-manager/reactive';

export const useIsUsingLiveKitAudio = (): boolean => {
  return useReactiveVar(audioManagerVar('isUsingLiveKit'));
};

const useShouldUseLiveKitAudioState = () => {
  const [meetingSettings] = useMeetingSettings();
  const isUsingLiveKit = useIsUsingLiveKitAudio();
  const useLiveKitAudioState = meetingSettings.public.media?.livekit?.audio?.useLiveKitAudioState ?? false;

  return useMemo(() => useLiveKitAudioState && isUsingLiveKit, [useLiveKitAudioState, isUsingLiveKit]);
};

export default useShouldUseLiveKitAudioState;
