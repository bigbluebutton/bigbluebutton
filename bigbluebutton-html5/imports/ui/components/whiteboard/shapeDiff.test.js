import fs from 'fs';
import path from 'path';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  ABSENT, REMOVED_KEYS, diffShape, isMap,
} from './shapeDiff';
import { propsByType, versions } from './shapeCases.testutil';

// Shared with WhiteboardMergeSpec.scala and test_tldraw_shape_merge.rb, which apply the updates
// with the real merges. After changing the diff: WRITE_MERGE_CASES=1 npm run test:unit
const CASES = path.join(__dirname, '../../../../../akka-bbb-apps/src/test/resources/whiteboard-merge-cases.json');

const deepMerge = (before, update) => {
  if (!isMap(before) || !isMap(update)) return update;
  const merged = { ...before };
  Object.keys(update).forEach((key) => {
    merged[key] = key in before ? deepMerge(before[key], update[key]) : update[key];
  });
  return merged;
};
const without = (map, [key, ...rest]) => {
  if (!isMap(map) || !(key in map)) return map;
  const { [key]: value, ...others } = map;
  return rest.length ? { ...map, [key]: without(value, rest) } : others;
};
const merge = (before, { [REMOVED_KEYS]: removed = [], ...update }) => (
  removed.reduce(without, deepMerge(before, update))
);

describe('diffShape', () => {
  it('gives the server the new shape, for every type', async () => {
    await fc.assert(fc.property(versions(2), ([before, after]) => {
      const update = diffShape([before], after);
      expect(update ? merge(before, update) : before).toEqual(after);
    }), { numRuns: 5000 });
  });

  it('gives the new shape whichever version the server holds', async () => {
    await fc.assert(fc.property(versions(4), ([a, b, c, after]) => {
      const update = diffShape([a, b, c], after);
      [a, b, c].forEach((base) => {
        expect(update ? merge(base, update) : base).toEqual(after);
      });
    }), { numRuns: 3000 });
  });

  it('sends the whole shape when the server may not have it', async () => {
    await fc.assert(fc.property(versions(2), ([before, after]) => {
      const { [REMOVED_KEYS]: removed, ...set } = diffShape([before, ABSENT], after);
      expect(set).toEqual(after);
    }));
  });

  it('sends a changed array whole, and leaves out what did not change', () => {
    const segment = (x) => ({ type: 'free', points: [{ x, y: 0 }] });
    const before = { id: 'shape:x', x: 0, props: { color: 'red', segments: [segment(1)] } };
    const extended = { ...before, props: { ...before.props, segments: [segment(1), segment(2)] } };
    expect(diffShape([before], extended)).toEqual({
      id: 'shape:x', props: { segments: [segment(1), segment(2)] },
    });
    expect(diffShape([before], { ...before, x: 5 })).toEqual({ id: 'shape:x', x: 5 });
    expect(diffShape([before], before)).toBeNull();
  });

  it('never asks to remove what the server owns', () => {
    const before = {
      id: 'shape:x', extra: 1, meta: { createdBy: 'w', synced: true, a: 1 }, props: {},
    };
    expect(diffShape([before], { id: 'shape:x', meta: {}, props: {} })).toEqual({
      id: 'shape:x', [REMOVED_KEYS]: [['meta', 'a']],
    });
  });

  it('matches the cases the Scala and Ruby merges are tested with', async () => {
    if (process.env.WRITE_MERGE_CASES) {
      const count = Number(process.env.MERGE_CASES || 120);
      const cases = (await fc.sample(versions(2), { seed: 7, numRuns: count }))
        .map(([before, after]) => ({ before, update: diffShape([before], after), after }))
        .filter(({ update }) => update);
      fs.writeFileSync(process.env.MERGE_CASES_FILE || CASES, `${JSON.stringify(cases)}\n`);
    }
    const cases = JSON.parse(fs.readFileSync(CASES, 'utf8'));
    const types = new Set(cases.map(({ after }) => after.type));
    expect(types).toEqual(new Set(Object.keys(propsByType)));
    expect(cases.some(({ update }) => update[REMOVED_KEYS])).toBe(true);
    cases.forEach(({ before, update, after }) => {
      expect(diffShape([before], after)).toEqual(update);
      expect(merge(before, update)).toEqual(after);
    });
  });
});
