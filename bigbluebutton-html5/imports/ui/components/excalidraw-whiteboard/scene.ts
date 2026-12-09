// Scene helpers of the Excalidraw whiteboard: the slide element, the BBB shapes (triangle, sticky
// note, highlighter) and the element kinds the page exposes to assistive technology and tests.
import {
  convertToExcalidrawElements,
  restoreElements,
} from '@excalidraw/excalidraw';
import type { WireElement } from './sync/client';
import { SLIDE_ELEMENT_PREFIX } from './slide';

/** An element as plain data; the helpers below build and read them without the editor. */
export type PlainElement = Record<string, unknown> & { id: string; type: string; customData?: Record<string, unknown> };
type AnyElement = PlainElement;
type Skeleton = Parameters<typeof convertToExcalidrawElements>[0];

/** Client-owned marker of the BBB shape an element was drawn as. */
export type BbbShape = 'triangle' | 'note' | 'highlight';

export const bbbShapeOf = (element: AnyElement) => element.customData?.bbbShape as BbbShape | undefined;

export const slideElementId = (pageId: string) => `${SLIDE_ELEMENT_PREFIX}${pageId}`;

/** The locked, local image element holding the slide at (0, 0) with the page's scene size. */
export function slideElement(pageId: string, fileId: string, width: number, height: number): AnyElement {
  const [image] = convertToExcalidrawElements([{
    type: 'image', x: 0, y: 0, width, height, fileId,
  }] as unknown as Skeleton) as unknown as AnyElement[];
  return {
    ...image,
    id: slideElementId(pageId),
    locked: true,
    status: 'saved',
    index: 'a0',
    customData: { bbbLocal: true },
  };
}

/** The slide element was unlocked, moved, resized or deleted (Excalidraw offers "Unlock" on it). */
export const slideWasTouched = (current: AnyElement, expected: AnyElement) => (
  current.locked !== true || current.isDeleted || current.x !== expected.x || current.y !== expected.y
  || current.width !== expected.width || current.height !== expected.height || current.angle !== expected.angle
);

export interface ItemStyle {
  strokeColor: string;
  backgroundColor: string;
  fillStyle: string;
  strokeWidth: number;
  strokeStyle: string;
  roughness: number;
  opacity: number;
}

export const itemStyle = (appState: Record<string, unknown>): ItemStyle => ({
  strokeColor: appState.currentItemStrokeColor as string,
  backgroundColor: appState.currentItemBackgroundColor as string,
  fillStyle: appState.currentItemFillStyle as string,
  strokeWidth: appState.currentItemStrokeWidth as number,
  strokeStyle: appState.currentItemStrokeStyle as string,
  roughness: appState.currentItemRoughness as number,
  opacity: appState.currentItemOpacity as number,
});

/**
 * The triangle is a closed three-point line, which Excalidraw fills like a shape (DESIGN.md
 * section 8). Its box goes from `origin` to `corner`, in any drag direction.
 */
export function triangleElement(
  origin: { x: number; y: number },
  corner: { x: number; y: number },
  style: ItemStyle,
  id?: string,
): AnyElement {
  const x = Math.min(origin.x, corner.x);
  const y = Math.min(origin.y, corner.y);
  const w = Math.max(1, Math.abs(corner.x - origin.x));
  const h = Math.max(1, Math.abs(corner.y - origin.y));
  const [line] = convertToExcalidrawElements([{
    type: 'line',
    x,
    y,
    points: [[0, h], [w / 2, 0], [w, h], [0, h]],
    ...style,
  }] as unknown as Skeleton) as unknown as AnyElement[];
  // convertToExcalidrawElements gives every element a new id: a growing triangle keeps its own.
  return {
    ...line, id: id ?? line.id, seed: stableSeed({ type: 'triangle', ...origin }), customData: { bbbShape: 'triangle' },
  };
}

export const NOTE_SIZE = 200;
export const NOTE_COLOR = '#ffec99';

/** A sticky note: a filled square that holds text, centred on the click. */
export function noteElement(at: { x: number; y: number }, style: ItemStyle): AnyElement {
  const [rect] = convertToExcalidrawElements([{
    type: 'rectangle',
    x: at.x - NOTE_SIZE / 2,
    y: at.y - NOTE_SIZE / 2,
    width: NOTE_SIZE,
    height: NOTE_SIZE,
    ...style,
    strokeColor: style.strokeColor,
    backgroundColor: NOTE_COLOR,
    fillStyle: 'solid',
    strokeStyle: 'solid',
    roughness: 0,
    opacity: 100,
  }] as unknown as Skeleton) as unknown as AnyElement[];
  return { ...rect, seed: stableSeed(rect as unknown as { type: string; x: number; y: number }), customData: { bbbShape: 'note' } };
}

