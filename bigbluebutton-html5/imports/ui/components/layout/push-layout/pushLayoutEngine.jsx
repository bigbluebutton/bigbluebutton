import React, { useEffect, useRef } from 'react';
import PropTypes from 'prop-types';
import {
  useReactiveVar,
} from '@apollo/client';
import getFromUserSettings from '/imports/ui/services/users-settings';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import {
  LAYOUT_TYPE,
  ACTIONS,
  SYNC,
  LAYOUT_ELEMENTS,
  PANELS,
  HIDDEN_LAYOUTS,
  CAMERADOCK_POSITION,
} from '../enums';
import {
  getInitialSidebarContentPanel,
  isPhoneLandscape,
  isValidSynchronizationLayout,
  LAYOUTS_SYNC,
  resolveMeetingLayoutType,
} from '../utils';
import Session from '/imports/ui/services/storage/in-memory';
import Storage from '/imports/ui/services/storage/session';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useUserChangedLocalSettings from '/imports/ui/services/settings/hooks/useUserChangedLocalSettings';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import {
  layoutDispatch,
  layoutSelectInput,
  layoutSelectOutput,
} from '../context';
import { calculatePresentationVideoRate, equalDouble, hasCameraDockChanged } from './service';
import { useMeetingLayoutUpdater, usePushLayoutUpdater, useLayoutUpdater } from './hooks';
import { setEnforcedLayout } from '/imports/ui/components/plugins-engine/ui-commands/layout/handler';
import { useIsChatEnabled } from '/imports/ui/services/features';
import DEFAULT_VALUES from '/imports/ui/components/layout/defaultValues';
import deviceInfo from '/imports/utils/deviceInfo';

const projectMeetingForPushLayout = (m) => ({
  layout: m.layout ? {
    currentLayoutType: m.layout.currentLayoutType,
    propagateLayout: m.layout.propagateLayout,
    cameraDockIsResizing: m.layout.cameraDockIsResizing,
    cameraDockPlacement: m.layout.cameraDockPlacement,
    cameraDockAspectRatio: m.layout.cameraDockAspectRatio,
    cameraWithFocus: m.layout.cameraWithFocus,
    presentationMinimized: m.layout.presentationMinimized,
    setByUserId: m.layout.setByUserId,
  } : m.layout,
});

const projectCurrentUserForPushLayout = (user) => ({
  sessionCurrent: user.sessionCurrent ? {
    enforceLayout: user.sessionCurrent.enforceLayout,
  } : user.sessionCurrent,
  isModerator: user.isModerator,
  presenter: user.presenter,
});

const validateLayoutType = (layout) => (
  layout && Object.prototype.hasOwnProperty.call(LAYOUT_TYPE, layout)
    ? layout
    : undefined
);

const applyIncomingCameraDockSize = (
  layoutContextDispatch,
  position,
  videoRate,
  shouldPersistWebcamSize,
) => {
  const isHorizontal = position === CAMERADOCK_POSITION.CONTENT_LEFT
    || position === CAMERADOCK_POSITION.CONTENT_RIGHT;
  const w = isHorizontal ? window.innerWidth * videoRate : undefined;
  const h = isHorizontal ? undefined : window.innerHeight * videoRate;

  if (shouldPersistWebcamSize) {
    const prevSize = Storage.getItem('webcamSize') || { width: 0, height: 0 };
    Storage.setItem('webcamSize', {
      width: isHorizontal ? w : prevSize.width,
      height: isHorizontal ? prevSize.height : h,
    });
  }

  layoutContextDispatch({
    type: ACTIONS.SET_CAMERA_DOCK_SIZE,
    value: {
      width: w,
      height: h,
      browserWidth: window.innerWidth,
      browserHeight: window.innerHeight,
    },
    isLocalChange: false,
  });
};

