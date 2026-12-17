import assert from 'node:assert/strict';
import test from 'node:test';
import { sortPresentationsByName } from './sortPresentations.ts';

test('lists uploaded presentations from A to Z, including the current one', () => {
  const sorted = sortPresentationsByName([
    { presentationId: '3', name: 'c.txt', current: false },
    { presentationId: '1', name: 'MH_Full.pdf', current: true },
    { presentationId: '2', name: 'a.txt', current: false },
    { presentationId: '4', name: 'b.txt', current: false },
    { presentationId: '5', name: 'MH_Empty.pdf', current: false },
  ]);

  assert.deepEqual(sorted.map((presentation) => presentation.name), [
    'a.txt',
    'b.txt',
    'c.txt',
    'MH_Empty.pdf',
    'MH_Full.pdf',
  ]);
});
