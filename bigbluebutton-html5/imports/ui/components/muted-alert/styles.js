import styled from 'styled-components';
import { mdPaddingX, smPaddingX, borderRadius } from '/imports/ui/stylesheets/styled-components/general';
import {
  fontSizeXL,
  fontSizeMD,
  fontSizeSmall,
} from '/imports/ui/stylesheets/styled-components/typography';
import { colorWhite, colorTipBg } from '/imports/ui/stylesheets/styled-components/palette';
import { smallOnly, mediumOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';

const MuteWarning = styled.div`
  position: absolute !important;
  color: ${colorWhite};
  background-color: ${colorTipBg};
  text-align: center;
  line-height: 1;
  font-size: ${fontSizeXL};
  padding: ${mdPaddingX};
  border-radius: ${borderRadius};
  top: -100%;
  margin-top: ${({ $raise }) => -($raise || 0)}px;
  z-index: 100;
  cursor: pointer;
  display: flex;
  align-items: center;

  > span {
    white-space: nowrap;
  }

  @media ${smallOnly} {
    font-size: ${fontSizeMD};
  }

  @media ${mediumOnly} {
    font-size: ${fontSizeSmall};
  }

  ${({ $mobile }) => $mobile && `
    transform: translate(0, -50%);

    [dir="rtl"] & {
      right: 0;
    }

    [dir="ltr"] & {
      left: 0;
    }
  `}

  ${({ $mobile }) => !$mobile && `
    [dir="rtl"] & {
      transform: translate(50%, -50%);
    }

    [dir="ltr"] & {
      transform: translate(-50%, -50%);
    }
  `}
`;

const CloseButton = styled.button`
  display: flex;
  align-items: center;
  margin-inline-start: ${smPaddingX};
  padding: 0;
  border: none;
  background: transparent;
  color: inherit;
  font-size: 70%;
  line-height: 1;
  cursor: pointer;

  &:focus-visible {
    outline: 2px solid ${colorWhite};
    outline-offset: 2px;
  }
`;

export default {
  MuteWarning,
  CloseButton,
};
