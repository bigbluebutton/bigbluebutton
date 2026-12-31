import {
  afterEach, beforeEach, describe, expect, it, vi,
} from 'vitest';
import LiveStrokeViewer from './viewer';

vi.mock('/imports/startup/client/logger', () => ({ default: { warn: vi.fn() } }));

const PAGE = '3f2b8c1e-5d4a-4f6b-9c7d-0e1a2b3c4d5e';
const segment = (...points) => ({ type: 'free', points });
const shape = {
  type: 'draw', x: 1, y: 2, rotation: 0, index: 'a1', opacity: 1, props: { color: 'red', size: 'm' },
};
const first = (id = 'shape:a', rev = 1) => ({
  id, rev, base: 0, shape, segments: [segment(0, 0, 50)],
});
const more = (id = 'shape:a', rev = 2) => ({
  id, rev, base: rev - 1, from: [0, 1], segments: [segment(100, 100, 50)],
});
const saved = (id = 'shape:a') => ({
  id, type: 'draw', isModerator: true, meta: {}, props: { segments: [{ points: [1] }] },
});

describe('LiveStrokeViewer', () => {
  let records;
  let viewer;
  const receive = (stroke, { userId = 'w_a', pageId = PAGE } = {}) => {
    viewer.receive({ pageId, userId, stroke });
    vi.advanceTimersByTime(20);
  };
  const pointsOf = (id) => records.get(id)?.props.segments[0].points.length;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', (callback) => setTimeout(callback, 16));
    vi.stubGlobal('cancelAnimationFrame', clearTimeout);
    records = new Map([[`page:${PAGE}`, { id: `page:${PAGE}` }], ['shape:frame', { id: 'shape:frame', type: 'frame' }]]);
    const store = {
      get: (id) => records.get(id),
      has: (id) => records.has(id),
      put: (list) => list.forEach((record) => {
        if (record.props.color === 'invalid') throw new Error('invalid');
        records.set(record.id, record);
      }),
      remove: (ids) => ids.forEach((id) => records.delete(id)),
      mergeRemoteChanges: (change) => change(),
    };
    viewer = new LiveStrokeViewer(() => ({ store }), ({ isModerator, ...record }) => record);
    viewer.setPage(PAGE);
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

  it('shows a growing stroke that nobody can change', () => {
    receive(first());
    receive(more());
    expect(records.get('shape:a')).toMatchObject({
      parentId: `page:${PAGE}`, isLocked: true, meta: { isPreview: true, createdBy: 'w_a' },
    });
    expect(pointsOf('shape:a')).toBe(2);
  });

  it('ignores other pages, and forgets its previews when the page changes', () => {
    receive(first(), { pageId: '8a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d' });
    expect(records.has('shape:a')).toBe(false);
    receive(first());
    viewer.setPage('8a7b6c5d-4e3f-4a1b-8c9d-0e1f2a3b4c5d');
    expect(records.has('shape:a')).toBe(false);
  });

  it('gives way to the saved stroke, also when a message comes after it', () => {
    receive(first());
    const shapes = [saved()];
    expect(viewer.reconcile(shapes)).toEqual(shapes);
    records.set('shape:a', saved());
    receive(first());
    receive(more());
    receive({ id: 'shape:a', rev: 3, state: 'ended' });
    vi.advanceTimersByTime(60000);
    expect(records.get('shape:a')).toEqual(saved());
  });

  it('keeps an extension on screen while other shapes are updated', () => {
    const before = saved();
    viewer.reconcile([before]);
    receive({ ...first(), rev: 7 });
    expect(viewer.reconcile([before, saved('shape:b')]).map(({ id }) => id)).toEqual(['shape:b']);
    expect(viewer.reconcile([saved()])).toHaveLength(1);
  });

  it('puts the saved stroke back when its extension is cancelled or lost', () => {
    const { isModerator, ...record } = saved();
    viewer.reconcile([saved()]);
    receive({ ...first(), rev: 7 });
    receive({ id: 'shape:a', rev: 8, state: 'cancelled' });
    expect(records.get('shape:a')).toEqual(record);
    receive({ ...first(), rev: 9 });
    expect(records.get('shape:a').meta.isPreview).toBe(true);
    vi.advanceTimersByTime(8000);
    expect(records.get('shape:a')).toEqual(record);
  });

  it('removes a stroke whose author went silent, but not while they draw another', () => {
    receive(first());
    receive({ id: 'shape:a', rev: 2, state: 'ended' });
    receive(first('shape:b', 3));
    for (let rev = 4; rev < 14; rev += 1) {
      vi.advanceTimersByTime(2000);
      receive(more('shape:b', rev));
    }
    expect(records.has('shape:a')).toBe(true);
    vi.advanceTimersByTime(8000);
    expect(records.has('shape:b')).toBe(false);
    vi.advanceTimersByTime(4000);
    expect(records.has('shape:a')).toBe(false);
  });

  it('does not show what tldraw refuses, a missing frame or a shape of another type', () => {
    const invalid = { ...shape, props: { color: 'invalid', size: 'm' } };
    receive({ ...first(), shape: invalid });
    receive({ ...first('shape:b'), shape: { ...shape, parentId: 'shape:gone' } });
    receive(first('shape:frame'));
    expect([...records.keys()]).toEqual([`page:${PAGE}`, 'shape:frame']);
    expect(records.get('shape:frame').type).toBe('frame');
    receive({ ...first('shape:c'), shape: { ...shape, parentId: 'shape:frame' } });
    expect(records.get('shape:c').parentId).toBe('shape:frame');
  });

  it('forgets a stroke that was removed', () => {
    receive(first());
    viewer.removed(['shape:a']);
    records.delete('shape:a');
    receive(more());
    expect(records.has('shape:a')).toBe(false);
  });
});
