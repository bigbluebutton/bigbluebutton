import React from 'react';
import { defineMessages } from 'react-intl';
import { UserListItemAdditionalInformationType } from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/user-list-item-additional-information/enums';
import { PluginIconType, UserListItemLabel } from 'bigbluebutton-html-plugin-sdk';
import TooltipContainer from '/imports/ui/components/common/tooltip/container';
import Icon from '/imports/ui/components/common/icon/icon-ts/component';
import { isMe } from '../service';
import Styled from './styles';
import { UserNameWithSubsProps } from './types';
import { uniqueId } from '/imports/utils/string-utils';

const intlMessages = defineMessages({
  away: {
    id: 'app.actionsBar.reactions.away',
    description: 'Text for identifying an away user',
  },
  phone: {
    id: 'app.userList.phone',
    description: 'Text for identifying a dial-in user',
  },
  bot: {
    id: 'app.userList.bot',
    description: 'Text for identifying bot user',
  },
  presenter: {
    id: 'app.userList.presenter',
    description: 'Text for identifying presenter user',
  },
  moderator: {
    id: 'app.userList.moderator',
    description: 'Text for identifying moderator user',
  },
  guest: {
    id: 'app.userList.guest',
    description: 'Text for identifying guest user',
  },
  mobile: {
    id: 'app.userList.mobile',
    description: 'Text for identifying mobile user',
  },
  locked: {
    id: 'app.userList.locked',
    description: 'Text for identifying locked user',
  },
  breakoutRoom: {
    id: 'app.createBreakoutRoom.room',
    description: 'breakout room',
  },
  sharingWebcam: {
    id: 'app.userList.sharingWebcam',
    description: 'Text for identifying who is sharing webcam',
  },
  you: {
    id: 'app.userList.you',
    description: 'Text for identifying your user',
  },
});

const getIconComponent = (icon: PluginIconType): React.ReactNode => {
  if (typeof icon === 'string') {
    return <Styled.UserAdditionalInformationIcon iconName={icon} />;
  }
  if (icon && typeof icon === 'object' && 'iconName' in icon) {
    return <Styled.UserAdditionalInformationIcon iconName={icon.iconName} />;
  }
  if (icon && typeof icon === 'object' && 'svgContent' in icon) {
    const svgContent = icon.svgContent as React.ReactNode;
    return (
      <Styled.SvgContentUserListIconMargin>
        {svgContent}
      </Styled.SvgContentUserListIconMargin>
    );
  }
  return null;
};

