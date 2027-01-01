/* eslint-disable import/extensions */
import * as React from 'react';
import { BlockNoteView } from '@blocknote/mantine';
import * as BlockNoteLocales from '@blocknote/core/locales';
import {
  BlockNoteSchema,
  combineByGroup,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
} from '@blocknote/core';
import { filterSuggestionItems } from '@blocknote/core/extensions';
import {
  createReactInlineMathSpec,
  createReactMathBlockSpec,
  getMathBlockTypeSelectItems,
  getMathSlashMenuItems,
  locales as mathLocales,
} from '@blocknote/math-block';
import {
  createReactDiagramBlockSpec,
  getDiagramBlockTypeSelectItems,
  getDiagramSlashMenuItems,
  locales as diagramLocales,
} from '@blocknote/diagram-block';
// As of BlockNote 0.53, `collaboration` is no longer a `BlockNoteEditorOptions` field:
// it ships as an extension behind the `@blocknote/core/yjs` subpath
import { withCollaboration } from '@blocknote/core/yjs';
import '@blocknote/mantine/style.css';
import { HocuspocusProvider } from '@hocuspocus/provider';
import {
  BasicTextStyleButton,
  BlockNoteViewEditor,
  BlockTypeSelect,
  blockTypeSelectItems,
  ColorStyleButton,
  ComponentProps,
  ComponentsContext,
  FormattingToolbar,
  FormattingToolbarController,
  getDefaultReactSlashMenuItems,
  NestBlockButton,
  preventFocusOnTap,
  SuggestionMenuController,
  UnnestBlockButton,
  useComponentsContext,
  useCreateBlockNote,
} from '@blocknote/react';
// eslint-disable-next-line import/no-extraneous-dependencies
import {
  Button as MantineButton,
  CheckIcon as MantineCheckIcon,
  Menu as MantineMenu,
} from '@mantine/core';
import { HiChevronDown } from 'react-icons/hi';

import { Plugin, PluginKey, Transaction } from '@tiptap/pm/state';
import { Extension } from '@tiptap/core';
import { defineMessages, useIntl } from 'react-intl';
import Styled from './styles';
import Button from '/imports/ui/components/common/button/component';
import useSettings from '/imports/ui/services/settings/hooks/useSettings';
import { SETTINGS } from '/imports/ui/services/settings/enums';
import { User } from '../../Types/user';
import { colorWhite } from '/imports/ui/stylesheets/styled-components/palette';
import { useBlockNoteLocaleLanguage, useHocuspocusProvider } from './hooks';
import useMeeting from '/imports/ui/core/hooks/useMeeting';
import useCurrentUser from '../../core/hooks/useCurrentUser';
import useNotesLastRead from '/imports/ui/components/notes/hooks/useNotesLastRead';
import logger from '/imports/startup/client/logger';
import { notify } from '../../services/notification';
import TextAlignSelect from './text-align-select/component';
import MarkdownImportModal from './markdown-import-modal/component';
import { useSharedNotesImport } from './import-context';
import { useSharedNotesPresence } from './presence-context';
import { CURSOR_FIELD, CURSOR_USER_ID_ATTRIBUTE, createEditorAwareness } from './presence';
import { useFollowUser, usePublishPresence } from './follow';
import Auth from '/imports/ui/services/auth';

const maxDocumentCharsPluginKey = new PluginKey('maxDocumentChars');

const createMaxDocumentCharsExtension = (
  maxChars: number,
  onExceed: (charCount: number) => void,
) => Extension.create({
  name: 'bbbMaxDocumentChars',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: maxDocumentCharsPluginKey,
        filterTransaction(tr) {
          if (!tr.docChanged) return true;
          let charCount = 0;
          tr.doc.descendants((node) => {
            if (node.isText) charCount += node.text?.length ?? 0;
          });
          if (charCount > maxChars) {
            onExceed(charCount);
          }
          return charCount <= maxChars;
        },
      }),
    ];
  },
});

const escapeBlurExtension = Extension.create({
  name: 'bbbEscapeBlur',
  addKeyboardShortcuts() {
    return {
      Escape: () => {
        this.editor.commands.blur();
        return true;
      },
    };
  },
});