/** Highlighter look for freedraw: wide, translucent strokes without pressure. */
export const HIGHLIGHT_STYLE = {
  currentItemStrokeColor: '#ffd43b',
  currentItemStrokeWidth: 4,
  currentItemOpacity: 50,
};

/** Kind of an element as the BBB whiteboard names them. */
/** Server-owned data of an element; poll results carry `kind`, `pollId` and `role`. */
export const serverDataOf = (element: AnyElement) => element.customData?.bbb as
  { kind?: string; pollId?: string; role?: string; text?: string } | undefined;

/** A published poll result is several elements; the card stands for all of them. */
export const isPollPart = (element: AnyElement) => {
  const data = serverDataOf(element);
  return data?.kind === 'poll-result' && data.role !== 'card';
};

export function elementKind(element: AnyElement): string {
  if (serverDataOf(element)?.kind === 'poll-result') return 'poll';
  const shape = bbbShapeOf(element);
  if (shape === 'triangle') return 'geo';
  if (shape) return shape;
  switch (element.type) {
    case 'rectangle':
    case 'ellipse':
    case 'diamond':
      return 'geo';
    case 'freedraw':
      return 'draw';
    default:
      return element.type;
  }
}

/** Server elements as Excalidraw elements (defaults filled in, nothing re-numbered). */
type RestoreInput = Parameters<typeof restoreElements>[0];

export const fromWire = (elements: WireElement[]) => {
  const restored = restoreElements(elements as unknown as RestoreInput, null, {
    refreshDimensions: false,
    repairBindings: false,
  }) as unknown as AnyElement[];
  // restoreElements clears lastCommittedPoint, and Excalidraw draws a freedraw without it as a stroke
  // still being drawn: its end trails the last point (by most of the last segment when drawn fast).
  // A committed stroke carries its last point from the writer's pointerup; a preview carries none.
  const committedEnds = new Map<string, unknown>();
  elements.forEach((el) => {
    if (el.type === 'freedraw' && Array.isArray(el.lastCommittedPoint)) committedEnds.set(el.id, el.lastCommittedPoint);
  });
  if (!committedEnds.size) return restored;
  return restored.map((el) => (
    committedEnds.has(el.id) ? { ...el, lastCommittedPoint: committedEnds.get(el.id) } : el
  ));
};

/**
 * Drops the points of a freedraw stroke that lie within `tolerance` scene units of the line
 * through their neighbours (Ramer-Douglas-Peucker), keeping the pressures that go with them.
 * One of the two late-join mitigations of DESIGN.md 10.4: fewer points, less to paint.
 */
export function simplifyFreedraw(element: AnyElement, tolerance: number): AnyElement {
  const points = (element.points || []) as [number, number][];
  if (tolerance <= 0 || points.length < 3) return element;
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    const [x1, y1] = points[first];
    const [x2, y2] = points[last];
    const dx = x2 - x1;
    const dy = y2 - y1;
    const length = Math.hypot(dx, dy);
    let farthest = -1;
    let distance = tolerance;
    for (let i = first + 1; i < last; i += 1) {
      const [px, py] = points[i];
      const d = length === 0
        ? Math.hypot(px - x1, py - y1)
        : Math.abs(dy * px - dx * py + x2 * y1 - y2 * x1) / length;
      if (d > distance) {
        distance = d;
        farthest = i;
      }
    }
    if (farthest > 0) {
      keep[farthest] = 1;
      stack.push([first, farthest], [farthest, last]);
    }
  }
  const pressures = (element.pressures || []) as number[];
  const kept = points.filter((_, i) => keep[i]);
  if (kept.length === points.length) return element;
  return {
    ...element,
    points: kept,
    pressures: pressures.length === points.length ? pressures.filter((_, i) => keep[i]) : pressures,
  };
}

/**
 * Freedraw points rounded to 2 decimals: half the payload of a stroke, no visible change at slide
 * scale (DESIGN.md 6.2, Phase 0).
 */
export function roundFreedrawPoints<T extends Record<string, unknown>>(element: T): T {
  const points = element.points as [number, number][] | undefined;
  if (!Array.isArray(points)) return element;
  const round = (v: number) => Math.round(v * 100) / 100;
  return { ...element, points: points.map(([x, y]) => [round(x), round(y)]) };
}

/**
 * The seed of an element's hand-drawn strokes, from its type and starting point instead of chance:
 * the same drawing renders with the same strokes every time (the visual regression baselines rely
 * on it), and two elements drawn from different points still look different.
 */
export function stableSeed(element: { type: string; x: number; y: number }): number {
  const key = `${element.type}:${Math.round(element.x)}:${Math.round(element.y)}`;
  let hash = 7;
  for (let i = 0; i < key.length; i += 1) hash = (hash * 31 + key.charCodeAt(i)) % 2147483647;
  return hash || 1;
}
