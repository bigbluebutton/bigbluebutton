import { expect } from '@playwright/test';

import * as helpers from '../core/helpers';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

type GraphqlResult = {
  data?: {
    meeting?: Array<{ recordingPolicies?: { record?: boolean } }>;
    meeting_recording?: Array<{ isRecording?: boolean }>;
    user_current?: Array<{ userId?: string }>;
    breakoutRoom?: Array<{ joinURL?: string | null; startedAt?: string | null }>;
    breakoutRoomCreate?: boolean;
  };
  errors?: unknown;
};

function browserGraphql({
  query,
  variables = {},
}: {
  query: string;
  variables?: Record<string, unknown>;
}): Promise<GraphqlResult> {
  return new Promise((resolve, reject) => {
    const sessionToken = sessionStorage.getItem('sessionToken');
    const clientSessionUUID = sessionStorage.getItem('clientSessionUUID') || 'breakout-policy-test';
    if (!sessionToken) {
      reject(new Error('no session token'));
      return;
    }

    const ws = new WebSocket(`wss://${window.location.host}/graphql`, 'graphql-transport-ws');
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error('GraphQL request timed out'));
    }, 30000);
    const send = (value: unknown) => ws.send(JSON.stringify(value));
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error('GraphQL websocket error'));
    };
    ws.onopen = () =>
      send({
        type: 'connection_init',
        payload: {
          headers: {
            'X-Session-Token': sessionToken,
            'X-ClientSessionUUID': clientSessionUUID,
            'X-ClientType': 'HTML5',
            'X-ClientIsMobile': 'false',
          },
        },
      });
    ws.onmessage = (event) => {
      const message = JSON.parse(event.data as string);
      if (message.type === 'ping') {
        send({ type: 'pong' });
        return;
      }
      if (message.type === 'connection_ack') {
        send({ id: 'request', type: 'subscribe', payload: { query, variables } });
      } else if (message.id === 'request' && message.type === 'next') {
        clearTimeout(timer);
        ws.close();
        resolve(message.payload);
      } else if (message.id === 'request' && message.type === 'error') {
        clearTimeout(timer);
        ws.close();
        resolve({ errors: message.payload });
      }
    };
  });
}

async function readChildRecordingPolicy(page: import('@playwright/test').Page): Promise<boolean> {
  const result = await page.evaluate(browserGraphql, {
    query: 'subscription { meeting { recordingPolicies { record } } }',
  });
  const record = result.data?.meeting?.[0]?.recordingPolicies?.record;
  if (typeof record !== 'boolean') throw new Error('child recording policy was not available');
  return record;
}

// How long an allowed start has to show recording, and how long a refused start has to keep
// showing it stopped, so both cases get the same time to change.
const RECORDING_WINDOW_MS = 10_000;
const RECORDING_CHECK_INTERVAL_MS = 500;

// Whether any read during the window shows recording running.
async function recordingSeenWithin(readStatus: () => Promise<boolean>): Promise<boolean> {
  const deadline = Date.now() + RECORDING_WINDOW_MS;
  for (;;) {
    if (await readStatus()) return true;
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => {
      setTimeout(resolve, RECORDING_CHECK_INTERVAL_MS);
    });
  }
}

