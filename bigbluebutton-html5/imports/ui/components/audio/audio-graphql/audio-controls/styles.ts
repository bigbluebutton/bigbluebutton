/* eslint-disable @typescript-eslint/ban-ts-comment */
import styled, { css } from 'styled-components';
import { talkingPulse, TALKING_STATIC_RING } from './talking-pulse';
import Button from '/imports/ui/components/common/button/component';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';
import { colorWhiteBorder } from '/imports/ui/stylesheets/styled-components/palette';
import { smPaddingX, smPaddingY } from '/imports/ui/stylesheets/styled-components/general';

// @ts-ignore - as button comes from JS, we can't provide its props
const LeaveButtonWithoutLiveStreamSelector = styled(Button)`
  ${({ ghost }) => ghost && `
    span {
      background-color: transparent !important;
      border-color: ${colorWhiteBorder} !important;
    }
  `}
`;

// @ts-ignore - as button comes from JS, we can't provide its props
const MuteToggleButton = styled(Button)`
  margin-right: ${smPaddingX};
  margin-left: 0;

  @media ${smallOnly} {
    margin-right: ${smPaddingY};
  }

  [dir='rtl'] & {
    margin-left: ${smPaddingX};
    margin-right: 0;

    @media ${smallOnly} {
      margin-left: ${smPaddingY};
    }
  }

  ${({ ghost }) => ghost && `
    span {
      background-color: transparent !important;
      border-color: ${colorWhiteBorder} !important;
    }
  `}

  ${({ talking }) => talking && `
    border-radius: 50%;
  `}
    
  ${({ talking, animations }) => talking && animations && css`
      animation: ${talkingPulse} 1s infinite ease-in;
    `}

  ${({ talking, animations }) => talking && !animations && css`
      & span {
        content: '';
        outline: none !important;
        background-clip: padding-box;
        box-shadow: 0 0 0 4px ${TALKING_STATIC_RING};
      }
    `}
`;

const Container = styled.div`
  position: relative;
`;

export default {
  LeaveButtonWithoutLiveStreamSelector,
  MuteToggleButton,
  Container,
};
