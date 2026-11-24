// The roughjs shapes of Excalidraw elements, ported from @excalidraw/excalidraw
// 0.18.1 (scene/Shape.ts, element/bounds.ts, shapes.tsx; MIT licence). The
// generator needs no DOM, and with each element's seed it draws the same
// strokes the whiteboard showed.
import rough from 'roughjs';
import {simplify} from 'points-on-curve';

export const generator = rough.generator();

const LINE_CONFIRM_THRESHOLD = 8;
const DEFAULT_PROPORTIONAL_RADIUS = 0.25;
const DEFAULT_ADAPTIVE_RADIUS = 32;
const ROUNDNESS = {LEGACY: 1, PROPORTIONAL_RADIUS: 2, ADAPTIVE_RADIUS: 3};
const ROUGHNESS_CARTOONIST = 2;

/**
 * Whether a colour is fully transparent.
 * @param {string} color - A CSS colour.
 * @return {boolean} True for "transparent", #rgb0 and #rrggbb00.
 */
export function isTransparent(color) {
  return !color || color === 'transparent' ||
    (color.length === 5 && color[4] === '0') ||
    (color.length === 9 && color.slice(7) === '00');
}

/**
 * Whether the first and last points are close enough to close the path.
 * @param {Array<Array<number>>} points - The element's points.
 * @return {boolean} True for a closed path.
 */
export function isPathALoop(points) {
  if (points.length < 3) return false;
  const [first, last] = [points[0], points[points.length - 1]];
  return Math.hypot(first[0] - last[0], first[1] - last[1]) <=
    LINE_CONFIRM_THRESHOLD;
}

/**
 * The corner radius of a rounded element for a side of length `x`.
 * @param {number} x - The side length.
 * @param {Object} element - The element.
 * @return {number} The radius.
 */
export function getCornerRadius(x, element) {
  const type = element.roundness?.type;
  if (type === ROUNDNESS.PROPORTIONAL_RADIUS || type === ROUNDNESS.LEGACY) {
    return x * DEFAULT_PROPORTIONAL_RADIUS;
  }
  if (type === ROUNDNESS.ADAPTIVE_RADIUS) {
    const fixed = element.roundness?.value ?? DEFAULT_ADAPTIVE_RADIUS;
    return x <= fixed / DEFAULT_PROPORTIONAL_RADIUS ?
      x * DEFAULT_PROPORTIONAL_RADIUS : fixed;
  }
  return 0;
}

const isLinear = (element) =>
  element.type === 'line' || element.type === 'arrow';
const canChangeRoundness = (type) =>
  ['rectangle', 'iframe', 'embeddable', 'line', 'diamond', 'image']
      .includes(type);

/**
 * The roughness Excalidraw draws with: lower for small elements.
 * @param {Object} element - The element.
 * @return {number} The roughness.
 */
function adjustRoughness(element) {
  const {roughness} = element;
  const maxSize = Math.max(element.width, element.height);
  const minSize = Math.min(element.width, element.height);
  if ((minSize >= 20 && maxSize >= 50) ||
    (minSize >= 15 && !!element.roundness &&
      canChangeRoundness(element.type)) ||
    (isLinear(element) && maxSize >= 50)) {
    return roughness;
  }
  return Math.min(roughness / (maxSize < 10 ? 3 : 2), 2.5);
}

/**
 * The roughjs options of an element.
 * @param {Object} element - The element.
 * @param {boolean} continuousPath - The shape is one path.
 * @return {Object} The options.
 */
export function generateRoughOptions(element, continuousPath = false) {
  const {strokeStyle, strokeWidth} = element;
  const options = {
    seed: element.seed,
    strokeLineDash: strokeStyle === 'dashed' ? [8, 8 + strokeWidth] :
      strokeStyle === 'dotted' ? [1.5, 6 + strokeWidth] : undefined,
    disableMultiStroke: strokeStyle !== 'solid',
    strokeWidth: strokeStyle !== 'solid' ? strokeWidth + 0.5 : strokeWidth,
    fillWeight: strokeWidth / 2,
    hachureGap: strokeWidth * 4,
    roughness: adjustRoughness(element),
    stroke: element.strokeColor,
    preserveVertices:
      continuousPath || element.roughness < ROUGHNESS_CARTOONIST,
  };
  switch (element.type) {
    case 'rectangle':
    case 'diamond':
    case 'ellipse':
      options.fillStyle = element.fillStyle;
      options.fill = isTransparent(element.backgroundColor) ?
        undefined : element.backgroundColor;
      if (element.type === 'ellipse') options.curveFitting = 1;
      return options;
    case 'line':
    case 'freedraw':
      if (isPathALoop(element.points)) {
        options.fillStyle = element.fillStyle;
        options.fill = element.backgroundColor === 'transparent' ?
          undefined : element.backgroundColor;
      }
      return options;
    default:
      return options;
  }
}

