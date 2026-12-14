import React, {
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
} from 'react';
import PropTypes from 'prop-types';
import { useReactiveVar } from '@apollo/client';
import { defineMessages } from 'react-intl';
import {
  CONTENT_TYPE_CAMERA,
  CONTENT_TYPE_SCREENSHARE,
  getSharingContentType,
  isLiveKitScreenshareBridge,
  useScreenshare,
  useIsSharing,
  useSharingContentType,
  setBridge,
} from './service';
import { liveKitScreenshareHasAudioVar } from './livekit-screenshare-state';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import ScreenshareComponent from './component';
import { layoutSelect, layoutDispatch } from '../layout/context';
import { useMediaBoxCollapse } from '../layout/shell/context';
import getFromUserSettings from '/imports/ui/services/users-settings';
import AudioManager from '/imports/ui/services/audio-manager';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';

const screenshareIntlMessages = defineMessages({
  // SCREENSHARE
  label: {
    id: 'app.screenshare.screenShareLabel',
    description: 'screen share area element label',
  },
  presenterLoadingLabel: {
    id: 'app.screenshare.presenterLoadingLabel',
  },
  viewerLoadingLabel: {
    id: 'app.screenshare.viewerLoadingLabel',
  },
  presenterSharingLabel: {
    id: 'app.screenshare.presenterSharingLabel',
  },
  autoplayBlockedDesc: {
    id: 'app.media.screenshare.autoplayBlockedDesc',
  },
  autoplayAllowLabel: {
    id: 'app.media.screenshare.autoplayAllowLabel',
  },
  started: {
    id: 'app.media.screenshare.start',
    description: 'toast to show when a screenshare has started',
  },
  ended: {
    id: 'app.media.screenshare.end',
    description: 'toast to show when a screenshare has ended',
  },
  endedDueToDataSaving: {
    id: 'app.media.screenshare.endDueToDataSaving',
    description: 'toast to show when a screenshare has ended by changing data savings option',
  },
});

const cameraAsContentIntlMessages = defineMessages({
  // CAMERA AS CONTENT
  label: {
    id: 'app.cameraAsContent.cameraAsContentLabel',
    description: 'screen share area element label',
  },
  presenterLoadingLabel: {
    id: 'app.cameraAsContent.presenterLoadingLabel',
  },
  viewerLoadingLabel: {
    id: 'app.cameraAsContent.viewerLoadingLabel',
  },
  presenterSharingLabel: {
    id: 'app.cameraAsContent.presenterSharingLabel',
  },
  autoplayBlockedDesc: {
    id: 'app.media.cameraAsContent.autoplayBlockedDesc',
  },
  autoplayAllowLabel: {
    id: 'app.media.cameraAsContent.autoplayAllowLabel',
  },
  started: {
    id: 'app.media.cameraAsContent.start',
    description: 'toast to show when camera as content has started',
  },
  ended: {
    id: 'app.media.cameraAsContent.end',
    description: 'toast to show when camera as content has ended',
  },
  endedDueToDataSaving: {
    id: 'app.media.cameraAsContent.endDueToDataSaving',
    description: 'toast to show when camera as content has ended by changing data savings option',
  },
});

const FULLSCREEN_ELEMENT_ID = 'Screenshare';

const projectMeetingForScreenshareContainer = (m) => ({
  screenShareBridge: m.screenShareBridge,
});

const projectCurrentUserForScreenshare = (u) => ({
  presenter: u.presenter,
  bot: u.bot,
});

