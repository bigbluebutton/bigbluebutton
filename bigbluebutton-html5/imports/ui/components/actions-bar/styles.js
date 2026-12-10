import styled from 'styled-components';
import { smallOnly } from '/imports/ui/stylesheets/styled-components/breakpoints';
import { smPaddingX, barsPadding } from '/imports/ui/stylesheets/styled-components/general';
import {
  btnDefaultBg,
  btnDefaultColor,
  colorWhite,
  defaultBorder,
} from '/imports/ui/stylesheets/styled-components/palette';
import Button from '/imports/ui/components/common/button/component';

const ActionsBar = styled.div`
  display: flex;
  flex-direction: row;
  align-items: center;
  height: 100%;

  @media ${smallOnly} {
    width: max-content;
    margin-inline: auto;
    gap: ${smPaddingX};
  }

  /* The bar's buttons ease between states (mic on, camera on, hand raised). */
  .bbbMotion & button,
  .bbbMotion & button > span {
    transition:
      background-color var(--bbb-duration-button) ease,
      border-color var(--bbb-duration-button) ease,
      color var(--bbb-duration-button) ease;
  }
`;

const ActionsBarWrapper = styled.section`
  html[data-bbb-vt] & {
    view-transition-name: bbb-actionbar;
  }

  flex: 1;
  padding: ${barsPadding};
  position: relative;
  order: 3;
`;

const ItemsGroup = `
  display: flex;
  align-items: center;
  flex-grow: 1;
  flex-shrink: 1;
  gap: ${smPaddingX};

  @media ${smallOnly} {
    display: contents;
  }
`;

const Left = styled.div`
  ${ItemsGroup}
  flex-basis: 0;
  justify-content: flex-start;
`;

const Center = styled.div`
  ${ItemsGroup}
  justify-content: center;
`;

const Right = styled.div`
  ${ItemsGroup}
  flex-basis: 0;
  justify-content: flex-end;
  position: relative;
  [dir="rtl"] & {
    right: auto;
    left: ${smPaddingX};
  }
  height: 100%;
`;

const PresentationButtonsWrapper = styled.div`
  color: ${btnDefaultColor};
  background-color: ${btnDefaultBg};
  border-radius: 3rem;
  display: flex;
  gap: .2rem;
  align-items: center;
  height: 100%;

  @media ${smallOnly} {
    height: 2.5rem;

    &:empty {
      display: none;
    }
  }
`;

const Divider = styled.div`
  border: .5px solid ${defaultBorder};
  height: 50%;
`;

const RaiseHandButton = styled(Button)`
  ${({ ghost }) => ghost && `
    & > span {
      box-shadow: none;
      background-color: transparent !important;
      border-color: ${colorWhite} !important;
    }
  `}
`;

const ButtonContainer = styled.div`
  width: 100%;
  display: flex;
  justify-content: center;
  > * {
    margin: 8px;
  }
`;

const ReactionsDropdown = styled.div`
  position: relative;
`;

const Wrapper = styled.div`
  overflow: hidden;
  margin: 0.2em 0.2em 0.2em 0.2em;
  text-align: center;
  max-height: 270px;
  width: 270px;
  em-emoji {
    cursor: pointer;
  }
`;

const Separator = styled.div`
  height: 2.5rem;
  width: 0;
  border: 1px solid ${colorWhite};
  align-self: center;
  opacity: .75;
`;

const Gap = styled.div`
  display: flex;
  gap: .5rem;

  @media ${smallOnly} {
    &:empty {
      display: none;
    }
  }
`;

export default {
  ActionsBar,
  Left,
  Center,
  Right,
  PresentationButtonsWrapper,
  Divider,
  RaiseHandButton,
  ButtonContainer,
  ReactionsDropdown,
  Wrapper,
  ActionsBarWrapper,
  Gap,
  Separator,
};