/**
 * The corners of a diamond, top, right, bottom and left.
 * @param {Object} element - The diamond.
 * @return {Array<number>} x and y of each corner.
 */
export function getDiamondPoints(element) {
  const topX = Math.floor(element.width / 2) + 1;
  const rightY = Math.floor(element.height / 2) + 1;
  return [topX, 0, element.width, rightY, topX, element.height, 0, rightY];
}

/**
 * The operations of a shape's outline.
 * @param {Object} shape - A roughjs drawable.
 * @return {Array<Object>} The path operations.
 */
function getCurvePathOps(shape) {
  if (!shape) return [];
  const set = shape.sets.find((s) => s.type === 'path') || shape.sets[0];
  return set ? set.ops : [];
}

const rotate = ([x, y], [cx, cy], angle) => [
  (x - cx) * Math.cos(angle) - (y - cy) * Math.sin(angle) + cx,
  (x - cx) * Math.sin(angle) + (y - cy) * Math.cos(angle) + cy,
];

const ARROWHEAD_SIZE = {
  'arrow': 25, 'diamond': 12, 'diamond_outline': 12,
  'crowfoot_many': 20, 'crowfoot_one': 20, 'crowfoot_one_or_many': 20,
};
const ARROWHEAD_ANGLE = {bar: 90, arrow: 20};

/**
 * The points of an arrowhead, from the end of the arrow's outline.
 * @param {Object} element - The arrow.
 * @param {Array<Object>} shape - The arrow's drawables, outline first.
 * @param {string} position - "start" or "end".
 * @param {string} arrowhead - The arrowhead type.
 * @return {Array<number>|null} The points, or null without an outline.
 */
function getArrowheadPoints(element, shape, position, arrowhead) {
  if (shape.length < 1) return null;
  const ops = getCurvePathOps(shape[0]);
  if (ops.length < 1) return null;
  const index = position === 'start' ? 1 : ops.length - 1;
  const data = ops[index].data;
  if (data.length !== 6) return null;
  const p3 = [data[4], data[5]];
  const p2 = [data[2], data[3]];
  const p1 = [data[0], data[1]];
  const prevOp = ops[index - 1];
  let p0 = [0, 0];
  if (prevOp.op === 'move') p0 = [prevOp.data[0], prevOp.data[1]];
  else if (prevOp.op === 'bcurveTo') p0 = [prevOp.data[4], prevOp.data[5]];
  const equation = (t, idx) =>
    Math.pow(1 - t, 3) * p3[idx] +
    3 * t * Math.pow(1 - t, 2) * p2[idx] +
    3 * Math.pow(t, 2) * (1 - t) * p1[idx] +
    p0[idx] * Math.pow(t, 3);
  const [x2, y2] = position === 'start' ? p0 : p3;
  const [x1, y1] = [equation(0.3, 0), equation(0.3, 1)];
  const distance = Math.hypot(x2 - x1, y2 - y1);
  const nx = (x2 - x1) / distance;
  const ny = (y2 - y1) / distance;
  const size = ARROWHEAD_SIZE[arrowhead] ?? 15;
  const {points} = element;
  const [cx, cy] = position === 'end' ? points[points.length - 1] : points[0];
  const [px, py] = points.length > 1 ?
    (position === 'end' ? points[points.length - 2] : points[1]) : [0, 0];
  const length = Math.hypot(cx - px, cy - py);
  const isDiamond = arrowhead === 'diamond' || arrowhead === 'diamond_outline';
  const minSize = Math.min(size, length * (isDiamond ? 0.25 : 0.5));
  const xs = x2 - nx * minSize;
  const ys = y2 - ny * minSize;
  if (['dot', 'circle', 'circle_outline'].includes(arrowhead)) {
    const diameter = Math.hypot(ys - y2, xs - x2) + element.strokeWidth - 2;
    return [x2, y2, diameter];
  }
  const angle = ((ARROWHEAD_ANGLE[arrowhead] ?? 25) * Math.PI) / 180;
  if (arrowhead === 'crowfoot_many' || arrowhead === 'crowfoot_one_or_many') {
    const [x3, y3] = rotate([x2, y2], [xs, ys], -angle);
    const [x4, y4] = rotate([x2, y2], [xs, ys], angle);
    return [xs, ys, x3, y3, x4, y4];
  }
  const [x3, y3] = rotate([xs, ys], [x2, y2], -angle);
  const [x4, y4] = rotate([xs, ys], [x2, y2], angle);
  if (isDiamond) {
    let opposite;
    if (position === 'start') {
      const [qx, qy] = points.length > 1 ? points[1] : [0, 0];
      opposite = rotate([x2 + minSize * 2, y2], [x2, y2],
          Math.atan2(qy - y2, qx - x2));
    } else {
      const [qx, qy] = points.length > 1 ?
        points[points.length - 2] : [0, 0];
      opposite = rotate([x2 - minSize * 2, y2], [x2, y2],
          Math.atan2(y2 - qy, x2 - qx));
    }
    return [x2, y2, x3, y3, opposite[0], opposite[1], x4, y4];
  }
  return [x2, y2, x3, y3, x4, y4];
}