const propTypes = {
  cameraIsResizing: PropTypes.bool,
  cameraPosition: PropTypes.string,
  focusedCamera: PropTypes.string,
  isMeetingLayoutResizing: PropTypes.bool,
  isPresenter: PropTypes.bool,
  isModerator: PropTypes.bool,
  isChatEnabled: PropTypes.bool,
  isCameraDockPropagationSuppressed: PropTypes.bool,
  layoutContextDispatch: PropTypes.func,
  meetingLayout: PropTypes.string,
  meetingLayoutCameraPosition: PropTypes.string,
  meetingLayoutFocusedCamera: PropTypes.string,
  meetingLayoutVideoRate: PropTypes.number,
  meetingPresentationIsOpen: PropTypes.bool,
  presentationIsOpen: PropTypes.bool,
  presentationContentUpdatedAt: PropTypes.number,
  presentationVideoRate: PropTypes.number,
  pushLayout: PropTypes.bool,
  pushLayoutMeeting: PropTypes.bool,
  selectedLayout: PropTypes.string,
  setMeetingLayout: PropTypes.func,
  setPushLayout: PropTypes.func,
  shouldShowScreenshare: PropTypes.bool,
  shouldShowExternalVideo: PropTypes.bool,
  enforceLayoutResult: PropTypes.string,
  setLocalSettings: PropTypes.func.isRequired,
  hasMeetingLayout: PropTypes.bool,
  meetingLayoutSetByUserId: PropTypes.string,
};

