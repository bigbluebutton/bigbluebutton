import { test } from 'node:test';
import assert from 'node:assert';
import buildRedisMessage from './meetingLayoutSetTilesPerPage';
import { ValidationError } from '../types/ValidationError';

const rejects = (fn: () => void, status: number) => {
  assert.throws(fn, (err: unknown) => {
    assert.ok(err instanceof ValidationError, `expected ValidationError, got ${err}`);
    assert.strictEqual(err.status, status);
    return true;
  });
};

const MODERATOR = {
  'x-hasura-meetingid': 'meeting-1',
  'x-hasura-userid': 'w_abcdefghijkl',
  'x-hasura-moderatorinmeeting': 'meeting-1',
  'x-hasura-presenterinmeeting': '',
};

const VIEWER = { ...MODERATOR, 'x-hasura-moderatorinmeeting': '' };

test('meetingLayoutSetTilesPerPage builds the expected redis message', () => {
  const msg = buildRedisMessage(MODERATOR, { tilesPerPage: 4 });

  assert.strictEqual(msg.eventName, 'SetTilesPerPageReqMsg');
  assert.deepStrictEqual(msg.header, {
    name: 'SetTilesPerPageReqMsg',
    meetingId: 'meeting-1',
    userId: 'w_abcdefghijkl',
  });
  assert.deepStrictEqual(msg.body, { tilesPerPage: 4 });
});

test('meetingLayoutSetTilesPerPage rejects a size below 1 or not an integer', () => {
  rejects(() => buildRedisMessage(MODERATOR, { tilesPerPage: 0 }), 400);
  rejects(() => buildRedisMessage(MODERATOR, { tilesPerPage: -3 }), 400);
  rejects(() => buildRedisMessage(MODERATOR, { tilesPerPage: 2.5 }), 400);
  rejects(() => buildRedisMessage(MODERATOR, {}), 400);
});

test('meetingLayoutSetTilesPerPage rejects users who are neither moderator nor presenter', () => {
  rejects(() => buildRedisMessage(VIEWER, { tilesPerPage: 4 }), 403);
  assert.doesNotThrow(() => buildRedisMessage({ ...VIEWER, 'x-hasura-presenterinmeeting': 'meeting-1' }, { tilesPerPage: 4 }));
});
