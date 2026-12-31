import { describe, expect, it } from 'vitest';
import StreamBuffer from './streamBuffer';

const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((annotationId) => ({ annotationId }));

describe('StreamBuffer', () => {
  it('keeps a batch that is followed by another before a render', () => {
    const buffer = new StreamBuffer();
    buffer.add([a]);
    expect(buffer.add([b, c])).toEqual([a, b, c]);
  });

  it('hands rows on once', () => {
    const buffer = new StreamBuffer();
    buffer.handedOn(buffer.add([a, b]));
    expect(buffer.add([c])).toEqual([c]);
  });

  it('keeps rows that arrive between a render and its effect', () => {
    const buffer = new StreamBuffer();
    const first = buffer.add([a]);
    const second = buffer.add([b]);
    buffer.handedOn(first);
    const third = buffer.add([c]);
    expect(third).toEqual([b, c]);
    buffer.handedOn(second);
    expect(buffer.add([d])).toEqual([c, d]);
  });
});
