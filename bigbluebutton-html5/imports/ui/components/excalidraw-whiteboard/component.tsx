/* eslint-disable react/no-unused-prop-types */
// Excalidraw and the socket keep the callbacks they are given, so the hooks read the props they need
// through `useLatest` (always the latest) instead of capturing them; the rule cannot see that.
import React, {
  useEffect, useMemo, useRef, useState,
} from 'react';
import { defineMessages, useIntl } from 'react-intl';
import { languages } from '@excalidraw/excalidraw';
import type {
  AppState,
  ExcalidrawImperativeAPI,
} from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
// eslint-disable-next-line import/extensions
import '@excalidraw/excalidraw/index.css';
import { notify } from '/imports/ui/services/notification';
import { Camera, toViewport } from './camera';
import { excalidrawLangCode, useKeepDocumentLanguage } from './i18n';
import selfHostFonts from './fonts';
import ElementMirror, { MirrorHandle } from './mirror/component';
import PageSurface, { PageSurfaceHandle } from './PageSurface';
import RemoteCursors, { CursorItem, CursorsHandle } from './cursors/component';
import { visibleCursors } from './cursors/visible';
import { isIdle } from './sync/commit';
import Toolbar from './toolbar/component';
import { useBoardSize, VERTICAL_MIN_HEIGHT } from './toolbar/layout';
import { installShortcutGuard } from './shortcut-guard';
import { ToolPolicy } from './tools';
import ExcalidrawCanvas from './ExcalidrawCanvas';
import Notices from './Notices';
import ReactProfiling from './ReactProfiling';
import useCamera from './domain/useCamera';
import useCustomShapes from './domain/useCustomShapes';
import useDiagnostics from './domain/useDiagnostics';
import useEngineHandle from './domain/useEngineHandle';
import useImageRefusal from './domain/useImageRefusal';
import useLaser from './domain/useLaser';
import useLocalCommits from './domain/useLocalCommits';
import useMirror from './domain/useMirror';
import useNavigationInput from './domain/useNavigationInput';
import usePageFollow from './domain/usePageFollow';
import usePreviews from './domain/usePreviews';
import useRemoteApply from './domain/useRemoteApply';
import useSceneUpdates from './domain/useSceneUpdates';
import useShownPage from './domain/useShownPage';
import useSyncSocket from './domain/useSyncSocket';
import useTools from './domain/useTools';
import type { RemoteCursor } from './hooks';
import type { CurrentPage, Writer } from './queries';
import Styled from './styles';

const intlMessages = defineMessages({
  notAllowed: {
    id: 'app.whiteboard.annotations.notAllowed',
    description: 'Shown when a change on the whiteboard is not allowed',
  },
  numberExceeded: {
    id: 'app.whiteboard.annotations.numberExceeded',
    description: 'Shown when the page already has the maximum number of drawings',
  },
  board: {
    id: 'app.excalidrawWhiteboard.board',
    description: 'Accessible name of the list of drawings on the whiteboard',
  },
});

type SceneElement = ExcalidrawElement;

export interface WhiteboardEngine {
  undo: () => void;
  redo: () => void;
  clearPage: () => void;
  resetCamera: () => void;
  exportSnapshotPng: () => Promise<string>;
}

export interface ExcalidrawWhiteboardProps {
  page: CurrentPage;
  userId: string;
  meetingId: string;
  sessionToken: string;
  isPresenter: boolean;
  isModerator: boolean;
  hasWBAccess: boolean;
  isMultiUserActive: boolean;
  writers: Writer[];
  cursors: RemoteCursor[];
  hideViewersCursor: boolean;
  toolPolicy: ToolPolicy;
  initialTool: string;
  fitToWidth: boolean;
  zoomValue: number;
  zoomChanger: (percent: number) => void;
  /** Not debounced: for zoom changes the user did not make (page restore, resize). */
  zoomChangerNow: (percent: number) => void;
  isPanning: boolean;
  isToolbarVisible: boolean;
  viewerCanPan: boolean;
  wheelZoomRequiresCtrl: boolean;
  slideSwapDecodeTimeoutMs: number;
  maxNumberOfAnnotations: number;
  locale: string;
  isRTL: boolean;
  settings: {
    socketPath: string;
    previewIntervalMs: number;
    previewTimeoutMs: number;
    reconnectInitialDelayMs: number;
    reconnectMaxDelayMs: number;
    /** Capabilities asked of the server (public.excalidrawWhiteboard.features). */
    features?: string[];
    freedrawSimplifyTolerance: number;
    /** D1 client diagnostics (public.excalidrawWhiteboard.diagnostics); off when absent. */
    diagnostics?: boolean;
  };
  publishViewport: (page: CurrentPage, viewport: ReturnType<typeof toViewport>) => void;
  publishCursor: (whiteboardId: string, x: number, y: number) => void;
  skipToSlide: (num: number, seenTotalPages: number) => void;
  onMounted: () => void;
  setEngine: (engine: WhiteboardEngine | null) => void;
}