/**
 * The drawables of an arrowhead.
 * @param {Object} element - The arrow.
 * @param {Array<Object>} shape - The arrow's drawables, outline first.
 * @param {string} position - "start" or "end".
 * @param {string} arrowhead - The arrowhead type.
 * @param {Object} options - The arrow's roughjs options (modified).
 * @param {string} background - The canvas background colour.
 * @return {Array<Object>} The drawables.
 */
function getArrowheadShapes(element, shape, position, arrowhead, options,
    background) {
  const points = getArrowheadPoints(element, shape, position, arrowhead);
  if (points === null) return [];
  const crowfootOne = (p) => {
    if (p === null) return [];
    const [, , x3, y3, x4, y4] = p;
    return [generator.line(x3, y3, x4, y4, options)];
  };
  switch (arrowhead) {
    case 'dot':
    case 'circle':
    case 'circle_outline': {
      const [x, y, diameter] = points;
      delete options.strokeLineDash;
      return [generator.circle(x, y, diameter, {
        ...options,
        fill: arrowhead === 'circle_outline' ?
          background : element.strokeColor,
        fillStyle: 'solid',
        stroke: element.strokeColor,
        roughness: Math.min(0.5, options.roughness || 0),
      })];
    }
    case 'triangle':
    case 'triangle_outline': {
      const [x, y, x2, y2, x3, y3] = points;
      delete options.strokeLineDash;
      return [generator.polygon([[x, y], [x2, y2], [x3, y3], [x, y]], {
        ...options,
        fill: arrowhead === 'triangle_outline' ?
          background : element.strokeColor,
        fillStyle: 'solid',
        roughness: Math.min(1, options.roughness || 0),
      })];
    }
    case 'diamond':
    case 'diamond_outline': {
      const [x, y, x2, y2, x3, y3, x4, y4] = points;
      delete options.strokeLineDash;
      return [generator.polygon(
          [[x, y], [x2, y2], [x3, y3], [x4, y4], [x, y]], {
            ...options,
            fill: arrowhead === 'diamond_outline' ?
              background : element.strokeColor,
            fillStyle: 'solid',
            roughness: Math.min(1, options.roughness || 0),
          })];
    }
    case 'crowfoot_one':
      return crowfootOne(points);
    default: {
      const [x2, y2, x3, y3, x4, y4] = points;
      if (element.strokeStyle === 'dotted') {
        options.strokeLineDash = [1.5, 6 + element.strokeWidth - 1 - 1];
      } else {
        delete options.strokeLineDash;
      }
      options.roughness = Math.min(1, options.roughness || 0);
      return [
        generator.line(x3, y3, x2, y2, options),
        generator.line(x4, y4, x2, y2, options),
        ...(arrowhead === 'crowfoot_one_or_many' ?
          crowfootOne(getArrowheadPoints(element, shape, position,
              'crowfoot_one')) : []),
      ];
    }
  }
}

const isHorizontal = (p, o) => {
  const [x, y] = [p[0] - o[0], p[1] - o[1]];
  return x > Math.abs(y) || x <= -Math.abs(y);
};

/**
 * The path of an elbow arrow, with rounded corners.
 * @param {Array<Array<number>>} points - The arrow's points.
 * @param {number} radius - The corner radius.
 * @return {string} SVG path data.
 */