const shouldOpenSlashMenu = (transaction: Transaction) => {
  const { $from } = transaction.selection;
  if ($from.parent.type.isInGroup('tableContent')) return false;

  const previousCharacter = $from.parent.textBetween(
    Math.max(0, $from.parentOffset - 1),
    $from.parentOffset,
  );
  return previousCharacter === '' || /\s/.test(previousCharacter);
};

// TODO: remove this workaround once y-prosemirror's cursor decoration can set `marks: []`
// (the upstream-correct fix is `marks: []` on the cursor `Decoration.widget` in
// y-prosemirror/src/plugins/cursor-plugin.js; related: https://github.com/yjs/y-prosemirror/issues/174).
// The remote collaboration cursor is a ProseMirror *widget decoration*. y-prosemirror
// renders it with `side: 10` and no `marks`, so ProseMirror wraps the widget in the
// marks of the node that follows the caret. When a remote user's caret sits inside (or
// at the edge of) a link, that following node carries the `link` mark, so the cursor
// widget — and therefore the user's name and the U+2060 word-joiner separators around
// it — is rendered *inside* the <a>, polluting the link's visible text (issue #25225).
//
// y-prosemirror hardcodes the decoration spec and BlockNote exposes no hook for it, so
// we use BlockNote's supported `renderCursor` hook to render a cursor that carries no
// document text: the name lives in a `data-cursor-name` attribute shown via the CSS
// `::after` rule below (pseudo-content is never part of `textContent`), and the U+2060
// separators are omitted. The widget may still be positioned inside the link mark, but
// it no longer leaks the name (or any separator characters) into the link's text/href.
const renderCollaborationCursor = (user: { name: string; color: string; userId?: string }) => {
  const cursorElement = document.createElement('span');
  cursorElement.classList.add('bn-collaboration-cursor__base');
  // Lets a follower find this user's cursor (see follow.ts)
  if (typeof user.userId === 'string') cursorElement.setAttribute(CURSOR_USER_ID_ATTRIBUTE, user.userId);

  const caret = document.createElement('span');
  caret.classList.add('bn-collaboration-cursor__caret');
  caret.setAttribute('style', `background-color: ${user.color}`);

  const label = document.createElement('span');
  label.classList.add('bn-collaboration-cursor__label');
  label.setAttribute('style', `background-color: ${user.color}`);
  label.setAttribute('data-cursor-name', user.name ?? '');

  caret.appendChild(label);
  cursorElement.appendChild(caret);
  return cursorElement;
};

const intlMessages = defineMessages({
  payloadSizeError: {
    id: 'app.notes.blocknote.payloadSizeError',
    description: 'Error message for when payload is too large',
  },
  maxCharCountError: {
    id: 'app.notes.blocknote.maxCharCountError',
    description: 'Error message for when number of typed characters exceeds the maximum',
  },
  title: {
    id: 'app.notes.title',
    description: 'Accessible name for the shared notes editor',
  },
  blockTypeSelectLabel: {
    id: 'app.notes.blocknote.blockTypeSelectLabel',
    description: 'Accessible name for the text type select, including the current type',
  },
});

const AccessibleToolbarSelect = React.forwardRef<
  HTMLDivElement,
  ComponentProps['FormattingToolbar']['Select'] & {
    ariaLabel: string;
  }
