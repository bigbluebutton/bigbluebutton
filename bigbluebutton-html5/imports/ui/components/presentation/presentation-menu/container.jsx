import React, { memo, useContext, useMemo } from 'react';
import PropTypes from 'prop-types';
import PresentationMenu from './component';
import FullscreenService from '/imports/ui/components/common/fullscreen-button/service';
import { layoutSelect, layoutDispatch } from '/imports/ui/components/layout/context';
import { useIsSnapshotOfCurrentSlideEnabled } from '/imports/ui/services/features';
import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import useMeeting from '/imports/ui/core/hooks/useMeeting';

import {
  persistShape,
} from '/imports/ui/components/whiteboard/service';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';

const projectMeetingForPresentationMenu = (meeting) => ({
  name: meeting?.name,
});

const handleToggleFullscreen = (ref) => FullscreenService.toggleFullScreen(ref);

const PresentationMenuContainer = (props) => {
  const currentElement = layoutSelect((i) => i.fullscreen.element);
  const currentGroup = layoutSelect((i) => i.fullscreen.group);
  const layoutContextDispatch = layoutDispatch();
  const { elementId, currentUser } = props;
  const isFullscreen = currentElement === elementId;
  const Settings = getSettingsSingletonInstance();
  const { isRTL } = Settings.application;
  const { pluginsExtensibleAreasAggregatedState } = useContext(PluginsContext);
  const presentationDropdownItems = useMemo(() => (
    pluginsExtensibleAreasAggregatedState.presentationDropdownItems
      ? [...pluginsExtensibleAreasAggregatedState.presentationDropdownItems]
      : []
  ), [pluginsExtensibleAreasAggregatedState.presentationDropdownItems]);

  const hasWBAccess = currentUser?.whiteboardWriteAccess;

  const meetingInfo = useMeeting(projectMeetingForPresentationMenu);

  const isIphone = !!(navigator.userAgent.match(/iPhone/i));
  const allowSnapshotOfCurrentSlide = useIsSnapshotOfCurrentSlideEnabled();

  return (
    <PresentationMenu
      {...props}
      {...{
        currentElement,
        currentGroup,
        isFullscreen,
        layoutContextDispatch,
        isRTL,
        presentationDropdownItems,
        hasWBAccess,
        meetingName: meetingInfo?.name,
        handleToggleFullscreen,
        isIphone,
        allowSnapshotOfCurrentSlide,
        persistShape,
      }}
    />
  );
};

export default memo(PresentationMenuContainer);

PresentationMenuContainer.propTypes = {
  elementId: PropTypes.string.isRequired,
  currentUser: PropTypes.shape({
    whiteboardWriteAccess: PropTypes.bool,
  }).isRequired,
};
