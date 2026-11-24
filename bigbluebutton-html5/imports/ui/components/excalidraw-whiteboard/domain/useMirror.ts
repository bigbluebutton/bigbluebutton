import { useEffect, useRef, useState } from 'react';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { MirrorItem, mirrorItems } from '../mirror/component';
import { isSlideElement } from '../slide';

const MIRROR_INTERVAL_MS = 100;
const MIRROR_EVERY_CHANGE_MAX = 1000;

export interface Mirror {
  /** The items of the DOM mirror of the scene (state: a new array when they change). */
  items: MirrorItem[];
  /** Mirrors the scene now or, for a very large board, at most every MIRROR_INTERVAL_MS. */
  schedule(): void;
}

/** The DOM mirror of the Excalidraw whiteboard's scene: its items and the throttle of their updates. */
export default function useMirror(scene: { read(): readonly ExcalidrawElement[] }): Mirror {
  const [mirror, setMirror] = useState<MirrorItem[]>([]);

  // A board of usual size is mirrored on every change, so the DOM never lags behind the canvas;
  // a very large one at most every MIRROR_INTERVAL_MS (leading edge first).
  const mirrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mirrorAtRef = useRef(0);
  const mirrorKeyRef = useRef('');
  const updateMirror = () => {
    mirrorAtRef.current = Date.now();
    const items = mirrorItems(scene.read() as unknown as Parameters<typeof mirrorItems>[0], isSlideElement);
    const key = JSON.stringify(items);
    if (key === mirrorKeyRef.current) return;
    mirrorKeyRef.current = key;
    setMirror(items);
  };
  const scheduleMirror = () => {
    if (mirrorTimerRef.current) return;
    const wait = mirrorAtRef.current + MIRROR_INTERVAL_MS - Date.now();
    if (wait <= 0 || scene.read().length <= MIRROR_EVERY_CHANGE_MAX) {
      updateMirror();
      return;
    }
    mirrorTimerRef.current = setTimeout(() => {
      mirrorTimerRef.current = null;
      updateMirror();
    }, wait);
  };

  useEffect(() => () => {
    if (mirrorTimerRef.current) clearTimeout(mirrorTimerRef.current);
  }, []);

  return { items: mirror, schedule: scheduleMirror };
}
