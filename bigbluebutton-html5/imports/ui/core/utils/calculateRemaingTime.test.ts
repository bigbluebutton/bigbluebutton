import assert from 'node:assert/strict';
import test from 'node:test';
import { breakoutDurationProblem } from './calculateRemaingTime.ts';

const MINUTES = 60;

test('15 minute rooms are blocked when the meeting has 10 minutes left', () => {
  assert.equal(breakoutDurationProblem(15 * MINUTES, 10 * MINUTES), 'exceedsMeeting');
});

test('5 minute rooms are allowed when the meeting has 10 minutes left', () => {
  assert.equal(breakoutDurationProblem(5 * MINUTES, 10 * MINUTES), null);
});

test('a meeting with no duration does not treat 15 minute rooms as too long', () => {
  assert.equal(breakoutDurationProblem(15 * MINUTES, 0), null);
});

test('rooms under 5 minutes are blocked in a meeting with no duration', () => {
  assert.equal(breakoutDurationProblem(4 * MINUTES, 0), 'belowMinimum');
});

test('a room that would end exactly when the meeting ends is blocked', () => {
  assert.equal(breakoutDurationProblem(10 * MINUTES, 10 * MINUTES), 'exceedsMeeting');
});

test('a shorter room is allowed when the meeting itself has under 5 minutes left', () => {
  assert.equal(breakoutDurationProblem(3 * MINUTES, 4 * MINUTES), null);
});
