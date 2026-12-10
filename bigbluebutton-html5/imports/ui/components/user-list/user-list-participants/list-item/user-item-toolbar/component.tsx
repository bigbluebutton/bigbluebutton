import React, { useEffect, useRef } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import * as PluginSdk from 'bigbluebutton-html-plugin-sdk';
import { UserListDropdownItemType } from 'bigbluebutton-html-plugin-sdk/dist/cjs/extensible-areas/user-list-dropdown-item/enums';
import UserItemToolbarProps, { MuteStateToolbarEntry, ToolbarEntry } from './types';
import Icon from '/imports/ui/components/common/icon/component';
import Tooltip from '/imports/ui/components/common/tooltip/component';
import BBBMenu from '/imports/ui/components/common/menu/component';
import useWhoIsUnmuted from '/imports/ui/core/hooks/useWhoIsUnmuted';
import { usePreviousValue } from '/imports/ui/hooks/usePreviousValue';
import Styled from './styles';
import { uniqueId } from '/imports/utils/string-utils';
import makeDropdownPluginItem from './service';

const intlMessages = defineMessages({
  more: {
    id: 'app.userList.more',
    description: 'Text for identifying more options',
  },
  moreAria: {
    id: 'app.userList.toolbar.more.aria',
    description: 'Accessible name of the user list toolbar button that opens the options menu of a user',
  },
});

interface PinnedToolbarOptionProps {
  option: Omit<ToolbarEntry, 'allowed'>;
}

const PinnedToolbarOption: React.FC<PinnedToolbarOptionProps> = ({ option }) => {
  const {
    onClick,
    dataTest,
    label,
    ariaLabel,
    icon,
    disabled,
  } = option;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const heldFocusRef = useRef(false);
  const wasDisabled = usePreviousValue(disabled);

  // A disabled button cannot hold focus (e.g. after muting a user the item becomes
  // a read-only state), so when an action that had the focus gets disabled, for any
  // reason, the focus goes back to the user row it belongs to.
  useEffect(() => {
    // wasDisabled is undefined on the first render, so an action mounted disabled does nothing
    if (!(disabled && wasDisabled === false) || !heldFocusRef.current) return;
    heldFocusRef.current = false;
    const { activeElement } = document;
    if (activeElement && activeElement !== document.body && activeElement !== buttonRef.current) return;
    const row = buttonRef.current?.closest<HTMLElement>('[role="listitem"]');
    row?.focus();
  }, [disabled]);

  // Two blurs must not forget that the button had the focus: the one caused by the button getting
  // disabled, and the one the browser dispatches when the tab or window goes to the background
  // (the button is then still the active element of the document).
  const handleFocus = () => {
    heldFocusRef.current = true;
  };

  const handleBlur = () => {
    const button = buttonRef.current;
    if (button?.disabled || document.activeElement === button) return;
    heldFocusRef.current = false;
  };

  const button = (
    <Styled.ToolbarItem
      ref={buttonRef}
      type="button"
      tabIndex={-1}
      onClick={onClick}
      onFocus={handleFocus}
      onBlur={handleBlur}
      data-test={dataTest}
      disabled={disabled}
      aria-label={ariaLabel ?? label}
      hasText={!icon}
    >
      {icon ? <Icon iconName={icon} /> : label}
    </Styled.ToolbarItem>
  );

  if (!icon) return button;

  // The anchor keeps the tooltip working when the button is disabled, since a
  // disabled button does not receive pointer events.
  return (
    <Tooltip title={label}>
      <Styled.ToolbarItemAnchor>{button}</Styled.ToolbarItemAnchor>
    </Tooltip>
  );
};

interface MuteStateToolbarItemProps {
  userId: string;
  resolve: MuteStateToolbarEntry['resolve'];
}

const MuteStateToolbarItem: React.FC<MuteStateToolbarItemProps> = ({ userId, resolve }) => {
  const { data: isUnmuted } = useWhoIsUnmuted(userId);

  return <PinnedToolbarOption option={resolve(!isUnmuted)} />;
};

