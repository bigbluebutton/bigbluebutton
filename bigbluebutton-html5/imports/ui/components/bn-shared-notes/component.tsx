/* eslint-disable import/extensions */
import * as React from 'react';
import { createPortal } from 'react-dom';
import { BlockNoteView } from '@blocknote/mantine';
import * as BlockNoteLocales from '@blocknote/core/locales';
import {
  blockEdgeSelection,
  BlockNoteSchema,
  combineByGroup,
  defaultBlockSpecs,
  defaultInlineContentSpecs,
  getBlockInfoAt,
  getBlockInfoFromSelection,
} from '@blocknote/core';
import { FilePanelExtension, filterSuggestionItems } from '@blocknote/core/extensions';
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
import { Awareness } from 'y-protocols/awareness';
import {
  BasicTextStyleButton,
  BlockNoteViewEditor,
  BlockTypeSelect,
  blockTypeSelectItems,
  ColorStyleButton,
  ComponentsContext,
  FilePanelController,
  FormattingToolbar,
  getDefaultReactSlashMenuItems,
  NestBlockButton,
  SuggestionMenuController,
  UnnestBlockButton,
  UploadTab,
  useBlockNoteEditor,
  useComponentsContext,
  useCreateBlockNote,
  useDictionary,
  useEditorState,
} from '@blocknote/react';
// eslint-disable-next-line import/no-extraneous-dependencies
import { Menu as MantineMenu } from '@mantine/core';
import { RiImageAddLine, RiImageEditFill } from 'react-icons/ri';

import {
  NodeSelection, Plugin, PluginKey, TextSelection, Transaction,
} from '@tiptap/pm/state';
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
import { useIsSharedNotesInsertImagesEnabled } from '/imports/ui/services/features';
import {
  FileUploadError,
  IMAGE_EXTENSIONS,
  signedFileUrl,
  uploadErrorMessage,
  uploadImage,
} from '/imports/ui/services/file-upload';

// Force-retain `Awareness` against a webpack tree-shaking interaction that
// otherwise drops this class while keeping its `extends Observable` expression,
// producing `ReferenceError: observable is not defined` in the minified bundle.
(globalThis as unknown as Record<string, unknown>).bbbAwarenessKeepalive = Awareness;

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

