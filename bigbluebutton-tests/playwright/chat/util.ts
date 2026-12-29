import { expect, Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { getGraphqlWebsocketUrl } from '../core/helpers';
import { ClientSettingsOverrides, Page } from '../core/page';

// the emoji picker is disabled by default (public.chat.emojiPicker.enable)
export const EMOJI_PICKER_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    chat: {
      emojiPicker: {
        enable: true,
      },
    },
  },
};

// the clear confirmation is read from the server settings (useMeetingSettings), so it is
// turned off per meeting through the create module, not the client-side override
export const CLEAR_CONFIRMATION_DISABLED_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: { chat: { clearPublicChatConfirmationStep: false } },
};

export async function openPublicChat(testPage: Page) {
  const { chatEnabled } = testPage.settings || {};

  if (!chatEnabled) {
    await testPage.wasRemoved(e.messagesSidebarButton, 'public chat should not be displayed');
    return;
  }

  await testPage.hasElement(e.chatBox, 'should display the chat box for messaging');
  await testPage.hasElement(e.chatMessages, 'should display the chat messages');
  await testPage.hasElement(e.chatOptions, 'should display the chat options menu button');
}

// clears the public chat through Chat options, confirming the dialog when
// public.chat.clearPublicChatConfirmationStep does not turn it off
export async function clearPublicChat(testPage: Page) {
  const { clearPublicChatConfirmationStep } = testPage.settings || {};
  await testPage.waitAndClick(e.chatOptions);
  await testPage.waitAndClick(e.chatClear);
  if (clearPublicChatConfirmationStep !== false) {
    await testPage.waitAndClick(e.confirmClearPublicChat);
  }
}

// holds the public chat history query that Save and Copy send over the graphql
// websocket, so a test can make it fail at a chosen moment
export async function holdChatHistoryExport(rawPage: PlaywrightPage) {
  let heldId: string | null = null;
  let sendToClient: ((message: string) => void) | null = null;
  await rawPage.routeWebSocket(/\/graphql/, (ws) => {
    const server = ws.connectToServer();
    sendToClient = (message) => ws.send(message);
    ws.onMessage((message) => {
      const asText = typeof message === 'string' ? message : '';
      if (asText.includes('"subscribe"') && asText.includes('getChatMessageHistory')) {
        heldId = JSON.parse(asText).id;
        return;
      }
      server.send(message);
    });
    server.onMessage((message) => ws.send(message));
  });
  return {
    isHeld: () => heldId !== null,
    fail: () => {
      if (!heldId || !sendToClient) throw new Error('no chat history export is being held');
      sendToClient(JSON.stringify({ id: heldId, type: 'error', payload: [{ message: 'forced export failure' }] }));
    },
  };
}

export async function openPrivateChat(testPage: Page) {
  const { chatEnabled } = testPage.settings || {};
  await testPage.waitAndClick(e.usersListSidebarButton);
  await testPage.waitForSelector(e.userListItem);
  if (!chatEnabled) {
    await testPage.wasRemoved(e.startPrivateChat, 'should not display the private chat');
    return;
  }
  const lastUserStartPrivateChat = await testPage.page.locator(e.startPrivateChat).last();
  await lastUserStartPrivateChat.click();
}

export async function getLastMessageSent(testPage: Page) {
  return testPage.page.locator(e.chatUserMessageText).last();
}

export async function checkLastMessageSent(
  testPage: Page,
  expectedMessage: string | RegExp | ReadonlyArray<string | RegExp>,
) {
  const lastMessageSentLocator = await getLastMessageSent(testPage);
  await expect(lastMessageSentLocator, 'should display the last message sent on the chat').toHaveText(expectedMessage);
}

export async function hoverLastMessage(testPage: Page) {
  const lastMessageSentLocator = await getLastMessageSent(testPage);
  await lastMessageSentLocator.hover();
}

