/* eslint-disable no-underscore-dangle */
import { useReactiveVar } from '@apollo/client';
import React, { useCallback, useEffect } from 'react';
import deviceInfo from '/imports/utils/deviceInfo';
import { hasMediaDevicesEventTarget } from '/imports/ui/services/webrtc-base/utils';
import AudioManager from '/imports/ui/services/audio-manager';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import { User } from '/imports/ui/Types/user';
import { defineMessages, useIntl } from 'react-intl';
import {
  handleLeaveAudio,
  liveChangeOutputDevice,
  notify,
  toggleMuteMicrophone,
  toggleMuteMicrophoneSystem,
} from './service';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import logger from '/imports/startup/client/logger';
import MuteToggle from './buttons/muteToggle';
import ListenOnly from './buttons/listenOnly';
import LiveSelection from './buttons/LiveSelection';
import useWhoIsTalking from '/imports/ui/core/hooks/useWhoIsTalking';
import useWhoIsUnmuted from '/imports/ui/core/hooks/useWhoIsUnmuted';
import Auth from '/imports/ui/services/auth';
import useToggleVoice from '/imports/ui/components/audio/audio-graphql/hooks/useToggleVoice';
import useIsAudioConnected from '/imports/ui/components/audio/audio-graphql/hooks/useIsAudioConnected';

const AUDIO_INPUT = 'audioinput';
const AUDIO_OUTPUT = 'audiooutput';
const DEFAULT_DEVICE = 'default';

const intlMessages = defineMessages({
  changeAudioDevice: {
    id: 'app.audio.changeAudioDevice',
    description: 'Change audio device button label',
  },
  leaveAudio: {
    id: 'app.audio.leaveAudio',
    description: 'Leave audio dropdown item label',
  },
  muteAudio: {
    id: 'app.actionsBar.muteLabel',
    description: 'Mute audio button label',
  },
  unmuteAudio: {
    id: 'app.actionsBar.unmuteLabel',
    description: 'Unmute audio button label',
  },
  deviceChangeFailed: {
    id: 'app.audioNotification.deviceChangeFailed',
    description: 'Device change failed',
  },
  defaultOutputDeviceLabel: {
    id: 'app.audio.audioSettings.defaultOutputDeviceLabel',
    description: 'Default output device label',
  },
});

interface InputStreamLiveSelectorContainerProps {
  openAudioSettings: (props?: { unmuteOnExit?: boolean }) => void;
}

interface InputStreamLiveSelectorProps extends InputStreamLiveSelectorContainerProps {
  isConnected: boolean;
  isPresenter: boolean;
  isModerator: boolean;
  isAudioLocked: boolean;
  listenOnly: boolean;
  muted: boolean;
  talking: boolean;
  inAudio: boolean;
  showMute: boolean;
  disabled: boolean;
  mediaInterrupted: boolean;
  inputDeviceId: string;
  outputDeviceId: string;
  inputStream: string;
  meetingIsBreakout: boolean;
  away: boolean;
  permissionStatus: string;
  supportsTransparentListenOnly: boolean;
  updateInputDevices: (devices: InputDeviceInfo[]) => void;
  updateOutputDevices: (devices: MediaDeviceInfo[]) => void;
}