const ScreenshareActiveContainer = memo((props) => {
  const {
    shouldShowScreenshare,
    isPresenter,
    isBot,
    broadcastContentType,
    hasAudio,
    isGloballyBroadcasting,
    streamId,
  } = props;

  const mediaBoxCollapse = useMediaBoxCollapse();
  const fullscreenContext = layoutSelect((i) => i.fullscreen.element === FULLSCREEN_ELEMENT_ID);
  const layoutContextDispatch = layoutDispatch();
  const { pluginsExtensibleAreasAggregatedState } = useContext(PluginsContext);
  const outputDeviceId = useReactiveVar(AudioManager._outputDeviceId.value);
  const liveKitHasAudio = useReactiveVar(liveKitScreenshareHasAudioVar);

  const LAYOUT_CONFIG = window.meetingClientSettings.public.layout;
  const SCREENSHARE_CONFIG = window.meetingClientSettings.public.kurento.screenshare;
  const enableVolumeControl = SCREENSHARE_CONFIG.enableVolumeControl
    && hasAudio
    && (!isLiveKitScreenshareBridge() || liveKitHasAudio);

  const info = useMemo(() => ({
    screenshare: {
      icon: 'desktop',
      locales: screenshareIntlMessages,
      startPreviewSizeBig: false,
      showSwitchPreviewSizeButton: !isBot,
    },
    camera: {
      icon: 'video',
      locales: cameraAsContentIntlMessages,
      startPreviewSizeBig: true,
      showSwitchPreviewSizeButton: false,
    },
  }), [isBot]);

  const contentType = isPresenter ? getSharingContentType() : broadcastContentType;
  const selectedInfo = info[contentType] || info.camera;

  const pluginScreenshareHelperItems = useMemo(() => (
    pluginsExtensibleAreasAggregatedState.screenshareHelperItems
      ? [...pluginsExtensibleAreasAggregatedState.screenshareHelperItems]
      : []
  ), [pluginsExtensibleAreasAggregatedState.screenshareHelperItems]);

  return (
    <ScreenshareComponent
      pluginScreenshareHelperItems={pluginScreenshareHelperItems}
      layoutContextDispatch={layoutContextDispatch}
      shouldShowScreenshare={shouldShowScreenshare}
      mediaBoxCollapse={mediaBoxCollapse}
      fullscreenContext={fullscreenContext}
      fullscreenElementId={FULLSCREEN_ELEMENT_ID}
      outputDeviceId={outputDeviceId}
      enableVolumeControl={enableVolumeControl}
      hasAudio={hasAudio}
      isGloballyBroadcasting={isGloballyBroadcasting}
      hidePresentationOnJoin={getFromUserSettings(
        'bbb_hide_presentation_on_join',
        LAYOUT_CONFIG.hidePresentationOnJoin,
      )}
      {...selectedInfo}
      isPresenter={isPresenter}
      streamId={streamId}
      isBot={isBot}
    />
  );
});

const ScreenshareContainer = (props) => {
  const { shouldShowScreenshare } = props;
  const { data: currentMeeting } = useMeeting(projectMeetingForScreenshareContainer);
  const { data: currentUserData } = useCurrentUser(projectCurrentUserForScreenshare);
  const [bridgeIsReady, setBridgeIsReady] = useState(false);

  useEffect(() => {
    if (currentMeeting?.screenShareBridge) {
      setBridge(currentMeeting.screenShareBridge);
      setBridgeIsReady(true);
    }
  }, [currentMeeting?.screenShareBridge]);

  const { data: screenshareData } = useScreenshare();
  const isSharingActive = useIsSharing();
  const sharingContentType = useSharingContentType();

  const firstScreenshare = screenshareData?.[0];
  const screenIsGloballyBroadcasting = Boolean(
    firstScreenshare
    && firstScreenshare.contentType === CONTENT_TYPE_SCREENSHARE
    && firstScreenshare.stream,
  );
  const cameraAsContentIsGloballyBroadcasting = Boolean(
    firstScreenshare
    && firstScreenshare.contentType === CONTENT_TYPE_CAMERA
    && firstScreenshare.stream,
  );
  const isScreenBroadcasting = (
    (isSharingActive && sharingContentType === CONTENT_TYPE_SCREENSHARE)
    || screenIsGloballyBroadcasting
  );
  const isCameraAsContentBroadcasting = (
    (isSharingActive && sharingContentType === CONTENT_TYPE_CAMERA)
    || cameraAsContentIsGloballyBroadcasting
  );

  if (
    !(isScreenBroadcasting || isCameraAsContentBroadcasting)
    || !currentUserData
    || !bridgeIsReady
  ) {
    return null;
  }

  const isPresenter = currentUserData.presenter || false;
  const isBot = currentUserData.bot || false;
  const hasAudio = Boolean(firstScreenshare?.hasAudio);
  const streamId = firstScreenshare?.stream;
  const broadcastContentType = firstScreenshare?.contentType || CONTENT_TYPE_CAMERA;

  return (
    <ScreenshareActiveContainer
      shouldShowScreenshare={shouldShowScreenshare}
      isPresenter={isPresenter}
      isBot={isBot}
      broadcastContentType={broadcastContentType}
      hasAudio={hasAudio}
      // Base passed the hook's result object here, so this was always truthy. Keep that;
      // passing the real flag changes the presenter's UI and is a separate change.
      isGloballyBroadcasting
      streamId={streamId}
    />
  );
};

ScreenshareActiveContainer.propTypes = {
  shouldShowScreenshare: PropTypes.bool,
  isPresenter: PropTypes.bool,
  isBot: PropTypes.bool,
  broadcastContentType: PropTypes.string,
  hasAudio: PropTypes.bool,
  isGloballyBroadcasting: PropTypes.bool,
  streamId: PropTypes.string,
};

ScreenshareContainer.propTypes = {
  shouldShowScreenshare: PropTypes.bool,
};

export default memo(ScreenshareContainer);
