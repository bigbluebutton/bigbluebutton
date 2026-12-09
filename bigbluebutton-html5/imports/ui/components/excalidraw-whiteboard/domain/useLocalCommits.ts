import { useEffect, useRef } from 'react';
import type { AppState, ExcalidrawImperativeAPI } from '@excalidraw/excalidraw/types';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import type { CurrentPage } from '../queries';
import {
  fromWire, roundFreedrawPoints, simplifyFreedraw, stableSeed,
} from '../scene';
import { isSlideElement } from '../slide';
import type { ChangeResult, WhiteboardSyncClient, WireElement } from '../sync/client';
import { classifyAck } from '../sync/ack';
import {
  COMMIT_INTERVAL_MS, commitBatches, isIdle, prepareChanges, sentVersion, waitBefore,
} from '../sync/commit';
import { changesFrom, patchFrom, previewDeletions } from '../sync/diff';
import { normalizeShadow as normalizeWith, rebaseOne as rebaseWith } from '../sync/rebase';
import { SceneOp, ackOp } from '../sync/scene-updates';
import type { MergeOptions } from '../sync/server-merge';
import useLatest from './useLatest';

type SceneElement = ExcalidrawElement;

const RATE_LIMIT_RETRY_MS = 1000;

const rebaseOne = (mine: WireElement, base: WireElement, incoming: WireElement) => rebaseWith(
  mine,
  base,
  incoming,
  patchFrom,
);
const normalizeShadow = (shadow: WireElement) => normalizeWith(shadow, fromWire);

export interface LocalCommits {
  /** Commits the local changes now (or on the commit timer when one went out just before). */
  flush(): void;
  /** Arms a flush for after the current task. */
  scheduleFlush(): void;
  /** The server's answer to a commit, from the socket. */
  onAck(pageId: string, results: ChangeResult[]): void;
  /** Marks the element being drawn (stable seed, highlight), from Excalidraw's onChange. */
  markDrawing(elements: readonly SceneElement[], appState: AppState, isHighlight: boolean): void;
}

