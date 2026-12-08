/* eslint-disable no-underscore-dangle */
import { type BrowserContext, expect, type Page, type TestInfo, type WebSocket } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { UserListSearch } from './userListSearch';

// The user list search keeps at most 255 characters and sends each word once, whatever its case,
// as one condition of the filter the server runs. The filter is read from the messages the client
// sends on its GraphQL websocket.

const SEARCH_MAX_LENGTH = 255;

type SearchFilter = { _and?: { name: { _ilike: string } }[] };

function recordSearchFilters(webSocket: WebSocket, filters: SearchFilter[]) {
  webSocket.on('framesent', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('_ilike')) return;
    const where = JSON.parse(payload)?.payload?.variables?.where as SearchFilter | undefined;
    if (where?._and) filters.push(where);
  });
}

// The last filter sent with a condition containing `text`.
function lastFilterWith(filters: SearchFilter[], text: string) {
  return filters.filter((where) => where._and?.some(({ name }) => name._ilike.includes(text))).pop()?._and;
}

async function openSearch(userListSearch: UserListSearch, context: BrowserContext, page: Page, testInfo: TestInfo) {
  await userListSearch.initPages(page, testInfo);
  await userListSearch.initUserPage2(context, { testInfo });
  await userListSearch.modPage.waitAndClick(e.usersListSidebarButton);
}

test.describe('User search filter', { tag: '@ci' }, () => {
  test('keeps at most 255 typed characters in the search field', async ({ browser, context, page }, testInfo) => {
    const userListSearch = new UserListSearch(browser, context);
    await openSearch(userListSearch, context, page, testInfo);

    await userListSearch.modPage.page.locator(e.userListSearch).pressSequentially('a'.repeat(300));
    await expect(
      userListSearch.modPage.page.locator(e.userListSearch),
      'should stop the search text at 255 characters',
    ).toHaveValue('a'.repeat(SEARCH_MAX_LENGTH));
  });

  test('truncates the search and sends each word once', async ({ browser, context, page }, testInfo) => {
    const filters: SearchFilter[] = [];
    page.on('websocket', (webSocket) => recordSearchFilters(webSocket, filters));
    const userListSearch = new UserListSearch(browser, context);
    await openSearch(userListSearch, context, page, testInfo);

    const prefix = 'Alpha alpha ALPHA beta ';
    await userListSearch.modPage.fill(e.userListSearch, `${prefix}${'z'.repeat(SEARCH_MAX_LENGTH)}`);
    await expect
      .poll(() => lastFilterWith(filters, 'zzz'), { message: 'should send the cut, deduplicated words' })
      .toEqual([
        { name: { _ilike: '%alpha%' } },
        { name: { _ilike: '%beta%' } },
        { name: { _ilike: `%${'z'.repeat(SEARCH_MAX_LENGTH - prefix.length)}%` } },
      ]);
  });

  test('finds the participants with a repeated word', async ({ browser, context, page }, testInfo) => {
    const filters: SearchFilter[] = [];
    page.on('websocket', (webSocket) => recordSearchFilters(webSocket, filters));
    const userListSearch = new UserListSearch(browser, context);
    await openSearch(userListSearch, context, page, testInfo);

    await userListSearch.modPage.fill(e.userListSearch, 'atten ATTEN atten');
    await userListSearch.hasRows(
      [userListSearch.userPage.username, userListSearch.userPage2.username],
      'should find the attendees with a repeated word',
    );
    await expect
      .poll(() => lastFilterWith(filters, 'atten'), { message: 'should send the repeated word once' })
      .toEqual([{ name: { _ilike: '%atten%' } }]);

    await userListSearch.modPage.fill(e.userListSearch, userListSearch.userPage2.username);
    await userListSearch.hasRows([userListSearch.userPage2.username], 'should still find a participant by name');
  });
});