const PushLayoutEngine = (props) => {
  const prevRef = useRef({});
  const setLayoutType = useLayoutUpdater();
  const hasInitiallyPropagated = useRef(false);

  const {
    meetingLayout,
    meetingLayoutCameraPosition,
    meetingLayoutFocusedCamera,
    meetingLayoutVideoRate,
    meetingPresentationIsOpen,
    shouldShowScreenshare,
    shouldShowExternalVideo,
    enforceLayoutResult,
    setLocalSettings,
    pushLayoutMeeting,
    cameraIsResizing,
    cameraPosition,
    focusedCamera,
    isMeetingLayoutResizing,
    isModerator,
    isPresenter,
    layoutContextDispatch,
    presentationContentUpdatedAt,
    presentationIsOpen,
    presentationVideoRate,
    pushLayout,
    selectedLayout,
    setMeetingLayout,
    setPushLayout,
    hasMeetingLayout,
    isChatEnabled,
    isCameraDockPropagationSuppressed,
    meetingLayoutSetByUserId,
  } = props;

  useEffect(() => {
    const Settings = getSettingsSingletonInstance();
    const { selectedLayout: currentLayout } = Settings.layout;
    const hasLayoutEngineLoadedOnce = Session.getItem('hasLayoutEngineLoadedOnce');

    const rawDefaultLayout = getFromUserSettings('bbb_default_layout', null);
    const defaultLayout = validateLayoutType(rawDefaultLayout)
      ? LAYOUT_TYPE[rawDefaultLayout]
      : undefined;
    const enforcedLayout = LAYOUT_TYPE[enforceLayoutResult] || null;
    const contextLayout = enforcedLayout || defaultLayout
      || meetingLayout || currentLayout;

    // What follows keys off the layout this pass applied, not the one in effect before
    // it: the two differ whenever the meeting layout arrives after the mount.
    const appliedLayout = setLayoutType(
      contextLayout,
      setLocalSettings,
    );

    Session.setItem(
      'isGridEnabled',
      appliedLayout === LAYOUT_TYPE.UNIFIED_LAYOUT && !presentationIsOpen,
    );

    const {
      hidePresentationOnJoin: HIDE_PRESENTATION,
      syncCameraDockSizeAndPosition,
    } = window.meetingClientSettings.public.layout;
    const shouldOpenPresentation = shouldShowScreenshare || shouldShowExternalVideo;
    const initialSidebarContentPanel = getInitialSidebarContentPanel(isChatEnabled);
    // Same phone guard the layout observer applies: the sidebar content covers the
    // whole screen on phones, so no panel is opened automatically on join.
    const shouldOpenChatPanel = initialSidebarContentPanel === PANELS.CHAT && !deviceInfo.isPhone;
    let presentationLastState = !getFromUserSettings(
      'bbb_hide_presentation_on_join',
      HIDE_PRESENTATION,
    );
    presentationLastState = pushLayoutMeeting ? meetingPresentationIsOpen : presentationLastState;
    presentationLastState = shouldOpenPresentation || presentationLastState;
    layoutContextDispatch({
      type: ACTIONS.SET_PRESENTATION_IS_OPEN,
      value: presentationLastState,
    });
    Session.setItem('presentationLastState', presentationLastState);

    let initTimer = null;
    if (appliedLayout === LAYOUT_TYPE.UNIFIED_LAYOUT) {
      initTimer = setTimeout(() => {
        const incomingPosition = (syncCameraDockSizeAndPosition && meetingLayoutCameraPosition)
          || DEFAULT_VALUES.cameraPosition;
        layoutContextDispatch({
          type: ACTIONS.SET_FOCUSED_CAMERA_ID,
          value: meetingLayoutFocusedCamera,
          isLocalChange: false,
        });

        layoutContextDispatch({
          type: ACTIONS.SET_CAMERA_DOCK_POSITION,
          value: incomingPosition,
          isLocalChange: false,
        });
        if (shouldOpenChatPanel && !hasLayoutEngineLoadedOnce) {
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
            value: true,
          });
          layoutContextDispatch({
            type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
            value: PANELS.CHAT,
          });
        }
        if (syncCameraDockSizeAndPosition && !equalDouble(meetingLayoutVideoRate, 0)) {
          applyIncomingCameraDockSize(
            layoutContextDispatch,
            incomingPosition,
            meetingLayoutVideoRate,
            true,
          );
        }
      }, 0);
    }
    if (appliedLayout === LAYOUT_TYPE.PARTICIPANTS_AND_CHAT_ONLY) {
      layoutContextDispatch({
        type: ACTIONS.SET_SIDEBAR_CONTENT_IS_OPEN,
        value: true,
      });
      layoutContextDispatch({
        type: ACTIONS.SET_SIDEBAR_CONTENT_PANEL,
        value: PANELS.CHAT,
      });
    }

    return () => {
      if (initTimer !== null) clearTimeout(initTimer);
    };
  }, [hasMeetingLayout, enforceLayoutResult]);

  useEffect(() => {
    if (!isValidSynchronizationLayout(selectedLayout)) return () => {};
    const prev = prevRef.current;
    const meetingLayoutDidChange = prev.meetingLayout !== undefined
      && meetingLayout !== prev.meetingLayout;
    const pushLayoutMeetingDidChange = prev.pushLayoutMeeting !== undefined
      && pushLayoutMeeting !== prev.pushLayoutMeeting;
    const enforceLayoutDidChange = enforceLayoutResult !== undefined
      && enforceLayoutResult !== prev.enforceLayoutResult;
    const shouldSwitchLayout = isPresenter
      ? meetingLayoutDidChange || enforceLayoutDidChange
      : ((meetingLayoutDidChange || pushLayoutMeetingDidChange) && pushLayoutMeeting)
        || enforceLayoutDidChange;
    const layoutReplicateElements = LAYOUTS_SYNC[selectedLayout][SYNC.REPLICATE_ELEMENTS];
    const layoutPropagateElements = LAYOUTS_SYNC[selectedLayout][SYNC.PROPAGATE_ELEMENTS];

    const replicateLayoutType = () => {
      const contextLayout = LAYOUT_TYPE[enforceLayoutResult] || meetingLayout;
      setLayoutType(
        contextLayout,
        setLocalSettings,
      );
    };

    // A change that arrived while still presenter was skipped: catch up on losing the role.
    const lostPresenter = !isPresenter && prev.isPresenter === true;
    const replicatePresentationState = () => {
      if (meetingPresentationIsOpen !== prev.meetingPresentationIsOpen
        || (lostPresenter && presentationIsOpen !== meetingPresentationIsOpen)) {
        layoutContextDispatch({
          type: ACTIONS.SET_PRESENTATION_IS_OPEN,
          value: meetingPresentationIsOpen,
        });
        Session.setItem('presentationLastState', meetingPresentationIsOpen);
      }
    };

    const replicateFocusedCamera = () => {
      if (meetingLayoutFocusedCamera !== prev.meetingLayoutFocusedCamera) {
        layoutContextDispatch({
          type: ACTIONS.SET_FOCUSED_CAMERA_ID,
          value: meetingLayoutFocusedCamera,
          isLocalChange: false,
        });
      }
    };

    const replicateCameraDockPosition = () => {
      if (meetingLayoutCameraPosition !== prev.meetingLayoutCameraPosition) {
        layoutContextDispatch({
          type: ACTIONS.SET_CAMERA_DOCK_POSITION,
          value: meetingLayoutCameraPosition || DEFAULT_VALUES.cameraPosition,
          isLocalChange: false,
        });
      }
    };

    const replicateCameraDockSize = () => {
      const positionChanged = meetingLayoutCameraPosition !== prev.meetingLayoutCameraPosition;
      if (!equalDouble(meetingLayoutVideoRate, prev.meetingLayoutVideoRate)
        || isMeetingLayoutResizing !== prev.isMeetingLayoutResizing
        || (positionChanged && !equalDouble(meetingLayoutVideoRate, 0))) {
        const incomingPosition = meetingLayoutCameraPosition || DEFAULT_VALUES.cameraPosition;

        if (isMeetingLayoutResizing !== prev.isMeetingLayoutResizing) {
          layoutContextDispatch({
            type: ACTIONS.SET_CAMERA_DOCK_IS_RESIZING,
            value: isMeetingLayoutResizing,
            isLocalChange: false,
          });
        }

        if (!equalDouble(meetingLayoutVideoRate, 0)) {
          applyIncomingCameraDockSize(
            layoutContextDispatch,
            incomingPosition,
            meetingLayoutVideoRate,
            !isMeetingLayoutResizing,
          );
        }
      }
    };

    const notInitialValues = meetingLayoutSetByUserId && meetingLayoutSetByUserId !== 'system';

    // REPLICATE LAYOUT
    if (shouldSwitchLayout && layoutReplicateElements.includes(LAYOUT_ELEMENTS.LAYOUT_TYPE)) {
      replicateLayoutType();
    }
    if (!isPresenter && notInitialValues) {
      const { syncCameraDockSizeAndPosition } = window.meetingClientSettings.public.layout;

      if (layoutReplicateElements.includes(LAYOUT_ELEMENTS.PRESENTATION_STATE)) {
        replicatePresentationState();
      }
      if (layoutReplicateElements.includes(LAYOUT_ELEMENTS.FOCUSED_CAMERA)) {
        replicateFocusedCamera();
      }

      // Not guarded on the enforcing device: the layout manager overrides the position
      // it renders, and a guard here would drop the push for good, nothing replays it.
      if (syncCameraDockSizeAndPosition) {
        if (layoutReplicateElements.includes(LAYOUT_ELEMENTS.CAMERA_DOCK_POSITION)) {
          replicateCameraDockPosition();
        }
        if (layoutReplicateElements.includes(LAYOUT_ELEMENTS.CAMERA_DOCK_SIZE)) {
          replicateCameraDockSize();
        }
      }
    }

    // PROPAGATE LAYOUT
    const layoutChanged = presentationIsOpen !== prev.presentationIsOpen
      || selectedLayout !== prev.selectedLayout
      || hasCameraDockChanged({
        isCameraDockPropagationSuppressed,
        cameraIsResizing,
        cameraPosition,
        presentationVideoRate,
      }, prev)
      || focusedCamera !== prev.focusedCamera
      || enforceLayoutResult !== prev.enforceLayoutResult
      || presentationContentUpdatedAt !== prev.presentationContentUpdatedAt;
    // A follower's presentation state is local (never propagated) and its restore
    // memory may be stale: on becoming presenter, adopt what is being shown.
    const becamePresenter = isPresenter && prev.isPresenter === false;
    if (becamePresenter) {
      Session.setItem('presentationLastState', presentationIsOpen);
    }
    const presenterStateDiverged = becamePresenter
      && presentationIsOpen !== meetingPresentationIsOpen;

    if (pushLayoutMeeting !== undefined
      && prev.pushLayout !== undefined
      && pushLayout !== prev.pushLayout
      && pushLayout !== pushLayoutMeeting) {
      if (isModerator) {
        setPushLayout(pushLayout);
      }
    }

    // change layout sizes / states
    let didPropagateLayout = false;
    if (isPresenter
      // since all meeting layout properties are pushed together in a
      // single call just check whether there is any element to be propagate
      && layoutPropagateElements.length > 0
      // Only propagate after the meeting layout has been applied locally at
      // least once. This prevents intermediate renders (while the meeting data
      // is still loading) from pushing the default value to the
      // server and overwriting the meeting configured layout type.
      && hasInitiallyPropagated.current
    ) {
      if (pushLayout
        && (layoutChanged || presenterStateDiverged || pushLayout !== prev.pushLayout)) {
        setMeetingLayout(pushLayout);
        didPropagateLayout = true;
      }
    }
    if (!hasInitiallyPropagated.current && hasMeetingLayout) {
      hasInitiallyPropagated.current = true;
    }

    if (selectedLayout !== prev.selectedLayout
      && selectedLayout !== LAYOUT_TYPE.UNIFIED_LAYOUT) {
      Session.setItem('isGridEnabled', false);
    }

    if (selectedLayout === LAYOUT_TYPE.UNIFIED_LAYOUT
      && (selectedLayout !== prev.selectedLayout
        || presentationIsOpen !== prev.presentationIsOpen)) {
      Session.setItem('isGridEnabled', !presentationIsOpen);
    }

    prevRef.current = {
      meetingLayout,
      pushLayoutMeeting,
      enforceLayoutResult,
      meetingPresentationIsOpen,
      meetingLayoutFocusedCamera,
      meetingLayoutCameraPosition,
      meetingLayoutVideoRate,
      isMeetingLayoutResizing,
      presentationIsOpen,
      selectedLayout,
      isCameraDockPropagationSuppressed,
      cameraIsResizing,
      cameraPosition,
      presentationVideoRate: (cameraIsResizing && !didPropagateLayout)
        ? prev.presentationVideoRate
        : presentationVideoRate,
      focusedCamera,
      presentationContentUpdatedAt,
      isPresenter,
      pushLayout,
    };

    return () => {};
  }, [
    selectedLayout,
    meetingLayout,
    pushLayoutMeeting,
    enforceLayoutResult,
    isPresenter,
    isModerator,
    meetingPresentationIsOpen,
    meetingLayoutFocusedCamera,
    meetingLayoutCameraPosition,
    meetingLayoutVideoRate,
    isMeetingLayoutResizing,
    meetingLayoutSetByUserId,
    presentationIsOpen,
    isCameraDockPropagationSuppressed,
    cameraIsResizing,
    cameraPosition,
    presentationVideoRate,
    focusedCamera,
    presentationContentUpdatedAt,
    pushLayout,
    hasMeetingLayout,
    layoutContextDispatch,
    setLayoutType,
    setLocalSettings,
    setMeetingLayout,
    setPushLayout,
  ]);

  return null;
};

