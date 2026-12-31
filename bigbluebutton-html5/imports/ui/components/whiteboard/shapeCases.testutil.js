import * as fc from 'fast-check';

// Random shapes of every type the server allows, as the whiteboard sends them.
const num = fc.integer({ min: -2000, max: 2000 }).map((n) => n / 4);
const text = fc.string({ maxLength: 8 });
const color = fc.constantFrom('black', 'blue', 'red');
const style = { color, dash: fc.constantFrom('draw', 'solid'), size: fc.constantFrom('s', 'm') };
const point = fc.record({ x: num, y: num, z: fc.constantFrom(0.5, 0.75) });
const segments = fc.array(fc.record({
  type: fc.constantFrom('free', 'straight'),
  points: fc.array(point, { minLength: 1, maxLength: 4 }),
}), { maxLength: 4 });
const stroke = {
  ...style, segments, isComplete: fc.boolean(), isPen: fc.boolean(),
};
const terminal = fc.oneof(
  fc.record({ type: fc.constant('point'), x: num, y: num }),
  fc.record({
    type: fc.constant('binding'),
    boundShapeId: fc.constantFrom('shape:a', 'shape:b'),
    normalizedAnchor: fc.record({ x: num, y: num }),
    isExact: fc.boolean(),
    isPrecise: fc.boolean(),
  }),
);
const handle = fc.record({
  id: text, type: fc.constantFrom('vertex', 'create'), index: text, x: num, y: num,
});
const answers = fc.array(
  fc.record({ id: fc.nat(9), key: text, numVotes: fc.nat(30) }),
  { maxLength: 4 },
);

const propsByType = {
  draw: fc.record({ ...stroke, fill: color, isClosed: fc.boolean() }),
  highlight: fc.record(stroke),
  geo: fc.record({
    ...style, geo: fc.constantFrom('rectangle', 'star'), w: num, h: num, text, url: fc.constantFrom('', 'https://a.example'),
  }),
  arrow: fc.record({
    ...style, start: terminal, end: terminal, bend: num, text,
  }),
  line: fc.record({
    ...style, handles: fc.dictionary(fc.constantFrom('start', 'end', 'a1', 'a1V'), handle),
  }),
  text: fc.record({
    color, text, w: num, autoSize: fc.boolean(),
  }),
  note: fc.record({ color, text, growY: num }),
  frame: fc.record({ w: num, h: num, name: text }),
  group: fc.constant({}),
  poll: fc.record({
    ...style, w: num, h: num, answers, question: text, numResponders: fc.option(fc.nat(9)),
  }),
};

const meta = fc.record({
  createdBy: fc.constant('w_author'),
  updatedBy: fc.constantFrom('w_author', 'w_moderator'),
  presentationId: fc.constant('pres'),
  version: fc.nat(99),
  // optional, like the ones a plugin may add
  extra: fc.dictionary(fc.constantFrom('a', 'b'), fc.option(num)),
}, { requiredKeys: ['createdBy', 'presentationId'] });

const shapeOf = (type) => fc.record({
  id: fc.constant('shape:x'),
  typeName: fc.constant('shape'),
  type: fc.constant(type),
  x: num,
  y: num,
  rotation: num,
  opacity: fc.constantFrom(1, 0.5),
  index: text,
  parentId: fc.constantFrom('page:1', 'shape:group'),
  isLocked: fc.boolean(),
  isModerator: fc.boolean(),
  meta,
  props: propsByType[type],
});

// `count` versions of one shape: some unrelated, some that change a single prop.
const versions = (count) => fc.constantFrom(...Object.keys(propsByType)).chain((type) => (
  fc.array(fc.tuple(shapeOf(type), fc.boolean()), { minLength: count, maxLength: count })
    .map((drawn) => drawn.reduce((list, [shape, isSmallChange]) => {
      const previous = list[list.length - 1];
      const [key] = Object.keys(shape.props);
      const changedProp = key ? { [key]: shape.props[key] } : {};
      list.push(previous && isSmallChange
        ? { ...previous, x: shape.x, props: { ...previous.props, ...changedProp } }
        : shape);
      return list;
    }, []))
))
  .map((list) => JSON.parse(JSON.stringify(list)));

export { propsByType, versions };
