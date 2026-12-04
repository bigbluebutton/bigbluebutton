import styled from 'styled-components';
import {
  borderSizeSmall,
  mobileNavbarButtonSize,
  mobileNavigationSidebarToggleButtonSize,
  navigationSidebarBorderRadius,
  navigationSidebarListItemsContainerGap,
  navigationSidebarListItemsContainerGapSmallHeight,
  navigationSidebarListItemsGap,
  navigationSidebarListItemsGapSmallHeight,
  navigationSidebarNotificationBadgeSize,
  navigationSidebarNotificationBadgeBottom,
  navigationSidebarNotificationBadgeRight,
  navigationSidebarPaddingY,
  navigationSidebarMargin,
} from '/imports/ui/stylesheets/styled-components/general';
import {
  colorBackground,
  colorWhiteBorder,
  colorWhiteSurface,
  notificationBadgeBg,
} from '/imports/ui/stylesheets/styled-components/palette';
import { ScrollboxVertical } from '/imports/ui/stylesheets/styled-components/scrollable';
import { Separator as BaseSeparator } from '/imports/ui/components/sidebar-content/styles';
import Button from '/imports/ui/components/common/button/component';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';

const smallHeight = '(max-height: 40em)';

const NavigationSidebarBackdrop = styled.div<{animations: boolean, isMobile: boolean, isExpanded: boolean}>`
  position: absolute;

  ${({ isMobile }) => !isMobile && `
    background-color: ${colorBackground};
    padding: ${navigationSidebarMargin};
  `}
  ${({ isMobile, animations }) => isMobile && `
    background-color: transparent;
    ${animations && 'transition: height 0.2s ease-out, background-color 0.4s ease-out;'}
  `}
`;

const NavigationSidebar = styled.div<{animations: boolean, isMobile: boolean, isExpanded: boolean}>`
  background-color: ${colorWhiteSurface};
  border-radius: ${navigationSidebarBorderRadius};
  display: flex;
  flex-direction: column;
  height: 100%;

  ${({ isMobile, isExpanded, animations }) => (isMobile ? `
    gap: 1rem;
    padding-bottom: ${navigationSidebarPaddingY};
    box-shadow: 0 8px 15px rgba(0, 0, 0, 0.2);
    ${!isExpanded && 'background-color: transparent;'}
    ${animations && 'transition: background-color 0.2s ease-out;'}
  ` : `
    padding: ${navigationSidebarPaddingY} 0;
  `)}
`;

// @ts-expect-error - js component
const NavigationToggleButton = styled(Button)`
  margin: 0;
  z-index: 3;
  align-self: center;

  @media ${smallOnly} {
    margin-top: calc((${mobileNavbarButtonSize} - ${mobileNavigationSidebarToggleButtonSize}) / 2);

    & > span:first-of-type {
      width: ${mobileNavigationSidebarToggleButtonSize};
      height: ${mobileNavigationSidebarToggleButtonSize};
      min-width: ${mobileNavigationSidebarToggleButtonSize};
      padding: 0 !important;
      font-size: 0.92rem;
      display: flex;
      align-items: center;
      justify-content: center;
    }
  }

  ${({ hasNotification }) => hasNotification && `
    position: relative;

    &:after {
      content: '';
      position: absolute;
      border-radius: 50%;
      width: ${navigationSidebarNotificationBadgeSize};
      height: ${navigationSidebarNotificationBadgeSize};
      bottom: ${navigationSidebarNotificationBadgeBottom};
      right: ${navigationSidebarNotificationBadgeRight};
      background-color: ${notificationBadgeBg};
      border: ${borderSizeSmall} solid ${colorWhiteBorder};
    }
  `}
`;

const NavigationSidebarListItemsContainer = styled(ScrollboxVertical)<{
  animations: boolean,
  isMobile: boolean,
  noVirtualScrollboxBackground: boolean,
  isExpanded: boolean,
  enableScrollBar: boolean,
}>`
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  flex-grow: 1;
  border-radius: ${navigationSidebarBorderRadius};
  gap: ${navigationSidebarListItemsContainerGap};
  @media ${smallHeight} {
    gap: ${navigationSidebarListItemsContainerGapSmallHeight};
  }

  ${({ isExpanded }) => (isExpanded ? `
    max-height: 100%;
    opacity: 1;
  ` : `
    height: 0;
    opacity: 0;
    background: transparent !important;
  `)}

  ${({ noVirtualScrollboxBackground }) => noVirtualScrollboxBackground && `
    background: transparent !important;
  `}

  ${({ isMobile, animations }) => (animations && isMobile && `
    transition: height 0.2s ease-out,
     opacity 0.2s ease-out,
     background 0.2s ease-out;
  `)}

  ${({ enableScrollBar }) => !enableScrollBar && `
    overflow: hidden;
  `}
`;

const PositionedDiv = styled.div`
  display: flex;
  flex-direction: column;
  width: 100%;
  gap: ${navigationSidebarListItemsGap};

  @media ${smallHeight} {
    gap: ${navigationSidebarListItemsGapSmallHeight};
  }
`;

const Top = styled(PositionedDiv)`
  flex-grow: 0;
`;

const Center = styled(PositionedDiv)`
  flex-grow: 1;
`;

const Bottom = styled(PositionedDiv)`
  justify-content: flex-end;
`;

// A section whose buttons all render nothing is left empty in the DOM, so the
// separators next to it are hidden from what actually rendered.
const Separator = styled(BaseSeparator)`
  width: 50%;

  ${Top}:empty + &,
  ${Center}:empty + &,
  &:has(+ ${Center}:empty),
  &:has(+ ${Bottom}:empty) {
    display: none;
  }
`;

export default {
  NavigationSidebarBackdrop,
  NavigationSidebar,
  NavigationToggleButton,
  NavigationSidebarListItemsContainer,
  Top,
  Center,
  Bottom,
  Separator,
};
