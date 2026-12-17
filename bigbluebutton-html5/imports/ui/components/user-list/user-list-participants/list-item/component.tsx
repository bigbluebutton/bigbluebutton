/* eslint-disable @typescript-eslint/ban-ts-comment */
import React, { ReactNode, useContext, useMemo } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import Auth from '/imports/ui/services/auth';
import {
  UserListItemAdditionalInformationType,
} from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/user-list-item-additional-information/enums';
import Styled from './styles';
import Icon from '/imports/ui/components/common/icon/icon-ts/component';
import { useIsChatEnabled, useIsPrivateChatEnabled } from '/imports/ui/services/features';
import { useWhoIsTalking } from '/imports/ui/core/hooks/useWhoIsTalking';
import { useWhoIsUnmuted } from '/imports/ui/core/hooks/useWhoIsUnmuted';
import { useHasMeetingCameraCapReached } from '/imports/ui/components/video-provider/hooks';
import { getSettingsSingletonInstance } from '/imports/ui/services/settings';
import { layoutDispatch } from '/imports/ui/components/layout/context';
import UserItemToolbar from './user-item-toolbar/component';
import ConfirmationModal from '/imports/ui/components/common/modal/confirmation/component';
import AvatarContent from './avatar-content/component';
import {
  generateActionsPermissions,
  hasWhiteboardWriteAccess,
  isMe,
  getUserAudioState,
  createToolbarOptions,
} from './service';
import { UserListItemProps } from './types';
import { User } from '/imports/ui/Types/user';
import UserNameWithSubs from './user-name-with-subs/component';
import { PluginsContext } from '/imports/ui/components/components-data/plugin-context/context';
import { useUserOperations } from '/imports/ui/components/user-list/hooks/useUserOperations';
import { getFilteredAvatar } from '/imports/ui/components/user-list/service';

const getIconComponent = (icon: PluginSdk.PluginIconType): React.ReactNode => {
  if (typeof icon === 'string') {
    return <Icon iconName={icon} />;
  }
  if (icon && typeof icon === 'object' && 'iconName' in icon) {
    return <Icon iconName={icon.iconName} />;
  }
  if (icon && typeof icon === 'object' && 'svgContent' in icon) {
    const svgContent = icon.svgContent as ReactNode;
    return <Styled.SvgContentUserListIcon>{svgContent}</Styled.SvgContentUserListIcon>;
  }
  return null;
};

const renderUserListItemIconsFromPlugin = (
  userItemsFromPlugin: PluginSdk.UserListItemAdditionalInformationInterface[],
) => userItemsFromPlugin.filter(
  (item) => item.type === UserListItemAdditionalInformationType.ICON,
).map((item: PluginSdk.UserListItemAdditionalInformationInterface) => {
  const itemToRender = item as PluginSdk.UserListItemIcon;
  return (
    <Styled.IconRightContainer
      key={item.id}
      data-test={itemToRender.dataTest}
    >
      {getIconComponent(itemToRender.icon)}
    </Styled.IconRightContainer>
  );
});

interface TalkingAvatarProps {
  user: User;
  children: React.ReactNode;
}

// Reads the subject's talking and mute state itself, so a change re-renders the
// avatar and not the whole row.
const TalkingAvatar: React.FC<TalkingAvatarProps> = ({ user, children }) => {
  const { data: isTalking } = useWhoIsTalking(user.userId);
  const { data: isUnmuted } = useWhoIsUnmuted(user.userId);
  const userAvatarFiltered = getFilteredAvatar(user);

  const Settings = getSettingsSingletonInstance();
  const animations = Settings?.application?.animations;

  return (
    <Styled.Avatar
      data-test-presenter={user.presenter ? '' : undefined}
      data-test-avatar="userAvatar"
      moderator={user.isModerator}
      presenter={user.presenter}
      talking={isTalking}
      muted={!isUnmuted}
      color={user.color}
      animations={animations}
      avatar={userAvatarFiltered}
      you={user.userId === Auth.userID}
    >
      {/* @ts-ignore - UserAvatar is JS, so its inferred children type is null */}
      {children}
    </Styled.Avatar>
  );
};

const audioStateMessages = defineMessages({
  listenOnly: { id: 'app.userList.item.ariaLabel.listenOnly' },
  microphoneOpen: { id: 'app.userList.item.ariaLabel.microphoneOpen' },
  microphoneClosed: { id: 'app.userList.item.ariaLabel.microphoneClosed' },
});

interface UserItemRowProps {
  user: User;
  index: number;
  nameId: string;
  children: React.ReactNode;
}