const InputStreamLiveSelector: React.FC<InputStreamLiveSelectorProps> = ({
  isConnected,
  isPresenter,
  isModerator,
  isAudioLocked,
  listenOnly,
  muted,
  talking,
  inAudio,
  showMute,
  disabled,
  mediaInterrupted,
  inputDeviceId,
  outputDeviceId,
  inputStream,
  meetingIsBreakout,
  away,
  permissionStatus,
  supportsTransparentListenOnly,
  openAudioSettings,
  updateInputDevices,
  updateOutputDevices,
}) => {
  const intl = useIntl();
  const toggleVoice = useToggleVoice();
  // eslint-disable-next-line no-undef
  const [inputDevices, setInputDevices] = React.useState<InputDeviceInfo[]>([]);
  const [outputDevices, setOutputDevices] = React.useState<MediaDeviceInfo[]>([]);
  const { isMobile } = deviceInfo;
  const { enableDynamicAudioDeviceSelection } = window.meetingClientSettings.public.app;

  const updateRemovedDevices = useCallback((
    audioOutputDevices: MediaDeviceInfo[],
  ) => {
    if (outputDeviceId
      && (outputDeviceId !== DEFAULT_DEVICE)
      && !audioOutputDevices.find((d) => d.deviceId === outputDeviceId)) {
      const fallbackOutputDevice = audioOutputDevices[0];

      if (fallbackOutputDevice?.deviceId) {
        logger.warn({
          logCode: 'audio_output_live_selector',
          extraInfo: {
            fallbackDeviceId: fallbackOutputDevice?.deviceId,
            fallbackDeviceLabel: fallbackOutputDevice?.label,
          },
        }, 'Current output device was removed. Fallback to default device');
        liveChangeOutputDevice(fallbackOutputDevice.deviceId, true).catch(() => {
          notify(intl.formatMessage(intlMessages.deviceChangeFailed), true);
        });
      }
    }
  }, [inputDeviceId, outputDeviceId]);

  const updateDevices = useCallback(() => {
    navigator.mediaDevices.enumerateDevices()
      .then((devices) => {
        const audioInputDevices = devices.filter((i) => i.kind === AUDIO_INPUT);
        const audioOutputDevices = devices.filter((i) => i.kind === AUDIO_OUTPUT);
        setInputDevices(audioInputDevices as InputDeviceInfo[]);
        setOutputDevices(audioOutputDevices);
        // Update audio devices in AudioManager
        updateInputDevices(audioInputDevices as InputDeviceInfo[]);
        updateOutputDevices(audioOutputDevices);

        if (inAudio) updateRemovedDevices(audioOutputDevices);
      })
      .catch((error) => {
        logger.warn({
          logCode: 'audio_device_enumeration_error',
          extraInfo: {
            errorMessage: error.message,
            errorName: error.name,
          },
        }, `Error enumerating audio devices: ${error.message}`);
      });
  }, [inAudio, inputDevices, outputDevices, updateRemovedDevices]);
  useEffect(() => {
    if (hasMediaDevicesEventTarget()) navigator.mediaDevices.addEventListener('devicechange', updateDevices);

    return () => {
      if (hasMediaDevicesEventTarget()) {
        navigator.mediaDevices.removeEventListener('devicechange', updateDevices);
      }
    };
  }, [updateDevices]);

  useEffect(() => {
    if (enableDynamicAudioDeviceSelection) {
      updateDevices();
    }
  }, [permissionStatus]);

  useEffect(() => {
    // If the user has no input device, is connected to audio and unmuted,
    // they need to be *muted* by the system. Further attempts to unmute
    // will open the audio settings modal instead.
    if (inputDeviceId === 'listen-only' && isConnected && !muted) {
      toggleMuteMicrophoneSystem(muted, toggleVoice);
    }
  }, [inputDeviceId, isConnected, muted]);
  const showMutedAlert = Boolean(inAudio && inputStream && !listenOnly && muted && showMute);

  return (
    <>
      {

        enableDynamicAudioDeviceSelection ? (
          <LiveSelection
            listenOnly={listenOnly}
            inputDevices={inputDevices}
            outputDevices={outputDevices}
            inputDeviceId={inputDeviceId}
            outputDeviceId={outputDeviceId}
            meetingIsBreakout={meetingIsBreakout}
            talking={talking}
            muted={muted}
            disabled={disabled || isAudioLocked}
            mediaInterrupted={mediaInterrupted}
            isAudioLocked={isAudioLocked}
            toggleMuteMicrophone={toggleMuteMicrophone}
            away={away}
            supportsTransparentListenOnly={supportsTransparentListenOnly}
            openAudioSettings={openAudioSettings}
            showMutedAlert={showMutedAlert}
            inputStream={inputStream}
            isModerator={isModerator}
            isPresenter={isPresenter}
          />
        ) : (
          <>
            {(isConnected && !listenOnly) && (
              <MuteToggle
                mediaInterrupted={mediaInterrupted}
                talking={talking}
                muted={muted}
                disabled={disabled || isAudioLocked}
                isAudioLocked={isAudioLocked}
                toggleMuteMicrophone={toggleMuteMicrophone}
                away={away}
                openAudioSettings={openAudioSettings}
                noInputDevice={inputDeviceId === 'listen-only'}
                showMutedAlert={showMutedAlert}
                inputStream={inputStream}
                isModerator={isModerator}
                isPresenter={isPresenter}
              />
            )}
            <ListenOnly
              listenOnly={listenOnly}
              handleLeaveAudio={handleLeaveAudio}
              meetingIsBreakout={meetingIsBreakout}
              actAsDeviceSelector={enableDynamicAudioDeviceSelection && isMobile}
            />
          </>
        )
      }
    </>
  );
};