>(({
  ariaLabel,
  className,
  items,
  isDisabled,
  portalElement,
  preventFocusOnOpen,
}, ref) => {
  const [opened, setOpened] = React.useState(false);
  const dropdownRef = React.useRef<HTMLDivElement>(null);
  const triggerRef = React.useRef<HTMLButtonElement>(null);
  React.useImperativeHandle(ref, () => dropdownRef.current as HTMLDivElement);
  const selectedItem = items.find((item) => item.isSelected);
  if (!selectedItem) return null;

  const moveFocusOutsideMenu = (backward: boolean) => {
    const trigger = triggerRef.current;
    const controls = Array.from(document.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    )).filter((element) => element.offsetParent !== null && element.tabIndex >= 0);
    const triggerIndex = trigger ? controls.indexOf(trigger) : -1;
    controls[triggerIndex + (backward ? -1 : 1)]?.focus();
  };

  const focusFirstItem = () => {
    if (preventFocusOnOpen) return;
    dropdownRef.current?.querySelector<HTMLElement>('[data-menu-item]')?.focus();
  };

  const handleMenuKeyDown = (event: React.KeyboardEvent) => {
    if (event.key === 'Tab') {
      event.preventDefault();
      setOpened(false);
      window.setTimeout(() => moveFocusOutsideMenu(event.shiftKey));
    }
  };

  return (
    <MantineMenu
      opened={opened}
      onChange={setOpened}
      withinPortal={!!portalElement}
      portalProps={portalElement ? { target: portalElement } : undefined}
      transitionProps={{ exitDuration: 0, onEnter: focusFirstItem }}
      disabled={isDisabled}
      trapFocus={false}
      middlewares={{
        flip: true, shift: true, inline: false, size: true,
      }}
    >
      <MantineMenu.Target>
        <MantineButton
          ref={triggerRef}
          aria-label={ariaLabel}
          data-test="blockTypeSelect"
          onMouseDown={preventFocusOnTap}
          leftSection={selectedItem.icon}
          rightSection={<HiChevronDown />}
          size="xs"
          variant="subtle"
          disabled={isDisabled}
        >
          {selectedItem.text}
        </MantineButton>
      </MantineMenu.Target>
      <MantineMenu.Dropdown
        className={className}
        ref={dropdownRef}
      >
        {items.map((item) => (
          <MantineMenu.Item
            key={item.text}
            onClick={item.onClick}
            onKeyDownCapture={handleMenuKeyDown}
            leftSection={item.icon}
            rightSection={item.isSelected
              ? <MantineCheckIcon size={10} className="bn-tick-icon" />
              : <div className="bn-tick-space" />}
            disabled={item.isDisabled}
          >
            {item.text}
          </MantineMenu.Item>
        ))}
      </MantineMenu.Dropdown>
    </MantineMenu>
  );
});
AccessibleToolbarSelect.displayName = 'AccessibleToolbarSelect';

// Mantine's Menu defaults to trapFocus:true, trapping Tab inside open dropdowns.
// Replace Generic.Menu.Root with this to let Tab exit the menu (WAI-ARIA pattern).
const AccessibleMenuRoot: React.FC<{
  children: React.ReactNode;
  onOpenChange?: (open: boolean) => void;
  position?: string;
}> = ({ children, onOpenChange, position }) => (
  <MantineMenu
    withinPortal={false}
    middlewares={{
      flip: true, shift: true, inline: false, size: true,
    }}
    trapFocus={false}
    onChange={onOpenChange}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    position={position as any}
    returnFocus={false}
  >
    {children}
  </MantineMenu>
);

// Patches ComponentsContext so BlockTypeSelect renders AccessibleToolbarSelect,
// which names the select "Text type: <current type>". Used by both the static
// and the floating formatting toolbar.
function AccessibleBlockTypeSelectProvider({ children }: { children: React.ReactNode }) {
  const components = useComponentsContext()!;
  const intl = useIntl();
  const AccessibleBlockTypeSelect = React.useCallback((
    props: ComponentProps['FormattingToolbar']['Select'],
  ) => {
    const blockType = props.items.find((item) => item.isSelected)?.text ?? '';
    return (
      <AccessibleToolbarSelect
        ariaLabel={intl.formatMessage(intlMessages.blockTypeSelectLabel, { blockType })}
        className={props.className}
        items={props.items}
        isDisabled={props.isDisabled}
        portalElement={props.portalElement}
        preventFocusOnOpen={props.preventFocusOnOpen}
      />
    );
  }, [intl]);
  const patchedComponents = React.useMemo(() => ({
    ...components,
    FormattingToolbar: {
      ...components.FormattingToolbar,
      Select: AccessibleBlockTypeSelect,
    },
  }), [AccessibleBlockTypeSelect, components]);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return <ComponentsContext.Provider value={patchedComponents as any}>{children}</ComponentsContext.Provider>;
}

