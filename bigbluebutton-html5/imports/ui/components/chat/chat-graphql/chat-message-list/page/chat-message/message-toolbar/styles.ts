import styled, { css } from 'styled-components';
import {
  colorBorder,
  colorBorderSurface,
  colorGrayLightest,
  colorWhiteSurface,
} from '/imports/ui/stylesheets/styled-components/palette';
import {
  borderRadius, minTargetSize, smPadding, xsPadding,
} from '/imports/ui/stylesheets/styled-components/general';
import EmojiPickerComponent from '/imports/ui/components/emoji-picker/component';
import BaseEmojiButton from './emoji-button/component';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';

interface RootProps {
  $reactionPopoverIsOpen: boolean;
}

const Root = styled.div<RootProps>`
  padding: ${smPadding};
  justify-content: flex-end;
  display: none;
  position: absolute;
  bottom: 100%;
  transform: translateY(50%);
  z-index: 10;

  [dir='ltr'] & {
    right: 0;
  }

  [dir='rtl'] & {
    left: 0;
  }

  .chat-message-content:hover &,
  .chat-message-content:focus &,
  .chat-message-container:focus &,
  .chat-message-container-keyboard-focused &,
  &:hover,
  &:focus-within {
    display: flex;
  }

  ${({ $reactionPopoverIsOpen }) => ($reactionPopoverIsOpen && css`
    display: flex;
  `)}
`;

const Container = styled.div`
  max-width: max-content;
  display: flex;
  border-radius: 1rem;
  background-color: ${colorWhiteSurface};
  box-shadow: 0 0.125rem 0.125rem 0 ${colorBorderSurface};
  padding: 0 ${xsPadding};
  gap: 0;
  overflow: hidden;
`;

const EmojiPickerWrapper = styled.div`
  width: 100%;
  bottom: calc(100% + 0.5rem);
  left: 0;
  right: 0;
  border: 1px solid ${colorBorder};
  border-radius: ${borderRadius};
  box-shadow: 0 0.125rem 10px rgba(0,0,0,0.1);
  z-index: 1000;

  .emoji-mart {
    max-width: 100% !important;
  }

  .emoji-mart-anchor {
    cursor: pointer;
  }

  .emoji-mart-emoji {
    cursor: pointer !important;
  }

  .emoji-mart-category-list {
    span {
      cursor: pointer !important;
      display: inline-block !important;
    }
  }
  @media ${smallOnly} { 
    em-emoji-picker {
      height: 200px !important;
    }
  }
`;

const EmojiButton = styled(BaseEmojiButton)`
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: ${minTargetSize};
  min-height: ${minTargetSize};
`;

const EmojiPicker = styled(EmojiPickerComponent)`
  position: relative;
`;

const Divider = styled.div`
  width: 0.125rem;
  height: 75%;
  border-radius: 0.5rem;
  background-color: ${colorGrayLightest};
  align-self: center;
`;

export {
  Container,
  EmojiPicker,
  EmojiPickerWrapper,
  EmojiButton,
  Root,
  Divider,
};
