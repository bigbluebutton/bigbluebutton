// bbb-excalidraw-svg: SVG of an Excalidraw scene without a browser, for the
// annotated PDF export (DESIGN.md 9.3 in docs/whiteboard-excalidraw). It
// follows the SVG export of @excalidraw/excalidraw 0.18.1
// (renderer/staticSvgScene.ts and scene/export.ts; MIT licence): the same
// shapes, strokes, fonts and frame clipping, so the PDF shows what the board
// showed. Images are not drawn; the board accepts none but the slide, which
// the export draws itself.
import {getStroke} from 'perfect-freehand';
import {generateElementShape, generator, getBoundTextPosition,
  getElementAbsoluteCoords, isPathALoop} from './shape.js';
import {escapeXml, renderText} from './text.js';

const PRECISION = 2;
const FRAME_STYLE = {
  strokeColor: '#bbb', strokeWidth: 2, radius: 8, nameOffsetY: 3,
  nameColor: '#999999', nameFontSize: 14, nameLineHeight: 1.25,
};

const attrs = (values) => Object.entries(values)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => ` ${k}="${escapeXml(v)}"`).join('');

/**
 * SVG of a roughjs drawable, as roughjs' RoughSVG draws it.
 * @param {Object} drawable - The drawable.
 * @param {Object} extra - Attributes of the wrapping group.
 * @return {string} A group with the drawable's paths.
 */
function drawableToSvg(drawable, extra = {}) {
  const o = drawable.options;
  const paths = drawable.sets.map((set) => {
    const d = generator.opsToPath(set, PRECISION);
    switch (set.type) {
      case 'path':
        return `<path${attrs({
          'd': d, 'stroke': o.stroke, 'stroke-width': o.strokeWidth,
          'fill': 'none', 'stroke-dasharray': o.strokeLineDash?.join(' '),
        })}/>`;
      case 'fillPath':
        return `<path${attrs({
          'd': d, 'stroke': 'none', 'stroke-width': 0, 'fill': o.fill || '',
          'fill-rule': ['curve', 'polygon'].includes(drawable.shape) ?
            'evenodd' : undefined,
        })}/>`;
      case 'fillSketch':
        return `<path${attrs({
          'd': d, 'stroke': o.fill || '',
          'stroke-width': o.fillWeight < 0 ? o.strokeWidth / 2 : o.fillWeight,
          'fill': 'none', 'stroke-dasharray': o.fillLineDash?.join(' '),
        })}/>`;
      default:
        return '';
    }
  });
  return `<g${attrs(extra)}>${paths.join('')}</g>`;
}

