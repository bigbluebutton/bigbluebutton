import styled from 'styled-components';
import Icon from '/imports/ui/components/common/icon/component';
import {
  btnDefaultColor,
  btnDefaultBg,
  colorBackground,
} from '/imports/ui/stylesheets/styled-components/palette';
import { btnSpacing } from '/imports/ui/stylesheets/styled-components/general';

const EmojiButtonIcon = styled(Icon)`
  position: absolute;
  top: 1px !important;
  height: 40%;
  left: 0;
  width: 75%;
  font-size: 100%;
  color: ${btnDefaultColor};
`;

const Label = styled.span`
  & + i,
  & + button {
    margin: 0 0 0 ${btnSpacing};

    [dir="rtl"] & {
      margin: 0 ${btnSpacing} 0 0;
    }
  }
  &:hover {
    opacity: .5;
  }
`;

// WCAG 2.2 SC 2.5.8 (Target Size, Minimum): the button is a square hit area centered on the 1em
// drawing, so a near miss opens the menu instead of hitting the big button next to it.
// The drawing keeps its old 1em size: the circle is the ::before, the chevron and the focus
// ring are on the Label.
// The square is 24px, but the big button keeps priority: on desktop it is 3em wide and the
// drawing's center sits .3em inside its right edge, so the square stops at 5.4em - 48px to
// leave the big button a 24px strip of its own (1px of margin below). That only bites at the
// smallest font size (12px, where the square is 15.8px); it never goes below the drawing.
// On phones and tablets the big buttons are smaller ('md'), so this 24px strip is a desktop figure.
const TARGET_SIZE = 'max(1em, min(24px, 5.4em - 49px))';
const targetOffset = `calc(-.2em - (${TARGET_SIZE} - 1em) / 2)`;

const EmojiButton = styled.button`
  position: absolute;
  width: ${TARGET_SIZE};
  height: ${TARGET_SIZE};
  right: ${targetOffset};
  bottom: calc((1em - ${TARGET_SIZE}) / 2);
  background: none;
  z-index: 2;
  border: none;
  padding: 0;

  [dir="rtl"] & {
    right: initial;
    left: ${targetOffset};
  }

  &::before,
  & > ${Label} {
    position: absolute;
    top: 50%;
    left: 50%;
    width: 1em;
    height: 1em;
    margin: -.5em 0 0 -.5em;
    border-radius: 50%;
  }

  &::before {
    content: '';
    background-color: ${btnDefaultBg};
  }

  & > ${Label} {
    overflow: hidden;
  }

  &:hover::before,
  &:hover > ${Label} {
    transform: scale(1.5);
    transition-duration: 150ms;
  }

  &:focus-visible {
    outline: none;
  }

  &:focus-visible > ${Label} {
    outline: auto 1px;
    outline: -webkit-focus-ring-color auto 1px;
  }

  & > i {
    position: absolute;
    top: 0;
    height: 60%;
    left: 0;
    margin-left: 25%;
    font-size: 50%;
    margin-top: 40%;
    color: ${btnDefaultColor};
  }
`;

// Drawing only: clicks go through it, so where it sticks out of the arrow's target (12px font
// size) they still reach the big button underneath.
const EmojiButtonSpace = styled.div`
  position: absolute;
  pointer-events: none;
  height: 1.4em;
  width: 1.4em;
  background-color: ${colorBackground};
  right: -.4em;
  bottom: -.2em;
  border-radius: 50%;

  [dir="rtl"] & {
    right: initial;
    left: -.4em;
  }
`;

export default {
  EmojiButtonIcon,
  Label,
  EmojiButton,
  EmojiButtonSpace,
};
