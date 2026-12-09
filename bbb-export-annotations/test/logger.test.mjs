import assert from 'node:assert/strict';
import test, {mock} from 'node:test';
import Logger from '../lib/utils/logger.js';

test('prints warnings at the default log level', (context) => {
  mock.method(console, 'log', () => {});
  context.after(() => mock.restoreAll());
  new Logger('test').warn('image omitted');
  assert.equal(console.log.mock.callCount(), 1);
  assert.equal(console.log.mock.calls[0].arguments[1], 'WARN\t');
});
