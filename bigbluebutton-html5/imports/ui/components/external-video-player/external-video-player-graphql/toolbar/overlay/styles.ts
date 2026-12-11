import styled from 'styled-components';
import {
  borderSize,
  borderSizeSmall,
} from '/imports/ui/stylesheets/styled-components/general';
import { focusRingColor } from '/imports/ui/stylesheets/styled-components/palette';

export const ExternalVideoOverlay = styled.div`
  z-index: 1;
  position: absolute;
  top: 0;
  right: 0;
  bottom: 0;
  left: 0;
  width: 100%;
  height: 100%;
  box-sizing: border-box;
  outline: none;

  &:focus-visible {
    outline: ${borderSize} solid ${focusRingColor};
    outline-offset: -${borderSizeSmall};
  }
`;

export default {
  ExternalVideoOverlay,
};