const UserNameWithSubs: React.FC<UserNameWithSubsProps> = ({
  id,
  intl,
  subjectUser,
  lockSettings,
  userItemsFromPlugin,
}) => {
  const LABEL = window.meetingClientSettings.public.user.label;

  const subs = [];

  const hasActiveLockSettingExcludingPresenterPolicy = !!(lockSettings && (
    lockSettings.disableCam
    || lockSettings.disableMic
    || lockSettings.disablePrivateChat
    || lockSettings.disablePublicChat
    || lockSettings.disableNotes
    || lockSettings.hideUserList
    || lockSettings.hideViewersCursor
    || lockSettings.hideViewersAnnotation
    || lockSettings.webcamsOnlyForModerator
  ));

  // Labels are wrapped in <span> rather than pushed as bare strings: a bare text
  // node rendered as a sibling of element nodes is what browser translators
  // rewrite, desyncing React and crashing the list on re-render (see index.html).
  if (subjectUser.presenter && LABEL.presenter) {
    subs.push(<span key="bbb-presenter">{intl.formatMessage(intlMessages.presenter)}</span>);
  }
  if (subjectUser.isModerator && LABEL.moderator) {
    subs.push(<span key="bbb-moderator">{intl.formatMessage(intlMessages.moderator)}</span>);
  }
  if (subjectUser.guest && LABEL.guest) {
    subs.push(<span key="bbb-guest">{intl.formatMessage(intlMessages.guest)}</span>);
  }
  if (subjectUser.mobile && LABEL.mobile) {
    subs.push(<span key="bbb-mobile">{intl.formatMessage(intlMessages.mobile)}</span>);
  }
  if (subjectUser.bot && LABEL.bot) {
    subs.push(<span key="bbb-bot">{intl.formatMessage(intlMessages.bot)}</span>);
  }
  if ((subjectUser.locked || subjectUser.userLockSettings?.disablePublicChat)
      && (subjectUser.userLockSettings?.disablePublicChat || hasActiveLockSettingExcludingPresenterPolicy)
      && !subjectUser.isModerator
  ) {
    subs.push(
      <span key={uniqueId('lock-')}>
        <Icon iconName="lock" />
        &nbsp;
        {intl.formatMessage(intlMessages.locked)}
      </span>,
    );
  }
  if (subjectUser.lastBreakoutRoom?.isUserCurrentlyInRoom) {
    subs.push(
      <span key={uniqueId('breakout-')}>
        <Icon iconName="rooms" />
        &nbsp;
        {subjectUser.lastBreakoutRoom?.shortName
          ? intl.formatMessage(intlMessages.breakoutRoom, { roomNumber: subjectUser.lastBreakoutRoom?.sequence })
          : subjectUser.lastBreakoutRoom?.shortName}
      </span>,
    );
  }
  if (subjectUser.cameras.length > 0 && LABEL.sharingWebcam) {
    subs.push(
      <span key={uniqueId('breakout-')}>
        {subjectUser.pinned === true
          ? <Icon iconName="pin-video_on" />
          : <Icon iconName="video" />}
        &nbsp;
        {intl.formatMessage(intlMessages.sharingWebcam)}
      </span>,
    );
  }

  userItemsFromPlugin.filter(
    (item) => item.type === UserListItemAdditionalInformationType.LABEL,
  ).forEach((item) => {
    const itemToRender = item as UserListItemLabel;
    subs.push(
      <span key={itemToRender.id} data-test={itemToRender.dataTest}>
        { itemToRender.icon
          && getIconComponent(itemToRender.icon)}
        {itemToRender.label}
      </span>,
    );
  });

  function addSeparator(elements: (string | JSX.Element)[]) {
    const modifiedElements: (string | JSX.Element)[] = [];

    elements.forEach((element, index) => {
      modifiedElements.push(element);
      if (index !== elements.length - 1) {
        modifiedElements.push(<span key={uniqueId('separator-')}> | </span>);
      }
    });
    return modifiedElements;
  }

  const subsWithSeparators = addSeparator(subs);

  return (
    <Styled.UserNameContainer id={id}>
      <Styled.UserName className="bbb-user-list-item__name">
        <TooltipContainer title={subjectUser.name}>
          {isMe(subjectUser.userId) ? (
            <Styled.StrongName>
              {subjectUser.name}
              &nbsp;
              {`(${intl.formatMessage(intlMessages.you)})`}
            </Styled.StrongName>
          ) : (
            <Styled.RegularName>{subjectUser.name}</Styled.RegularName>
          )}
        </TooltipContainer>
      </Styled.UserName>
      <Styled.UserNameSub className="bbb-user-list-item__subs" data-test="userNameSubs">
        {subsWithSeparators.length ? subsWithSeparators : null}
      </Styled.UserNameSub>
      <Styled.VisuallyHidden id={`${id}-status`}>
        {subjectUser.away && <span>{` ${intl.formatMessage(intlMessages.away)}`}</span>}
        {subjectUser.isDialIn && <span>{` ${intl.formatMessage(intlMessages.phone)}`}</span>}
        {subjectUser.reactionEmoji && subjectUser.reactionEmoji !== 'none' && (
          <span>{` ${subjectUser.reactionEmoji}`}</span>
        )}
      </Styled.VisuallyHidden>
    </Styled.UserNameContainer>
  );
};

export default UserNameWithSubs;