// Runs in the browser. Sends the messages to the public chat one after the other with the
// mutation the chat form sends, over a separate graphql-transport-ws connection authenticated
// with the page's own session, and resolves once the server has accepted the last one.
function sendPublicMessagesInBrowser({
  messages,
  batchSize,
  graphqlWebsocketUrl,
}: {
  messages: string[];
  batchSize: number;
  graphqlWebsocketUrl: string;
}): Promise<void> {
  const query =
    'mutation ChatSendMessage($chatId: String!, $chatMessageInMarkdownFormat: String!) ' +
    '{ chatSendMessage(chatId: $chatId, chatMessageInMarkdownFormat: $chatMessageInMarkdownFormat) }';
  return new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(graphqlWebsocketUrl, 'graphql-transport-ws');
    const send = (message: unknown) => ws.send(JSON.stringify(message));
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('sending the chat messages timed out'));
    }, 60000);
    const finish = (error?: Error) => {
      clearTimeout(timer);
      ws.onclose = null;
      ws.close();
      if (error) reject(error);
      else resolve();
    };
    let next = 0;
    let completed = 0;
    const sendNextBatch = () => {
      if (completed === messages.length) {
        finish();
        return;
      }
      const batchEnd = Math.min(next + batchSize, messages.length);
      while (next < batchEnd) {
        const variables = { chatId: 'MAIN-PUBLIC-GROUP-CHAT', chatMessageInMarkdownFormat: messages[next] };
        send({ id: String(next), type: 'subscribe', payload: { query, variables } });
        next += 1;
      }
    };
    ws.onerror = () => finish(new Error('websocket error'));
    ws.onclose = (event: CloseEvent) =>
      finish(new Error(`websocket closed before all messages were sent (code ${event.code})`));
    ws.onopen = () =>
      send({
        type: 'connection_init',
        payload: {
          headers: {
            'X-Session-Token': sessionStorage.getItem('sessionToken'),
            'X-ClientSessionUUID': sessionStorage.getItem('clientSessionUUID'),
            'X-ClientType': 'HTML5',
            'X-ClientIsMobile': 'false',
          },
        },
      });
    ws.onmessage = (event: MessageEvent) => {
      const message = JSON.parse(event.data as string);
      if (message.type === 'ping') send({ type: 'pong' });
      else if (message.type === 'connection_ack') sendNextBatch();
      else if (message.type === 'error' || message.payload?.errors) {
        finish(new Error(`chatSendMessage refused: ${JSON.stringify(message.payload)}`));
      } else if (message.type === 'complete') {
        completed += 1;
        if (completed % batchSize === 0 || completed === messages.length) sendNextBatch();
      }
    };
  });
}

// Many messages, sent as the chat form sends them but without typing each one.
export async function sendPublicMessages(testPage: Page, messages: string[]) {
  await sendPublicMessagesInBatches(testPage, messages, 1);
}

export async function sendPublicMessagesInBatches(testPage: Page, messages: string[], batchSize: number) {
  const graphqlWebsocketUrl = await getGraphqlWebsocketUrl();
  await testPage.page.evaluate(sendPublicMessagesInBrowser, { messages, batchSize, graphqlWebsocketUrl });
}

function countPublicMessageCreatedAtTiesInBrowser(graphqlWebsocketUrl: string): Promise<number> {
  const query = `subscription chatMessages($limit: Int!, $offset: Int!) {
    chat_message_public(limit: $limit, offset: $offset, order_by: { createdAt: asc }) {
      createdAt
    }
  }`;
  return new Promise<number>((resolve, reject) => {
    const ws = new WebSocket(graphqlWebsocketUrl, 'graphql-transport-ws');
    const send = (message: unknown) => ws.send(JSON.stringify(message));
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('counting createdAt ties timed out'));
    }, 30000);
    const finish = (tieCount?: number, error?: Error) => {
      clearTimeout(timer);
      ws.onclose = null;
      ws.close();
      if (error) reject(error);
      else resolve(tieCount ?? 0);
    };
    ws.onerror = () => finish(undefined, new Error('websocket error'));
    ws.onclose = (event: CloseEvent) =>
      finish(undefined, new Error(`websocket closed before createdAt ties were counted (code ${event.code})`));
    ws.onopen = () =>
      send({
        type: 'connection_init',
        payload: {
          headers: {
            'X-Session-Token': sessionStorage.getItem('sessionToken'),
            'X-ClientSessionUUID': sessionStorage.getItem('clientSessionUUID'),
            'X-ClientType': 'HTML5',
            'X-ClientIsMobile': 'false',
          },
        },
      });
    ws.onmessage = (event: MessageEvent) => {
      const message = JSON.parse(event.data as string);
      if (message.type === 'ping') send({ type: 'pong' });
      else if (message.type === 'connection_ack') {
        send({ id: 'created-at-ties', type: 'subscribe', payload: { query, variables: { limit: 50, offset: 0 } } });
      } else if (message.type === 'error' || message.payload?.errors) {
        finish(undefined, new Error(`chat message query refused: ${JSON.stringify(message.payload)}`));
      } else if (message.type === 'next') {
        const rows = message.payload.data.chat_message_public as Array<{ createdAt: string }>;
        const tieCount = rows.slice(1).filter((row, index) => row.createdAt === rows[index].createdAt).length;
        finish(tieCount);
      }
    };
  });
}

export async function countPublicMessageCreatedAtTies(testPage: Page) {
  return testPage.page.evaluate(countPublicMessageCreatedAtTiesInBrowser, await getGraphqlWebsocketUrl());
}
