import { test } from '../core/setup/fixtures';
import { RoomModeApply } from './roomModeApply';

// See: docs/docs/testing/release-testing.md (Room mode applied after the join)
test.describe.parallel('Room mode applied after the join', { tag: '@ci' }, () => {
  test('Start room applies the class preset once, for everyone', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.appliesClassPresetOnce(page, { testInfo });
  });

  test('Start room applies the presets as edited', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await test.step('An edited switch wins over the preset, and an edited guest policy is applied', async () => {
      await apply.appliesEditsOverPreset(page, { testInfo });
    });
    await test.step('A room without chat keeps its public chat lock', async () => {
      await apply.leavesPublicChatLockedWithoutChat(await apply.newPageForNextRoom(), { testInfo });
    });
    await test.step('A room with lock settings disabled gets the modes without their locks', async () => {
      await apply.leavesLockSettingsOutWhenDisabled(await apply.newPageForNextRoom(), { testInfo });
    });
    await test.step('Start room applies the meeting preset', async () => {
      await apply.appliesMeetingPreset(await apply.newPageForNextRoom(), { testInfo });
    });
  });

  test('The room opens once the mode is applied, all at once', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.holdsRoomUntilModeApplied(page, { testInfo });
  });

  test('A viewer in the room gets one notice for the mode', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.noticesApplyOnce(page, { testInfo });
  });

  test('A mode set by another moderator is not overwritten', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.keepsModeSetByAnotherModerator(page, { testInfo });
  });

  test('Another moderator in the room keeps it as it is', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.keepsRoomRunningByAnotherModerator(page, { testInfo });
  });
});

// Fault injection, races and edge cases: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Room mode applied after the join: faults and races', { tag: '@nightly' }, () => {
  test('An apply released after the deadline lands whole', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.landsWholeAfterDeadline(page, { testInfo });
  });

  test('The room opens with no mode when applying fails or hangs', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await test.step('The room opens with no mode when applying fails', async () => {
      await apply.opensRoomWhenApplyFails(page, { testInfo });
    });
    await test.step('The room opens with no mode when applying hangs', async () => {
      await apply.opensRoomWhenApplyHangs(await apply.newPageForNextRoom(), { testInfo });
    });
  });

  test('An apply answered with an error still lands and is not logged as failed', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.landsWhenAnsweredWithError(page, { testInfo });
  });

  test('A moderator who closed the tab does not keep the pick out', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.appliesAfterModeratorClosedTab(page, { testInfo });
  });

  test('A mode set during the join is not overwritten', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.keepsModeSetDuringJoin(page, { testInfo });
  });

  test('A mode set during the join to the one picked is said to be in use', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.keepsModeSetDuringJoin(page, { testInfo }, 'class');
  });

  test('A pick with edits for the mode in use is handed to the tab', async ({ browser, context, page }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.keepsModeSetDuringJoin(page, { testInfo }, 'class', true);
  });

  test('A claim that loses changes nothing and hands the pick to the tab', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const apply = new RoomModeApply(browser, context);
    await apply.refusesLosingClaim(page, { testInfo });
  });
});
