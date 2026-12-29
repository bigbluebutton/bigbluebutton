import styled from 'styled-components';
import Icon from '/imports/ui/components/common/icon/component';
import {
  btnDefaultColor,
  btnDefaultBg,
  colorBackground,
} from '/imports/ui/stylesheets/styled-components/palette';
import { btnSpacing } from '/imports/ui/stylesheets/styled-components/general';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';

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
const TARGET_SIZE = 'max(1em, min(24px, 5.4em - 49px))';
const targetOffset = `calc(-.2em - (${TARGET_SIZE} - 1em) / 2)`;

// Phones and tablets have smaller big buttons ('md'), sitting side by side with no gap, so the
// square is not centered there: it hangs from the drawing's top and outer corner, never going
// past the drawing towards the next button, and grows down (below the big button, where there
// is nothing) and inwards. The big button keeps its whole top strip, the same as before.
// On tablets that strip is under 24px (the button is 2.5em high and the drawing 1em), so the
// target only grows down: the big button keeps all it had. On phones the button is a 2.5rem
// circle, so the strip is 1.5em: from a 16px font (the default) it is 24px and the target can
// also be 24px wide; below that it keeps the drawing's width, like the 12px font on desktop.
const MOBILE_TARGET_HEIGHT = 'max(1em, 24px)';
const PHONE_TARGET_WIDTH = 'clamp(1em, (1.5em - 23.9px) * 1000, 24px)';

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

  ${({ isMobile }) => isMobile && `
    width: 1em;
    height: ${MOBILE_TARGET_HEIGHT};
    right: -.2em;
    bottom: calc(1em - ${MOBILE_TARGET_HEIGHT});

    @media ${smallOnly} {
      width: ${PHONE_TARGET_WIDTH};
    }

    [dir="rtl"] & {
      right: initial;
      left: -.2em;
    }

    &::before,
    & > ${Label} {
      top: 0;
      left: initial;
      right: 0;
      margin: 0;
    }

    [dir="rtl"] &::before,
    [dir="rtl"] & > ${Label} {
      left: 0;
      right: initial;
    }
  `}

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
