import styled from 'styled-components';
import {
  colorOffWhite,
  toolbarButtonColor,
  focusRingColor,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  whiteboardToolbarMargin,
  borderSize,
} from '/imports/ui/stylesheets/styled-components/general';
import Button from '/imports/ui/components/common/button/component';

const DecreaseZoomButton = styled(Button)`
  &:focus-visible > span {
    outline-offset: calc(-1 * ${borderSize});
  }
`;

const IncreaseZoomButton = styled(Button)`
  &:focus-visible > span {
    outline-offset: calc(-1 * ${borderSize});
  }
`;

const ResetZoomButton = styled(Button)`
  text-align: center;
  color: black;
  display: flex;
  align-items: center;
  justify-content: center;
  border: 0 !important;
  font-weight: 200;
  margin-left: ${whiteboardToolbarMargin};
  margin-right: ${whiteboardToolbarMargin};
  position: relative;
  color: ${toolbarButtonColor};
  background-color: ${colorOffWhite};
  border-radius: 0;
  box-shadow: none !important;
  border: 0;

  &:focus,
  &:hover {
    outline: transparent;
    outline-style: dotted;
    outline-width: ${borderSize};
    background-color: #DCE4EC;
    border-radius: 4px;
  }

  &:hover {
    opacity: .8;
  }

  &:focus {
    outline-style: solid;
    box-shadow: 0 0 0 1px #cdd6e0 !important;
  }

  &:focus-visible {
    outline: ${borderSize} solid ${focusRingColor};
    outline-offset: calc(-1 * ${borderSize});
  }
`;

export default {
  DecreaseZoomButton,
  IncreaseZoomButton,
  ResetZoomButton,
};
