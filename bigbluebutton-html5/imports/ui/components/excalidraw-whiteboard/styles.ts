import styled, { css } from 'styled-components';
import { colorWhite, colorGrayDark } from '/imports/ui/stylesheets/styled-components/palette';

// The Excalidraw UI is reduced to the canvas and its style panel: tools come from the BBB toolbar,
// zoom from the presentation toolbar, undo and redo from the presentation area, and the menus that
// load, save or share a scene are not part of a BBB whiteboard.
const Container = styled.div<{
  $stylesOpen: boolean; $toolbarVertical: boolean; $canWrite: boolean; $static: boolean;
}>`
  position: absolute;
  inset: 0;
  overflow: hidden;

  .excalidraw {
    --color-surface-lowest: transparent;
  }

  /* A user who follows the presenter cannot move the board: no grab cursor over it. */
  ${({ $static }) => $static && css`
    .excalidraw canvas {
      cursor: default !important;
    }
  `}

  .excalidraw .App-toolbar-container,
  .excalidraw .App-toolbar,
  .excalidraw .main-menu-trigger,
  .excalidraw .dropdown-menu-button,
  .excalidraw .layer-ui__wrapper__footer,
  .excalidraw .layer-ui__wrapper__top-right,
  .excalidraw .default-sidebar-trigger,
  .excalidraw .sidebar-trigger,
  .excalidraw .help-icon,
  .excalidraw .welcome-screen-center,
  .excalidraw .welcome-screen-decor,
  .excalidraw .App-bottom-bar,
  .excalidraw .App-mobile-menu,
  .excalidraw .mobile-misc-tools-container,
  .excalidraw .disable-zen-mode,
  .excalidraw .HintViewer,
  .excalidraw .scroll-back-to-content {
    display: none !important;
  }

  /* The right-click menu keeps what a BBB whiteboard uses: the clipboard, duplicate, delete, group,
     select all and the grid toggle. Layers are on the BBB toolbar; export, library, links, frames,
     flips, locks, crop, styles and the other canvas toggles are not part of a BBB whiteboard. An
     allowlist, so an entry a newer Excalidraw adds stays hidden. The shortcuts of the hidden
     entries are stopped by shortcut-guard.ts (the slide is also protected in scene.ts). */
  .excalidraw .context-menu > li:not(:is(
    [data-testid="cut"], [data-testid="copy"], [data-testid="paste"],
    [data-testid="duplicateSelection"],
    [data-testid="deleteSelectedElements"], [data-testid="group"], [data-testid="ungroup"],
    [data-testid="selectAll"], [data-testid="gridMode"]
  )),
  .excalidraw .context-menu > .context-menu-item-separator {
    display: none !important;
  }

  ${({ $stylesOpen }) => !$stylesOpen && css`
    .excalidraw .App-menu__left,
    .excalidraw .selected-shape-actions {
      display: none !important;
    }
  `}

  /* Excalidraw's compact layout (a small board) shows the style panel in its bottom bar, the rest
     of which (its toolbar) stays hidden. The bar is lifted above the BBB toolbar and the panel kept
     to its content's width and the lower half of the board, so the shape being styled stays in view. */
  ${({ $stylesOpen }) => $stylesOpen && css`
    .excalidraw--mobile .App-bottom-bar {
      display: flex !important;
      top: 45% !important;
      bottom: 3rem !important;
    }

    .excalidraw--mobile .App-bottom-bar > .Island {
      width: auto;
      min-width: 0;
    }

    .excalidraw--mobile .App-mobile-menu {
      display: block !important;
      min-height: 0;
    }
  `}

  /* With the BBB toolbar as a column on the right (as in tldraw), the style panel opens next to
     it, on its left, below the undo/redo buttons, instead of the top left corner of the board. */
  ${({ $stylesOpen, $toolbarVertical }) => $stylesOpen && $toolbarVertical && css`
    .excalidraw .App-menu__left {
      position: absolute;
      top: 3rem;
      left: auto;
      right: calc(40px + 1rem + 8px);
    }

    .excalidraw--mobile .App-bottom-bar {
      top: 3rem !important;
      bottom: 0.5rem !important;
      left: 0.5rem !important;
      right: calc(40px + 1rem + 8px) !important;
      justify-content: flex-end;
    }
  `}
`;

const Notice = styled.div`
  position: absolute;
  top: 0.5rem;
  left: 50%;
  transform: translateX(-50%);
  z-index: 4;
  padding: 0.25rem 0.75rem;
  border-radius: 1rem;
  background: ${colorGrayDark};
  color: ${colorWhite};
  font-size: 0.875rem;
  pointer-events: none;
`;

export default {
  Container,
  Notice,
};
