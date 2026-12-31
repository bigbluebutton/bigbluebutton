// How the points of a stroke travel while it is being drawn. Each segment has its points in one
// list, x, y, z, x, y, z..., in whole hundredths, which is the precision tldraw draws with.
// bbb-graphql-middleware (liveStrokeStream.go) applies the same updates for late joiners.
const POINT_SIZE = 3;
const SCALE = 100;

const encodeSegments = (segments) => segments.map(({ type, points }) => ({
  type,
  points: points.flatMap(({ x, y, z = 0.5 }) => [x, y, z].map((n) => Math.round(n * SCALE))),
}));

const decodeSegments = (segments) => segments.map(({ type, points }) => ({
  type,
  points: Array.from({ length: points.length / POINT_SIZE }, (_, i) => {
    const [x, y, z] = points.slice(i * POINT_SIZE, (i + 1) * POINT_SIZE).map((n) => n / SCALE);
    return { x, y, z };
  }),
}));

const firstDifference = (a, b) => {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i += 1) {
    if (a[i] !== b[i]) return Math.floor(i / POINT_SIZE);
  }
  return length / POINT_SIZE;
};

const isBefore = ([segmentA, pointA], [segmentB, pointB]) => (
  segmentA < segmentB || (segmentA === segmentB && pointA < pointB)
);

/** Where `next` stops being the same as `previous`: [segment, point], or null if it never does. */
const findChange = (previous, next) => {
  const index = next.findIndex((segment, i) => (
    !previous[i]
    || previous[i].type !== segment.type
    || previous[i].points.length !== segment.points.length
    || previous[i].points.some((value, j) => value !== segment.points[j])
  ));
  if (index === -1) return previous.length > next.length ? [next.length, 0] : null;
  if (!previous[index] || previous[index].type !== next[index].type) return [index, 0];
  return [index, firstDifference(previous[index].points, next[index].points)];
};

const segmentsFrom = (segments, [segment, point]) => segments.slice(segment).map((item, i) => (
  i === 0 ? { ...item, points: item.points.slice(point * POINT_SIZE) } : item
));

/** Keeps what `segments` has before `from` and replaces the rest with `tail`. */
const replaceFrom = (segments, [segment, point], tail) => {
  const kept = segments.slice(0, segment);
  if (point === 0 || tail.length === 0) return [...kept, ...tail];
  const [first, ...others] = tail;
  const points = [...segments[segment].points.slice(0, point * POINT_SIZE), ...first.points];
  return [...kept, { type: first.type, points }, ...others];
};

export {
  encodeSegments, decodeSegments, findChange, isBefore, segmentsFrom, replaceFrom,
};
