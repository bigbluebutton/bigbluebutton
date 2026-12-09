import React, { forwardRef, useImperativeHandle, useRef } from 'react';
import { getCommonBounds } from '@excalidraw/excalidraw';
import {
  PlainElement, elementKind, isPollPart, serverDataOf,
} from '../scene';
import Styled from './styles';

export interface MirrorItem {
  id: string;
  kind: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Rotation in radians of a box-shaped element (its box is given unrotated). */
  angle: number;
  strokeColor: string;
  backgroundColor: string;
  strokeWidth: number;
  strokeStyle: string;
}

export interface MirrorSlide {
  url: string;
  width: number;
  height: number;
}

export interface MirrorHandle {
  setCamera: (x: number, y: number, z: number) => void;
}

interface ElementMirrorProps {
  items: MirrorItem[];
  slide: MirrorSlide | null;
  pageNum: number;
  label: string;
}

const DASHES: Record<string, string | undefined> = { dashed: '8 8', dotted: '1.5 6' };

/** Elements whose x, y, width and height are their unrotated box. */
const BOXES = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'frame']);

const round = (v: number) => Number(v.toFixed(6)) + 0;

/** The rotation as a CSS matrix, rounded so a quarter turn reads exactly `matrix(0, 1, -1, 0, 0, 0)`. */
const rotation = (angle: number) => {
  if (!angle) return undefined;
  const cos = round(Math.cos(angle));
  const sin = round(Math.sin(angle));
  return `matrix(${cos}, ${sin}, ${round(-sin)}, ${cos}, 0, 0)`;
};

/** Builds the mirror entries of the visible elements; bound text belongs to its container. */
export function mirrorItems(elements: readonly PlainElement[], skip: (el: PlainElement) => boolean): MirrorItem[] {
  const boundText = new Map<string, string>();
  elements.forEach((el) => {
    if (!el.isDeleted && el.type === 'text' && el.containerId) boundText.set(el.containerId as string, (el.text as string) || '');
  });
  // The text of a poll result (question, then each answer and its votes) goes on its card.
  const pollText = new Map<string, string[]>();
  elements.forEach((el) => {
    const pollId = serverDataOf(el)?.pollId;
    if (el.isDeleted || !pollId || el.type !== 'text') return;
    pollText.set(pollId, [...(pollText.get(pollId) || []), (el.text as string) || '']);
  });
  const items: MirrorItem[] = [];
  elements.forEach((el) => {
    if (el.isDeleted || skip(el) || (el.type === 'text' && el.containerId) || isPollPart(el)) return;
    const pollId = serverDataOf(el)?.pollId;
    let text = el.type === 'text' ? ((el.text as string) || '') : (boundText.get(el.id) || '');
    if (pollId) text = (pollText.get(pollId) || []).join('\n');
    const angle = (el.angle as number) || 0;
    let box;
    if (angle && BOXES.has(el.type)) {
      box = {
        x: el.x as number, y: el.y as number, width: el.width as number, height: el.height as number,
      };
    } else {
      const [minX, minY, maxX, maxY] = getCommonBounds([el] as unknown as Parameters<typeof getCommonBounds>[0]);
      box = {
        x: minX, y: minY, width: maxX - minX, height: maxY - minY,
      };
    }
    items.push({
      id: el.id,
      kind: elementKind(el),
      text,
      x: box.x,
      y: box.y,
      width: Math.max(1, box.width),
      height: Math.max(1, box.height),
      angle: BOXES.has(el.type) ? angle : 0,
      strokeColor: el.strokeColor as string,
      backgroundColor: el.backgroundColor as string,
      strokeWidth: el.strokeWidth as number,
      strokeStyle: el.strokeStyle as string,
    });
  });
  return items;
}

/**
 * An invisible copy of the board in the DOM, laid over the canvas with the same camera: one box
 * per element with its kind, text and main style, and the slide with its image URL. Screen
 * readers get the text of the board, and the end-to-end tests read the board's elements from the
 * DOM (DESIGN.md 10.3).
 */
const ElementMirror = forwardRef<MirrorHandle, ElementMirrorProps>(({
  items, slide, pageNum, label,
}, ref) => {
  const layerRef = useRef<HTMLDivElement>(null);

  useImperativeHandle(ref, () => ({
    setCamera: (x: number, y: number, z: number) => {
      const layer = layerRef.current;
      if (layer) layer.style.transform = `scale(${z}) translate(${x}px, ${y}px)`;
    },
  }), []);

  return (
    <Styled.Viewport aria-hidden={items.length === 0}>
      <Styled.Layer ref={layerRef} data-test="wbCameraLayer">
        {slide && (
          <Styled.Slide
            data-test="wbSlideImage"
            data-page-num={pageNum}
            style={{
              width: slide.width,
              height: slide.height,
              backgroundImage: `url("${slide.url}")`,
            }}
          />
        )}
        <ul aria-label={label}>
          {items.map((item) => (
            <Styled.Item
              key={item.id}
              data-test="wbElement"
              data-element-kind={item.kind}
              data-element-id={item.id}
              data-hastext={item.text ? 'true' : undefined}
              style={{
                left: item.x,
                top: item.y,
                width: item.width,
                height: item.height,
                transform: rotation(item.angle),
              }}
            >
              <svg width={item.width} height={item.height} aria-hidden>
                <path
                  d={`M0 0H${item.width}V${item.height}H0Z`}
                  style={{
                    stroke: item.strokeColor,
                    fill: item.backgroundColor === 'transparent' ? 'none' : item.backgroundColor,
                    strokeWidth: `${item.strokeWidth}px`,
                    strokeDasharray: DASHES[item.strokeStyle] ?? 'none',
                  }}
                />
              </svg>
              {item.text}
            </Styled.Item>
          ))}
        </ul>
      </Styled.Layer>
    </Styled.Viewport>
  );
});

export default ElementMirror;
