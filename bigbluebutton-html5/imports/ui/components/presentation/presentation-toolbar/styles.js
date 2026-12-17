import styled from 'styled-components';
import QuickPollDropdownContainer from '/imports/ui/components/actions-bar/quick-poll-dropdown/container';
import { smallOnly, hasPhoneDimentions } from '/imports/ui/stylesheets/styled-components/breakpoints';
import {
  appsGalleryOutlineColorSurface,
  colorBlueLightestBorder,
  colorControlBorder,
  colorGrayDarkBorder,
  colorGrayDarkSurface,
  colorOffWhite,
  colorPrimary,
  colorWhite,
  toolbarButtonColor,
  toolbarButtonColorDisabled,
  focusRingColor,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  whiteboardToolbarMargin,
  whiteboardToolbarPaddingSm,
  whiteboardToolbarPadding,
  borderSize,
  lgBorderRadius,
  smPaddingY,
  borderSizeLarge,
  smPaddingX,
} from '/imports/ui/stylesheets/styled-components/general';
import Button from '/imports/ui/components/common/button/component';

const COMPACT_ATTRIBUTE = 'data-compact';
const OVERFLOWING_ATTRIBUTE = 'data-overflowing';
const OUT_OF_ROOM_ATTRIBUTE = 'data-out-of-room';

const PresentationToolbarWrapper = styled.div`
  position: relative;
  z-index: 1;
  pointer-events: auto;
  background-color: ${colorOffWhite};
  border-top: 1px solid ${colorBlueLightestBorder};
  border-radius: 0 0 ${lgBorderRadius} ${lgBorderRadius};
  display: grid;
  grid-template-columns: 1fr 1fr 1fr;
  padding: 2px;
  box-sizing: border-box;

  button:focus-visible {
    outline-offset: calc(-1 * ${borderSize});

    > span {
      outline-offset: calc(-1 * ${borderSize});
    }
  }

  width: var(--slide-width, 100%);
  max-width: 100%;

  &[${OVERFLOWING_ATTRIBUTE}="true"] {
    width: min-content;
  }

  &[${OUT_OF_ROOM_ATTRIBUTE}="true"] {
    overflow-x: clip;
    overflow-y: visible;
  }

  @media ${smallOnly}, ${hasPhoneDimentions} {
    &[${OUT_OF_ROOM_ATTRIBUTE}="true"] {
      overflow-x: auto;
      scrollbar-width: none;

      &::-webkit-scrollbar {
        display: none;
      }
    }
  }

  select {
    border: 0;
    background-color: ${colorOffWhite};
    color: ${toolbarButtonColor};
    cursor: pointer;
    margin: 0 0 0 0;
    padding: ${whiteboardToolbarPadding};
    padding-left: ${whiteboardToolbarPaddingSm};

    [dir="rtl"] & {
      margin: 0 0 0 ${whiteboardToolbarMargin};
      padding: ${whiteboardToolbarPadding};
      padding-right: ${whiteboardToolbarPaddingSm};
    }

    & > option {
      color: ${toolbarButtonColor};
      background-color: ${colorOffWhite};
    }
  }

  i {
    color: ${toolbarButtonColor};
    display: flex;
    justify-content: center;
    align-items: center;
  }
`;

const QuickPollButton = styled(QuickPollDropdownContainer)`
  position: relative;
  color: ${toolbarButtonColor};
  background-color: ${colorOffWhite};
  border-radius: 0;
  box-shadow: none !important;
  border: 0;

  &:focus {
    background-color: ${colorOffWhite};
  }
`;

const QuickPollButtonWrapper = styled.div`
  display: flex;
  align-items: center;
`;

const PresentationSlideControls = styled.div`
  justify-content: center;
  padding-left: ${whiteboardToolbarPadding};
  padding-right: ${whiteboardToolbarPadding};
  display: flex;
  flex-direction: row;
  align-items: center;

  & > button {
    padding: ${whiteboardToolbarPadding};
  }
`;

const PrevSlideButton = styled(Button)`
  &.buttonWrapper:focus:not(:focus-visible) > span {
    box-shadow: none !important;
  }

  &.buttonWrapper:focus:not(:focus-visible):not(:hover):not(:active) > span {
    background-color: transparent !important;
  }

  i {
    font-size: 1rem;

    [dir="rtl"] & {
      -webkit-transform: scale(-1, 1);
      -moz-transform: scale(-1, 1);
      -ms-transform: scale(-1, 1);
      -o-transform: scale(-1, 1);
      transform: scale(-1, 1);
    }
  }
`;

const NextSlideButton = styled(Button)`
  &.buttonWrapper:focus:not(:focus-visible) > span {
    box-shadow: none !important;
  }

  &.buttonWrapper:focus:not(:focus-visible):not(:hover):not(:active) > span {
    background-color: transparent !important;
  }

  i {
    font-size: 1rem;
    
    [dir="rtl"] & {
      -webkit-transform: scale(-1, 1);
      -moz-transform: scale(-1, 1);
      -ms-transform: scale(-1, 1);
      -o-transform: scale(-1, 1);
      transform: scale(-1, 1);
    }
  }
`;

