import assert from 'node:assert/strict';
import test from 'node:test';
import { connectionAliveTraceLog } from './traceLog.ts';

test('a ping reads the presenter flag at send time', () => {
  const presenter = { current: true };
  const whilePresenter = connectionAliveTraceLog(
    () => presenter.current,
    new Date('2026-12-16T21:03:19.679Z'),
  );
  presenter.current = false;
  const afterHandingOff = connectionAliveTraceLog(
    () => presenter.current,
    new Date('2026-12-16T21:03:29.682Z'),
  );

  assert.equal(whilePresenter, 'traceLog@client|2026-12-16T21:03:19.679Z');
  assert.equal(afterHandingOff, '');
});
