import React, { useEffect, useRef, useState } from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { BbbToolId } from '../tools';
import ToolIcon from './icons';
import { splitTools, toolbarLayout } from './layout';
import Styled from './styles';

const intlMessages = defineMessages({
  toolbar: { id: 'app.excalidrawWhiteboard.toolbar', description: 'Label of the whiteboard toolbar' },
  select: { id: 'app.excalidrawWhiteboard.tool.select', description: 'Selection tool' },
  hand: { id: 'app.excalidrawWhiteboard.tool.hand', description: 'Pan tool' },
  draw: { id: 'app.excalidrawWhiteboard.tool.draw', description: 'Pencil tool' },
  highlight: { id: 'app.excalidrawWhiteboard.tool.highlight', description: 'Highlighter tool' },
  eraser: { id: 'app.excalidrawWhiteboard.tool.eraser', description: 'Eraser tool' },
  rectangle: { id: 'app.excalidrawWhiteboard.tool.rectangle', description: 'Rectangle tool' },
  ellipse: { id: 'app.excalidrawWhiteboard.tool.ellipse', description: 'Ellipse tool' },
  diamond: { id: 'app.excalidrawWhiteboard.tool.diamond', description: 'Diamond tool' },
  triangle: { id: 'app.excalidrawWhiteboard.tool.triangle', description: 'Triangle tool' },
  line: { id: 'app.excalidrawWhiteboard.tool.line', description: 'Line tool' },
  arrow: { id: 'app.excalidrawWhiteboard.tool.arrow', description: 'Arrow tool' },
  text: { id: 'app.excalidrawWhiteboard.tool.text', description: 'Text tool' },
  note: { id: 'app.excalidrawWhiteboard.tool.note', description: 'Sticky note tool' },
  frame: { id: 'app.excalidrawWhiteboard.tool.frame', description: 'Frame tool' },
  laser: { id: 'app.excalidrawWhiteboard.tool.laser', description: 'Laser pointer' },
  styles: { id: 'app.excalidrawWhiteboard.styles', description: 'Button that shows the style options' },
  actions: { id: 'app.excalidrawWhiteboard.actions', description: 'Button that opens the actions of the selection' },
  moreTools: { id: 'app.excalidrawWhiteboard.moreTools', description: 'Button that opens the tools that do not fit in the toolbar' },
  delete: { id: 'app.excalidrawWhiteboard.action.delete', description: 'Deletes the selected drawings' },
  duplicate: { id: 'app.excalidrawWhiteboard.action.duplicate', description: 'Duplicates the selected drawings' },
  rotate: { id: 'app.excalidrawWhiteboard.action.rotate', description: 'Rotates the selected drawings clockwise' },
  bringToFront: { id: 'app.excalidrawWhiteboard.action.bringToFront', description: 'Moves the selection on top' },
  bringForward: { id: 'app.excalidrawWhiteboard.action.bringForward', description: 'Moves the selection one step up' },
  sendBackward: { id: 'app.excalidrawWhiteboard.action.sendBackward', description: 'Moves the selection one step down' },
  sendToBack: { id: 'app.excalidrawWhiteboard.action.sendToBack', description: 'Moves the selection to the bottom' },
});

export type SelectionAction = 'delete' | 'duplicate' | 'rotate' | 'bringToFront' | 'bringForward'
  | 'sendBackward' | 'sendToBack';

const MENU_ACTIONS: SelectionAction[] = ['duplicate', 'rotate', 'bringToFront', 'bringForward', 'sendBackward', 'sendToBack'];

interface ToolbarProps {
  tools: BbbToolId[];
  activeTool: BbbToolId | null;
  onSelectTool: (tool: BbbToolId) => void;
  stylesOpen: boolean;
  onToggleStyles: () => void;
  canDeleteSelected: boolean;
  hasActionsMenu: boolean;
  hasSelection: boolean;
  onAction: (action: SelectionAction) => void;
  /** Size of the board, which decides the placement of the bar (see layout.ts). */
  boardWidth: number;
  boardHeight: number;
}