const SkipSlideSelect = styled.select`
  padding: 0 ${smPaddingY};
  margin: ${borderSize};
  margin-left: ${whiteboardToolbarMargin};

  [dir="rtl"] & {
    margin: ${borderSize};
    margin-right: ${whiteboardToolbarMargin};
  }

  &:-moz-focusring {
    outline: none;
  }

  &:focus,
  &:hover {
    outline: transparent;
    outline-style: dotted;
    outline-width: ${borderSize};
    background-color: ${appsGalleryOutlineColorSurface};
    border-radius: 4px;
  }

  &:focus {
    outline: ${borderSize} solid ${focusRingColor};
    outline-offset: calc(-1 * ${borderSize});
    box-shadow: none;
  }

  &:focus:not(:focus-visible) {
    box-shadow: none !important;
    outline: none;
    background-color: transparent;
  }
`;

const PresentationZoomControls = styled.div`
  justify-content: flex-end;
  padding: 0 ${whiteboardToolbarPadding} 0 0;

  [dir="rtl"] & {
    padding: 0 0 0 ${whiteboardToolbarPadding};
  }

  display: flex;
  flex-direction: row;
  align-items: center;

  button {
    padding: ${whiteboardToolbarPadding};
  }

  i {
    font-size: 1.2rem;
  }
`;

const ZoomToolWrapper = styled.span`
  display: flex;
  align-items: center;

  [${COMPACT_ATTRIBUTE}="true"] & {
    display: none;
  }
`;

const FitToWidthButton = styled(Button)`
  border: none !important;

  & > i {
    font-size: 1.2rem;

    [dir="rtl"] & {
      -webkit-transform: scale(-1, 1);
      -moz-transform: scale(-1, 1);
      -ms-transform: scale(-1, 1);
      -o-transform: scale(-1, 1);
      transform: scale(-1, 1);
    }
  }

  margin-left: ${whiteboardToolbarMargin};
  margin-right: ${whiteboardToolbarMargin};

  position: relative;
  color: ${toolbarButtonColor};
  background-color: ${colorOffWhite};
  border-radius: 0;
  box-shadow: none !important;
  border: 0;

  ${({ $fitToWidth }) => $fitToWidth && `
    & > span {
      border: solid ${borderSizeLarge} ${colorGrayDarkBorder};
    }
  `}

  &:focus {
    background-color: ${colorOffWhite};
    border: 0;
  }
`;

const MultiUserTool = styled.span`
  background-color: ${colorPrimary};
  border-radius: 50%;
  width: 1rem;
  height: 1rem;
  position: relative;
  z-index: 2;
  bottom: 0.8rem;
  color: ${colorWhite};
  display: flex;
  justify-content: center;
  align-items: center;
  box-shadow: 1px 1px ${borderSizeLarge} ${colorGrayDarkSurface};
  font-size: ${smPaddingX};
  user-select: none;
  cursor: pointer;

  [dir="ltr"] & {
    right: .8rem;
  }

  [dir="rtl"] & {
    left: .8rem;
  }
`;

const MUTPlaceholder = styled.div`
  width: 1rem;
  height: 1rem;
  position: relative;
  bottom: 0.5rem;

  [dir="ltr"] & {
    right: 1rem;
  }

  [dir="rtl"] & {
    left: 1rem;
  }
`;

const WBAccessButton = styled(Button)`
  border: none !important;

  i {
    font-size: 1.2rem;

    [dir="rtl"] & {
      -webkit-transform: scale(-1, 1);
      -moz-transform: scale(-1, 1);
      -ms-transform: scale(-1, 1);
      -o-transform: scale(-1, 1);
      transform: scale(-1, 1);
    }
  }

  position: relative;
  color: ${({ $active }) => ($active ? colorPrimary : toolbarButtonColor)};
  i {
    color: ${({ $active }) => ($active ? colorPrimary : toolbarButtonColor)};
  }
  background-color: ${colorOffWhite};
  border-radius: 0;
  box-shadow: none !important;
  border: 0;

  &:focus {
    background-color: ${colorOffWhite};
    border: 0;
  }

  &:disabled {
    color: ${toolbarButtonColorDisabled};
  }
`;

const InfiniteWhiteboardButton = styled(Button)`
  border: none !important;

  svg {
    [dir="rtl"] & {
      -webkit-transform: scale(-1, 1);
      -moz-transform: scale(-1, 1);
      -ms-transform: scale(-1, 1);
      -o-transform: scale(-1, 1);
      transform: scale(-1, 1);
    }
  }

  position: relative;
  color: ${toolbarButtonColor};
  background-color: ${colorOffWhite};
  border-radius: 0;
  box-shadow: none !important;
  border: 0;
  margin-left: 2px;
  margin-right: 2px;

  &:focus {
    background-color: ${colorOffWhite};
    border: 0;
  }
`;

export { COMPACT_ATTRIBUTE, OVERFLOWING_ATTRIBUTE, OUT_OF_ROOM_ATTRIBUTE };

export default {
  PresentationToolbarWrapper,
  ZoomToolWrapper,
  QuickPollButton,
  QuickPollButtonWrapper,
  PresentationSlideControls,
  PrevSlideButton,
  NextSlideButton,
  SkipSlideSelect,
  PresentationZoomControls,
  FitToWidthButton,
  MultiUserTool,
  WBAccessButton,
  MUTPlaceholder,
  InfiniteWhiteboardButton,
};
