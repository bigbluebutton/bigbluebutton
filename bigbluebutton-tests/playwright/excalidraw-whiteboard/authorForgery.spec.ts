import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';
import { WHITEBOARD_SOCKET_PATH } from './sync';

// Security regression, Excalidraw counterpart of the tldraw annotation authorship test that this change removes
// (docs/whiteboard-excalidraw/DESIGN.md 10.3): the author of a whiteboard element is bound to the
// authenticated user by bbb-whiteboard-server. A participant sends, over its own whiteboard socket,
// an element that claims another participant as author; the stored author must be the sender.

type Forged = { senderId: string; storedAuthor: string | null; seenByOtherAuthor: string | null };

// Runs in the browser: opens a whiteboard socket with the page's session, commits an element whose
// customData.bbb names `claimedAuthor`, and returns the author in the server's answer.
function commitAs({
  claimedAuthor,
  pageId,
  socketPath,
}: {
  claimedAuthor: string;
  pageId: string;
  socketPath: string;
}) {
  return new Promise<{ senderId: string; storedAuthor: string | null; elementId: string }>((resolve, reject) => {
    const raw = sessionStorage.getItem('sessionToken') || '';
    let token = raw;
    try {
      token = JSON.parse(raw);
    } catch {
      // plain value
    }
    const ws = new WebSocket(`wss://${window.location.host}${socketPath}?sessionToken=${encodeURIComponent(token)}`);
    const elementId = `forged${Math.random().toString(36).slice(2, 12)}`;
    let senderId = '';
    const timer = setTimeout(() => reject(new Error('no answer from the whiteboard server')), 20000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', protocol: 1, clientId: `forgery-${elementId}` }));
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.t === 'welcome') {
        senderId = msg.userId;
        const element = {
          id: elementId,
          type: 'rectangle',
          x: 10,
          y: 10,
          width: 50,
          height: 50,
          angle: 0,
          strokeColor: '#1e1e1e',
          backgroundColor: 'transparent',
          fillStyle: 'solid',
          strokeWidth: 2,
          strokeStyle: 'solid',
          roughness: 1,
          opacity: 100,
          groupIds: [],
          frameId: null,
          roundness: null,
          seed: 1,
          version: 1,
          versionNonce: 1,
          isDeleted: false,
          boundElements: null,
          updated: 1,
          link: null,
          locked: false,
          customData: { bbb: { createdBy: claimedAuthor, pageId } },
        };
        ws.send(
          JSON.stringify({
            t: 'commit',
            txId: 'forged-1',
            pageId,
            changes: [{ id: elementId, baseVersion: null, element }],
          }),
        );
      }
      if (msg.t === 'ack') {
        clearTimeout(timer);
        ws.close();
        const result = msg.results[0];
        resolve({ senderId, storedAuthor: result?.element?.customData?.bbb?.createdBy ?? null, elementId });
      }
    };
    ws.onerror = () => reject(new Error('whiteboard socket error'));
  });
}

// Runs in the browser: the author of an element as the server sends it to this user.
function authorSeenBy({ elementId, pageId, socketPath }: { elementId: string; pageId: string; socketPath: string }) {
  return new Promise<string | null>((resolve, reject) => {
    const raw = sessionStorage.getItem('sessionToken') || '';
    let token = raw;
    try {
      token = JSON.parse(raw);
    } catch {
      // plain value
    }
    const ws = new WebSocket(`wss://${window.location.host}${socketPath}?sessionToken=${encodeURIComponent(token)}`);
    const timer = setTimeout(() => reject(new Error('no page from the whiteboard server')), 20000);
    ws.onopen = () => ws.send(JSON.stringify({ t: 'hello', protocol: 1, clientId: `reader-${elementId}` }));
    ws.onmessage = (event) => {
      const msg = JSON.parse(String(event.data));
      if (msg.t === 'welcome') ws.send(JSON.stringify({ t: 'subscribe', pageId }));
      if (msg.t === 'page' && msg.complete) {
        clearTimeout(timer);
        ws.close();
        const element = msg.elements.find((el: { id: string }) => el.id === elementId);
        resolve(element?.customData?.bbb?.createdBy ?? null);
      }
    };
    ws.onerror = () => reject(new Error('whiteboard socket error'));
  });
}

test.describe('Excalidraw whiteboard element authorship', { tag: '@ci' }, () => {
  test('Element author is bound to the sender', async ({ browser, context, page }, testInfo) => {
    const users = new MultiUsers(browser, context);
    await users.initPages(page, testInfo);
    await users.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.userPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await users.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await users.userPage.hasElement(e.wbToolbar, 'should give the viewer write access');

    const pageId = await users.modPage.page.evaluate(() => {
      const url = document.querySelector('[data-test="wbSlideImage"]')?.getAttribute('style') || '';
      // .../svg/<pageId>?... -> "<pageId>" (the whiteboard id of the page)
      const match = url.match(/\/svg\/([^/?"')]+)/);
      return match ? match[1] : '';
    });
    expect(pageId, 'should know the current page id').not.toBe('');
    const moderatorId = await users.modPage.page.evaluate(() => {
      const raw = sessionStorage.getItem('userId') || sessionStorage.getItem('BBB_userID') || '';
      try {
        return JSON.parse(raw);
      } catch {
        return raw;
      }
    });

    const forged = await users.userPage.page.evaluate(commitAs, {
      claimedAuthor: moderatorId || 'w_victim',
      pageId,
      socketPath: WHITEBOARD_SOCKET_PATH,
    });
    const seen = await users.modPage.page.evaluate(authorSeenBy, {
      elementId: forged.elementId,
      pageId,
      socketPath: WHITEBOARD_SOCKET_PATH,
    });
    const result: Forged = { senderId: forged.senderId, storedAuthor: forged.storedAuthor, seenByOtherAuthor: seen };

    expect(result.senderId, 'the server should identify the sender').not.toBe('');
    expect(result.storedAuthor, 'the stored author should be the sender, not the claimed user').toBe(result.senderId);
    expect(result.seenByOtherAuthor, 'other users should see the sender as author').toBe(result.senderId);
  });
});