const Toolbar: React.FC<ToolbarProps> = ({
  tools,
  activeTool,
  onSelectTool,
  stylesOpen,
  onToggleStyles,
  canDeleteSelected,
  hasActionsMenu,
  hasSelection,
  onAction,
  boardWidth,
  boardHeight,
}) => {
  const intl = useIntl();
  const [menuOpen, setMenuOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);
  const moreRef = useRef<HTMLDivElement>(null);
  const recentRef = useRef<BbbToolId | null>(null);

  useEffect(() => {
    if (!menuOpen && !moreOpen) return undefined;
    const close = (event: PointerEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenuOpen(false);
      if (!moreRef.current?.contains(event.target as Node)) setMoreOpen(false);
    };
    window.addEventListener('pointerdown', close, true);
    return () => window.removeEventListener('pointerdown', close, true);
  }, [menuOpen, moreOpen]);

  const fixedButtons = 1 + (canDeleteSelected ? 1 : 0) + (hasActionsMenu ? 1 : 0);
  const { vertical, toolsInBar } = toolbarLayout(boardWidth, boardHeight, tools.length, fixedButtons);
  const { bar, more, promoted } = splitTools(tools, toolsInBar, activeTool, recentRef.current);
  // Only a tool the user picked counts as recent, not the default one of a transient layout.
  if (promoted && promoted === activeTool) recentRef.current = promoted;

  const toolButton = (tool: BbbToolId, onClick: () => void) => (
    <Styled.Button
      key={tool}
      type="button"
      data-test={`wbTool-${tool}`}
      aria-label={intl.formatMessage(intlMessages[tool])}
      title={intl.formatMessage(intlMessages[tool])}
      aria-pressed={activeTool === tool}
      $active={activeTool === tool}
      onClick={onClick}
    >
      <ToolIcon name={tool} />
    </Styled.Button>
  );

  // Pointer events on the toolbar must not reach the canvas below it.
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();

  return (
    <Styled.Toolbar
      role="toolbar"
      aria-label={intl.formatMessage(intlMessages.toolbar)}
      data-test="excalidrawWhiteboardToolbar"
      data-orientation={vertical ? 'vertical' : 'horizontal'}
      aria-orientation={vertical ? 'vertical' : 'horizontal'}
      $vertical={vertical}
      onPointerDown={stop}
      onWheel={stop}
    >
      {bar.map((tool) => toolButton(tool, () => onSelectTool(tool)))}
      {more.length > 0 && (
        <Styled.MenuAnchor ref={moreRef}>
          <Styled.Button
            type="button"
            data-test="wbMoreToolsButton"
            aria-label={intl.formatMessage(intlMessages.moreTools)}
            title={intl.formatMessage(intlMessages.moreTools)}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((open) => !open)}
          >
            <ToolIcon name={vertical ? 'moreVertical' : 'more'} />
          </Styled.Button>
          {moreOpen && (
            <Styled.ToolGrid role="menu" data-test="wbMoreToolsMenu" $vertical={vertical}>
              {more.map((tool) => toolButton(tool, () => {
                recentRef.current = tool;
                setMoreOpen(false);
                onSelectTool(tool);
              }))}
            </Styled.ToolGrid>
          )}
        </Styled.MenuAnchor>
      )}
      <Styled.Separator $vertical={vertical} />
      <Styled.Button
        type="button"
        data-test="wbStylesButton"
        aria-label={intl.formatMessage(intlMessages.styles)}
        title={intl.formatMessage(intlMessages.styles)}
        aria-pressed={stylesOpen}
        $active={stylesOpen}
        onClick={onToggleStyles}
      >
        <ToolIcon name="styles" />
      </Styled.Button>
      {canDeleteSelected && (
        <Styled.Button
          type="button"
          data-test="wbDeleteSelectedButton"
          aria-label={intl.formatMessage(intlMessages.delete)}
          title={intl.formatMessage(intlMessages.delete)}
          disabled={!hasSelection}
          onClick={() => onAction('delete')}
        >
          <ToolIcon name="delete" />
        </Styled.Button>
      )}
      {hasActionsMenu && (
        <Styled.MenuAnchor ref={menuRef}>
          <Styled.Button
            type="button"
            data-test="wbActionsButton"
            aria-label={intl.formatMessage(intlMessages.actions)}
            title={intl.formatMessage(intlMessages.actions)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            disabled={!hasSelection}
            onClick={() => setMenuOpen((open) => !open)}
          >
            <ToolIcon name="actions" />
          </Styled.Button>
          {menuOpen && hasSelection && (
            <Styled.Menu role="menu" $vertical={vertical}>
              {MENU_ACTIONS.map((action) => (
                <Styled.MenuItem
                  key={action}
                  type="button"
                  role="menuitem"
                  data-test={`wbAction-${action}`}
                  onClick={() => onAction(action)}
                >
                  {intl.formatMessage(intlMessages[action])}
                </Styled.MenuItem>
              ))}
            </Styled.Menu>
          )}
        </Styled.MenuAnchor>
      )}
    </Styled.Toolbar>
  );
};

export default Toolbar;
