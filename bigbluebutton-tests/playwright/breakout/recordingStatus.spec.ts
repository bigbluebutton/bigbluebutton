import { expect, Page as PlaywrightPage } from '@playwright/test';

import { graphql, readRows } from '../core/graphql';
import * as helpers from '../core/helpers';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

type CurrentUser = { userId: string };
type BreakoutRoom = { sequence: number; joinURL: string | null; startedAt: string | null };
type Meeting = { recordingPolicies: { record: boolean } };
type RecordingStatus = { isRecording: boolean };

// The room both participants are placed in. The other room stays empty, and the moderator's
// row for it has no join URL.
const ASSIGNED_ROOM_SEQUENCE = 1;

async function createBreakout(
  browser: import('@playwright/test').Browser,
  context: import('@playwright/test').BrowserContext,
  page: PlaywrightPage,
  createParameter: string,
  testInfo: import('@playwright/test').TestInfo,
): Promise<{ child: Page; parent: Page }> {
  const users = new MultiUsers(browser, context);
  await users.initModPage(page, { createParameter, testInfo });
  await users.initUserPage(context, { testInfo });
  const [moderator] = await readRows<CurrentUser>(
    users.modPage,
    'subscription { user_current { userId } }',
    'user_current',
  );
  const [attendee] = await readRows<CurrentUser>(
    users.userPage,
    'subscription { user_current { userId } }',
    'user_current',
  );
  if (!moderator || !attendee) throw new Error('participant user ids were not available');

  const rooms = [1, 2].map((sequence) => ({
    captureNotesFilename: '',
    captureSlidesFilename: '',
    freeJoin: false,
    isDefaultName: true,
    name: `Room ${sequence}`,
    sequence,
    shortName: String(sequence),
    users: sequence === ASSIGNED_ROOM_SEQUENCE ? [moderator.userId, attendee.userId] : [],
    allPages: true,
    presId: '',
  }));
  const mutation = `mutation Create(
    $record: Boolean!,
    $captureNotes: Boolean!,
    $captureSlides: Boolean!,
    $durationInSeconds: Int!,
    $sendInviteToModerators: Boolean!,
    $inheritLockSettings: Boolean!,
    $rooms: [BreakoutRoom]!
  ) {
    breakoutRoomCreate(
      record: $record,
      captureNotes: $captureNotes,
      captureSlides: $captureSlides,
      durationInSeconds: $durationInSeconds,
      sendInviteToModerators: $sendInviteToModerators,
      inheritLockSettings: $inheritLockSettings,
      rooms: $rooms
    )
  }`;
  const created = await graphql(users.modPage, mutation, {
    record: true,
    captureNotes: false,
    captureSlides: false,
    durationInSeconds: 600,
    sendInviteToModerators: true,
    inheritLockSettings: true,
    rooms,
  });
  expect(created.errors, 'breakout room creation should succeed').toBeUndefined();

  let joinURL: string | undefined;
  await expect
    .poll(
      async () => {
        const breakouts = await readRows<BreakoutRoom>(
          users.modPage,
          'subscription { breakoutRoom { sequence joinURL startedAt } }',
          'breakoutRoom',
        );
        // The rows come in no particular order: pick the assigned room, not the first row. Its
        // join URL is listed before the server has created the room; startedAt is set once every
        // room exists, and a join before that is refused.
        const assigned = breakouts.find(({ sequence }) => sequence === ASSIGNED_ROOM_SEQUENCE);
        joinURL = assigned?.startedAt ? (assigned.joinURL ?? undefined) : undefined;
        return Boolean(joinURL);
      },
      { timeout: 30000 },
    )
    .toBe(true);

  const childPlaywrightPage = await context.newPage();
  await childPlaywrightPage.goto(joinURL!, { waitUntil: 'networkidle' });
  await childPlaywrightPage.waitForFunction(() => sessionStorage.getItem('sessionToken') !== null);
  return { child: new Page(browser, childPlaywrightPage, testInfo), parent: users.modPage };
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

async function startAndReadRecording(
  child: Page,
  waitForStart: boolean,
): Promise<{ policy: boolean; status: boolean }> {
  const [meeting] = await readRows<Meeting>(
    child,
    'subscription { meeting { recordingPolicies { record } } }',
    'meeting',
  );
  if (!meeting) throw new Error('child recording policy was not available');

  const answer = await graphql(
    child,
    'mutation SetRecordingStatus($recording: Boolean!) { meetingRecordingSetStatus(recording: $recording) }',
    { recording: true },
  );
  expect(answer.errors, 'recording status request should receive a normal response').toBeUndefined();

  const readStatus = async () => {
    const rows = await readRows<RecordingStatus>(
      child,
      'subscription { meeting_recording { isRecording } }',
      'meeting_recording',
    );
    return rows[0]?.isRecording ?? false;
  };
  let status: boolean;
  if (waitForStart) {
    await expect
      .poll(readStatus, { message: 'recording should start for the control child', timeout: RECORDING_WINDOW_MS })
      .toBe(true);
    status = true;
  } else {
    status = await recordingSeenWithin(readStatus);
  }
  return { policy: meeting.recordingPolicies.record, status };
}

async function cleanup(parent: Page) {
  await graphql(parent, 'mutation { breakoutRoomEndAll }');
  await helpers.apiCall('end', { meetingID: parent.meetingId, password: 'mp' });
}

test.describe('Breakout room recording status', { tag: '@ci' }, () => {
  test('starts only when the child recording policy allows it', async ({ browser, context, page }, testInfo) => {
    const disallowed = await createBreakout(browser, context, page, 'record=true&breakoutRoomsRecord=false', testInfo);
    const disallowedResult = await startAndReadRecording(disallowed.child, false);
    await cleanup(disallowed.parent);

    const controlPage = await context.newPage();
    const allowed = await createBreakout(
      browser,
      context,
      controlPage,
      'record=true&breakoutRoomsRecord=true',
      testInfo,
    );
    const allowedResult = await startAndReadRecording(allowed.child, true);
    await cleanup(allowed.parent);

    expect(disallowedResult.policy, 'the child policy should remain disabled').toBe(false);
    expect(allowedResult.policy, 'the control child policy should remain enabled').toBe(true);
    expect(allowedResult.status, 'recording should start for the control child').toBe(true);
    console.log('positive control: passed');
    expect(disallowedResult.status, 'recording should not start when the child policy is disabled').toBe(false);
  });
});
