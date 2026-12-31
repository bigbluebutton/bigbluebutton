import React, {
  useCallback, useContext, useEffect, useMemo, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { ThemeProvider } from '@mui/material/styles';
import ReactModal from 'react-modal';
import Styled from './styles';
import SetupPanel from './setup-panel/component';
import { PreFlightErrorDialog } from './error-screen/component';
import PreFlightSettings from './settings/component';
import PanelTabs from './panel-tabs/component';
import NetworkTest from './network-test/component';
import useNetworkTest from './network-test/useNetworkTest';
import {
  DevicePermissionActions,
  DevicePermissionHeader,
} from './error-screen/device-permission/component';
import PreFlightContext, { AUDIO_MODES, AudioMode } from './context';
import {
  RoomModeChoice,
  RoomModeEditableId,
  RoomModeEditableValues,
  RoomModeEdits,
} from './room-mode/settings';
import {
  getRoomModeOnCreate,
  isNetworkTestEnabled,
  setPreFlightCompleted,
  setPreFlightShareCamera,
} from './service';
import { getAudioModeAvailability } from './audio-options';
import { LoadingContext } from '/imports/ui/components/common/loading-screen/loading-screen-HOC/component';
import { getStoredAudioInputDeviceId } from '/imports/api/audio/client/bridge/service';
import AudioService, {
  setUserSelectedListenOnly,
  setUserSelectedMicrophone,
} from '/imports/ui/components/audio/service';
import Storage from '/imports/ui/services/storage/session';
import { CustomBackgroundsProvider } from '/imports/ui/components/video-preview/virtual-background/context';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import getFromUserSettings from '/imports/ui/services/users-settings';
import meetingStaticData from '/imports/ui/core/singletons/meetingStaticData';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import { setDarkTheme } from '/imports/ui/components/app/service';
import { getInitialFontSize } from '/imports/ui/components/settings/service';
import GlobalStyles from '/imports/ui/stylesheets/styled-components/globalStyles';
import useCurrentLocale from '/imports/ui/core/local-states/useCurrentLocale';
import { applyLocaleToDocument, getRestoredLocale } from '/imports/startup/client/intlAdapter';
import muiThemes from '/imports/ui/services/theme/mui';

const intlMessages = defineMessages({
  title: {
    id: 'app.preFlight.title',
    description: 'Title of the pre-flight setup panel',
  },
  devicesTab: {
    id: 'app.preFlight.roomMode.tabs.devices',
    description: 'Phone tab holding the setup panel, beside the room mode tab',
  },
  roomModeTab: {
    id: 'app.preFlight.roomMode.tabs.room',
    description: 'Phone tab holding the room mode panel',
  },
});

export interface PreFlightError {
  header: React.ReactNode;
  actions: React.ReactNode;
  // Closing the phone dialog.
  onClose: () => void;
}

interface PreFlightProps {
  // The session heading and whatever states it: above the panel on a phone,
  // beside it otherwise.
  header: React.ReactNode;
  // The session info above an error; left out while there is none.
  topInfo?: React.ReactNode;
  // The header already names the session (the join step): a phone, which
  // keeps the header behind the error dialog, then leaves the info out rather
  // than name the session twice.
  headerNamesSession?: boolean;
  // What commits the setup - the join button. Rendered after the panel in both
  // layouts, so it never precedes the controls it commits.
  actions?: React.ReactNode;
  // Off for an invalid guest and for one denied before the panel came up: no
  // camera stream and no microphone prompt.
  showSetupPanel?: boolean;
  // An error that interrupts the screen: it takes the header's and the
  // actions' place beside the panel, and opens as a dialog over the unchanged
  // screen on a phone.
  error?: PreFlightError | null;
  // Set to the setup's commit, for a join the screen's own button does not
  // start: a retry after a stalled join carries what was changed meanwhile.
  // Returns false, committing nothing, while a denied device holds the join
  // or the browser has yet to answer for one.
  commitRef?: React.MutableRefObject<(() => boolean) | null>;
  // Set on each commit to the room mode picked, with its edits, so the join can
  // apply them once the user is in. Null while no mode is picked or while the
  // room mode panel is not on screen.
  roomModeChoiceRef?: React.MutableRefObject<RoomModeChoice | null>;
  // On once the user may join, until the join is underway: a denied device
  // then holds the screen on the permission error until it is sorted out. A
  // waiting guest keeps the lobby, with the device flagged in the panel.
  gateJoinOnDevices?: boolean;
  // A second panel beside the setup one (the moderator's room mode panel): it
  // takes the header's place, with the actions as its footer, and the two
  // panels become tabs on a phone. An error still takes its place.
  panel?: React.ReactNode;
  // Lays the screen out as on a phone: the header above, the panels as tabs,
  // the actions pinned to the bottom and an error as a dialog.
  phoneLayout?: boolean;
}

const PreFlight: React.FC<PreFlightProps> = ({
  header,
  topInfo = null,
  headerNamesSession = false,
  actions = null,
  showSetupPanel = true,
  error = null,
  gateJoinOnDevices = false,
  commitRef,
  roomModeChoiceRef,
  panel = null,
  phoneLayout = false,
}) => {
  const intl = useIntl();
  const loadingContextInfo = useContext(LoadingContext);
  const { data: currentUserData, loading: currentUserLoading } = useCurrentUser((u) => ({
    isModerator: u.isModerator,
  }));
  const isRoleLoaded = !currentUserLoading && !!currentUserData;
  const { canUseMicrophone, canListenOnly } = getAudioModeAvailability(!!currentUserData?.isModerator);
  // The screen mounts outside App, so nothing has resolved the theme yet: the
  // boot script only knows what was persisted, while the setting also carries
  // bbb_prefer_dark_theme and the system preference.
  const { darkTheme } = useSettings(SETTINGS.APPLICATION) as { darkTheme?: boolean };

  const [audioMode, setAudioModeState] = useState<AudioMode>(
    canUseMicrophone ? AUDIO_MODES.MICROPHONE : AUDIO_MODES.LISTEN_ONLY,
  );
  const [joinMuted, setJoinMutedState] = useState(
    () => !!meetingStaticData.getMeetingData()?.voiceSettings?.muteOnStart,
  );
  const [shareCamera, setShareCamera] = useState(() => {
    const KURENTO_CONFIG = window.meetingClientSettings.public.kurento;
    const enableVideo = getFromUserSettings('bbb_enable_video', KURENTO_CONFIG.enableVideo);
    const autoShareWebcam = getFromUserSettings('bbb_auto_share_webcam', KURENTO_CONFIG.autoShareWebcam);
    return !!enableVideo && !!autoShareWebcam;
  });
  const [cameraFailed, setCameraFailed] = useState(false);
  const [microphoneDenied, setMicrophoneDenied] = useState(false);
  const [cameraDenied, setCameraDenied] = useState(false);
  const [microphonePending, setMicrophonePending] = useState(false);
  const [cameraPending, setCameraPending] = useState(false);
  const [permissionRetry, setPermissionRetry] = useState(0);
  // Where listen only is off, a denied microphone can still be passed over:
  // the user joins without audio and can join it from the session.
  const [microphoneSkipped, setMicrophoneSkipped] = useState(false);
  // Without the panel nothing reads this, so a mode from the create is never applied.
  const [roomMode, setRoomModeState] = useState<string | null>(getRoomModeOnCreate);
  const [roomModeEdits, setRoomModeEdits] = useState<RoomModeEdits>({});
  // Edits belong to the mode they were made under: switching mode, or clearing
  // it, starts the next one from its preset.
  const setRoomMode = useCallback((next: string | null) => {
    if (next !== roomMode) setRoomModeEdits({});
    setRoomModeState(next);
  }, [roomMode]);
  const setRoomModeEdit = useCallback(<K extends RoomModeEditableId>(
    id: K,
    value: RoomModeEditableValues[K],
  ) => {
    setRoomModeEdits((edits) => ({ ...edits, [id]: value }));
  }, []);
  const [inputDeviceId, setInputDeviceId] = useState<string>(
    () => (getStoredAudioInputDeviceId() as string) || '',
  );
  const [microphoneReady, setMicrophoneReady] = useState(false);
  const networkTest = useNetworkTest();
  const commitCameraRef = useRef<((sharing: boolean) => void) | null>(null);
  const audioModeTouched = useRef(false);

  useEffect(() => {
    setDarkTheme(darkTheme);
  }, [darkTheme]);

  const [currentLocale, setCurrentLocale] = useCurrentLocale();
  // IntlAdapter does it after the join: without it, the pre-flight shows (and
  // the settings save) the browser's locale over the one the user picked.
  useEffect(() => {
    const restoredLocale = getRestoredLocale(currentLocale);
    if (restoredLocale) setCurrentLocale(restoredLocale);
  }, []);

  useEffect(() => {
    if (currentLocale) applyLocaleToDocument(currentLocale);
  }, [currentLocale]);

  // Done by App after the join.
  useEffect(() => {
    document.getElementsByTagName('html')[0].style.fontSize = getInitialFontSize();
    ReactModal.setAppElement('#app');
  }, []);

  useEffect(() => {
    if (loadingContextInfo.isLoading) {
      loadingContextInfo.setLoading(false);
    }
  }, [loadingContextInfo.isLoading]);

  // The role only arrives on a later render, so the default is re-derived when
  // it lands - unless the user has already picked a mode.
  useEffect(() => {
    if (!isRoleLoaded || audioModeTouched.current) return;
    setAudioModeState(canUseMicrophone ? AUDIO_MODES.MICROPHONE : AUDIO_MODES.LISTEN_ONLY);
  }, [isRoleLoaded, canUseMicrophone]);

  // Keep an explicit choice within what the meeting allows.
  useEffect(() => {
    if (!isRoleLoaded) return;
    if (!canUseMicrophone && audioMode === AUDIO_MODES.MICROPHONE) {
      setAudioModeState(AUDIO_MODES.LISTEN_ONLY);
    }
    if (!canListenOnly && canUseMicrophone && audioMode === AUDIO_MODES.LISTEN_ONLY) {
      setAudioModeState(AUDIO_MODES.MICROPHONE);
    }
  }, [isRoleLoaded, canUseMicrophone, canListenOnly, audioMode]);

  const setAudioMode = useCallback((mode: AudioMode) => {
    audioModeTouched.current = true;
    setAudioModeState(mode);
  }, []);

  const setJoinMuted = useCallback((muted: boolean) => {
    setJoinMutedState(muted);
  }, []);

  const joiningWithoutAudio = audioMode === AUDIO_MODES.MICROPHONE
    && microphoneDenied && microphoneSkipped;
  // A denial only matters for what the user is about to join with.
  const microphoneBlocked = microphoneDenied && audioMode === AUDIO_MODES.MICROPHONE
    && !microphoneSkipped;
  const cameraBlocked = cameraDenied && shareCamera;
  const devicesBlocked = microphoneBlocked || cameraBlocked;
  const devicesPending = (microphonePending && audioMode === AUDIO_MODES.MICROPHONE
    && !microphoneSkipped) || (cameraPending && shareCamera);

  const hasRoomModePanel = panel !== null;

  const commit = useCallback(() => {
    const listenOnly = audioMode === AUDIO_MODES.LISTEN_ONLY;

    setUserSelectedMicrophone(!listenOnly && !joiningWithoutAudio);
    setUserSelectedListenOnly(listenOnly);

    if (!listenOnly) {
      Storage.setItem(AudioService.getStorageMuteStateKey(), joinMuted);
    }

    const willShareCamera = shareCamera && !cameraFailed;

    setPreFlightShareCamera(willShareCamera);
    if (!cameraFailed) commitCameraRef.current?.(willShareCamera);

    if (roomModeChoiceRef) {
      // A pick whose panel went away (another moderator set the mode) is not applied.
      // eslint-disable-next-line no-param-reassign
      roomModeChoiceRef.current = hasRoomModePanel && roomMode
        ? { modeId: roomMode, edits: roomModeEdits }
        : null;
    }

    setPreFlightCompleted(true);
  }, [
    audioMode,
    joinMuted,
    shareCamera,
    cameraFailed,
    joiningWithoutAudio,
    roomMode,
    roomModeEdits,
    roomModeChoiceRef,
    hasRoomModePanel,
  ]);

  useEffect(() => {
    if (!commitRef) return undefined;
    // eslint-disable-next-line no-param-reassign
    commitRef.current = () => {
      if (devicesBlocked || devicesPending) return false;
      commit();
      return true;
    };

    return () => {
      // eslint-disable-next-line no-param-reassign
      commitRef.current = null;
    };
  }, [commitRef, commit, devicesBlocked, devicesPending]);

  const contextValue = useMemo(() => ({
    audioMode,
    setAudioMode,
    joinMuted,
    setJoinMuted,
    shareCamera,
    setShareCamera,
    cameraFailed,
    setCameraFailed,
    microphoneDenied,
    setMicrophoneDenied,
    cameraDenied,
    setCameraDenied,
    setMicrophonePending,
    setCameraPending,
    devicesPending,
    permissionRetry,
    joiningWithoutAudio,
    roomMode,
    setRoomMode,
    phoneLayout,
    roomModeEdits,
    setRoomModeEdit,
    inputDeviceId,
    setInputDeviceId,
    microphoneReady,
    setMicrophoneReady,
    commitCameraRef,
    commit,
    networkTest,
  }), [
    audioMode,
    setAudioMode,
    joinMuted,
    setJoinMuted,
    shareCamera,
    cameraFailed,
    microphoneDenied,
    cameraDenied,
    devicesPending,
    permissionRetry,
    joiningWithoutAudio,
    roomMode,
    setRoomMode,
    phoneLayout,
    roomModeEdits,
    setRoomModeEdit,
    inputDeviceId,
    microphoneReady,
    commit,
    networkTest,
  ]);

  let activeError = error;
  if (!activeError && gateJoinOnDevices && devicesBlocked) {
    const retryPermissions = () => setPermissionRetry((count) => count + 1);
    const listenOnly = microphoneBlocked && canListenOnly
      ? () => {
        setAudioMode(AUDIO_MODES.LISTEN_ONLY);
        if (cameraBlocked) setShareCamera(false);
      }
      : null;
    const withoutMicrophone = microphoneBlocked && !canListenOnly
      ? () => {
        setMicrophoneSkipped(true);
        if (cameraBlocked) setShareCamera(false);
      }
      : null;

    activeError = {
      header: <DevicePermissionHeader />,
      actions: (
        <DevicePermissionActions
          onListenOnly={listenOnly}
          onContinueWithoutMicrophone={withoutMicrophone}
          onContinueWithoutCamera={cameraBlocked ? () => setShareCamera(false) : null}
          onRetry={retryPermissions}
        />
      ),
      onClose: retryPermissions,
    };
  }

  // Only for someone who may still join: not beside a denial.
  const networkTestPanel = showSetupPanel && isNetworkTestEnabled() ? <NetworkTest /> : null;

  const setupColumn = showSetupPanel ? (
    <Styled.SetupColumn>
      <Styled.PanelTitle>{intl.formatMessage(intlMessages.title)}</Styled.PanelTitle>
      <CustomBackgroundsProvider>
        <SetupPanel />
      </CustomBackgroundsProvider>
      <PreFlightSettings />
    </Styled.SetupColumn>
  ) : null;

  return (
    <PreFlightContext.Provider value={contextValue}>
      {/* The device selectors and the virtual background controls are MUI, whose
          surfaces come from its own theme rather than the palette's variables. */}
      <ThemeProvider theme={darkTheme ? muiThemes.dark : muiThemes.light}>
        {/* Carries the modal overlay, otherwise mounted by App. */}
        <GlobalStyles />
        <Styled.Page data-test="preFlight" data-phone-layout={phoneLayout || undefined}>
          {phoneLayout && (
            <Styled.HeaderColumn>
              {activeError && !headerNamesSession && topInfo}
              {header}
              {networkTestPanel}
            </Styled.HeaderColumn>
          )}
          {setupColumn && (
            <PanelTabs
              label={intl.formatMessage(intlMessages.title)}
              tabbed={phoneLayout}
              // A mode from the create is picked already, and Start room
              // applies it from either tab: open on the room mode tab, so the
              // moderator sees the mode before starting.
              initialTabId={getRoomModeOnCreate() ? 'roomMode' : undefined}
              tabs={[
                {
                  id: 'devices',
                  label: intl.formatMessage(intlMessages.devicesTab),
                  dataTest: 'preFlightDevicesTab',
                  content: setupColumn,
                },
                ...(phoneLayout && panel ? [{
                  id: 'roomMode',
                  label: intl.formatMessage(intlMessages.roomModeTab),
                  dataTest: 'preFlightRoomModeTab',
                  content: panel,
                }] : []),
              ]}
            />
          )}
          {!phoneLayout && panel && !activeError ? (
            <Styled.PanelColumn>
              {/* The design leaves the session's name out beside the panel; it
                  stays the page's heading (and sets its title) for assistive
                  technology. */}
              <Styled.HiddenHeader>{header}</Styled.HiddenHeader>
              {panel}
              {networkTestPanel && (
                <Styled.PanelNetworkTest>{networkTestPanel}</Styled.PanelNetworkTest>
              )}
              {actions && <Styled.PanelFooter>{actions}</Styled.PanelFooter>}
            </Styled.PanelColumn>
          ) : (
            <Styled.ContentColumn>
              {!phoneLayout && activeError && topInfo && <Styled.TopInfo>{topInfo}</Styled.TopInfo>}
              {!phoneLayout && activeError ? (
                <Styled.CenterStack>
                  {activeError.header}
                  <Styled.ActionBar>{activeError.actions}</Styled.ActionBar>
                </Styled.CenterStack>
              ) : (
                <Styled.CenterStack>
                  {!phoneLayout && header}
                  {actions && <Styled.ActionBar>{actions}</Styled.ActionBar>}
                  {!phoneLayout && networkTestPanel}
                </Styled.CenterStack>
              )}
            </Styled.ContentColumn>
          )}
        </Styled.Page>
        {phoneLayout && activeError && (
          <PreFlightErrorDialog onClose={activeError.onClose}>
            {activeError.header}
            {activeError.actions}
          </PreFlightErrorDialog>
        )}
      </ThemeProvider>
    </PreFlightContext.Provider>
  );
};

export default PreFlight;