const ExcalidrawWhiteboard: React.FC<ExcalidrawWhiteboardProps> = (props) => {
  selfHostFonts();
  const {
    page, userId, meetingId, sessionToken, isPresenter, isMultiUserActive, writers, cursors,
    hideViewersCursor, toolPolicy, initialTool, fitToWidth, zoomValue, isPanning, viewerCanPan,
    slideSwapDecodeTimeoutMs, locale, isRTL, onMounted, setEngine, isToolbarVisible, zoomChanger, zoomChangerNow,
    publishViewport, hasWBAccess, wheelZoomRequiresCtrl, skipToSlide, publishCursor, settings,
    maxNumberOfAnnotations,
  } = props;
  const intl = useIntl();
  useKeepDocumentLanguage(isRTL);

  const [api, setApi] = useState<ExcalidrawImperativeAPI | null>(null);
  const [hasSelection, setHasSelection] = useState(false);

  const apiRef = useRef<ExcalidrawImperativeAPI | null>(null);
  const pages = useShownPage(page);
  const diagnostics = useDiagnostics(settings.diagnostics);
  const scene = useSceneUpdates(apiRef, diagnostics);
  const socket = useSyncSocket({
    api, userId, meetingId, sessionToken, settings, pages, scene, diagnostics,
  });
  const mirror = useMirror(scene);
  const containerRef = useRef<HTMLDivElement>(null);
  const board = useBoardSize(containerRef);
  // The keys of the actions the right-click menu hides do not reach Excalidraw either.
  useEffect(() => installShortcutGuard(containerRef.current), []);
  const mirrorRef = useRef<MirrorHandle>(null);
  const surfaceRef = useRef<PageSurfaceHandle>(null);
  const cursorsRef = useRef<CursorsHandle>(null);

  const notAllowed = () => notify(intl.formatMessage(intlMessages.notAllowed), 'warning', 'whiteboard');

  const langCode = useMemo(() => excalidrawLangCode(locale, languages.map((l) => l.code)), [locale]);

  const cameraControl = useCamera({
    api,
    apiRef,
    container: containerRef,
    pages,
    onLayerCamera: (camera: Camera) => {
      mirrorRef.current?.setCamera(camera.x, camera.y, camera.z);
      surfaceRef.current?.setCamera(camera.x, camera.y, camera.z);
      cursorsRef.current?.setCamera(camera.x, camera.y, camera.z);
    },
    page,
    isPresenter,
    fitToWidth,
    zoomValue,
    viewerCanPan,
    zoomChanger,
    zoomChangerNow,
    publishViewport,
  });
  const laser = useLaser({
    apiRef,
    client: socket.client,
    pages,
    status: socket.status,
  });
  const navigation = useNavigationInput({
    container: containerRef,
    apiRef,
    camera: cameraControl,
    pages,
    isPresenter,
    hasWBAccess,
    wheelZoomRequiresCtrl,
    canWrite: socket.permissions.canWrite,
    skipToSlide,
    publishCursor,
    laser,
  });
  const previews = usePreviews({
    apiRef,
    client: socket.client,
    pages,
    scene,
    settings,
    drawingId: () => customShapes.drawingId(),
    laser,
  });
  const remote = useRemoteApply({
    apiRef,
    client: socket.client,
    previews,
    scene,
    pages,
  });
  const commits = useLocalCommits({
    api,
    apiRef,
    client: socket.client,
    pages,
    scene,
    previews,
    remote,
    canWrite: socket.permissions.canWrite,
    settings,
    maxNumberOfAnnotations,
    notAllowed,
    pageFull: (limit) => notify(intl.formatMessage(intlMessages.numberExceeded, { limit }), 'warning', 'whiteboard'),
  });
  // After the socket effect: its first subscribe reads the client that effect sets in the same commit.
  const pageFollow = usePageFollow({
    api,
    apiRef,
    page,
    client: socket.client,
    pages,
    scene,
    camera: cameraControl,
    previews,
    laser,
    mirror,
    flush: () => commits.flush(),
    decodeTimeoutMs: slideSwapDecodeTimeoutMs,
  });
  const tools = useTools({
    api,
    apiRef,
    container: containerRef,
    toolPolicy,
    isPresenter,
    initialTool,
    isPanning,
    canWrite: socket.permissions.canWrite,
    camera: cameraControl,
  });
  const customShapes = useCustomShapes({
    api,
    apiRef,
    container: containerRef,
    selectTool: tools.selectTool,
    previews: { send: () => previews.send(), end: () => previews.end() },
    scheduleFlush: () => commits.scheduleFlush(),
    canWrite: socket.permissions.canWrite,
  });
  const imageRefusal = useImageRefusal({ container: containerRef, scene, notAllowed });

  // The socket's callbacks reach the latest of these, bound after every hook ran.
  socket.bindHandlers({
    onPage: (pageId, elements, info) => remote.onPage(pageId, elements, info, () => commits.scheduleFlush()),
    onElements: (pageId, elements, previous) => remote.onElements(pageId, elements, previous),
    onAck: (pageId, results) => commits.onAck(pageId, results),
    onPreview: (pageId, element, by) => previews.onPreview(pageId, element, by),
    onPreviewFrame: (pageId, elements, ended, finished, authors) => previews.onPreviewFrame(
      pageId, elements, ended, finished, authors,
    ),
    onHidden: () => {
      laser.hide();
      return previews.takeShownRestore();
    },
    onShown: () => laser.show(),
  });

  // ---------------------------------------------------------------------------------------------
  // Excalidraw events

  const onChange = (elements: readonly SceneElement[], appState: AppState) => {
    if (!pages.shown()) return;
    if (tools.onToolChange(appState) === 'stop') return;
    if (imageRefusal.removeUserImages(elements) || pageFollow.guardSlide(elements)) return;
    commits.markDrawing(elements, appState, tools.isHighlight());
    const selected = Object.keys(appState.selectedElementIds || {}).length > 0;
    setHasSelection(selected);
    tools.syncStyleSheet(appState);
    if (!isIdle(appState) || appState.editingTextElement) previews.send();
    else if (previews.hasOwnOpen()) previews.end();
    // After the end of the streams: the commit goes out on its own timer, after this.
    if (isIdle(appState)) commits.scheduleFlush();
    mirror.schedule();
  };

  // Cursors of the other users, from the existing cursor path (DESIGN.md 6.2), with the
  // BBB cursor visibility rules (cursors/visible.ts).
  const remoteCursors = useMemo((): CursorItem[] => visibleCursors(cursors, {
    userId, writerIds: writers.map((w) => w.userId), hideViewersCursor, isPresenter, isMultiUserActive,
  }), [cursors, writers, hideViewersCursor, isPresenter, isMultiUserActive, userId]);

  useEngineHandle({
    api,
    container: containerRef,
    client: socket.client,
    pages,
    camera: cameraControl,
    previews,
    laser,
    setEngine,
    onMounted,
  });

  const { canWrite } = socket.permissions;
  const shownPage = pages.shown();

  return (
    <Styled.Container
      ref={containerRef}
      id="whiteboard-element"
      data-test="excalidrawWhiteboard"
      data-sync-status={socket.status}
      data-ready={pageFollow.ready}
      $stylesOpen={tools.stylesOpen}
      $toolbarVertical={board.height >= VERTICAL_MIN_HEIGHT}
      $canWrite={canWrite}
      $static={!canWrite && !isPresenter && !(viewerCanPan && shownPage?.infiniteWhiteboard)}
      onDragOverCapture={imageRefusal.onDragCapture}
      onDropCapture={imageRefusal.onDragCapture}
      onKeyDownCapture={navigation.onKeyDownCapture}
    >
      <PageSurface
        ref={surfaceRef}
        page={pageFollow.slideUrl && shownPage
          ? { width: shownPage.scaledWidth, height: shownPage.scaledHeight } : null}
      />
      <ReactProfiling id="ExcalidrawCanvas" diagnostics={diagnostics}>
        <ExcalidrawCanvas
          onApi={(instance) => { apiRef.current = instance; setApi(instance); }}
          onChange={onChange}
          onScrollChange={cameraControl.onScrollChange}
          onPointerUpdate={navigation.onPointerUpdate}
          langCode={langCode}
          viewMode={!canWrite}
        />
      </ReactProfiling>
      <ReactProfiling id="ElementMirror" diagnostics={diagnostics}>
        <ElementMirror
          ref={mirrorRef}
          items={mirror.items}
          pageNum={shownPage?.num ?? 0}
          label={intl.formatMessage(intlMessages.board)}
          slide={pageFollow.slideUrl && shownPage ? {
            url: pageFollow.slideUrl,
            width: shownPage.scaledWidth,
            height: shownPage.scaledHeight,
          } : null}
        />
      </ReactProfiling>
      <ReactProfiling id="RemoteCursors" diagnostics={diagnostics}>
        <RemoteCursors ref={cursorsRef} cursors={remoteCursors} />
      </ReactProfiling>
      {canWrite && isToolbarVisible && (
        <ReactProfiling id="Toolbar" diagnostics={diagnostics}>
          <Toolbar
            tools={tools.usableTools()}
            activeTool={tools.activeTool}
            onSelectTool={tools.selectTool}
            stylesOpen={tools.stylesOpen}
            onToggleStyles={tools.toggleStyles}
            canDeleteSelected={toolPolicy.canDeleteSelected}
            hasActionsMenu={toolPolicy.hasActionsMenu}
            hasSelection={hasSelection}
            onAction={tools.onAction}
            boardWidth={board.width}
            boardHeight={board.height}
          />
        </ReactProfiling>
      )}
      <Notices status={socket.status} showReconnecting={socket.showReconnecting} />
    </Styled.Container>
  );
};

export default ExcalidrawWhiteboard;
