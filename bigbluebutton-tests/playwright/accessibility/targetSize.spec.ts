import { expect, Locator } from '@playwright/test';

import { openPublicChat } from '../chat/util';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { Polling } from '../polling/poll';
import * as pollUtil from '../polling/util';
import { RTL_LOCALE_PARAMETER } from '../user/userListKeyboard';

const MIN_TARGET_SIZE = 24;

const viewports = [
  { width: 1366, height: 768 },
  { width: 915, height: 412 },
  { width: 712, height: 1138 },
  { width: 320, height: 568 },
] as const;

const directions = ['ltr', 'rtl'] as const;

interface TargetMeasurement {
  target: string;
  width: number;
  height: number;
}

async function measureTargets(targets: Locator): Promise<TargetMeasurement[]> {
  await expect(targets, 'target group should not be empty').not.toHaveCount(0);
  return targets.evaluateAll((nodes) =>
    nodes.map((node) => {
      const box = node.getBoundingClientRect();
      return {
        target: node.getAttribute('data-test') || node.getAttribute('aria-label') || node.tagName.toLowerCase(),
        width: box.width,
        height: box.height,
      };
    }),
  );
}

function expectMinimumTargetSizes(measurements: TargetMeasurement[]) {
  measurements.forEach(({ target, width, height }) => {
    expect.soft(width, `${target} width should be at least 24 CSS px`).toBeGreaterThanOrEqual(MIN_TARGET_SIZE);
    expect.soft(height, `${target} height should be at least 24 CSS px`).toBeGreaterThanOrEqual(MIN_TARGET_SIZE);
  });
}

test.describe('Accessibility', { tag: '@ci' }, () => {
  for (const direction of directions) {
    test(`interactive icon targets are at least 24 by 24 CSS pixels (${direction})`, async ({ browser }, testInfo) => {
      const context = await browser.newContext();
      const page = await context.newPage();
      const meeting = new Polling(browser, context);
      const joinParameter = direction === 'rtl' ? RTL_LOCALE_PARAMETER : undefined;
      await meeting.initModPage(page, { joinParameter, testInfo });
      await expect(page.locator('html')).toHaveAttribute('dir', direction);

      await meeting.initUserPage(context, {
        fullName: 'Attendee With A Very Long Name For Truncation',
        joinParameter,
        shouldCloseAudioModal: false,
        testInfo,
      });
      await meeting.userPage.joinMicrophone({ shouldUnmute: false });
      await meeting.userPage.waitAndClick(e.unmuteMicButton);
      await meeting.userPage.hasElement(e.muteMicButton, 'attendee should have an active microphone');

      const assertScenario = async (prepare: () => Promise<Locator>) => {
        for (const viewport of viewports) {
          await page.setViewportSize(viewport);
          expectMinimumTargetSizes(await measureTargets(await prepare()));
        }
      };

      await openPublicChat(meeting.modPage);
      await meeting.modPage.fill(e.chatBox, e.message);
      await meeting.modPage.waitAndClick(e.sendButton);
      const message = meeting.modPage.page.locator(e.chatMessageItem).filter({ hasText: e.message }).last();
      await expect(message).toBeVisible();
      const messageToolbar = message.locator(e.messageToolbar);
      await assertScenario(async () => {
        await message.hover();
        await expect(messageToolbar).toBeVisible();
        const actions = messageToolbar.locator('button');
        await expect(actions, 'message toolbar should expose all five actions').toHaveCount(5);
        return actions;
      });

      await page.setViewportSize(viewports[0]);
      await meeting.modPage.waitAndClick(e.usersListSidebarButton);
      const participantRow = meeting.modPage.page
        .locator(e.userListItem)
        .filter({ hasText: meeting.userPage.username });
      const participantToolbar = participantRow.locator('.bbb-user-list-item__toolbar');
      await assertScenario(async () => participantToolbar.locator('[data-test]'));

      await page.setViewportSize(viewports[0]);
      await meeting.userPage.waitAndClick(e.raiseHandBtn);
      const raisedHandRow = meeting.modPage.page.locator(e.raisedHandsListItem).filter({
        hasText: meeting.userPage.username,
      });
      const raisedHandToolbar = raisedHandRow.locator('.bbb-user-list-item__toolbar');
      await assertScenario(async () => raisedHandToolbar.locator('[data-test]'));

      await page.setViewportSize(viewports[0]);
      await meeting.modPage.waitAndClick(e.mediaAreaButton);
      await meeting.modPage.waitAndClick(e.managePresentations);
      const removePresentation = meeting.modPage.page.locator(e.removePresentation).first();
      await assertScenario(async () => removePresentation);
      await meeting.modPage.press('Escape');

      await page.setViewportSize(viewports[0]);
      await pollUtil.startPoll(meeting.modPage);
      await meeting.userPage.waitAndClick(e.pollAnswerOptionBtn);
      await meeting.modPage.waitAndClick(e.publishPollingLabel);
      const pollActions = meeting.modPage.page.locator(`${e.copyPollResultsButton}, ${e.downloadPollResultsButton}`);
      await assertScenario(async () => {
        await expect(page.locator(e.copyPollResultsButton)).toBeVisible();
        await expect(page.locator(e.downloadPollResultsButton)).toBeVisible();
        return pollActions;
      });
    });
  }
});