// Patches ComponentsContext so every Generic.Menu.Root in the static toolbar uses
// AccessibleMenuRoot — fixes both ColorStyleButton and TextAlignSelect.
function ToolbarWithAccessibleMenus({ children }: { children: React.ReactNode }) {
  const components = useComponentsContext()!;
  const patchedComponents = React.useMemo(() => ({
    ...components,
    Generic: {
      ...components.Generic,
      Menu: { ...components.Generic.Menu, Root: AccessibleMenuRoot },
    },
  }), [components]);
  return (
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    <ComponentsContext.Provider value={patchedComponents as any}>
      <AccessibleBlockTypeSelectProvider>{children}</AccessibleBlockTypeSelectProvider>
    </ComponentsContext.Provider>
  );
}

interface BlockNoteAppProps {
  hocuspocusProvider: HocuspocusProvider;
  currentUser: Partial<User> | null;
  disableNotes: boolean;
  isVisible: boolean;
}

function BlockNoteApp(props: BlockNoteAppProps): React.ReactElement {
  const { darkTheme } = useSettings(SETTINGS.APPLICATION) as { darkTheme?: boolean };
  const {
    hocuspocusProvider,
    currentUser,
    disableNotes,
    isVisible,
  } = props;

  const intl = useIntl();

  const { isImportModalOpen, closeImportModal } = useSharedNotesImport();

  const blockNoteLocale = useBlockNoteLocaleLanguage();
  const [notificationErrorMessage, setNotificationErrorMessage] = React.useState<string | null>(null);

  // Remove Media block types for now
  const {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    audio, image, file, video, ...remainingBlockSpecs
  } = defaultBlockSpecs;

  // Keep in sync with bbb-shared-notes-server/src/blocknote/editor.ts: a block
  // type missing there is dropped from every export and recording.
  const schema = BlockNoteSchema.create({
    blockSpecs: {
      ...remainingBlockSpecs,
      mathBlock: createReactMathBlockSpec(),
      diagram: createReactDiagramBlockSpec(),
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      math: createReactInlineMathSpec(),
    },
  });

  const {
    color: userColor,
    name: userName,
    isModerator: currentUserIsModerator,
    locked: currentUserIsLocked,
  } = currentUser || {
    color: '',
    name: '',
    isModerator: false,
    locked: true,
  };

  const fragment = hocuspocusProvider.document.getXmlFragment('doc');

  const ownUserId = (Auth.userID as string | undefined) ?? '';
  const editable = !disableNotes || !currentUserIsLocked || currentUserIsModerator;
  const editableRef = React.useRef(editable);
  editableRef.current = editable;

  // A read-only user stays in awareness, to be seen viewing the notes, but must
  // not publish a cursor: the editor gets an awareness that drops it.
  const { awareness } = hocuspocusProvider;
  const editorAwareness = React.useMemo(
    () => (awareness ? createEditorAwareness(awareness, () => !editableRef.current) : undefined),
    [awareness],
  );

  // kB
  const MAX_UPDATE_SHARED_NOTES = window.meetingClientSettings.public.sharedNotes.maxLengthForContentUpdate;

  const MAX_DOCUMENT_CHARS = window.meetingClientSettings?.public?.sharedNotes?.maxDocumentChars || 99999;

  const STATIC_FORMATTING_TOOLBAR_ENABLED = window.meetingClientSettings
    ?.public?.sharedNotes?.staticFormattingToolbar ?? true;

  const MAX_PASTE_SIZE = MAX_UPDATE_SHARED_NOTES * 1024;

  const intlRef = React.useRef(intl);
  intlRef.current = intl;

  const maxDocumentCharsExtension = React.useMemo(
    () => createMaxDocumentCharsExtension(MAX_DOCUMENT_CHARS, (charCount) => {
      logger.warn({
        logCode: 'max_number_char_typed',
        extraInfo: {
          charCount,
          maxCharCount: MAX_DOCUMENT_CHARS,
        },
      }, 'User typed more characters than allowed');
      notify(intlRef.current.formatMessage(intlMessages.maxCharCountError, {
        maxCharCount: MAX_DOCUMENT_CHARS,
      }), 'warning');
    }),
    [MAX_DOCUMENT_CHARS],
  );

  const editorLabel = intl.formatMessage(intlMessages.title);
  const editor = useCreateBlockNote(withCollaboration({
    domAttributes: {
      editor: {
        'aria-label': editorLabel,
        'data-test': 'blockNoteEditor',
      },
    },
    tabBehavior: 'prefer-indent',
    collaboration: {
      provider: { awareness: editorAwareness },
      fragment,
      user: {
        name: userName || '',
        color: userColor || '',
        userId: ownUserId,
      },
      renderCursor: renderCollaborationCursor,
    },
    schema,
    links: {
      onClick: (event) => {
        if (event.ctrlKey || event.metaKey) {
          const anchor = (event.target as HTMLElement | null)?.closest<HTMLAnchorElement>(
            'a[data-inline-content-type="link"]',
          );
          if (anchor?.href) window.open(anchor.href, '_blank', 'noopener,noreferrer');
        }
        return true;
      },
    },
    dictionary: {
      ...BlockNoteLocales[blockNoteLocale as keyof typeof BlockNoteLocales],
      placeholders: {
        ...BlockNoteLocales[blockNoteLocale as keyof typeof BlockNoteLocales].placeholders,
        // Override the placeholders to allow placeholder only when the document is empty
        emptyDocument: BlockNoteLocales[blockNoteLocale as keyof typeof BlockNoteLocales].placeholders.default,
        default: '',
        heading: '',
      },
      math: mathLocales[blockNoteLocale as keyof typeof mathLocales] ?? mathLocales.en,
      diagram: diagramLocales[blockNoteLocale as keyof typeof diagramLocales] ?? diagramLocales.en,
    },
    _tiptapOptions: {
      extensions: [maxDocumentCharsExtension, escapeBlurExtension],
    },
    pasteHandler: ({ event, defaultPasteHandler }) => {
      try {
        // Get the clipboard data
        const { clipboardData } = event;
        if (!clipboardData) {
          return defaultPasteHandler();
        }

        // Get text content from clipboard
        const textSize = new TextEncoder().encode(clipboardData.getData('text/plain')).length;
        const htmlSize = new TextEncoder().encode(clipboardData.getData('text/html')).length;

        // Calculate the size of the pasted content (use the larger of text or html)
        const pasteSize = Math.max(htmlSize, textSize);

        // Check if paste exceeds size limit
        if (pasteSize > MAX_PASTE_SIZE) {
          logger.warn({
            logCode: 'paste_too_large',
            extraInfo: {
              pasteSize,
              maxSize: MAX_PASTE_SIZE,
            },
          }, `Paste size ${pasteSize} bytes exceeds maximum allowed size of ${MAX_PASTE_SIZE} bytes`);

          // Show error to user
          const sizeKB = (pasteSize / 1024).toFixed(2);
          const maxKB = (MAX_PASTE_SIZE / 1024).toFixed(2);
          setNotificationErrorMessage(intl.formatMessage(intlMessages.payloadSizeError, {
            sizeKB,
            maxKB,
          }));

          // Return false to cancel the paste
          return false;
        }

        // Clear any previous errors
        if (notificationErrorMessage) {
          setNotificationErrorMessage(null);
        }

        // Allow the paste
        return defaultPasteHandler();
      } catch (error) {
        logger.error({
          logCode: 'paste_handler_error',
          extraInfo: { error },
        }, 'Error in paste handler');
        return defaultPasteHandler();
      }
    },
  }), [blockNoteLocale, notificationErrorMessage]);

  // When read-only, withdraw the cursor this user may have published while
  // they could edit; the editor's awareness (above) keeps it from coming back.
  React.useEffect(() => {
    if (!awareness || editable) return;
    if (awareness.getLocalState()?.[CURSOR_FIELD] != null) {
      awareness.setLocalStateField(CURSOR_FIELD, null);
    }
  }, [editable, awareness]);

  // The element the editor is rendered in: it outlives the editor's own view,
  // which BlockNoteView recreates (e.g. when editable flips).
  const [wrapperElement, setWrapperElement] = React.useState<HTMLDivElement | null>(null);
  const getScroller = React.useCallback(
    () => wrapperElement?.querySelector<HTMLElement>('.bn-editor') ?? null,
    [wrapperElement],
  );

  const { followedUserId, setFollowedUserId } = useSharedNotesPresence();
  const stopFollowing = React.useCallback(() => setFollowedUserId(null), [setFollowedUserId]);

  usePublishPresence({
    awareness,
    ydoc: hocuspocusProvider.document,
    userId: ownUserId,
    isVisible,
    wrapper: wrapperElement,
    getScroller,
  });

  useFollowUser({
    awareness,
    ydoc: hocuspocusProvider.document,
    followedUserId,
    stopFollowing,
    wrapper: wrapperElement,
    getScroller,
  });

  // BlockNote's floating UI is portalled here. BlockNoteView renders only once
  // this element exists: changing its portal target after mount remounts the
  // editor view, which destroys the y-undo manager (undo dead for the session).
  const [floatingUiElement, setFloatingUiElement] = React.useState<HTMLDivElement | null>(null);
  const portalElements = React.useMemo(
    () => (floatingUiElement ? { default: floatingUiElement } : undefined),
    [floatingUiElement],
  );

  // domAttributes only apply when the editor view is created, and the editor is
  // not recreated when the new locale keeps the same BlockNote dictionary. Set the
  // label directly; re-run after BlockNoteView (re)mounts the view (first render
  // with floatingUiElement, editable flips), which restores the creation-time label.
  React.useEffect(() => {
    editor.domElement?.setAttribute('aria-label', editorLabel);
  }, [editor, editorLabel, editable, floatingUiElement]);

  // Keep the editor's focus/selection when tapping a toolbar button by
  // cancelling the default focus move on mousedown. The toolbar mounts with
  // BlockNoteView, so the effect re-runs once floatingUiElement exists.
  const toolbarRef = React.useRef<HTMLDivElement>(null);
  React.useEffect(() => {
    const el = toolbarRef.current;
    if (!el) return undefined;
    const handler = (e: MouseEvent) => e.preventDefault();
    el.addEventListener('mousedown', handler);
    return () => el.removeEventListener('mousedown', handler);
  }, [editable, floatingUiElement]);

  // Keep editor focus when clicking SideMenu/DragHandleMenu items.
  // Skip native editable controls and BlockNote form popovers so their focus is preserved.
  // Also skip draggable="true" elements — preventDefault on mousedown prevents drag.
  React.useEffect(() => {
    if (!floatingUiElement) return undefined;
    const mousedownHandler = (e: MouseEvent) => {
      const target = e.target as HTMLElement;
      const nativeEditableSelector = '[draggable="true"], input, textarea, select, [contenteditable="true"], .bn-form-popover';
      if (target.closest(nativeEditableSelector)) return;
      e.preventDefault();
      editor.focus();
    };
    // dragend bubbles from the drag handle after the drop — restore focus.
    const dragendHandler = () => editor.focus();
    floatingUiElement.addEventListener('mousedown', mousedownHandler);
    floatingUiElement.addEventListener('dragend', dragendHandler);
    return () => {
      floatingUiElement.removeEventListener('mousedown', mousedownHandler);
      floatingUiElement.removeEventListener('dragend', dragendHandler);
    };
  }, [editor, floatingUiElement]);

  return (
    <div ref={setWrapperElement} style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <style>
        {`
          /* BlockNote ships Inter and hardcodes it; inherit the client font
             instead (body in index.html) so Shared Notes matches the rest of the
             UI. Both selectors are needed: '.bn-root' (toolbar and menus) sets
             the font from a '--bn-font-family' default, and '.bn-default-styles'
             (the editor content) sets Inter on its own. 'inherit' also follows
             the per-language body overrides, e.g. body.lang-fa -> Tahoma. */
          .bn-root,
          .bn-default-styles {
            font-family: inherit;
          }
          .bn-toolbar-row .mantine-Button-label {
            display: none;
          }
          .bn-toolbar-row .mantine-Button-inner > .mantine-Button-section {
            margin: 0;
          }
          .bn-toolbar-row [data-with-left-section] {
            padding: 0 .25rem
          }
          .bn-collaboration-cursor__label {
            color: ${colorWhite} !important;
          }
          /* The collaborator's name is held in a data attribute (see
             renderCollaborationCursor) and rendered as pseudo-content so it never
             becomes part of a surrounding link's text/href — issue #25225. */
          .bn-collaboration-cursor__label::after {
            content: attr(data-cursor-name);
          }
          .bn-collaboration-cursor__caret {
            overflow: visible !important;
          }
          .bn-mantine .bn-suggestion-menu {
            min-width: 300px;
          }
          /* BlockNote fixes link form inputs at 300px, which overflows the
             Shared Notes panel and scrolls the panel when an input is focused. */
          .bn-mantine .bn-form-popover .mantine-TextInput-root {
            width: 100%;
          }
          /* Toolbar and editor are siblings inside .bn-container. DOM order matches
             visual order (toolbar first, editor second), so tab order is correct. */
          .bn-container {
            display: flex;
            flex-direction: column;
            height: 100%;
          }
          .bn-mantine button, .bn-mantine select {
            height: 100%;
          }
          .bn-toolbar-row {
            display: flex;
            flex-wrap: wrap;
            justify-content: center;
            gap: 4px;
            padding-block: 4px;
            flex-shrink: 0;
            border-bottom: 1px solid #d4d9df;
          }
          .bn-toolbar-row .bn-formatting-toolbar {
            box-shadow: none;
            border: none;
            padding: 0;
          }
          .bn-toolbar-row [data-test="colors"] .bn-color-icon {
            font-weight: 700;
          }
          .bn-toolbar-row [data-test="colors"] .bn-color-icon[data-text-color="default"] {
            color: #2f80ed;
          }
          .bn-editor {
            padding-inline: 50px 25px;
            font-size: 1rem;
            box-sizing: border-box;
            cursor: text;
            flex: 1 1 0;
            min-height: 0;
            overflow-y: auto;
          }
          /* Center equations and diagrams in the notes: match the editor's
             25px right padding (the left one holds the side menu). */
          .bn-editor .bn-block-content[data-content-type="mathBlock"],
          .bn-editor .bn-block-content[data-content-type="diagram"] {
            width: calc(100% - 25px);
          }
          /* Flip labels to below when near top of scroll container */
          .bn-block-group > .bn-block-outer:first-child
            .bn-collaboration-cursor__label {

            top: 1.5em !important;
            bottom: auto !important;
            transform: translateY(0) !important;
          }
        `}
      </style>
      {notificationErrorMessage && (
        <Styled.WarningNotificationContainer data-test="noteSizeError">
          <Styled.WaringMessage>{notificationErrorMessage}</Styled.WaringMessage>
          <Button
            label="Dismiss"
            onClick={() => setNotificationErrorMessage(null)}
            color="primary"
            size="sm"
            dataTest="dismissSizeErrorButton"
          />
        </Styled.WarningNotificationContainer>
      )}
      {portalElements && (
        <BlockNoteView
          editable={editable}
          editor={editor}
          theme={darkTheme ? 'dark' : 'light'}
          // The floating toolbar is rendered below so it gets the accessible select
          formattingToolbar={false}
          slashMenu={false}
          renderEditor={false}
          portalElements={portalElements}
        >
          {STATIC_FORMATTING_TOOLBAR_ENABLED && editable && (
            <ToolbarWithAccessibleMenus>
              <div
                ref={toolbarRef}
                role="toolbar"
                className="bn-toolbar-row"
                data-test="blockNoteToolbar"
                onKeyDown={(e) => { if (e.key === 'Escape') editor.focus(); }}
              >
                <FormattingToolbar>
                  <BlockTypeSelect
                    key="blockTypeSelect"
                    items={[
                      ...blockTypeSelectItems(editor),
                      ...getMathBlockTypeSelectItems(editor),
                      ...getDiagramBlockTypeSelectItems(editor),
                    ]}
                  />
                  <BasicTextStyleButton basicTextStyle="bold" key="boldStyleButton" />
                  <BasicTextStyleButton basicTextStyle="italic" key="italicStyleButton" />
                  <BasicTextStyleButton basicTextStyle="underline" key="underlineStyleButton" />
                  <BasicTextStyleButton basicTextStyle="strike" key="strikeStyleButton" />
                </FormattingToolbar>
                <FormattingToolbar>
                  <ColorStyleButton key="colorStyleButton" />
                  <TextAlignSelect key="textAlignSelect" />
                  <NestBlockButton key="nestBlockButton" />
                  <UnnestBlockButton key="unnestBlockButton" />
                </FormattingToolbar>
              </div>
            </ToolbarWithAccessibleMenus>
          )}
          <BlockNoteViewEditor>
            {!STATIC_FORMATTING_TOOLBAR_ENABLED && (
              <AccessibleBlockTypeSelectProvider>
                <FormattingToolbarController />
              </AccessibleBlockTypeSelectProvider>
            )}
            <SuggestionMenuController
              triggerCharacter="/"
              shouldOpen={shouldOpenSlashMenu}
              getItems={async (query) => filterSuggestionItems(
                combineByGroup(
                  getDefaultReactSlashMenuItems(editor),
                  getMathSlashMenuItems(editor),
                  getDiagramSlashMenuItems(editor),
                ),
                query,
              )}
            />
          </BlockNoteViewEditor>
        </BlockNoteView>
      )}
      <div ref={setFloatingUiElement} />
      {isImportModalOpen && editable && (
        <MarkdownImportModal
          editor={editor}
          onClose={closeImportModal}
        />
      )}
    </div>
  );
}