const UserItemToolbar: React.FC<UserItemToolbarProps> = ({
  subjectUser,
  pinnedToolbarOptions = [],
  otherToolbarOptions = [],
  setOpenUserAction,
  open,
  userListDropdownItems = [],
}) => {
  const intl = useIntl();
  const userDropdownItems = userListDropdownItems.filter(
    (item: PluginSdk.UserListDropdownInterface) => (subjectUser?.userId === item?.userId),
  );
  const renderOtherToolbarOptions = (
    addSeparator: boolean,
    allowedOtherToolbarOptions: ToolbarEntry[],
    userDropdownItems: PluginSdk.UserListDropdownInterface[],
  ) => {
    if (allowedOtherToolbarOptions.length > 0 || userDropdownItems.length > 0) {
      const beforeUserDropdownItems = userDropdownItems.filter((item) => (
        item?.type === UserListDropdownItemType.FIXED_CONTENT_INFORMATION
        || item?.type === UserListDropdownItemType.GENERIC_CONTENT_INFORMATION
        || (item?.type === UserListDropdownItemType.SEPARATOR
          && (item as PluginSdk.UserListDropdownSeparator)?.position
          === PluginSdk.UserListDropdownSeparatorPosition.BEFORE)
      ));

      const afterUserDropdownItems = userDropdownItems.filter((item) => (
        item?.type !== UserListDropdownItemType.FIXED_CONTENT_INFORMATION
          && item?.type !== UserListDropdownItemType.GENERIC_CONTENT_INFORMATION
          && !(item?.type === UserListDropdownItemType.SEPARATOR
            && (item as PluginSdk.UserListDropdownSeparator)?.position
            === PluginSdk.UserListDropdownSeparatorPosition.BEFORE)
      ));
      const actions = [
        ...makeDropdownPluginItem(beforeUserDropdownItems),
        ...allowedOtherToolbarOptions,
        ...makeDropdownPluginItem(afterUserDropdownItems),
      ].filter((action) => action.allowed);
      return (
        <>
          {addSeparator && <Styled.Pipe key={uniqueId('separator-toolbar')}> | </Styled.Pipe>}
          <BBBMenu
            trigger={
              (
                <Styled.MoreItems
                  type="button"
                  tabIndex={-1}
                  onClick={() => setOpenUserAction(subjectUser.userId)}
                  data-test="moreOptionsUserItemButton"
                  aria-label={intl.formatMessage(intlMessages.moreAria, { userName: subjectUser.name })}
                >
                  <Tooltip
                    title={intl.formatMessage(intlMessages.more)}
                  >
                    <Icon iconName="more" />
                  </Tooltip>
                </Styled.MoreItems>
              )
            }
            actions={actions}
            onCloseCallback={() => {
              setOpenUserAction(null);
            }}
            open={open}
          />
        </>
      );
    }
    return null;
  };

  if (pinnedToolbarOptions.length === 0 && otherToolbarOptions.length === 0) return null;

  const onlyAllowedPinnedToolbarOptions = pinnedToolbarOptions.filter((pinnedToolbarOption) => (
    pinnedToolbarOption.allowed));
  const onlyAllowedOtherToolbarOptions = otherToolbarOptions.filter((otherToolbarOption) => (
    otherToolbarOption.allowed));

  if (onlyAllowedPinnedToolbarOptions.length === 0 && onlyAllowedOtherToolbarOptions.length === 0) return null;
  const addSeparator = onlyAllowedPinnedToolbarOptions.length > 0;

  return (
    <Styled.ToolbarContainer className="bbb-user-list-item__toolbar">
      {onlyAllowedPinnedToolbarOptions.map((allowedPinnedToolbarOption) => (
        'resolve' in allowedPinnedToolbarOption
          ? (
            <MuteStateToolbarItem
              key={allowedPinnedToolbarOption.key}
              userId={subjectUser.userId}
              resolve={allowedPinnedToolbarOption.resolve}
            />
          )
          : <PinnedToolbarOption key={allowedPinnedToolbarOption.key} option={allowedPinnedToolbarOption} />
      ))}
      {renderOtherToolbarOptions(addSeparator, onlyAllowedOtherToolbarOptions, userDropdownItems)}
    </Styled.ToolbarContainer>
  );
};

export default UserItemToolbar;