PushLayoutEngine.propTypes = propTypes;

const MemoPushLayoutEngine = React.memo(PushLayoutEngine);

const PushLayoutEngineContainer = (props) => {
  const cameraDockPosition = layoutSelectOutput((i) => i.cameraDock.position);
  const focusedCamera = layoutSelectOutput((i) => i.cameraDock.focusedId);
  const cameraDockIsLocalOnly = layoutSelectOutput((i) => i.cameraDock.isLocalOnly);
  const presentationVideoRate = layoutSelectOutput(
    (i) => calculatePresentationVideoRate(i.cameraDock),
  );
  const cameraIsResizing = layoutSelectInput((i) => i.cameraDock.isResizing);
  const isPhoneLandscapeBrowser = layoutSelectInput((i) => isPhoneLandscape(i.browser));
  const presentationIsOpen = layoutSelectInput((i) => i.presentation.isOpen);
  const presentationContentUpdatedAt = layoutSelectInput(
    (i) => i.presentation.contentUpdatedAt,
  );
  const layoutContextDispatch = layoutDispatch();
  const isChatEnabled = useIsChatEnabled();

  const layoutSettings = useSettings(SETTINGS.LAYOUT);
  const {
    selectedLayout,
  } = layoutSettings;

  const getKeepPushingLayout = () => {
    // check if current layout is a hidden layout
    if (selectedLayout
      && selectedLayout !== LAYOUT_TYPE.UNIFIED_LAYOUT
      && HIDDEN_LAYOUTS.includes(selectedLayout)) {
      return false;
    }

    return true;
  };

  const pushLayout = getKeepPushingLayout();

  const currentPluginLayoutRaw = useReactiveVar(setEnforcedLayout);
  const pluginEnforcedLayout = validateLayoutType(
    currentPluginLayoutRaw.pluginEnforcedLayout,
  );
  const {
    data: currentMeeting,
  } = useMeeting(projectMeetingForPushLayout);
  const meetingLayout = resolveMeetingLayoutType(currentMeeting?.layout?.currentLayoutType);
  const {
    propagateLayout: pushLayoutMeeting,
    cameraDockIsResizing: isMeetingLayoutResizing,
    cameraDockPlacement: meetingLayoutCameraPosition,
    cameraDockAspectRatio,
    cameraWithFocus: meetingLayoutFocusedCamera,
    presentationMinimized: meetingPresentationMinimized,
    setByUserId: meetingLayoutSetByUserId,
  } = (currentMeeting?.layout || {});
  // A numeric column: it arrives as a string, or not at all while loading.
  const meetingLayoutVideoRate = Number(cameraDockAspectRatio) || 0;

  const { data: currentUserData, loading: enforcedLayoutLoading } = useCurrentUser(
    projectCurrentUserForPushLayout,
  );

  useEffect(() => {
    layoutContextDispatch({
      type: ACTIONS.SET_LAYOUT_LOADING,
      value: enforcedLayoutLoading,
    });
  }, [enforcedLayoutLoading]);

  // The output lags a rotation by one layout pass, in both directions.
  const isCameraDockPropagationSuppressed = cameraDockIsLocalOnly || isPhoneLandscapeBrowser;

  const setLocalSettings = useUserChangedLocalSettings();
  const setPushLayout = usePushLayoutUpdater();
  const setMeetingLayout = useMeetingLayoutUpdater({
    selectedLayout,
    presentationIsOpen,
    focusedCamera,
    cameraPosition: cameraDockPosition,
    presentationVideoRate,
    isCameraDockPropagationSuppressed,
    meetingLayoutCameraPosition,
    meetingLayoutVideoRate,
  });

  if (!currentUserData || currentUserData === null) return null;
  const isModerator = currentUserData?.isModerator;
  const isPresenter = currentUserData?.presenter;

  const enforceLayout = validateLayoutType(currentUserData?.sessionCurrent?.enforceLayout);
  const meetingPresentationIsOpen = !meetingPresentationMinimized;

  const enforceLayoutResult = pluginEnforcedLayout || enforceLayout;
  return (
    <MemoPushLayoutEngine
      {...{
        meetingLayout,
        meetingLayoutCameraPosition,
        meetingLayoutFocusedCamera,
        meetingLayoutVideoRate,
        meetingPresentationIsOpen,
        enforceLayoutResult,
        setLocalSettings,
        pushLayoutMeeting,
        cameraIsResizing,
        focusedCamera,
        isMeetingLayoutResizing,
        cameraPosition: cameraDockPosition,
        isModerator,
        isPresenter,
        isChatEnabled,
        isCameraDockPropagationSuppressed,
        layoutContextDispatch,
        presentationContentUpdatedAt,
        presentationIsOpen,
        presentationVideoRate,
        pushLayout,
        selectedLayout,
        setMeetingLayout,
        setPushLayout,
        hasMeetingLayout: !!meetingLayout,
        meetingLayoutSetByUserId,
        ...props,
      }}
    />
  );
};

export default React.memo(PushLayoutEngineContainer);
