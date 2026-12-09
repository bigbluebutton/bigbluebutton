import React, { useEffect } from 'react';
import type { ExcalidrawElement } from '@excalidraw/excalidraw/element/types';
import { isSlideElement } from '../slide';

type SceneElement = ExcalidrawElement;

export interface ImageRefusal {
  /** Capture handler of dragover and drop on the board: files are refused (a drop warns). */
  onDragCapture(event: React.DragEvent): void;
  /** Drops the user images from the elements Excalidraw passed; true when some were. */
  removeUserImages(elements: readonly SceneElement[]): boolean;
}

/** Image refusal (DESIGN.md 5.4): paste is stopped before Excalidraw sees it, drops on the board */
export default function useImageRefusal(o: {
  container: React.RefObject<HTMLDivElement>;
  scene: { writeNow(elements: readonly SceneElement[]): void };
  notAllowed: () => void;
}): ImageRefusal {
  const { container: containerRef, scene, notAllowed } = o;

  const removeUserImages = (elements: readonly SceneElement[]) => {
    const images = elements.filter((el) => el.type === 'image' && !el.isDeleted && !isSlideElement(el));
    if (!images.length) return false;
    const ids = new Set(images.map((el) => el.id));
    scene.writeNow(elements.filter((el) => !ids.has(el.id)));
    notAllowed();
    return true;
  };

  useEffect(() => {
    const onPasteCapture = (event: ClipboardEvent) => {
      const container = containerRef.current;
      if (!container?.contains(document.activeElement)) return;
      const files = event.clipboardData?.files;
      const text = event.clipboardData?.getData('text/plain')?.trim() || '';
      if ((files && files.length) || (text.startsWith('<svg') && text.endsWith('</svg>'))) {
        event.preventDefault();
        event.stopImmediatePropagation();
        notAllowed();
      }
    };
    window.addEventListener('paste', onPasteCapture, true);
    return () => window.removeEventListener('paste', onPasteCapture, true);
  }, []);

  const onDragCapture = (event: React.DragEvent) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    event.stopPropagation();
    if (event.type === 'drop') notAllowed();
  };

  return { onDragCapture, removeUserImages };
}