async function createBreakoutAndReadPolicy(
  browser: import('@playwright/test').Browser,
  context: import('@playwright/test').BrowserContext,
  page: import('@playwright/test').Page,
  createParameter: string,
  expectRecording: boolean,
  testInfo: import('@playwright/test').TestInfo,
): Promise<{ policy: boolean; status: boolean }> {
  const users = new MultiUsers(browser, context);
  await users.initModPage(page, { createParameter, testInfo });

  const currentUser = await users.modPage.page.evaluate(browserGraphql, {
    query: 'subscription { user_current { userId } }',
  });
  const userId = currentUser.data?.user_current?.[0]?.userId;
  if (!userId) throw new Error('moderator user id was not available');

  const mutation = `mutation Create(
    $record: Boolean!,
    $captureNotes: Boolean!,
    $captureSlides: Boolean!,
    $durationInMinutes: Int!,
    $sendInviteToModerators: Boolean!,
    $inheritLockSettings: Boolean!,
    $rooms: [BreakoutRoom]!
  ) {
    breakoutRoomCreate(
      record: $record,
      captureNotes: $captureNotes,
      captureSlides: $captureSlides,
      durationInMinutes: $durationInMinutes,
      sendInviteToModerators: $sendInviteToModerators,
      inheritLockSettings: $inheritLockSettings,
      rooms: $rooms
    )
  }`;
  const rooms = [
    {
      captureNotesFilename: '',
      captureSlidesFilename: '',
      freeJoin: false,
      isDefaultName: true,
      name: 'Room 1',
      sequence: 1,
      shortName: '1',
      users: [userId],
      allPages: true,
      presId: '',
    },
  ];
  const created = await users.modPage.page.evaluate(browserGraphql, {
    query: mutation,
    variables: {
      record: true,
      captureNotes: false,
      captureSlides: false,
      durationInMinutes: 10,
      sendInviteToModerators: true,
      inheritLockSettings: true,
      rooms,
    },
  });
  if (!created.data || created.errors) {
    throw new Error(`breakout room creation failed: ${JSON.stringify(created.errors ?? 'no data')}`);
  }

  const breakoutQuery = 'subscription { breakoutRoom { joinURL startedAt } }';
  let joinURL: string | undefined;
  await expect
    .poll(async () => {
      const result = await users.modPage.page.evaluate(browserGraphql, { query: breakoutQuery });
      // The join URL is listed before the server has created the room; startedAt is set once the
      // room exists, and a join before that is refused.
      const room = result.data?.breakoutRoom?.[0];
      joinURL = room?.startedAt ? (room.joinURL ?? undefined) : undefined;
      return Boolean(joinURL);
    })
    .toBe(true);

  const childPage = await context.newPage();
  await childPage.goto(joinURL!, { waitUntil: 'networkidle' });
  await childPage.waitForFunction(() => sessionStorage.getItem('sessionToken') !== null);
  const policy = await readChildRecordingPolicy(childPage);
  const statusAnswer = await childPage.evaluate(browserGraphql, {
    query: 'mutation SetRecordingStatus($recording: Boolean!) { meetingRecordingSetStatus(recording: $recording) }',
    variables: { recording: true },
  });
  if (!statusAnswer.data || statusAnswer.errors) {
    throw new Error(`recording status request failed: ${JSON.stringify(statusAnswer.errors ?? 'no data')}`);
  }
  const readStatus = async () => {
    const statusResult = await childPage.evaluate(browserGraphql, {
      query: 'subscription { meeting_recording { isRecording } }',
    });
    return statusResult.data?.meeting_recording?.[0]?.isRecording ?? false;
  };
  let status: boolean;
  if (expectRecording) {
    await expect
      .poll(readStatus, { message: 'recording starts when the child policy allows it', timeout: RECORDING_WINDOW_MS })
      .toBe(true);
    status = true;
  } else {
    status = await recordingSeenWithin(readStatus);
  }
  await childPage.close();
  await users.modPage.page.evaluate(browserGraphql, { query: 'mutation { breakoutRoomEndAll }' });
  await helpers.apiCall('end', { meetingID: users.modPage.meetingId, password: 'mp' });
  return { policy, status };
}

test.describe('Breakout room recording policy', { tag: '@ci' }, () => {
  test('follows the parent breakout recording policy for direct requests', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const disallowedByDefault = await createBreakoutAndReadPolicy(
      browser,
      context,
      page,
      'record=false',
      false,
      testInfo,
    );
    const secondPage = await context.newPage();
    const explicitlyDisallowed = await createBreakoutAndReadPolicy(
      browser,
      context,
      secondPage,
      'record=true&breakoutRoomsRecord=false',
      false,
      testInfo,
    );
    const thirdPage = await context.newPage();
    const allowed = await createBreakoutAndReadPolicy(
      browser,
      context,
      thirdPage,
      'record=true&breakoutRoomsRecord=true',
      true,
      testInfo,
    );

    expect(allowed.policy, 'a room remains recordable when the parent allows it').toBe(true);
    expect(allowed.status, 'recording starts when the child policy allows it').toBe(true);
    console.log('positive control: passed');
    expect
      .soft(disallowedByDefault.policy, 'a room is not recordable when the parent uses the disabled default')
      .toBe(false);
    expect.soft(disallowedByDefault.status, 'recording stays stopped when the default policy disallows it').toBe(false);
    expect
      .soft(explicitlyDisallowed.policy, 'a room is not recordable when the parent explicitly disallows it')
      .toBe(false);
    expect
      .soft(explicitlyDisallowed.status, 'recording stays stopped when the explicit policy disallows it')
      .toBe(false);
  });
});