const InputStreamLiveSelectorContainer: React.FC<InputStreamLiveSelectorContainerProps> = ({
  openAudioSettings,
}) => {
  const { data: currentUser } = useCurrentUser((u: Partial<User>) => {
    if (!u.voice) {
      return {
        presenter: u.presenter,
        isModerator: u.isModerator,
      };
    }

    return {
      userId: u.userId,
      presenter: u.presenter,
      isModerator: u.isModerator,
      locked: u?.locked ?? false,
      away: u?.away,
      voice: {
        joined: u?.voice?.joined ?? false,
        deafened: u?.voice?.deafened ?? false,
        listenOnly: u?.voice?.listenOnly ?? false,
      },
    };
  });

  const { data: currentUserTalking } = useWhoIsTalking(Auth.userID as string);
  const { data: currentUserUnmuted } = useWhoIsUnmuted(Auth.userID as string);
  const talking = Boolean(currentUser?.userId && currentUserTalking);
  const muted = Boolean(currentUser?.userId && !currentUserUnmuted);

  const { data: currentMeeting } = useMeeting((m) => {
    return {
      lockSettings: m?.lockSettings,
      isBreakout: m?.isBreakout,
    };
  });
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const isConnecting = useReactiveVar(AudioManager._isConnecting.value) as boolean;
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const isHangingUp = useReactiveVar(AudioManager._isHangingUp.value) as boolean;
  // @ts-expect-error - inferred as ReactiveVar<null> from makeVar(null) in AudioManager, so the cast is rejected
  const inputDeviceId = useReactiveVar(AudioManager._inputDeviceId.value) as string;
  // @ts-expect-error - inferred as ReactiveVar<null> from makeVar(null) in AudioManager, so the cast is rejected
  const outputDeviceId = useReactiveVar(AudioManager._outputDeviceId.value) as string;
  // @ts-expect-error - inferred as ReactiveVar<null> from makeVar(null) in AudioManager, so the cast is rejected
  const inputStream = useReactiveVar(AudioManager._inputStream) as string;
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const permissionStatus = useReactiveVar(AudioManager._permissionStatus.value) as string;
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const supportsTransparentListenOnly = useReactiveVar(AudioManager._transparentListenOnlySupported.value) as boolean;
  const isConnected = useIsAudioConnected();
  // @ts-expect-error - AudioManager is JS, its reactive fields are not typed
  const mediaInterrupted = useReactiveVar(AudioManager._isReconnecting.value) as boolean;

  const updateInputDevices = (devices: InputDeviceInfo[] = []) => {
    AudioManager.inputDevices = devices;
  };
  const updateOutputDevices = (devices: MediaDeviceInfo[] = []) => {
    AudioManager.outputDevices = devices;
  };
  const inAudio = (currentUser?.voice?.joined && !currentUser?.voice?.deafened) ?? false;

  return (
    <InputStreamLiveSelector
      isPresenter={currentUser?.presenter ?? false}
      isModerator={currentUser?.isModerator ?? false}
      isAudioLocked={(!currentUser?.isModerator && currentUser?.locked
        && currentMeeting?.lockSettings?.disableMic) ?? false}
      listenOnly={currentUser?.voice?.listenOnly ?? false}
      muted={muted}
      talking={talking}
      inAudio={inAudio}
      showMute={(inAudio && !currentMeeting?.lockSettings?.disableMic) ?? false}
      isConnected={isConnected}
      disabled={isConnecting || isHangingUp}
      mediaInterrupted={mediaInterrupted}
      inputDeviceId={inputDeviceId}
      outputDeviceId={outputDeviceId}
      inputStream={inputStream}
      meetingIsBreakout={currentMeeting?.isBreakout ?? false}
      away={currentUser?.away ?? false}
      openAudioSettings={openAudioSettings}
      permissionStatus={permissionStatus}
      supportsTransparentListenOnly={supportsTransparentListenOnly}
      updateInputDevices={updateInputDevices}
      updateOutputDevices={updateOutputDevices}
    />
  );
};

export default InputStreamLiveSelectorContainer;