// Keep the mute subscription in this wrapper so label updates can reuse the children from UserListItem.
const UserItemRow: React.FC<UserItemRowProps> = ({
  user, index, nameId, children,
}) => {
  const intl = useIntl();
  const { data: isUnmuted } = useWhoIsUnmuted(user.userId);
  const audioState = getUserAudioState(user, isUnmuted);
  const audioNameId = `${nameId}-audio`;

  return (
    <Styled.UserItemContents
      as="li"
      // Pages after the first are wrapped in the intersection watcher's div, and Firefox gives an
      // li that is not a direct child of its list no list-item role unless it is explicit.
      id={`user-index-${index}`}
      className="bbb-user-list-item"
      tabIndex={-1}
      data-test={(isMe(user.userId)) ? 'userListItemCurrent' : 'userListItem'}
      role="listitem"
      aria-labelledby={audioState ? `${audioNameId} ${nameId}-status` : nameId}
      data-user-name={user.name}
      data-id={user.extId}
      data-user-id={user.userId}
    >
      {audioState && (
        <span id={audioNameId} hidden>
          {intl.formatMessage(audioStateMessages[audioState], { userName: user.name })}
        </span>
      )}
      {children}
    </Styled.UserItemContents>
  );
};

const UserListItem: React.FC<UserListItemProps> = ({
  currentUserIsModerator,
  currentUserIsPresenter,
  currentUserLocked,
  user,
  lockSettings,
  usersPolicies,
  isBreakout,
  index,
  setOpenUserAction,
  open,
  pageId,
  type,
}) => {
  const nameId = React.useId();
  const { intl, operations, modal } = useUserOperations(user.userId);

  const { pluginsExtensibleAreasAggregatedState } = useContext(PluginsContext);
  const userItemsFromPlugin = useMemo(() => {
    if (!pluginsExtensibleAreasAggregatedState.userListItemAdditionalInformation) {
      return [] as PluginSdk.UserListItemAdditionalInformationInterface[];
    }
    return pluginsExtensibleAreasAggregatedState.userListItemAdditionalInformation.filter((item) => {
      const userListItem = item as PluginSdk.UserListItemAdditionalInformationInterface;
      return userListItem.userId === user.userId;
    }) as PluginSdk.UserListItemAdditionalInformationInterface[];
  }, [pluginsExtensibleAreasAggregatedState.userListItemAdditionalInformation, user.userId]);

  const userListDropdownItems = useMemo(() => {
    if (!pluginsExtensibleAreasAggregatedState.userListDropdownItems) {
      return [] as PluginSdk.UserListDropdownInterface[];
    }
    return pluginsExtensibleAreasAggregatedState.userListDropdownItems;
  }, [pluginsExtensibleAreasAggregatedState.userListDropdownItems]);

  const layoutContextDispatch = layoutDispatch();
  const isChatEnabled = useIsChatEnabled();
  const isPrivateChatEnabled = useIsPrivateChatEnabled();

  const whiteboardAccess = hasWhiteboardWriteAccess(user);
  const hasMeetingCameraCapReached = useHasMeetingCameraCapReached();

  const actionsPermitions = generateActionsPermissions(
    user,
    currentUserIsPresenter,
    currentUserIsModerator,
    currentUserLocked,
    lockSettings,
    usersPolicies,
    isBreakout,
    isChatEnabled,
    isPrivateChatEnabled,
    type,
    hasMeetingCameraCapReached,
  );

  const {
    pinnedToolbarOptions,
    otherToolbarOptions,
  } = createToolbarOptions(
    intl,
    user,
    whiteboardAccess,
    actionsPermitions,
    lockSettings,
    pageId,
    layoutContextDispatch,
    operations.chatCreateWithUser,
    operations.toggleVoiceFunction,
    operations.userSetWhiteboardWriteAccess,
    operations.setPresenter,
    operations.setRole,
    operations.setLocked,
    operations.userEjectCameras,
    operations.userRequestCamera,
    () => modal.setIsOpen(true),
    operations.setRaiseHand,
    operations.setUserChatLocked,
  );

  return (
    <UserItemRow user={user} index={index} nameId={nameId}>
      {modal.isOpen && (
        <ConfirmationModal
          intl={intl}
          title={intl.formatMessage({ id: 'app.userList.menu.removeConfirmation.label' }, { userName: user.name })}
          checkboxMessageId="app.userlist.menu.removeConfirmation.desc"
          confirmParam={user.userId}
          onConfirm={operations.removeUser}
          confirmButtonDataTest="removeUserConfirmation"
          onRequestClose={() => modal.setIsOpen(false)}
          priority="low"
          setIsOpen={modal.setIsOpen}
          isOpen={modal.isOpen}
        />
      )}
      <TalkingAvatar user={user}>
        <AvatarContent
          data-test={user.isModerator ? 'moderatorAvatar' : 'viewerAvatar'}
          user={user}
        />
      </TalkingAvatar>
      <UserNameWithSubs
        id={nameId}
        subjectUser={user}
        lockSettings={lockSettings}
        intl={intl}
        userItemsFromPlugin={userItemsFromPlugin}
      />
      {renderUserListItemIconsFromPlugin(userItemsFromPlugin)}
      <UserItemToolbar
        subjectUser={user}
        pinnedToolbarOptions={pinnedToolbarOptions}
        otherToolbarOptions={otherToolbarOptions}
        setOpenUserAction={setOpenUserAction}
        open={open}
        userListDropdownItems={userListDropdownItems}
      />
    </UserItemRow>
  );
};

export default React.memo(UserListItem);
