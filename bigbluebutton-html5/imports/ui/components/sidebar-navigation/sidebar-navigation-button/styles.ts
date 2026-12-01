import styled from 'styled-components';
import {
  borderSize,
  navigationSidebarListItemsWidth,
  navigationSidebarIconSize,
  navigationSidebarIconSizeSmallHeight,
} from '/imports/ui/stylesheets/styled-components/general';
import {
  colorGrayIcons,
  colorGrayLightest,
  colorPrimary,
  colorWhite,
  itemFocusBorder,
  listItemBgHover,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  notificationBadgeAnchor,
  notificationBadgeShape,
  notificationBadgeText,
} from '/imports/ui/components/common/notification-badge/styles';
import { ListItemProps } from './types';

const smallHeight = '(max-height: 40em)';

export const ListItem = styled.div<ListItemProps>`
  /* With the auxiliary panel open two buttons are active, and a name must be unique. */
  html[data-bbb-vt]:not(:has(.bbb-sidebar-content-auxiliary)) &[aria-expanded='true'] {
    view-transition-name: bbb-nav-active;
  }

  position: relative;
  display: flex;
  flex-flow: column;
  align-items: center;
  justify-content: center;
  align-self: center;
  text-decoration: none;
  color: ${colorGrayIcons};
  cursor: pointer;
  width: ${navigationSidebarListItemsWidth};
  aspect-ratio: 1 / 1;
  border-radius: 50%;

  > i {
    font-size: ${navigationSidebarIconSize};
    color: ${colorGrayIcons};

    @media ${smallHeight} {
      font-size: ${navigationSidebarIconSizeSmallHeight};
    }
  }

  &:hover {
    outline: transparent;
    outline-style: dotted;
    outline-width: ${borderSize};
    background-color: ${listItemBgHover};
  }

  &:active,
  &:focus {
    outline: transparent;
    outline-width: ${borderSize};
    outline-style: solid;
    background-color: ${listItemBgHover};
    box-shadow: inset 0 0 0 ${borderSize} ${itemFocusBorder}, inset 1px 0 0 1px ${itemFocusBorder};
  }

  ${({ $active }: ListItemProps) => $active && `
    outline: transparent;
    outline-style: dotted;
    outline-width: ${borderSize};
    color: ${colorWhite};
    background-color: ${colorPrimary} !important;
    > i {
      color: ${colorWhite} !important;
    }
  `}

  ${({ $hasNotification, $hasPrivateNotification }: ListItemProps) => $hasNotification && !$hasPrivateNotification && `
    &:after {
      content: '';
      ${notificationBadgeShape}
      ${notificationBadgeAnchor}
    }
  `}

  ${({ $hasPrivateNotification }: ListItemProps) => $hasPrivateNotification && `
    &:after {
      content: '@';
      ${notificationBadgeShape}
      ${notificationBadgeAnchor}
      ${notificationBadgeText}
    }
  `}

  ${({ $disabled }) => $disabled && `
    cursor: not-allowed;
    border: none;
    background-color: ${colorGrayLightest};
  `}

  ${({ $locked }) => $locked && `
    cursor: normal;
    border: none;
    background-color: ${colorGrayLightest};
  `}

  :disabled {
    border: none;
  }
`;

export default {
  ListItem,
};
