import { expect } from '@playwright/test';

import { graphql, readRows } from '../core/graphql';
import * as helpers from '../core/helpers';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

type CurrentUser = { userId: string };
type BreakoutRoom = { joinURL: string | null; startedAt: string | null };
type Meeting = { recordingPolicies: { record: boolean } };
type RecordingStatus = { isRecording: boolean };

async function readChildRecordingPolicy(child: Page): Promise<boolean> {
  const [meeting] = await readRows<Meeting>(
    child,
    'subscription { meeting { recordingPolicies { record } } }',
    'meeting',
  );
  const record = meeting?.recordingPolicies?.record;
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

  const [currentUser] = await readRows<CurrentUser>(
    users.modPage,
    'subscription { user_current { userId } }',
    'user_current',
  );
  const userId = currentUser?.userId;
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
  const created = await graphql(users.modPage, mutation, {
    record: true,
    captureNotes: false,
    captureSlides: false,
    durationInMinutes: 10,
    sendInviteToModerators: true,
    inheritLockSettings: true,
    rooms,
  });
  if (!created.data || created.errors) {
    throw new Error(`breakout room creation failed: ${JSON.stringify(created.errors ?? 'no data')}`);
  }

  const breakoutQuery = 'subscription { breakoutRoom { joinURL startedAt } }';
  let joinURL: string | undefined;
  await expect
    .poll(async () => {
      const [room] = await readRows<BreakoutRoom>(users.modPage, breakoutQuery, 'breakoutRoom');
      // The join URL is listed before the server has created the room; startedAt is set once the
      // room exists, and a join before that is refused.
      joinURL = room?.startedAt ? (room.joinURL ?? undefined) : undefined;
      return Boolean(joinURL);
    })
    .toBe(true);

  const childPage = await context.newPage();
  await childPage.goto(joinURL!, { waitUntil: 'networkidle' });
  await childPage.waitForFunction(() => sessionStorage.getItem('sessionToken') !== null);
  const child = new Page(browser, childPage, testInfo);
  const policy = await readChildRecordingPolicy(child);
  const statusAnswer = await graphql(
    child,
    'mutation SetRecordingStatus($recording: Boolean!) { meetingRecordingSetStatus(recording: $recording) }',
    { recording: true },
  );
  if (!statusAnswer.data || statusAnswer.errors) {
    throw new Error(`recording status request failed: ${JSON.stringify(statusAnswer.errors ?? 'no data')}`);
  }
  // A failed read fails the test. A room gets its first meeting_recording row only once
  // recording starts, so no row means stopped.
  const readStatus = async () => {
    const rows = await readRows<RecordingStatus>(
      child,
      'subscription { meeting_recording { isRecording } }',
      'meeting_recording',
    );
    return rows[0]?.isRecording ?? false;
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
  await graphql(users.modPage, 'mutation { breakoutRoomEndAll }');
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