/** The commits of this user's changes on the Excalidraw whiteboard, and the server's answers to them. */
export default function useLocalCommits(o: {
  api: ExcalidrawImperativeAPI | null;
  apiRef: { readonly current: ExcalidrawImperativeAPI | null };
  client: () => WhiteboardSyncClient | null;
  pages: { shown(): CurrentPage | null; whenShown(pageId: string, apply: () => void): void };
  scene: {
    read(): readonly SceneElement[];
    writeNow(elements: readonly SceneElement[]): void;
    flushNow(): number;
    enqueueDurable(op: SceneOp<SceneElement>): void;
  };
  previews: { isPreview(id: string): boolean; forget(id: string): void };
  remote: {
    merge(
      current: readonly SceneElement[],
      elements: WireElement[],
      options?: MergeOptions<WireElement>,
    ): readonly SceneElement[];
    forceCopies(
      current: readonly SceneElement[],
      elements: WireElement[],
      removeIds?: string[],
    ): readonly SceneElement[];
  };
  canWrite: boolean;
  settings: { freedrawSimplifyTolerance: number };
  maxNumberOfAnnotations: number;
  notAllowed: () => void;
  /** The notice that the page has the maximum number of drawings (`limit`). */
  pageFull: (limit: number) => void;
}): LocalCommits {
  const {
    api, apiRef, client: syncClient, pages, scene, previews, remote, canWrite, settings, maxNumberOfAnnotations,
    notAllowed, pageFull,
  } = o;
  const latest = useLatest({ canWrite, settings, maxNumberOfAnnotations });

  // Sync state: elements with a commit in flight (the version sent and the element as it was then).
  const inflightRef = useRef(new Map<string, { version: number; snapshot: WireElement }>());
  const lastCommitAtRef = useRef(0);
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightIdsRef = useRef(new Set<string>());
  const seededRef = useRef(new Set<string>());

  const skipFromSync = (el: { id: string }) => isSlideElement(el) || previews.isPreview(el.id);

  // ---------------------------------------------------------------------------------------------
  // Committing local changes (DESIGN.md 6.3)

  const flush = () => {
    const excalidraw = apiRef.current;
    const client = syncClient();
    const p = pages.shown();
    if (!excalidraw || !client || !p || !latest.current.canWrite) return;
    const appState = excalidraw.getAppState();
    if (!isIdle(appState)) return;
    const editingId = appState.editingTextElement?.id;
    const wait = waitBefore(lastCommitAtRef.current, COMMIT_INTERVAL_MS, Date.now());
    if (wait > 0) {
      if (!flushTimerRef.current) {
        flushTimerRef.current = setTimeout(() => { flushTimerRef.current = null; flush(); }, wait);
      }
      return;
    }
    // The queued remote changes first: a server copy already in the shadows but not yet in the scene
    // would read as a local change.
    scene.flushNow();
    const elements = scene.read() as unknown as WireElement[];
    const byId = new Map(elements.map((el) => [el.id, el]));
    // This user's deletions of elements shown as other users' previews; from now on they are this
    // user's (deleted) elements, no longer previews.
    const deletions = previewDeletions(
      elements,
      client.shadows,
      (id) => previews.isPreview(id) && !inflightRef.current.has(id),
    );
    const deleted = new Set(deletions.map((c) => c.id));
    deleted.forEach((id) => previews.forget(id));
    const changes = [...deletions, ...changesFrom(elements, client.shadows, {
      skip: (el) => deleted.has(el.id) || skipFromSync(el) || inflightRef.current.has(el.id) || el.id === editingId,
      normalize: normalizeShadow,
    })];
    if (changes.length === 0) return;
    const marked = prepareChanges(changes, {
      highlightIds: highlightIdsRef.current,
      tolerance: latest.current.settings.freedrawSimplifyTolerance,
      simplify: (el, tolerance) => simplifyFreedraw(el as never, tolerance) as unknown as Record<string, unknown>,
      round: (el) => roundFreedrawPoints(el),
    }) as unknown as SceneElement[];
    if (marked.length) {
      const byId = new Map(marked.map((el) => [el.id, el]));
      scene.writeNow(scene.read().map((el) => byId.get(el.id) ?? el));
    }
    commitBatches(changes).forEach((batch) => {
      batch.forEach((c) => {
        inflightRef.current.set(c.id, { version: sentVersion(c), snapshot: byId.get(c.id)! });
      });
      client.commit(p.pageId, batch);
    });
    lastCommitAtRef.current = Date.now();
  };

  const scheduleFlush = () => {
    if (flushTimerRef.current) return;
    flushTimerRef.current = setTimeout(() => { flushTimerRef.current = null; flush(); }, 0);
  };

  const onAck = (pageId: string, results: ChangeResult[]) => {
    const {
      accepted, toForce, toRemove, refused, full, retry,
    } = classifyAck<WireElement>(results, (id) => {
      const sent = inflightRef.current.get(id);
      inflightRef.current.delete(id);
      return sent?.snapshot;
    }, (id) => { highlightIdsRef.current.delete(id); });
    pages.whenShown(pageId, () => {
      if (!accepted.length && !toForce.length && !toRemove.length) return;
      scene.enqueueDurable(ackOp<SceneElement, WireElement>(accepted, toForce, toRemove, {
        local: (current, id) => current.find((el) => el.id === id) as unknown as WireElement | undefined,
        rebase: rebaseOne,
        force: remote.forceCopies,
        apply: (current, copies) => remote.merge(current, copies),
      }));
    });
    if (refused) notAllowed();
    if (full) pageFull(latest.current.maxNumberOfAnnotations);
    if (retry) setTimeout(scheduleFlush, RATE_LIMIT_RETRY_MS);
    else scheduleFlush();
  };

  // The marks of the element being drawn (the commit part of Excalidraw's onChange).
  const markDrawing = (elements: readonly SceneElement[], appState: AppState, isHighlight: boolean) => {
    const fresh = appState.newElement;
    if (fresh && !seededRef.current.has(fresh.id)) {
      // Set once, as the element starts: Excalidraw draws it with this seed from then on.
      seededRef.current.add(fresh.id);
      const inScene = elements.find((el) => el.id === fresh.id) as { seed: number } | undefined;
      if (inScene) inScene.seed = stableSeed(fresh);
    }
    if (isHighlight && appState.newElement?.type === 'freedraw') {
      highlightIdsRef.current.add(appState.newElement.id);
    }
  };

  // Losing write access ends any edit and leaves the local changes to the server's answer
  // (the commit part of the write-access effect).
  useEffect(() => {
    if (!api) return;
    if (canWrite) scheduleFlush();
  }, [canWrite]);

  useEffect(() => () => {
    if (flushTimerRef.current) clearTimeout(flushTimerRef.current);
  }, []);

  return {
    flush, scheduleFlush, onAck, markDrawing,
  };
}
