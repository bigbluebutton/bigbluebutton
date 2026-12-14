import styled, { keyframes } from 'styled-components';
import {
  innerToastWidth,
  toastIconSide,
  smPaddingX,
  smPaddingY,
  contentSidebarMarginToMedia,
  lgBorderRadius,
} from '/imports/ui/stylesheets/styled-components/general';
import {
  colorBlack,
  colorGrayLightest,
  colorOffWhite,
  colorPrimary,
  colorTextStrong,
  colorWhite,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  fontSizeLarger,
} from '/imports/ui/stylesheets/styled-components/typography';
import FullscreenButtonContainer from '/imports/ui/components/common/fullscreen-button/container';
import ToastStyled from '/imports/ui/components/common/toast/styles';
import VisuallyHiddenStyles from '/imports/ui/components/common/visually-hidden/styles';

const { VisuallyHidden } = VisuallyHiddenStyles;

const PresentationSvg = styled.svg`
  object-fit: contain;
  width: 100%;
  height: 100%;
  max-width: 100%;
  max-height: 100%;

  //always show an arrow by default
  cursor: default;

  //double click on the whiteboard shouldn't change the cursor
  -moz-user-select: -moz-none;
  -webkit-user-select: none;
  -ms-user-select: none;
  user-select: none;
`;

const PresentationFullscreenButton = styled(FullscreenButtonContainer)`
  z-index: 1;
  position: absolute;
  top: 0;
  right: 0;
  left: auto;
  cursor: pointer;

  [dir="rtl"] & {
    right: auto;
    left : 0;
  }
`;

const InnerToastWrapper = styled.div`
  width: ${innerToastWidth};
`;

const ToastIcon = styled.div`
  margin-right: ${smPaddingX};
  [dir="rtl"] & {
    margin-right: 0;
    margin-left: ${smPaddingX};
  }
`;

const IconWrapper = styled.div`
  background-color: ${colorPrimary};
  width: ${toastIconSide};
  height: ${toastIconSide};
  border-radius: 50%;
  display: flex;
  justify-content: center;
  align-items: center;

  & > i {
    position: relative;
    color: ${colorWhite};
    font-size: ${fontSizeLarger};
  }
`;

const ToastTextContent = styled.div`
  position: relative;
  overflow: hidden;
  margin-top: ${smPaddingY};
  color: ${colorBlack};

  & > div:first-of-type {
    font-weight: bold;
    line-height: 2;
  }
`;

const PresentationName = styled.div`
  text-overflow: ellipsis;
  overflow: hidden;
`;

const ToastDownload = styled.span`
  display: flex;
  flex-direction: column;
  justify-content: center;
  align-items: center;

  a {
    color: ${colorPrimary};
    cursor: pointer;
    text-decoration: none;

    &:focus,
    &:hover,
    &:active {
      color: ${colorPrimary};
      box-shadow: 0;
    }
  }
`;

const presentationWait = keyframes`from { opacity: 0; } to { opacity: 1; }`;

const PresentationContainer = styled.div`
  html[data-bbb-vt] & {
    view-transition-name: bbb-presentation;
  }

  /* Restored or switched (services/motion/presentation.ts): the slide's box shows at once as a
     panel surface, breathing if the wait runs long, and the slide fades in over it once the
     whiteboard has it ready. The dark theme maps panels to its own var (app/styles.js). */
  .bbbMotion &[data-motion-loading] #presentationInnerWrapper {
    background-color: var(--darkreader-bg--color-white, ${colorWhite}) !important;
  }
  .bbbMotion &[data-motion-loading] :is(#presentationInnerWrapper > *, #presentationToolbarWrapper) {
    opacity: 0;
  }
  .bbbMotion &[data-motion-loading] #presentationInnerWrapper::after {
    content: '';
    position: absolute;
    inset: 0;
    pointer-events: none;
    background: rgb(127 127 127 / 8%);
    animation: ${presentationWait} 700ms var(--bbb-ease-in-out) 300ms infinite alternate both;
  }

  display: flex;
  flex-direction: column;
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  bottom: 0;
`;

const Presentation = styled.div`
  order: 1;
  display: flex;
  flex-direction: row;
  align-items: center;
  justify-content: center;
  height: 100%;
  width: 100%;
  overflow: hidden;
  position: relative;
  border-radius: ${lgBorderRadius};
`;

const SvgContainer = styled.div`
  width: 100%;
  position: relative;
  display: flex;
  justify-content: center;
  align-items: flex-start;
`;

const WhiteboardSizeAvailable = styled.div`
  position: absolute;
  height: 100%;
  width: 100%;
  z-index: -1;
`;

const PresentationToolbar = styled.div`
  display: flex;
  justify-content: center;
  overflow-x: visible;
  order: 2;
  position: absolute;
  bottom: 0;
  left: 0;
  width: 100%;
  pointer-events: none;
  z-index: 0;
`;

const ToastSeparator = styled(ToastStyled.Separator)``;

const Button = styled.button`
  background-color: ${colorOffWhite};
  border: none;
  border-radius: 13px;
  box-shadow: 0px 0px 2px rgba(0, 0, 0, 0.16),
    0px 2px 3px rgba(0, 0, 0, 0.24),
    0px 2px 6px rgba(0, 0, 0, 0.1);
  color: ${colorTextStrong};
  cursor: pointer;
  padding: .3rem .5rem;
  display: flex;
  align-items: center;
  justify-content: center;
  tab-index: 0;

  &:hover {
    background-color: ${colorGrayLightest};
  }
`;

const ExtraTools = styled.div`
  position: absolute;
  top: 2px;
  right: 43px;
  z-index: 399;
  display: flex;
  gap: 5px;
  height: 35px;

  [dir="rtl"] & {
    right: auto;
    left: 43px;
  }

  ${({ isToolbarVisible }) => !isToolbarVisible && `
    display: none;
  `}
`;

const IconWithMask = styled.div.attrs({
  className: 'tlui-icon',
})`
  mask: url(${({ mask }) => mask})  center 100% / 100% no-repeat;
`;

export default {
  VisuallyHidden,
  PresentationSvg,
  PresentationFullscreenButton,
  InnerToastWrapper,
  ToastIcon,
  IconWrapper,
  ToastTextContent,
  PresentationName,
  ToastDownload,
  PresentationContainer,
  Presentation,
  SvgContainer,
  WhiteboardSizeAvailable,
  PresentationToolbar,
  ToastSeparator,
  Button,
  ExtraTools,
  IconWithMask,
};
