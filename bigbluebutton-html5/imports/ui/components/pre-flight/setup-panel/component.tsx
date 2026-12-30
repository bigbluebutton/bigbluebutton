import React from 'react';
import { defineMessages, useIntl } from 'react-intl';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import MicIcon from '@mui/icons-material/Mic';
import MicOffIcon from '@mui/icons-material/MicOff';
import MenuItem from '@mui/material/MenuItem';
import ProfileStyled from '/imports/ui/components/profile-settings/styles';
import Styled from '../styles';
import AudioSelectors from './audio-selectors/component';
import CameraSetup from './camera-setup/component';
import { AUDIO_MODES, usePreFlight } from '../context';
import { getAudioModeAvailability } from '../audio-options';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import getFromUserSettings from '/imports/ui/services/users-settings';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import { useAudioPreviewStream, useStreamActivity } from '/imports/ui/components/media-setup/audio-test/hooks';

const intlMessages = defineMessages({
  username: {
    id: 'app.profileSettings.usernameTitle',
    description: 'Label for the username title',
  },
  audioModeLabel: {
    id: 'app.preFlight.audioModeLabel',
    description: 'Label for the audio mode selector',
  },
  microphoneOption: {
    id: 'app.audioModal.microphoneLabel',
    description: 'Join with microphone option',
  },
  listenOnlyOption: {
    id: 'app.audioModal.listenOnlyLabel',
    description: 'Join as listen only option',
  },
  muteLabel: {
    id: 'app.actionsBar.muteLabel',
    description: 'Mute microphone label',
  },
  unmuteLabel: {
    id: 'app.actionsBar.unmuteLabel',
    description: 'Unmute microphone label',
  },
});

/**
 * Replica of the profile settings panel, without the parts that only exist once
 * the user is in the meeting (presence status, camera sharing, extra cameras).
 */
const SetupPanel: React.FC = () => {
  const { formatMessage } = useIntl();
  const {
    audioMode,
    setAudioMode,
    joinMuted,
    setJoinMuted,
    microphoneDenied,
    inputDeviceId,
    microphoneReady,
  } = usePreFlight();
  const { animations = true } = useSettings(SETTINGS.APPLICATION) as { animations?: boolean };

  const { data: currentUserData } = useCurrentUser((user) => ({
    name: user.name,
    isModerator: user.isModerator,
  }));
  const { canUseMicrophone, canListenOnly } = getAudioModeAvailability(!!currentUserData?.isModerator);
  const isListenOnly = audioMode === AUDIO_MODES.LISTEN_ONLY;
  // No microphone the toggle could mute: listen only, or one the browser
  // refused (which also covers joining without audio past it).
  const micUnavailable = isListenOnly || microphoneDenied;
  const shouldMonitorMic = !micUnavailable && !joinMuted && microphoneReady;
  const { stream: micStream } = useAudioPreviewStream(inputDeviceId, undefined, shouldMonitorMic);
  const isMicActive = useStreamActivity(micStream);
  const isMicTalking = shouldMonitorMic && isMicActive;

  const KURENTO_CONFIG = window.meetingClientSettings.public.kurento;
  const enableVideo = !!getFromUserSettings('bbb_enable_video', KURENTO_CONFIG.enableVideo);

  const renderMicControl = (overMedia: boolean) => (
    <Styled.PreviewControlButton
      $active={!joinMuted && !micUnavailable}
      $overMedia={overMedia}
      $talking={isMicTalking}
      $animations={animations}
      disabled={micUnavailable}
      onClick={() => setJoinMuted(!joinMuted)}
      aria-label={formatMessage(joinMuted ? intlMessages.unmuteLabel : intlMessages.muteLabel)}
      data-talking={isMicTalking ? 'true' : undefined}
      data-test="preFlightMuteToggle"
    >
      {joinMuted || micUnavailable ? <MicOffIcon /> : <MicIcon />}
    </Styled.PreviewControlButton>
  );

  const renderAudioModeSelector = () => {
    if (!canUseMicrophone || !canListenOnly) return null;

    return (
      <Styled.AudioModeContainer>
        <Styled.AudioModeLabel id="pre-flight-audio-mode-label">
          {formatMessage(intlMessages.audioModeLabel)}
        </Styled.AudioModeLabel>
        <ProfileStyled.DeviceSelector
          labelId="pre-flight-audio-mode-label"
          value={audioMode}
          IconComponent={ExpandMoreIcon}
          onChange={(event) => setAudioMode(event.target.value as typeof audioMode)}
          data-test="preFlightAudioMode"
        >
          <MenuItem value={AUDIO_MODES.MICROPHONE}>
            {formatMessage(intlMessages.microphoneOption)}
          </MenuItem>
          <MenuItem value={AUDIO_MODES.LISTEN_ONLY}>
            {formatMessage(intlMessages.listenOnlyOption)}
          </MenuItem>
        </ProfileStyled.DeviceSelector>
      </Styled.AudioModeContainer>
    );
  };

  const commonSections = (
    <>
      <ProfileStyled.UsernameContainer>
        <ProfileStyled.UsernameTitle>{formatMessage(intlMessages.username)}</ProfileStyled.UsernameTitle>
        <ProfileStyled.Username>{currentUserData?.name ?? ''}</ProfileStyled.Username>
      </ProfileStyled.UsernameContainer>
      <ProfileStyled.Separator />
      {renderAudioModeSelector()}
      <ProfileStyled.DevicesSettingsContainer>
        <AudioSelectors listenOnly={isListenOnly} />
      </ProfileStyled.DevicesSettingsContainer>
    </>
  );

  return (
    <ProfileStyled.RootContainer>
      <ProfileStyled.Separator />
      {enableVideo
        ? (
          <CameraSetup micControl={renderMicControl(true)}>
            {commonSections}
          </CameraSetup>
        )
        : (
          <>
            <Styled.PreviewControlsRow>
              {renderMicControl(false)}
            </Styled.PreviewControlsRow>
            <ProfileStyled.ProfileSettings>
              {commonSections}
            </ProfileStyled.ProfileSettings>
          </>
        )}
    </ProfileStyled.RootContainer>
  );
};

export default SetupPanel;
