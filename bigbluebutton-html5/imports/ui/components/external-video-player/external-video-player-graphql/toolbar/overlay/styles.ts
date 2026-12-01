import styled from 'styled-components';
import {
  borderSize,
  borderSizeSmall,
} from '/imports/ui/stylesheets/styled-components/general';
import { focusRingColor } from '/imports/ui/stylesheets/styled-components/palette';

export const ExternalVideoOverlay = styled.div`
  z-index: 1;
  position: absolute;
  inset: 0;
  outline: none;

  &:focus-visible {
    outline: ${borderSize} solid ${focusRingColor};
    outline-offset: -${borderSizeSmall};
  }
`;

export default {
  ExternalVideoOverlay,
};
