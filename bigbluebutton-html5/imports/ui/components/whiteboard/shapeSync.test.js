import * as fc from 'fast-check';
import {
  beforeEach, describe, expect, it, vi,
} from 'vitest';
import ShapeSync from './shapeSync';
import AnnotationsQueue from './annotationsQueue';

const shape = (x, props = {}) => ({
  id: 'shape:a', type: 'geo', x, meta: { createdBy: 'w' }, props: { w: 1, ...props },
});

describe('ShapeSync', () => {
  let sync;
  beforeEach(() => { sync = new ShapeSync(); });

  it('sends a new shape whole, and only the changes once it is confirmed', () => {
    expect(sync.prepare(shape(1))).toEqual(shape(1));
    sync.confirm('shape:a', { ...shape(1), meta: { createdBy: 'w', synced: true } }, 1);
    expect(sync.prepare(shape(2))).toEqual({ id: 'shape:a', x: 2 });
  });

  it('sends a value that went back while the change was on its way', () => {
    sync.confirm('shape:a', shape(1), 1);
    sync.prepare(shape(2));
    // the server may hold 1 or 2 by now
    expect(sync.prepare(shape(1))).toEqual({ id: 'shape:a', x: 1 });
  });

  it('ignores a page query answered with an older version', () => {
    sync.confirm('shape:a', shape(2), 20);
    sync.confirm('shape:a', shape(1), 10);
    expect(sync.prepare(shape(1))).toEqual({ id: 'shape:a', x: 1 });
  });

  it('sends the whole shape again after a deletion that is undone', () => {
    sync.confirm('shape:a', shape(1), 1);
    sync.deleted('shape:a');
    expect(sync.prepare(shape(1))).toEqual(shape(1)); // undone before the deletion is confirmed
    sync.deleted('shape:a');
    sync.confirm('shape:a', null, 2); // the first deletion
    sync.confirm('shape:a', shape(1), 3); // what undoing it restored
    expect(sync.prepare(shape(1))).toEqual(shape(1)); // the second one is still on its way
  });

  it('falls back to whole shapes when nothing is confirmed for long', () => {
    sync.confirm('shape:a', shape(0), 1);
    for (let x = 1; x < 60; x += 1) sync.prepare(shape(x));
    expect(sync.prepare(shape(99))).toEqual(shape(99));
    sync.confirm('shape:a', shape(99), 2);
    expect(sync.prepare(shape(1))).toEqual({ id: 'shape:a', x: 1 });
  });
});

describe('AnnotationsQueue', () => {
  // The first request fails after 100 ms; `during` runs while it is under way.
  const sendAndFail = async (during) => {
    vi.useFakeTimers();
    const sync = new ShapeSync();
    const queue = new AnnotationsQueue(sync);
    const sent = [];
    const submit = async (updates) => {
      sent.push(updates.map(({ annotationInfo }) => annotationInfo));
      await new Promise((resolve) => { setTimeout(resolve, 100); });
      return sent.length > 1;
    };
    const add = (record) => queue.add({ id: record.id, annotationInfo: record }, submit);
    const remove = (id) => { queue.remove(id); sync.deleted(id); };
    add(shape(1));
    add({ ...shape(1), id: 'shape:b' });
    await vi.advanceTimersByTimeAsync(70);
    expect(sent).toHaveLength(1);
    during({ add, remove });
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    return sent.slice(1).flat();
  };

  it('does not bring back a shape deleted while its request was failing', async () => {
    const retried = await sendAndFail(({ remove }) => remove('shape:a'));
    expect(retried).toEqual([{ ...shape(1), id: 'shape:b' }]);
  });

  it('sends a shape whose deletion was undone while its request was failing', async () => {
    const retried = await sendAndFail(({ add, remove }) => {
      remove('shape:a');
      add(shape(2));
    });
    expect(retried).toContainEqual(shape(2));
  });

  it('leaves the server with the last version, whatever fails or is delayed', async () => {
    vi.useFakeTimers();
    const step = fc.record({
      x: fc.nat(3),
      w: fc.option(fc.nat(3), { nil: undefined }),
      outcome: fc.constantFrom('ok', 'ok', 'lost', 'arrived but failed'),
      wait: fc.constantFrom(0, 40, 400, 1500),
      echo: fc.boolean(),
      latency: fc.constantFrom(0, 100, 900),
    });
    await fc.assert(fc.property(fc.array(step, { minLength: 1, maxLength: 12 }), async (steps) => {
      const sync = new ShapeSync();
      const queue = new AnnotationsQueue(sync);
      const requests = [...steps];
      const echoes = [];
      let server = null;
      let clock = 0;
      const submit = async ([{ annotationInfo }]) => {
        const { outcome, latency } = requests.shift() || { outcome: 'ok', latency: 0 };
        await new Promise((resolve) => { setTimeout(resolve, latency); });
        if (outcome !== 'lost') {
          const { removedKeys = [], ...update } = annotationInfo;
          if (server || update.type) {
            const props = { ...server?.props, ...update.props };
            removedKeys.forEach(([, key]) => delete props[key]);
            server = { ...server, ...update, props };
            clock += 1;
            echoes.push([server, clock]);
          }
        }
        if (outcome === 'arrived but failed') throw new Error('timeout');
        return outcome === 'ok';
      };
      const toShape = ({ x, w }) => ({
        id: 'shape:a', type: 'geo', x, meta: {}, props: { h: 1, ...(w !== undefined && { w }) },
      });
      for (let i = 0; i < steps.length; i += 1) {
        const { wait, echo } = steps[i];
        queue.add({ id: 'shape:a', annotationInfo: toShape(steps[i]) }, submit);
        // eslint-disable-next-line no-await-in-loop
        await vi.advanceTimersByTimeAsync(wait);
        if (echo && echoes.length) sync.confirm('shape:a', ...echoes.shift());
      }
      await vi.advanceTimersByTimeAsync(60000);
      expect(server).toEqual({ ...toShape(steps[steps.length - 1]) });
    }), { numRuns: 1500 });
    vi.useRealTimers();
  });
});
