import styled, { css } from 'styled-components';
import {
  colorWhite,
  colorWhiteSurface,
  colorGrayDark,
  colorGrayLightest,
  colorBlueAux,
  colorPrimary,
} from '/imports/ui/stylesheets/styled-components/palette';
import { VERTICAL_TOP_RESERVED } from './layout';

const panel = css`
  border-radius: 8px;
  background: ${colorWhiteSurface};
  box-shadow: 0 1px 4px rgba(0, 0, 0, 0.2);
`;

// Same places as the tldraw toolbar: a row at the bottom center of a board 405px high or less,
// else a column on the right, centered in the height left below the presentation area's
// undo/redo buttons (see layout.ts).
const Toolbar = styled.div<{ $vertical: boolean }>`
  position: absolute;
  z-index: 3;
  display: flex;
  flex-wrap: nowrap;
  justify-content: center;
  align-items: center;
  gap: 2px;
  padding: 4px;
  ${panel}

  ${({ $vertical }) => ($vertical ? css`
    flex-direction: column;
    top: ${VERTICAL_TOP_RESERVED}px;
    bottom: 0.5rem;
    right: 0.5rem;
    height: fit-content;
    margin: auto 0;
    max-height: calc(100% - ${VERTICAL_TOP_RESERVED}px - 0.5rem);
  ` : css`
    bottom: 0.5rem;
    left: 0;
    right: 0;
    width: fit-content;
    margin: 0 auto;
    max-width: calc(100% - 1rem);
  `)}
`;

const Button = styled.button<{ $active?: boolean }>`
  flex: none;
  display: flex;
  align-items: center;
  justify-content: center;
  width: 32px;
  height: 32px;
  padding: 0;
  border: none;
  border-radius: 6px;
  background: transparent;
  color: ${colorGrayDark};
  cursor: pointer;

  &:hover:not(:disabled) {
    background: ${colorBlueAux};
  }

  &:disabled {
    opacity: 0.4;
    cursor: default;
  }

  ${({ $active }) => $active && css`
    background: ${colorPrimary};
    color: ${colorWhite};

    &:hover:not(:disabled) {
      background: ${colorPrimary};
    }
  `}
`;

const Separator = styled.div<{ $vertical?: boolean }>`
  flex: none;
  width: ${({ $vertical }) => ($vertical ? '24px' : '1px')};
  height: ${({ $vertical }) => ($vertical ? '1px' : '24px')};
  margin: ${({ $vertical }) => ($vertical ? '2px 0' : '0 2px')};
  background: ${colorGrayLightest};
`;

const MenuAnchor = styled.div`
  position: relative;
`;

// Menus open away from the board edge the bar sits on: above a row, to the left of a column.
const awayFromBar = css<{ $vertical: boolean }>`
  position: absolute;
  z-index: 1;
  ${({ $vertical }) => ($vertical ? css`
    right: calc(100% + 8px);
    bottom: 0;
  ` : css`
    bottom: calc(100% + 8px);
    right: 0;
  `)}
`;

const Menu = styled.div<{ $vertical: boolean }>`
  ${awayFromBar}
  display: flex;
  flex-direction: column;
  min-width: 12rem;
  padding: 4px;
  ${panel}
`;

// The tools that do not fit in the bar, as a grid like tldraw's "more" menu.
const ToolGrid = styled.div<{ $vertical: boolean }>`
  ${awayFromBar}
  display: grid;
  grid-template-columns: repeat(4, 32px);
  gap: 2px;
  padding: 4px;
  ${panel}
`;

const MenuItem = styled.button`
  padding: 6px 10px;
  border: none;
  border-radius: 4px;
  background: transparent;
  color: ${colorGrayDark};
  text-align: start;
  cursor: pointer;

  &:hover {
    background: ${colorBlueAux};
  }
`;

export default {
  Toolbar,
  Button,
  Separator,
  MenuAnchor,
  Menu,
  MenuItem,
  ToolGrid,
};