const clearRemoteRemappedNodeSelectionExtension = Extension.create({
  name: 'bbbClearRemoteRemappedNodeSelection',
  addProseMirrorPlugins() {
    const selectedBlockId = (selection: NodeSelection) => {
      const { depth: selectionDepth } = selection.$from;
      for (let depth = selectionDepth; depth >= 0; depth -= 1) {
        const { id } = selection.$from.node(depth).attrs as { id?: string };
        if (id) return id;
      }
      return undefined;
    };

    return [
      new Plugin({
        appendTransaction(transactions, oldState, newState) {
          if (!transactions.some((transaction) => transaction.getMeta('y-sync$'))) return null;
          if (!(oldState.selection instanceof NodeSelection)) return null;

          const oldBlockId = selectedBlockId(oldState.selection);
          const newBlockId = newState.selection instanceof NodeSelection
            ? selectedBlockId(newState.selection)
            : undefined;
          if (oldBlockId && oldBlockId === newBlockId) return null;

          let textPosition: number | undefined;
          newState.doc.descendants((node, position) => {
            if (textPosition !== undefined) return false;
            if (node.isTextblock) {
              textPosition = position + 1;
              return false;
            }
            return true;
          });
          return textPosition === undefined
            ? null
            : newState.tr.setSelection(TextSelection.create(newState.doc, textPosition));
        },
      }),
    ];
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
const renderCollaborationCursor = (user: { name: string; color: string }) => {
  const cursorElement = document.createElement('span');
  cursorElement.classList.add('bn-collaboration-cursor__base');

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
  insertImage: {
    id: 'app.notes.blocknote.insertImage',
    description: 'Label for inserting an image in shared notes',
  },
  dismissUploadWarning: {
    id: 'app.notes.blocknote.dismissUploadWarning',
    description: 'Label for dismissing a shared notes image upload warning',
  },
});

const imageExtensions = new Set<string>(IMAGE_EXTENSIONS);

const isSupportedImageFile = (file: File) => {
  const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
  if (!imageExtensions.has(extension)) return false;
  return file.type === '' || file.type === `image/${extension}`
    || (extension === 'jpg' && file.type === 'image/jpeg');
};

const isSingleImageHtml = (html: string) => {
  if (!html) return false;
  const document = new DOMParser().parseFromString(html, 'text/html');
  return document.body.children.length === 1
    && document.body.firstElementChild?.tagName === 'IMG'
    && document.body.textContent?.trim() === '';
};

const pendingImageUploads = new Map<string, number>();

const beginImageUpload = (blockId?: string) => {
  if (!blockId) return;
  pendingImageUploads.set(blockId, (pendingImageUploads.get(blockId) ?? 0) + 1);
};

const finishImageUpload = (blockId?: string) => {
  if (!blockId) return;
  const remaining = (pendingImageUploads.get(blockId) ?? 1) - 1;
  if (remaining > 0) pendingImageUploads.set(blockId, remaining);
  else pendingImageUploads.delete(blockId);
};

// The editor has a schema created at runtime from the meeting feature flags.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const removeEmptyImageBlock = (editor: any, blockId?: string) => {
  if (!editor || !blockId) return;
  const block = editor.getBlock(blockId);
  if (block?.type === 'image' && !block.props?.url) editor.removeBlocks([blockId]);
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const startImageUpload = (editor: any, file: File, reference = editor.getTextCursorPosition().block) => {
  const [block] = editor.insertBlocks([{ type: 'image', props: { url: '' } }], reference, 'after');
  beginImageUpload(block.id);
  const upload = Promise.resolve()
    .then(() => editor.uploadFile(file, block.id))
    .then((uploaded: string | Record<string, unknown>) => {
      if (!editor.getBlock(block.id)) return;
      editor.updateBlock(block.id, typeof uploaded === 'string'
        ? { props: { url: uploaded, name: file.name } }
        : uploaded);
    })
    .finally(() => finishImageUpload(block.id));
  return { block, upload };
};

// Clipboard and drop events are fire-and-forget in BlockNote. Catch each upload
// independently so one failed file cannot leak an unhandled rejection or stop
// the remaining files from being inserted.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const insertAndUploadImages = (editor: any, files: File[]) => {
  let reference = editor.getTextCursorPosition().block;
  files.forEach((file) => {
    const { block, upload } = startImageUpload(editor, file, reference);
    reference = block;
    upload.catch(() => {});
  });
};

function UploadOnlyFilePanel({ blockId }: { blockId: string }) {
  const intl = useIntl();
  const Components = useComponentsContext()!;
  const editor = useBlockNoteEditor();
  const [loading, setLoading] = React.useState(false);
  const tabName = intl.formatMessage(intlMessages.insertImage);
  const tabs = [{
    name: tabName,
    tabPanel: <UploadTab blockId={blockId} setLoading={setLoading} />,
  }];
  React.useEffect(() => () => {
    if (!pendingImageUploads.has(blockId)) removeEmptyImageBlock(editor, blockId);
  }, [blockId, editor]);
  return (
    <Components.FilePanel.Root
      className="bn-panel"
      defaultOpenTab={tabName}
      openTab={tabName}
      setOpenTab={() => {}}
      tabs={tabs}
      loading={loading}
    />
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function InsertImageButton({ editor }: { editor: any }) {
  const intl = useIntl();
  const Components = useComponentsContext()!;
  const label = intl.formatMessage(intlMessages.insertImage);
  const insertImage = () => {
    const reference = editor.getTextCursorPosition().block;
    const [block] = editor.insertBlocks([{ type: 'image', props: { url: '' } }], reference, 'after');
    editor.getExtension(FilePanelExtension)?.showMenu(block.id);
  };
  return (
    <Components.FormattingToolbar.Button
      className="bn-button"
      data-test="sharedNotesInsertImage"
      onClick={insertImage}
      label={label}
      mainTooltip={label}
      icon={<RiImageAddLine />}
    />
  );
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function getSelectedImageBlock(editor: any) {
  if (!editor.isEditable) return undefined;
  if (editor.prosemirrorState.selection instanceof NodeSelection) {
    const blockId = getBlockInfoFromSelection(editor.prosemirrorState).block.node.attrs.id;
    const block = editor.getBlock(blockId);
    return block?.type === 'image' && block.props.url ? block : undefined;
  }
  const blocks = editor.getSelection()?.blocks
    ?? [editor.getTextCursorPosition().block];
  return blocks.length === 1 && blocks[0].type === 'image' && blocks[0].props.url
    ? blocks[0]
    : undefined;
}

function ReplaceImageButton() {
  const Components = useComponentsContext()!;
  const dictionary = useDictionary();
  const editor = useBlockNoteEditor();
  const block = useEditorState({
    editor,
    selector: ({ editor: currentEditor }) => getSelectedImageBlock(currentEditor),
  });

  const label = dictionary.formatting_toolbar.file_replace.tooltip.image;
  type ReplaceButtonProps = {
    className?: string;
    'data-test'?: string;
    onClick?: () => void;
    isDisabled?: boolean;
    'aria-hidden'?: boolean;
    tabIndex?: number;
    style?: React.CSSProperties;
    label: string;
    mainTooltip?: string;
    icon?: React.ReactNode;
  };
  const ReplaceButton = Components.FormattingToolbar.Button as unknown as React.ComponentType<ReplaceButtonProps>;
  const replaceImage = () => {
    const selectedImage = getSelectedImageBlock(editor);
    if (selectedImage) editor.getExtension(FilePanelExtension)?.showMenu(selectedImage.id);
  };
  return (
    <ReplaceButton
      className="bn-button"
      data-test="sharedNotesReplaceImage"
      onClick={replaceImage}
      isDisabled={!block}
      aria-hidden={!block}
      tabIndex={block ? 0 : -1}
      style={{ visibility: block ? 'visible' : 'hidden' }}
      label={label}
      mainTooltip={label}
      icon={<RiImageEditFill />}
    />
  );
}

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

// Patches ComponentsContext so every Generic.Menu.Root in the toolbar uses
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
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return <ComponentsContext.Provider value={patchedComponents as any}>{children}</ComponentsContext.Provider>;
}

interface BlockNoteAppProps {
  hocuspocusProvider: HocuspocusProvider;
  currentUser: Partial<User> | null;
  disableNotes: boolean;
}

function BlockNoteApp(props: BlockNoteAppProps): React.ReactElement {
  const { darkTheme } = useSettings(SETTINGS.APPLICATION) as { darkTheme?: boolean };
  const {
    hocuspocusProvider,
    currentUser,
    disableNotes,
  } = props;

  const intl = useIntl();

  const { isImportModalOpen, closeImportModal } = useSharedNotesImport();

  const blockNoteLocale = useBlockNoteLocaleLanguage();
  const [notificationErrorMessage, setNotificationErrorMessage] = React.useState<string | null>(null);
  const [uploadNotificationErrorMessage, setUploadNotificationErrorMessage] = React.useState<string | null>(null);
  const insertImagesEnabled = useIsSharedNotesInsertImagesEnabled();

  // Media blocks remain disabled except for images when the meeting enables them.
  const {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    audio, file, video, image, ...nonMediaBlockSpecs
  } = defaultBlockSpecs;

  // Keep in sync with bbb-shared-notes-server/src/blocknote/editor.ts: a block
  // type missing there is dropped from every export and recording.
  const schema = React.useMemo(() => BlockNoteSchema.create({
    blockSpecs: {
      ...nonMediaBlockSpecs,
      ...(insertImagesEnabled ? { image } : {}),
      mathBlock: createReactMathBlockSpec(),
      diagram: createReactDiagramBlockSpec(),
    },
    inlineContentSpecs: {
      ...defaultInlineContentSpecs,
      math: createReactInlineMathSpec(),
    },
  }), [insertImagesEnabled]);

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

  const editable = !disableNotes || !currentUserIsLocked || currentUserIsModerator;

  const fragment = hocuspocusProvider.document.getXmlFragment('doc');

  // kB
  const MAX_UPDATE_SHARED_NOTES = window.meetingClientSettings.public.sharedNotes.maxLengthForContentUpdate;

  const MAX_DOCUMENT_CHARS = window.meetingClientSettings?.public?.sharedNotes?.maxDocumentChars || 99999;

  const STATIC_FORMATTING_TOOLBAR_ENABLED = window.meetingClientSettings
    ?.public?.sharedNotes?.staticFormattingToolbar ?? true;

  const MAX_PASTE_SIZE = MAX_UPDATE_SHARED_NOTES * 1024;

  const intlRef = React.useRef(intl);
  intlRef.current = intl;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const editorRef = React.useRef<any>(null);

  const uploadFile = React.useCallback(async (file: File, blockId?: string) => {
    beginImageUpload(blockId);
    try {
      const uploaded = await uploadImage(file, 'sharedNotes');
      return {
        props: {
          name: uploaded.name,
          url: uploaded.url,
        },
      };
    } catch (error) {
      const uploadError = error instanceof FileUploadError
        ? error
        : new FileUploadError('upload-failed');
      setUploadNotificationErrorMessage(
        uploadErrorMessage(intlRef.current, uploadError, file.name),
      );
      removeEmptyImageBlock(editorRef.current, blockId);
      throw error;
    } finally {
      finishImageUpload(blockId);
    }
  }, []);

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

  const editor = useCreateBlockNote(withCollaboration({
    tabBehavior: 'prefer-indent',
    collaboration: {
      provider: { awareness: hocuspocusProvider.awareness || undefined },
      fragment,
      user: {
        name: userName || '',
        color: userColor || '',
      },
      renderCursor: renderCollaborationCursor,
    },
    schema,
    ...(insertImagesEnabled ? {
      uploadFile,
      resolveFileUrl: (url: string) => signedFileUrl(url, IMAGE_EXTENSIONS),
    } : {}),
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
      extensions: [
        maxDocumentCharsExtension,
        escapeBlurExtension,
        clearRemoteRemappedNodeSelectionExtension,
      ],
    },
    pasteHandler: ({ event, editor: currentEditor, defaultPasteHandler }) => {
      try {
        // Get the clipboard data
        const { clipboardData } = event;
        if (!clipboardData) {
          return defaultPasteHandler();
        }

        if (insertImagesEnabled && currentEditor.isEditable && clipboardData.files.length > 0) {
          const files = Array.from(clipboardData.files);
          const html = clipboardData.getData('text/html');
          // Mixed HTML follows the normal paste path, including its size limit,
          // regardless of any file representation the browser adds.
          if (!html || isSingleImageHtml(html)) {
            const unsupported = files.find((fileItem) => !isSupportedImageFile(fileItem));
            if (unsupported) {
              setUploadNotificationErrorMessage(uploadErrorMessage(
                intlRef.current,
                new FileUploadError('unsupported-type'),
                unsupported.name,
              ));
              return false;
            }
            // A files-only paste, or the single <img> written by Copy image, is ours.
            insertAndUploadImages(currentEditor, files);
            return true;
          }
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
  editorRef.current = editor;

  // When read-only, clear local awareness so the provider's reconnect logic and
  // the 30 s refresh timer do not re-broadcast this user's cursor/presence.
  // setLocalState(null) also makes all future setLocalStateField calls no-ops,
  // so y-prosemirror and BlockNote cannot re-populate the state either.
  //
  // When editable again, restore awareness if it is still null. This handles a
  // race where the new provider syncs before GraphQL delivers the lock-removal
  // update: the useEffect fires with editable=false on the fresh Awareness,
  // nulling it out; later editable flips to true but BlockNote's init already
  // ran, so we must re-seed the state ourselves.
  React.useEffect(() => {
    const { awareness } = hocuspocusProvider;
    if (!awareness) return;
    if (!editable) {
      awareness.setLocalState(null);
    } else if (awareness.getLocalState() === null) {
      awareness.setLocalState({
        user: { name: userName || '', color: userColor || '' },
      });
    }
  }, [editable, hocuspocusProvider.awareness, userName, userColor]);

  // BlockNote's floating UI is portalled here. BlockNoteView renders only once
  // this element exists: changing its portal target after mount remounts the
  // editor view, which destroys the y-undo manager (undo dead for the session).
  const [floatingUiElement, setFloatingUiElement] = React.useState<HTMLDivElement | null>(null);
  const [staticToolbarElement, setStaticToolbarElement] = React.useState<HTMLDivElement | null>(null);
  const portalElements = React.useMemo(
    () => (floatingUiElement ? { default: floatingUiElement } : undefined),
    [floatingUiElement],
  );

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

  // A repeated native click on an already selected image can collapse its
  // node selection. Preserve that live selection during pointer-down, then
  // select the image identified by the click after BlockNote has handled it.
  // BlockNote portals the editor outside this React tree and can replace its
  // DOM after collaboration sync, so listen on the stable document and filter
  // against the current editor DOM. The target still comes from each native
  // event instead of retained component state.
  React.useEffect(() => {
    if (!floatingUiElement) return undefined;
    const imageBlockIdFromEvent = (event: Event) => {
      const target = event.target as HTMLElement | null;
      if (!target || !editor.prosemirrorView.dom.contains(target)) return undefined;
      return target
        .closest('img')
        ?.closest<HTMLElement>('[data-node-type="blockContainer"][data-id]')
        ?.dataset.id;
    };
    const keepSelectedImage = (event: Event) => {
      const blockId = imageBlockIdFromEvent(event);
      if (!blockId) return;
      const selectedImage = getSelectedImageBlock(editor);
      if (selectedImage?.id === blockId) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    const selectClickedImage = (event: Event) => {
      const blockId = imageBlockIdFromEvent(event);
      if (!blockId) return;

      const applySelection = () => {
        const clickedBlock = editor.getBlock(blockId);
        if (clickedBlock?.type !== 'image' || !clickedBlock.props.url) return;
        const { state } = editor.prosemirrorView;
        let blockPosition: number | undefined;
        state.doc.descendants((node, position) => {
          if (blockPosition !== undefined) return false;
          if (node.attrs.id === blockId) {
            blockPosition = position;
            return false;
          }
          return true;
        });
        if (blockPosition !== undefined) {
          editor.prosemirrorView.dispatch(
            state.tr.setSelection(
              blockEdgeSelection(state.doc, getBlockInfoAt(state.doc, blockPosition), 'start'),
            ),
          );
        }
      };
      applySelection();
      requestAnimationFrame(applySelection);
    };
    document.addEventListener('pointerdown', keepSelectedImage, true);
    document.addEventListener('mousedown', keepSelectedImage, true);
    document.addEventListener('click', keepSelectedImage, true);
    document.addEventListener('dblclick', keepSelectedImage, true);
    document.addEventListener('click', selectClickedImage);
    document.addEventListener('dblclick', selectClickedImage);
    return () => {
      document.removeEventListener('pointerdown', keepSelectedImage, true);
      document.removeEventListener('mousedown', keepSelectedImage, true);
      document.removeEventListener('click', keepSelectedImage, true);
      document.removeEventListener('dblclick', keepSelectedImage, true);
      document.removeEventListener('click', selectClickedImage);
      document.removeEventListener('dblclick', selectClickedImage);
    };
  }, [editor, floatingUiElement]);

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

  React.useEffect(() => {
    if (!insertImagesEnabled || !editable || !floatingUiElement) return undefined;
    const editorElement = floatingUiElement.parentElement?.querySelector('.bn-editor');
    if (!editorElement) return undefined;
    const handleDrop = (event: Event) => {
      const dropEvent = event as DragEvent;
      const transfer = dropEvent.dataTransfer;
      if (!transfer?.files.length) return;
      // BlockNote re-dispatches drops outside the block group with clamped
      // coordinates, then lets the original event continue. Handling the
      // synthetic event prevents the original, so ignore that second pass.
      if (dropEvent.defaultPrevented) {
        dropEvent.stopImmediatePropagation();
        return;
      }
      const files = Array.from(transfer.files);
      const unsupported = files.find((fileItem) => !isSupportedImageFile(fileItem));
      if (unsupported) {
        dropEvent.preventDefault();
        dropEvent.stopImmediatePropagation();
        setUploadNotificationErrorMessage(uploadErrorMessage(
          intlRef.current,
          new FileUploadError('unsupported-type'),
          unsupported.name,
        ));
        return;
      }
      dropEvent.preventDefault();
      // BlockNote registers its own drop listener on this same element. Stop it
      // too, otherwise it uploads the first file a second time and can leak its
      // rejected promise to the global error boundary.
      dropEvent.stopImmediatePropagation();
      const position = editor.prosemirrorView.posAtCoords({
        left: dropEvent.clientX,
        top: dropEvent.clientY,
      });
      if (position) {
        editor.prosemirrorView.dispatch(
          editor.prosemirrorView.state.tr.setSelection(
            TextSelection.create(editor.prosemirrorView.state.doc, position.pos),
          ),
        );
      }
      insertAndUploadImages(editor, files);
    };
    editorElement.addEventListener('drop', handleDrop, true);
    return () => editorElement.removeEventListener('drop', handleDrop, true);
  }, [editable, editor, floatingUiElement, insertImagesEnabled]);

  return (
    <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
      <style>
        {`
          /* BlockNote ships Inter and hardcodes it; inherit the client font
             instead (body in main.html) so Shared Notes matches the rest of the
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
          /* BlockNote's 500px default overflows both Shared Notes layouts. */
          .bn-mantine .bn-panel {
            box-sizing: border-box;
            max-width: 100%;
            width: auto;
          }
          /* The static toolbar is portalled ahead of BlockNote's root so its
             selection-driven DOM changes cannot disturb the editor selection. */
          .bn-container {
            display: flex;
            flex-direction: column;
            height: 100%;
          }
          .bn-static-toolbar-host {
            flex-shrink: 0;
          }
          .bn-static-toolbar-host ~ .bn-container {
            flex: 1 1 0;
            min-height: 0;
            height: auto;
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
            min-height: 66px;
            box-sizing: border-box;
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
      {uploadNotificationErrorMessage && (
        <Styled.UploadWarning data-test="sharedNotesUploadError" role="alert">
          <span>{uploadNotificationErrorMessage}</span>
          <Button
            label={intl.formatMessage(intlMessages.dismissUploadWarning)}
            onClick={() => setUploadNotificationErrorMessage(null)}
            color="primary"
            size="sm"
            dataTest="dismissSharedNotesUploadError"
          />
        </Styled.UploadWarning>
      )}
      {STATIC_FORMATTING_TOOLBAR_ENABLED && editable && (
        <div
          ref={setStaticToolbarElement}
          className="bn-mantine bn-static-toolbar-host"
          data-mantine-color-scheme={darkTheme ? 'dark' : 'light'}
        />
      )}
      {portalElements && (
        <BlockNoteView
          editable={editable}
          editor={editor}
          theme={darkTheme ? 'dark' : 'light'}
          formattingToolbar={!STATIC_FORMATTING_TOOLBAR_ENABLED}
          slashMenu={false}
          filePanel={!insertImagesEnabled}
          renderEditor={false}
          portalElements={portalElements}
        >
          {STATIC_FORMATTING_TOOLBAR_ENABLED && editable && staticToolbarElement && createPortal(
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
                  {insertImagesEnabled && (
                    <>
                      <ReplaceImageButton />
                      <InsertImageButton editor={editor} />
                    </>
                  )}
                </FormattingToolbar>
              </div>
            </ToolbarWithAccessibleMenus>,
            staticToolbarElement,
          )}
          <BlockNoteViewEditor>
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
          {insertImagesEnabled && (
            <FilePanelController filePanel={UploadOnlyFilePanel} />
          )}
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
    disabledFeatures: m.disabledFeatures,
  }));

  const { disableNotes } = currentMeeting?.lockSettings || { disableNotes: false };

  const hasError = !!error;

  const renderBlockNote = !error && !isAuthenticating
    && hocuspocusProvider && !connectionClosed && isSynced && !!currentUser && !!currentMeeting;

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
            hocuspocusProvider={hocuspocusProvider}
            currentUser={currentUser ?? null}
          />
        )}
    </Styled.Notes>
  );
}

export default BlockNoteContainer;