interface BlockNoteContainerProps {
  isVisible: boolean;
  isOnMediaArea: boolean;
}

function BlockNoteContainer({ isVisible, isOnMediaArea }: BlockNoteContainerProps): React.ReactElement {
  const {
    error, isAuthenticating, hocuspocusProvider, connectionClosed, handleRetry, isSynced,
  } = useHocuspocusProvider();
  const { markNotesAsRead } = useNotesLastRead();
  const { setAwareness } = useSharedNotesPresence();

  const { data: currentUser } = useCurrentUser((user) => ({
    color: user.color,
    name: user.name,
    isModerator: user.isModerator,
    locked: user.locked,
    userLockSettings: user.userLockSettings,
    presenter: user.presenter,
  }));

  const { data: currentMeeting } = useMeeting((m) => ({
    lockSettings: m.lockSettings,
  }));

  const { disableNotes } = currentMeeting?.lockSettings || { disableNotes: false };

  const hasError = !!error;

  const renderBlockNote = !error && !isAuthenticating
    && hocuspocusProvider && !connectionClosed && isSynced && !!currentUser;

  // The notes are read when the synced editor is on screen: mark as read on
  // show and on hide - the panel stays mounted for NOTES_UNMOUNT_DELAY after
  // closing, and edits arriving in that window must stay unread.
  React.useEffect(() => {
    if (!renderBlockNote) return () => {};
    if (isVisible) markNotesAsRead();
    return () => {
      if (isVisible) markNotesAsRead();
    };
  }, [renderBlockNote, isVisible, markNotesAsRead]);

  // Hand the connected document's awareness to the notes header, which shows
  // who is viewing the notes.
  const connectedAwareness = (renderBlockNote && hocuspocusProvider?.awareness) || null;
  React.useEffect(() => {
    setAwareness(connectedAwareness);
    return () => setAwareness(null);
  }, [connectedAwareness, setAwareness]);

  return (
    <Styled.Notes
      id="bn-notes-scroll-container"
      isPresenter={currentUser?.presenter ?? false}
      isOnMediaArea={isOnMediaArea}
    >
      {(hasError) && (
        <Styled.WarningNotificationContainer data-test="notesError">
          <Styled.ErrorMessage>{error}</Styled.ErrorMessage>
          <Button
            label="Retry"
            onClick={handleRetry}
            color="primary"
            size="md"
            dataTest="notesRetryButton"
          />
        </Styled.WarningNotificationContainer>
      )}
      {(connectionClosed && !hasError) && (
        <Styled.WarningNotificationContainer data-test="notesError">
          <Styled.WaringMessage>Connection closed.</Styled.WaringMessage>
          <Button
            label="Retry"
            onClick={handleRetry}
            color="primary"
            size="md"
            dataTest="notesRetryButton"
          />
        </Styled.WarningNotificationContainer>
      )}
      {renderBlockNote
        && (
          <BlockNoteApp
            disableNotes={disableNotes}
            isVisible={isVisible}
            hocuspocusProvider={hocuspocusProvider}
            currentUser={currentUser ?? null}
          />
        )}
    </Styled.Notes>
  );
}

export default BlockNoteContainer;
