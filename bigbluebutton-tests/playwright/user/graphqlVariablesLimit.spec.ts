/* eslint-disable no-underscore-dangle */
import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { graphql, readRows } from '../core/graphql';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from './multiusers';

// The server accepts at most 10,000 bytes of encoded variables with a query or a subscription, and
// refuses the operation before it reaches the database. Mutations are not limited, as the
// whiteboard sends large batches of annotations. The operations go over the page's own GraphQL
// websocket, as a client that does not use the user interface would send them.

const USERS = 'subscription Users($where: user_bool_exp!) { user(where: $where) { userId name } }';
const USERS_QUERY = 'query UsersQuery($where: user_bool_exp!) { user(where: $where) { userId name } }';
const VARIABLES_LIMIT_ERROR = /variables length \d+ and the max allowed is 10000/;

// A user search filter whose variables encode to exactly `length` bytes.
function searchVariablesOfLength(length: number) {
  const terms: { name: { _ilike: string } }[] = [];
  const encodedLength = () => JSON.stringify({ where: { _and: terms } }).length;
  while (encodedLength() < length - 64) terms.push({ name: { _ilike: `%term${terms.length}%` } });
  terms.push({ name: { _ilike: '%%' } });
  terms[terms.length - 1].name._ilike = `%${'x'.repeat(length - encodedLength())}%`;
  const variables = { where: { _and: terms } };
  expect(JSON.stringify(variables).length, 'the fixture should have the requested size').toBe(length);
  return variables;
}

function errorMessages(errors: unknown): string {
  return JSON.stringify(errors ?? '');
}

type Shape = Record<string, unknown>;

// Draw strokes shaped like the ones the whiteboard sends again when it reconnects, about 107 KB in all.
function annotationBatch(pageId: string, pageNum: number, userId: string, run: string) {
  const points = Array.from({ length: 200 }, (_, i) => ({ x: 10 + i, y: 20 + (i % 40), z: 0.5 }));
  return Array.from({ length: 20 }, (_, i) => {
    const id = `shape:variables-${run}-${i}`;
    const annotationInfo: Shape = {
      id,
      typeName: 'shape',
      type: 'draw',
      x: 40 + 10 * i,
      y: 40,
      rotation: 0,
      index: `a${i + 1}`,
      parentId: `page:${pageNum}`,
      isLocked: false,
      opacity: 1,
      props: {
        segments: [{ type: 'free', points }],
        color: 'black',
        fill: 'none',
        dash: 'draw',
        size: 'm',
        isComplete: true,
        isClosed: false,
        isPen: false,
        scale: 1,
      },
      meta: {},
    };
    return { id, annotationInfo, wbId: pageId, userId };
  });
}

test.describe('GraphQL variables limit', { tag: '@ci' }, () => {
  test('refuses a subscription or a query with variables over the limit', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;

    for (const length of [32000, 20000]) {
      const { data, errors } = await graphql(modPage, USERS, searchVariablesOfLength(length));
      expect(errorMessages(errors), `a ${length}-byte subscription should be refused`).toMatch(VARIABLES_LIMIT_ERROR);
      expect(data, `a ${length}-byte subscription should return no rows`).toBeUndefined();
    }

    const { data, errors } = await graphql(modPage, USERS_QUERY, searchVariablesOfLength(20000));
    expect(errorMessages(errors), 'a 20000-byte query should be refused').toMatch(VARIABLES_LIMIT_ERROR);
    expect(data, 'a 20000-byte query should return no rows').toBeUndefined();
  });

  test('answers a subscription with variables under the limit', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;

    const { data, errors } = await graphql(modPage, USERS, searchVariablesOfLength(9990));
    expect(errors, 'a 9990-byte subscription should not be refused').toBeUndefined();
    expect(data?.user, 'a 9990-byte subscription should be answered').toEqual([]);

    const rows = await readRows<{ name: string }>(modPage, 'subscription { user { name } }', 'user');
    expect(
      rows.map(({ name }) => name),
      'the server should keep answering',
    ).toContain('Moderator');
  });

  test('accepts a large batch of whiteboard annotations', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initModPage(page, { testInfo });
    const { modPage } = users;
    await modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);

    const [{ userId }] = await readRows<{ userId: string }>(
      modPage,
      'subscription { user_current { userId } }',
      'user_current',
    );
    const [{ pageId, num }] = await readRows<{ pageId: string; num: number }>(
      modPage,
      'subscription { pres_page(where: {isCurrentPage: {_eq: true}}) { pageId num } }',
      'pres_page',
    );
    const run = Math.random().toString(36).slice(2, 8);
    const variables = { pageId, annotations: annotationBatch(pageId, num, userId, run) };
    const size = JSON.stringify(variables).length;
    expect(size, 'the batch should be about 107 KB').toBeGreaterThan(100_000);
    expect(size, 'the batch should be about 107 KB').toBeLessThan(115_000);

    const { data, errors } = await graphql(
      modPage,
      'mutation Submit($pageId: String!, $annotations: json!) { presAnnotationSubmit(pageId: $pageId, annotations: $annotations) }',
      variables,
    );
    expect(errors, 'the annotation batch should not be refused').toBeUndefined();
    expect(data?.presAnnotationSubmit, 'the annotation batch should be accepted').toBe(true);

    await expect
      .poll(
        async () =>
          (
            await readRows<{ annotationId: string }>(
              modPage,
              `subscription { pres_annotation_curr(where: {annotationId: {_like: "shape:variables-${run}-%"}}) { annotationId } }`,
              'pres_annotation_curr',
            )
          ).length,
        { message: 'every annotation of the batch should be stored', timeout: ELEMENT_WAIT_LONGER_TIME },
      )
      .toBe(20);
  });
});
