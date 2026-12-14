import styled, { createGlobalStyle, keyframes } from 'styled-components';
import { ToastContainer as Toastify } from 'react-toastify';
import Icon from '/imports/ui/components/common/icon/component';
import {
  fontSizeSmallest,
  fontSizeSmaller,
  fontSizeSmall,
  lineHeightComputed,
} from '/imports/ui/stylesheets/styled-components/typography';
import {
  colorBlack,
  colorGrayDark,
  colorGrayLighterSurface,
  toastSurface,
  toastTextColor,
  toastDefaultBg,
  toastDefaultColor,
  toastErrorBg,
  toastErrorColor,
  toastInfoBg,
  toastInfoColor,
  toastSuccessBg,
  toastSuccessColor,
  toastWarningBg,
  toastWarningColor,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  toastOffsetSm,
  smPaddingX,
  borderSizeSmall,
  toastIconMd,
  toastIconSm,
  jumboPaddingY,
} from '/imports/ui/stylesheets/styled-components/general';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';

const CloseIcon = styled(Icon)`
  align-self: flex-start;
  background: transparent;
  outline: none;
  border: none;
  cursor: pointer;
  opacity: .5;
  font-size: ${fontSizeSmallest};
  color: ${colorGrayDark};
  line-height: 0;
  position: relative;
  font-size: 70%;
  left: ${toastOffsetSm};

  [dir="rtl"] & {
    left: auto;
    right: ${toastOffsetSm};
  }

  ${({ animations }) => animations && `
    transition: .3s ease;
  `}

  &:before {
    margin: inherit inherit inherit -.4rem;

    [dir="rtl"] & {
      margin: inherit -.4rem inherit inherit;
    }
  }

  &:hover,
  &:focus {
    opacity: 1;
  }

  @media ${smallOnly} {
    position: relative;
    font-size: ${fontSizeSmaller};
    left: auto;
  }
`;

const ToastContainer = styled.div`
  display: flex;
  flex-direction: column;

  ${({ small }) => small && `
    background-color: inherit;
  `}
`;

const ToastIcon = styled.div`
  align-self: flex-start;
  margin: 0 ${smPaddingX} auto 0;
  width: ${toastIconMd};
  height: ${toastIconMd};
  border-radius: 50%;
  position: relative;
  flex-shrink: 0;

  [dir="rtl"]  & {
    margin: 0 0 auto ${smPaddingX};
  }

  & > i {
    line-height: 0;
    color: inherit;
    position: absolute;
    top: 50%;
    width: 100%;
  }

  ${({ small }) => small && `
    width: ${toastIconSm};
    height: ${toastIconSm};
    & > i {
      font-size: 70%;
    }
  `}
`;

const ToastCustomIcon = styled.span`
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  justify-content: center;
`;

const ToastMessage = styled.div`
  margin-top: auto;
  margin-bottom: auto;
  font-size: ${fontSizeSmall};
  max-height: 15vh;
  overflow-y: auto;
  overflow-x: hidden;
  overflow-wrap: break-word;
  word-break: break-word;
  color: ${colorBlack} !important;
  font-family: Arial, sans-serif;

  ${({ small }) => small && `
    font-size: 80%;
  `}
`;

const BackgroundColorInherit = styled.div`
  position: relative;
`;

const Separator = styled.div`
  position: relative;
  width: 100%;
  height: ${borderSizeSmall};
  background-color: ${colorGrayLighterSurface};
  margin-top: calc(${lineHeightComputed} * .5);
  margin-bottom: calc(${lineHeightComputed} * .5);
  ${({ visible }) => visible === false && `
    display: none;
  `}
`;

const Toast = styled.div`
  display: flex;
  cursor: ${(props) => (props.$disablePointer ? 'auto' : 'default')};

  ${({ type }) => type === 'default' && `
    & .toastIcon {
      color: ${toastDefaultColor};
      background-color: ${toastDefaultBg};
    }
  `}

  ${({ type }) => type === 'error' && `
    & .toastIcon {
      color: ${toastErrorColor};
      background-color: ${toastErrorBg};
    }
  `}

  ${({ type }) => type === 'info' && `
    & .toastIcon {
      color: ${toastInfoColor};
      background-color: ${toastInfoBg};
    }
  `}

  ${({ type }) => type === 'success' && `
    & .toastIcon {
      color: ${toastSuccessColor};
      background-color: ${toastSuccessBg};
    }
  `}

  ${({ type }) => type === 'warning' && `
    & .toastIcon {
      color: ${toastWarningColor};
      background-color: ${toastWarningBg};
    }
  `}
`;

const ToastifyContainer = Toastify;

const toastIn = keyframes`
  from { opacity: 0; transform: translateX(20px) scale(.97); filter: blur(3px); }
  60% { opacity: 1; filter: none; }
  to { opacity: 1; transform: none; filter: none; }
`;

const toastOut = keyframes`
  to { opacity: 0; transform: translateX(20px) scale(.97); filter: blur(3px); }
`;

const ToastifyGlobalStyle = createGlobalStyle`
  /* Enter and exit (the transition in container.jsx). The library waits for animationend, so
     without motion they still run, in 1ms. */
  .Toastify__toast.bbb-toast-enter {
    animation: ${toastIn} 1ms both;
  }

  .Toastify__toast.bbb-toast-exit {
    animation: ${toastOut} 1ms both;
  }

  .bbbMotion .Toastify__toast.bbb-toast-enter {
    animation: ${toastIn} var(--bbb-duration-toast-in) var(--bbb-ease-spring) both;
  }

  .bbbMotion .Toastify__toast.bbb-toast-exit {
    animation: ${toastOut} var(--bbb-duration-toast-out) var(--bbb-ease-in) both;
  }

  .Toastify__toast-container {
    z-index: 998 !important;
    position: fixed !important;
    box-sizing: border-box !important;
    right: ${jumboPaddingY} !important;
    left: auto !important;
    top: 4.5rem !important;
    max-height: 75vh !important;
    overflow: hidden !important;
    /* Never exceed the available space between the right margin and the left viewport edge */
    max-width: min(320px, calc(100vw - 2 * ${jumboPaddingY})) !important;
    width: auto !important;
    /* Make individual toasts fill the container instead of using their default fixed width */
    --toastify-toast-width: 100%;
    --toastify-color-light: ${toastSurface};
    --toastify-text-color-light: ${toastTextColor};
  }

  .Toastify__close-button--light {
    color: ${colorBlack};
  }

  [dir="rtl"] .Toastify__toast-container {
    right: auto !important;
    left: ${jumboPaddingY} !important;
  }
`;

export default {
  CloseIcon,
  ToastContainer,
  ToastIcon,
  ToastCustomIcon,
  ToastMessage,
  BackgroundColorInherit,
  Separator,
  Toast,
  ToastifyContainer,
  ToastifyGlobalStyle,
};