const med = (a, b) => [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
const TO_FIXED_PRECISION = /(\s?[A-Z]?,?-?[0-9]*\.[0-9]{0,2})(([0-9]|e|-)*)/g;

/**
 * The outline of a freedraw stroke (Excalidraw's getFreeDrawSvgPath).
 * @param {Object} element - The freedraw element.
 * @return {string} SVG path data.
 */
export function freeDrawPath(element) {
  const input = element.simulatePressure ? element.points :
    element.points.length ?
      element.points.map(([x, y], i) => [x, y, element.pressures[i]]) :
      [[0, 0, 0.5]];
  const points = getStroke(input, {
    simulatePressure: element.simulatePressure,
    size: element.strokeWidth * 4.25,
    thinning: 0.6,
    smoothing: 0.5,
    streamline: 0.5,
    easing: (t) => Math.sin((t * Math.PI) / 2),
    last: !!element.lastCommittedPoint,
  });
  if (!points.length) return '';
  const max = points.length - 1;
  return points.reduce((acc, point, i, arr) => {
    if (i === max) acc.push(point, med(point, arr[0]), 'L', arr[0], 'Z');
    else acc.push(point, med(point, arr[i + 1]));
    return acc;
  }, ['M', points[0], 'Q']).join(' ').replace(TO_FIXED_PRECISION, '$1');
}

const clipId = (frame) => `excalidraw-frame-${frame.id}`;

/**
 * SVG of one element.
 * @param {Object} element - The element.
 * @param {Map<string, Object>} elements - Every element by id.
 * @param {Object} config - offsetX, offsetY and the background colour.
 * @return {Promise<string>} The SVG nodes.
 */
async function renderElement(element, elements, config) {
  let offsetX = element.x + config.offsetX;
  let offsetY = element.y + config.offsetY;
  const [x1, y1, x2, y2] = getElementAbsoluteCoords(element);
  let cx = (x2 - x1) / 2 - (element.x - x1);
  let cy = (y2 - y1) / 2 - (element.y - y1);
  const container = element.containerId && elements.get(element.containerId);
  if (element.type === 'text' && container?.type === 'arrow') {
    const at = getBoundTextPosition(container, element);
    const [ax1, ay1, ax2, ay2] = getElementAbsoluteCoords(container);
    cx = (ax2 - ax1) / 2 - (at.x - ax1);
    cy = (ay2 - ay1) / 2 - (at.y - ay1);
    offsetX += at.x - element.x;
    offsetY += at.y - element.y;
  }
  const degree = (180 * (element.angle || 0)) / Math.PI;
  const transform = `translate(${offsetX} ${offsetY}) ` +
    `rotate(${degree} ${cx} ${cy})`;
  const frame = element.frameId && elements.get(element.frameId);
  const opacity = ((frame?.opacity ?? 100) * element.opacity) / 10000;
  const fade = opacity !== 1 ?
    {'stroke-opacity': opacity, 'fill-opacity': opacity} : {};
  const clip = (svg) => (frame?.type === 'frame' ?
    `<g clip-path="url(#${escapeXml(clipId(frame))})">${svg}</g>` : svg);

  switch (element.type) {
    case 'rectangle':
    case 'diamond':
    case 'ellipse':
      return clip(drawableToSvg(generateElementShape(element,
          config.background), {...fade, 'stroke-linecap': 'round',
        transform}));
    case 'line':
    case 'arrow': {
      const label = textOf(element, elements);
      const loopFill = element.type === 'line' &&
        isPathALoop(element.points) &&
        element.backgroundColor !== 'transparent';
      const shapes = generateElementShape(element, config.background)
          .map((shape) => drawableToSvg(shape, {...fade, transform,
            'fill-rule': loopFill ? 'evenodd' : undefined}));
      if (!label) {
        return clip(`<g stroke-linecap="round">${shapes.join('')}</g>`);
      }
      // The label cuts the line under it, as on the board.
      const at = getBoundTextPosition(element, label);
      const id = escapeXml(`excalidraw-mask-${element.id}`);
      const mask = `<mask id="${id}"><rect x="0" y="0" fill="#fff" ` +
        `width="${element.width + 100 + offsetX}" ` +
        `height="${element.height + 100 + offsetY}"/>` +
        `<rect x="${offsetX + at.x - element.x}" ` +
        `y="${offsetY + at.y - element.y}" fill="#000" ` +
        `width="${label.width}" height="${label.height}" opacity="1"/>` +
        '</mask>';
      return clip(`<g mask="url(#${id})" stroke-linecap="round">` +
        `${shapes.join('')}</g>${mask}`);
    }
    case 'freedraw': {
      const fillShape = generateElementShape(element, config.background);
      const path = `<path fill="${escapeXml(element.strokeColor)}" ` +
        `d="${freeDrawPath(element)}"/>`;
      const group = {...fade, transform, stroke: 'none'};
      if (fillShape) {
        const svg = drawableToSvg(fillShape, group);
        return clip(`${svg.slice(0, -4)}${path}</g>`);
      }
      return clip(`<g${attrs(group)}>${path}</g>`);
    }
    case 'frame': {
      const outline = `<rect${attrs({
        transform, 'width': element.width, 'height': element.height,
        'rx': FRAME_STYLE.radius, 'ry': FRAME_STYLE.radius, 'fill': 'none',
        'stroke': FRAME_STYLE.strokeColor,
        'stroke-width': FRAME_STYLE.strokeWidth,
      })}/>`;
      return outline;
    }
    case 'text':
      return clip(`<g${attrs({...fade, transform})}>` +
        `${await renderText(element, config.textAsOutlines)}</g>`);
    default:
      return '';
  }
}

/**
 * The text bound to a container, if any.
 * @param {Object} element - The container.
 * @param {Map<string, Object>} elements - Every element by id.
 * @return {Object|null} The text element.
 */
function textOf(element, elements) {
  const bound = (element.boundElements || []).find((b) => b.type === 'text');
  const text = bound && elements.get(bound.id);
  return text && text.type === 'text' ? text : null;
}

/**
 * The name tag drawn above a frame, as a text element.
 * @param {Object} frame - The frame.
 * @return {Object} The text element.
 */
function frameLabel(frame) {
  const height = FRAME_STYLE.nameFontSize * FRAME_STYLE.nameLineHeight;
  return {
    id: `${frame.id}-name`, type: 'text', x: frame.x,
    y: frame.y - FRAME_STYLE.nameOffsetY - height, width: frame.width,
    height, angle: 0, opacity: 100, strokeColor: FRAME_STYLE.nameColor,
    fontFamily: 2, fontSize: FRAME_STYLE.nameFontSize,
    lineHeight: FRAME_STYLE.nameLineHeight, textAlign: 'left',
    text: frame.name ?? 'Frame',
  };
}

// Elements to draw: alive, not local to a client, not images.
const drawable = (element) => !element.isDeleted &&
  element.type !== 'image' && !element.customData?.bbbLocal;

/**
 * SVG of a page's elements, in scene coordinates moved by the offset.
 * @param {Array<Object>} list - The page's Excalidraw elements.
 * @param {Object} options - offsetX and offsetY, the background colour
 * outline arrowheads are filled with, and textAsOutlines (glyph outlines
 * instead of SVG text, see renderText).
 * @return {Promise<string>} The SVG nodes: frame clip paths, then the
 * elements in stacking order.
 */
export async function renderElementsToSvg(list, options = {}) {
  const config = {offsetX: 0, offsetY: 0, background: '#ffffff', ...options};
  const ordered = list.filter(drawable)
      .map((element, position) => ({element, position}))
      .sort((a, b) => {
        const [ia, ib] = [a.element.index ?? '', b.element.index ?? ''];
        if (ia !== ib) return ia < ib ? -1 : 1;
        return a.position - b.position;
      })
      .map(({element}) => element);
  const elements = new Map(ordered.map((e) => [e.id, e]));

  const clips = ordered.filter((e) => e.type === 'frame').map((frame) => {
    const [x1, y1, x2, y2] = getElementAbsoluteCoords(frame);
    const cx = (x2 - x1) / 2 - (frame.x - x1);
    const cy = (y2 - y1) / 2 - (frame.y - y1);
    const radius = FRAME_STYLE.radius;
    return `<clipPath id="${escapeXml(clipId(frame))}"><rect${attrs({
      transform: `translate(${frame.x + config.offsetX} ` +
        `${frame.y + config.offsetY}) rotate(${frame.angle || 0} ${cx} ${cy})`,
      width: frame.width, height: frame.height, rx: radius, ry: radius,
    })}/></clipPath>`;
  });

  const out = [];
  for (const element of ordered) {
    if (element.type === 'text' && element.containerId &&
      elements.has(element.containerId)) {
      continue;
    }
    try {
      if (element.type === 'frame') {
        out.push(await renderElement(frameLabel(element), elements, config));
      }
      out.push(await renderElement(element, elements, config));
      const label = textOf(element, elements);
      if (label) out.push(await renderElement(label, elements, config));
    } catch (error) {
      // One broken element must not cost the whole page.
      console.error(`Could not draw element ${element.id}: ${error}`);
    }
  }
  return `${clips.length ? `<defs>${clips.join('')}</defs>` : ''}` +
    out.join('');
}