function elbowArrowPath(points, radius) {
  const sub = [];
  for (let i = 1; i < points.length - 1; i += 1) {
    const prev = points[i - 1];
    const next = points[i + 1];
    const point = points[i];
    const corner = Math.min(radius,
        Math.hypot(next[0] - point[0], next[1] - point[1]) / 2,
        Math.hypot(prev[0] - point[0], prev[1] - point[1]) / 2);
    const toward = (other, horizontal) => {
      if (horizontal) {
        return other[0] < point[0] ?
          [point[0] - corner, point[1]] : [point[0] + corner, point[1]];
      }
      return other[1] < point[1] ?
        [point[0], point[1] - corner] : [point[0], point[1] + corner];
    };
    sub.push(toward(prev, isHorizontal(point, prev)), point,
        toward(next, isHorizontal(next, point)));
  }
  const d = [`M ${points[0][0]} ${points[0][1]}`];
  for (let i = 0; i < sub.length; i += 3) {
    d.push(`L ${sub[i][0]} ${sub[i][1]}`);
    d.push(`Q ${sub[i + 1][0]} ${sub[i + 1][1]}, ` +
      `${sub[i + 2][0]} ${sub[i + 2][1]}`);
  }
  d.push(`L ${points[points.length - 1][0]} ${points[points.length - 1][1]}`);
  return d.join(' ');
}

/**
 * The roughjs drawables of an element, in its own coordinates.
 * @param {Object} element - The element.
 * @param {string} background - The canvas background colour.
 * @return {Object|Array<Object>|null} A drawable, a list of them (lines and
 * arrows, outline first), or null.
 */
export function generateElementShape(element, background = '#ffffff') {
  switch (element.type) {
    case 'rectangle': {
      if (element.roundness) {
        const w = element.width;
        const h = element.height;
        const r = getCornerRadius(Math.min(w, h), element);
        return generator.path(
            `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} ` +
            `Q ${w} ${h}, ${w - r} ${h} L ${r} ${h} Q 0 ${h}, 0 ${h - r} ` +
            `L 0 ${r} Q 0 0, ${r} 0`,
            generateRoughOptions(element, true));
      }
      return generator.rectangle(0, 0, element.width, element.height,
          generateRoughOptions(element, false));
    }
    case 'diamond': {
      const [topX, topY, rightX, rightY, bottomX, bottomY, leftX, leftY] =
        getDiamondPoints(element);
      if (element.roundness) {
        const v = getCornerRadius(Math.abs(topX - leftX), element);
        const h = getCornerRadius(Math.abs(rightY - topY), element);
        return generator.path(
            `M ${topX + v} ${topY + h} L ${rightX - v} ${rightY - h} ` +
            `C ${rightX} ${rightY}, ${rightX} ${rightY}, ` +
            `${rightX - v} ${rightY + h} ` +
            `L ${bottomX + v} ${bottomY - h} ` +
            `C ${bottomX} ${bottomY}, ${bottomX} ${bottomY}, ` +
            `${bottomX - v} ${bottomY - h} ` +
            `L ${leftX + v} ${leftY + h} ` +
            `C ${leftX} ${leftY}, ${leftX} ${leftY}, ` +
            `${leftX + v} ${leftY - h} ` +
            `L ${topX - v} ${topY + h} ` +
            `C ${topX} ${topY}, ${topX} ${topY}, ${topX + v} ${topY + h}`,
            generateRoughOptions(element, true));
      }
      return generator.polygon(
          [[topX, topY], [rightX, rightY], [bottomX, bottomY],
            [leftX, leftY]],
          generateRoughOptions(element));
    }
    case 'ellipse':
      return generator.ellipse(element.width / 2, element.height / 2,
          element.width, element.height, generateRoughOptions(element));
    case 'line':
    case 'arrow': {
      const options = generateRoughOptions(element);
      const points = element.points.length ? element.points : [[0, 0]];
      let shape;
      if (element.elbowed) {
        shape = points.every(([x, y]) => Math.abs(x) <= 1e6 &&
          Math.abs(y) <= 1e6) ?
          [generator.path(elbowArrowPath(points, 16),
              generateRoughOptions(element, true))] : [];
      } else if (!element.roundness) {
        shape = [options.fill ?
          generator.polygon(points, options) :
          generator.linearPath(points, options)];
      } else {
        shape = [generator.curve(points, options)];
      }
      if (element.type === 'arrow') {
        const {startArrowhead = null, endArrowhead = 'arrow'} = element;
        if (startArrowhead !== null) {
          shape.push(...getArrowheadShapes(element, shape, 'start',
              startArrowhead, options, background));
        }
        if (endArrowhead !== null) {
          shape.push(...getArrowheadShapes(element, shape, 'end',
              endArrowhead, options, background));
        }
      }
      return shape;
    }
    case 'freedraw':
      if (isPathALoop(element.points)) {
        return generator.curve(simplify(element.points, 0.75), {
          ...generateRoughOptions(element),
          stroke: 'none',
        });
      }
      return null;
    default:
      return null;
  }
}

