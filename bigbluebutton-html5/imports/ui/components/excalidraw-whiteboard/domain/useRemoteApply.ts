import { useRef } from 'react';
import { CaptureUpdateAction, reconcileElements } from '@excalidraw/excalidraw';
import type { ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { fromWire } from '../scene';
import { isSlideElement } from '../slide';
import type { WhiteboardSyncClient, WireElement } from '../sync/client';
import { patchFrom } from '../sync/diff';
import { ChunkInfo, PageChunks } from '../sync/page-chunks';
import { normalizeShadow as normalizeWith, rebaseOne as rebaseWith } from '../sync/rebase';
import { SceneOp } from '../sync/scene-updates';
import {
  MergeOptions, forceCopies as forceCopiesWith, mergeServerElements as mergeWith,
} from '../sync/server-merge';

type SceneElement = ExcalidrawElement;

const rebaseOne = (mine: WireElement, base: WireElement, incoming: WireElement) => rebaseWith(
  mine,
  base,
  incoming,
  patchFrom,
);
const normalizeShadow = (shadow: WireElement) => normalizeWith(shadow, fromWire);

export interface RemoteApply {
  /** The scene with the server copies merged in (the transform of applyServerElements). */
  merge(
    current: readonly SceneElement[],
    elements: WireElement[],
    options?: MergeOptions<WireElement>,
  ): readonly SceneElement[];
  /** The scene with the server copies in place of the local ones, whatever their versions. */
  forceCopies(current: readonly SceneElement[], elements: WireElement[], removeIds?: string[]): readonly SceneElement[];
  applyServerElements(elements: WireElement[], options?: MergeOptions<WireElement>): void;
  /** A page chunk from the socket; `afterComplete` runs once the complete page is in the scene. */
  onPage(pageId: string, elements: WireElement[], info: ChunkInfo<WireElement>, afterComplete: () => void): void;
  /** Writes of other users (or index repairs) on a page, from the socket. */
  onElements(pageId: string, elements: WireElement[], previous: Map<string, WireElement>): void;
}

/** Server data applied to the Excalidraw scene: page chunks, other users' writes, and the merge they use. */
export default function useRemoteApply(o: {
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  client: () => WhiteboardSyncClient | null;
  previews: { map(): Map<string, ReturnType<typeof setTimeout>> };
  scene: { enqueueDurable(op: SceneOp<SceneElement>): void };
  pages: { whenShown(pageId: string, apply: () => void): void };
}): RemoteApply {
  const {
    apiRef, client, previews, scene, pages,
  } = o;
  const chunksRef = useRef(new PageChunks<WireElement>());

  // ---------------------------------------------------------------------------------------------
  // Applying server data

  /** The scene with the server copies merged in (the transform of applyServerElements). */
  const mergeServerElements = (
    current: readonly SceneElement[],
    elements: WireElement[],
    options: MergeOptions<WireElement> = {},
  ): readonly SceneElement[] => {
    const excalidraw = apiRef.current;
    if (!excalidraw) return current;
    return mergeWith(current, elements, options, {
      previews: previews.map(),
      clearTimer: (timer: ReturnType<typeof setTimeout>) => clearTimeout(timer),
      shadows: client()?.shadows,
      isSlide: isSlideElement,
      fromWire: (wire: WireElement[]) => fromWire(wire) as unknown as SceneElement[],
      reconcile: (local, incoming) => reconcileElements(
        local as Parameters<typeof reconcileElements>[0],
        incoming as unknown as Parameters<typeof reconcileElements>[1],
        excalidraw.getAppState(),
      ) as unknown as SceneElement[],
      rebase: rebaseOne,
      normalize: normalizeShadow,
    });
  };

  /** The scene with the server copies in place of the local ones, whatever their versions. */
  const forceCopies = (
    current: readonly SceneElement[],
    elements: WireElement[],
    removeIds: string[] = [],
  ) => forceCopiesWith(current, elements, removeIds, (wire) => fromWire(wire) as unknown as SceneElement[]);

  /**
   * Another user (the presenter, or a writer allowed to) deleted the text this user is editing, or
   * its shape. Excalidraw's reconcile keeps the local copy of the element being edited, so the
   * deletion would never show here, and the end of the edit would commit the text again on top of
   * it, bringing it back for everyone. The edit is ended first, its text dropped (an empty text
   * ends deleted, as when its author erases it), and the ids returned get the server copies.
   */
  const endEditDeletedByOthers = (elements: WireElement[]): string[] => {
    const excalidraw = apiRef.current;
    const editing = excalidraw?.getAppState().editingTextElement;
    if (!excalidraw || !editing) return [];
    const deleted = new Set(elements.filter((el) => el.isDeleted).map((el) => el.id));
    const containerId = 'containerId' in editing ? editing.containerId : null;
    const ids = [editing.id, containerId].filter((id): id is string => !!id && deleted.has(id));
    if (!ids.length) return [];
    // Excalidraw keeps no handle on its text editor: the textarea of the edit is ended as Escape
    // ends it (no bubbling: the key is meant for the editor only, not for shortcuts around it).
    const editors = document.querySelectorAll<HTMLTextAreaElement>('textarea.excalidraw-wysiwyg');
    editors.forEach((editor) => {
      // eslint-disable-next-line no-param-reassign
      editor.value = '';
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: false, cancelable: true }));
    });
    if (excalidraw.getAppState().editingTextElement) {
      excalidraw.updateScene({
        appState: { editingTextElement: null },
        captureUpdate: CaptureUpdateAction.NEVER,
      });
    }
    return ids;
  };

  const applyServerElements = (
    elements: WireElement[],
    options: MergeOptions<WireElement> = {},
  ) => {
    const ended = new Set(endEditDeletedByOthers(elements));
    if (!ended.size) {
      scene.enqueueDurable((current) => mergeServerElements(current, elements, options));
      return;
    }
    // The ended edit left a local copy newer than the server's (its text emptied): the server copy
    // goes in as is, so nothing of the edit is committed over the deletion.
    const copies = elements.filter((el) => ended.has(el.id));
    scene.enqueueDurable((current) => forceCopies(mergeServerElements(current, elements, options), copies));
  };

  const onPage = (
    pageId: string,
    elements: WireElement[],
    info: ChunkInfo<WireElement>,
    afterComplete: () => void,
  ) => {
    const step = chunksRef.current.add(elements, info);
    if (step.kind === 'first') {
      // Two-phase display (DESIGN.md 6.2): the first chunk at once, all of it when complete.
      pages.whenShown(pageId, () => {
        applyServerElements(elements, { previous: info.previous });
        performance.mark(`excalidraw-whiteboard:first-chunk:${pageId}`);
      });
      return;
    }
    if (step.kind === 'wait') return;
    const {
      all, full: isFull, previous: allPrevious, keep,
    } = step;
    pages.whenShown(pageId, () => {
      applyServerElements(all, { full: isFull, previous: allPrevious, keep });
      // Timings of a page load for the late-join measurement (DESIGN.md 10.4).
      performance.mark(`excalidraw-whiteboard:complete:${pageId}`, { detail: { elements: all.length } });
      afterComplete();
    });
  };

  const onElements = (pageId: string, elements: WireElement[], previous: Map<string, WireElement>) => {
    pages.whenShown(pageId, () => applyServerElements(elements, { previous }));
  };

  return {
    merge: mergeServerElements,
    forceCopies,
    applyServerElements,
    onPage,
    onElements,
  };
}
