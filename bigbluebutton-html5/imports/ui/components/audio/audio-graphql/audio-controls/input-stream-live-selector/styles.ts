/* eslint-disable @typescript-eslint/ban-ts-comment */
import styled, { keyframes } from 'styled-components';
import ButtonEmoji from '/imports/ui/components/common/button/button-emoji/ButtonEmoji';
import Button from '/imports/ui/components/common/button/component';
import {
  colorDanger,
  colorGrayDark,
  colorOffWhite,
  colorPrimary,
  colorSuccess,
  colorWhiteBorder,
} from '/imports/ui/stylesheets/styled-components/palette';

const pulse = keyframes`
  0% {
    box-shadow: 0 0 0 0 white;
  }
  70% {
    box-shadow: 0 0 0 0.5625rem transparent;
  }
  100% {
    box-shadow: 0 0 0 0 transparent;
  }
`;

const iconFade = keyframes`
  from { opacity: 0; }
`;

const iconPopMuted = keyframes`
  from { transform: scale(.5) rotate(12deg); }
`;

const iconPopUnmuted = keyframes`
  from { transform: scale(.5) rotate(-12deg); }
`;

// @ts-ignore - as button comes from JS, we can't provide its props
export const MuteToggleButton = styled(Button)`
  ${({ ghost }) => ghost && `
    span {
      box-shadow: none;
      background-color: transparent !important;
      border-color: ${colorWhiteBorder} !important;
    }
  `}

  ${({ $talking }) => $talking && `
    border-radius: 50%;
  `}

  /* State lives in data attributes: in a conditional block, a nested "&" resolves to the
     component's class, so its rule would reach every state of the button. */
  .bbbMotion &[data-talking] {
    animation: ${pulse} var(--bbb-duration-ring) infinite var(--bbb-ease-out);
  }

  html:not(.bbbMotion) &[data-talking] span {
    content: '';
    outline: none !important;
    background-clip: padding-box;
    box-shadow: 0 0 0 4px rgba(255, 255, 255, 0.5);
  }

  /* The icon pops in when muted and unmuted swap; a keyframe per state restarts it. */
  .bbbMotion.bbbMotionReady & i {
    animation:
      ${iconFade} var(--bbb-duration-icon-fade) ease both,
      ${iconPopUnmuted} var(--bbb-duration-icon) var(--bbb-ease-spring) both;
  }

  .bbbMotion.bbbMotionReady &[data-muted] i {
    animation:
      ${iconFade} var(--bbb-duration-icon-fade) ease both,
      ${iconPopMuted} var(--bbb-duration-icon) var(--bbb-ease-spring) both;
  }
`;

export const RelativePositioningContainer = styled.div`
  position: relative;
`;

export const DisabledLabel = {
  color: colorGrayDark,
  fontWeight: 'bold',
  opacity: 1,
  fontSize: '1rem',
};

export const AudioSettingsOption = {
  paddingLeft: 12,
};

export const SelectedLabel = {
  color: colorPrimary,
  backgroundColor: colorOffWhite,
  fontWeight: 'bold',
  paddingLeft: '2.6rem',
};

export const DeviceLabel = {
  paddingLeft: '2.6rem',
};

export const SelectedLabelIcon = {
  color: colorSuccess,
  fontSize: '1.2rem',
};

export const DangerColor = {
  color: colorDanger,
  paddingLeft: 12,
};

// @ts-ignore - as button comes from JS, we can't provide its props
export const AudioDropdown = styled(ButtonEmoji)`
  span {
    i {
      width: 98% !important;
      bottom: 1px;
    }
  }
`;

export default {
  RelativePositioningContainer,
  MuteToggleButton,
  DisabledLabel,
  DeviceLabel,
  SelectedLabel,
  SelectedLabelIcon,
  AudioSettingsOption,
  DangerColor,
  AudioDropdown,
};
