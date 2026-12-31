import { test } from '../core/setup/fixtures';
import { RoomModeSwitch } from './roomModeSwitch';

// See: docs/docs/testing/release-testing.md (Room mode change during the session)
test.describe.parallel('Room mode change during the session', { tag: '@ci' }, () => {
  test('Switching from the tab reaches everyone', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.switchesFromTheTab(page, { testInfo });
  });

  test('The tab needs its setting and takes a skipped pick', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await test.step('No room modes tab with its setting off', async () => {
      await roomMode.noTabWhenDisabled(page, { testInfo });
    });
    await test.step('A pick the pre-flight skipped can be applied from the tab', async () => {
      await roomMode.picksUpSkippedPick(await roomMode.newPageForNextRoom(), { testInfo });
    });
  });

  test('An edited control wins over the new mode', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.editedControlWins(page, { testInfo });
  });

  test('Everyone gets one notice for a switch, and none for an edit to the mode in place', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.noticesSwitchOnce(page, { testInfo });
  });
});

// Fault injection, races and edge cases: out of the per-PR gates, run by `npm run test-nightly`.
test.describe.parallel('Room mode change during the session: nothing applied again', { tag: '@nightly' }, () => {
  test('Esc reaches the window after a change that does not land', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.escapeReachesWindowAfterFailedChange(page, { testInfo });
  });

  test('A lock changed while the switch is on its way is kept', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.keepsLockChangedDuringSwitch(page, { testInfo });
  });

  test('A reload after the switch applies nothing again', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.reloadChangesNothing(page, { testInfo });
  });

  test('A second moderator joining does not re-apply the mode', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.secondModeratorDoesNotReapply(page, { testInfo });
  });

  test('A demoted moderator keeps the selected settings tab', async ({ browser, context, page }, testInfo) => {
    const roomMode = new RoomModeSwitch(browser, context);
    await roomMode.demotedKeepsTheSelectedTab(page, { testInfo });
  });
});
