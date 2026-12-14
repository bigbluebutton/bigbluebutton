import React, { memo, useContext } from 'react';
import { useReactiveVar } from '@apollo/client';
import Auth from '/imports/ui/services/auth';
import getFromUserSettings from '/imports/ui/services/users-settings';
import NavBar from './component';
import { layoutDispatch, layoutSelectInput } from '../layout/context';
import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import useCurrentUser from '/imports/ui/core/hooks/useCurrentUser';
import useMeeting from '../../core/hooks/useMeeting';
import connectionStatus from '../../core/graphql/singletons/connectionStatus';

const EMPTY_ARRAY = [];

const projectCurrentUserForNavBar = (user) => ({
  isModerator: user.isModerator,
});

const projectMeetingForNavBar = (m) => ({
  name: m.name,
  meetingId: m.meetingId,
});

const NavBarContainer = (props) => {
  const { pluginsExtensibleAreasAggregatedState } = useContext(PluginsContext);

  const hasNavBar = layoutSelectInput((i) => i.navBar.hasNavBar);
  // the top row is hidden by bbb_hide_controls (layout/observer.tsx)
  const hideTopRow = getFromUserSettings('bbb_hide_controls', false);
  const layoutContextDispatch = layoutDispatch();

  const { data: currentUserData } = useCurrentUser(projectCurrentUserForNavBar);
  const amIModerator = currentUserData?.isModerator;

  const hideNavBar = getFromUserSettings('bbb_hide_nav_bar', false);

  const PUBLIC_CONFIG = window.meetingClientSettings.public;
  const IS_DIRECT_LEAVE_BUTTON_ENABLED = getFromUserSettings(
    'bbb_direct_leave_button',
    PUBLIC_CONFIG.app.defaultSettings.application.directLeaveButton,
  );
  const SHOW_SESSION_DETAILS_ON_JOIN = getFromUserSettings(
    'bbb_show_session_details_on_join',
    PUBLIC_CONFIG.layout.showSessionDetailsOnJoin,
  );

  let meetingTitle;
  const connected = useReactiveVar(connectionStatus.getConnectedStatusVar());

  const { data: meeting } = useMeeting(projectMeetingForNavBar);

  if (meeting) {
    meetingTitle = meeting.name;
  }

  if (hideNavBar || hasNavBar === false) return null;

  const pluginNavBarItems = pluginsExtensibleAreasAggregatedState.navBarItems || EMPTY_ARRAY;

  return (
    <NavBar
      {...{
        amIModerator,
        layoutContextDispatch,
        currentUserId: Auth.userID,
        pluginNavBarItems,
        meetingId: meeting?.meetingId,
        presentationTitle: meetingTitle,
        isDirectLeaveButtonEnabled: IS_DIRECT_LEAVE_BUTTON_ENABLED,
        // TODO: Remove/Replace
        isConnected: connected,
        hideTopRow,
        showSessionDetailsOnJoin: SHOW_SESSION_DETAILS_ON_JOIN,
        ...props,
      }}
    />
  );
};

export default memo(NavBarContainer);