const bezierAt = (t, p0, p1, p2, p3) => {
  const u = 1 - t;
  return u * u * u * p0 + 3 * u * u * t * p1 + 3 * u * t * t * p2 +
    t * t * t * p3;
};

/**
 * The extreme values of one coordinate of a cubic bezier.
 * @param {Array<number>} p - The four control values.
 * @return {Array<number>} min and max.
 */
function bezierRange(p) {
  const [p0, p1, p2, p3] = p;
  const i = p1 - p0;
  const j = p2 - p1;
  const k = p3 - p2;
  const a = 3 * i - 6 * j + 3 * k;
  const b = 6 * j - 6 * i;
  const c = 3 * i;
  const values = [p0, p3];
  const disc = b * b - 4 * a * c;
  if (disc >= 0) {
    const ts = a === 0 ? [-c / b] :
      [(-b + Math.sqrt(disc)) / (2 * a), (-b - Math.sqrt(disc)) / (2 * a)];
    ts.filter((t) => t >= 0 && t <= 1)
        .forEach((t) => values.push(bezierAt(t, p0, p1, p2, p3)));
  }
  return [Math.min(...values), Math.max(...values)];
}

/**
 * The box of an element as Excalidraw computes it to rotate the element
 * about its centre.
 * @param {Object} element - The element.
 * @return {Array<number>} x1, y1, x2 and y2 in scene coordinates.
 */
export function getElementAbsoluteCoords(element) {
  const fromPoints = () => {
    const xs = element.points.map((p) => p[0]);
    const ys = element.points.map((p) => p[1]);
    return [Math.min(...xs) + element.x, Math.min(...ys) + element.y,
      Math.max(...xs) + element.x, Math.max(...ys) + element.y];
  };
  if (element.type === 'freedraw') return fromPoints();
  if (isLinear(element)) {
    if (element.points.length < 2) return fromPoints();
    const shape = generateElementShape(element);
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    let current = [0, 0];
    for (const {op, data} of getCurvePathOps(shape[0])) {
      if (op === 'move') {
        current = [data[0], data[1]];
      } else if (op === 'bcurveTo') {
        const [x1, x2] = bezierRange([current[0], data[0], data[2], data[4]]);
        const [y1, y2] = bezierRange([current[1], data[1], data[3], data[5]]);
        minX = Math.min(minX, x1);
        maxX = Math.max(maxX, x2);
        minY = Math.min(minY, y1);
        maxY = Math.max(maxY, y2);
        current = [data[4], data[5]];
      }
    }
    if (minX === Infinity) return fromPoints();
    return [minX + element.x, minY + element.y,
      maxX + element.x, maxY + element.y];
  }
  return [element.x, element.y,
    element.x + element.width, element.y + element.height];
}

/**
 * Where the label of an arrow or line goes: the middle point, or the middle
 * of the middle segment (straight; Excalidraw follows the curve of a curved
 * arrow with more than two points, which this does not).
 * @param {Object} element - The arrow.
 * @param {Object} text - Its label.
 * @return {{x: number, y: number}} The label's top left corner.
 */
export function getBoundTextPosition(element, text) {
  const [x1, y1, x2, y2] = getElementAbsoluteCoords(element);
  const centre = [(x1 + x2) / 2, (y1 + y2) / 2];
  const global = (p) => rotate([element.x + p[0], element.y + p[1]], centre,
      element.angle || 0);
  const {points} = element;
  let mid;
  if (points.length % 2 === 1) {
    mid = global(points[Math.floor(points.length / 2)]);
  } else {
    const index = points.length / 2 - 1;
    const a = global(points[index]);
    const b = global(points[index + 1]);
    mid = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  }
  return {x: mid[0] - text.width / 2, y: mid[1] - text.height / 2};
}
