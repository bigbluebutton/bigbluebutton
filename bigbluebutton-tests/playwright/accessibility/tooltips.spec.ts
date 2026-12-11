import { expect, Locator, Page as PlaywrightPage, TestInfo } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('element has no bounding box');
  return rect;
}

async function moveMouseAway(page: PlaywrightPage) {
  await page.mouse.move(0, 0);
}

test.describe.parallel('Accessible tooltips', { tag: '@ci' }, () => {
  test('a control is described only by its own tooltip', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const modPage = session.modPage.page;
    const tooltip = modPage.locator(e.visibleTooltip);

    // The tooltip only repeats the name and shortcut: not a description
    const mediaAreaButton = modPage.locator(e.mediaAreaButton);
    await mediaAreaButton.focus();
    await expect(tooltip).toContainText('Media Area');
    await expect(mediaAreaButton).not.toHaveAttribute('aria-describedby', /.+/);
    await expect(mediaAreaButton).not.toHaveAttribute('id', /^tippy-/);

    // The tooltip's text is already in the name ("View users' connection status"): not a description
    const connectionStatusButton = modPage.locator(e.connectionStatusBtn);
    await connectionStatusButton.focus();
    await expect(tooltip).toContainText('Connection status');
    await expect(connectionStatusButton).not.toHaveAttribute('aria-describedby', /.+/);

    // The tooltip says more than the name: it describes the control, and only it does
    const skipSlide = modPage.locator(e.skipSlide);
    await skipSlide.focus();
    await expect(tooltip).toHaveCount(1);
    await expect(tooltip).toContainText('Select slide');
    const tooltipId = await tooltip.getAttribute('id');
    expect(tooltipId, 'the shown tooltip should have an id').toBeTruthy();
    // Its own popup is the only tooltip among the ids it is described by
    const describedBy = ((await skipSlide.getAttribute('aria-describedby')) ?? '').split(/\s+/);
    expect(describedBy).toContain(tooltipId);
    expect(describedBy.filter((id) => id.startsWith('tippy-'))).toEqual([tooltipId]);
  });

  test('Esc hides a tooltip without moving focus', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const modPage = session.modPage.page;
    const tooltip = modPage.locator(e.visibleTooltip);

    for (const selector of [e.raiseHandBtn, e.reactionsButton, e.leaveMeetingDropdown, e.connectionStatusBtn]) {
      const trigger = modPage.locator(selector);
      await trigger.focus();
      await expect(tooltip).toHaveCount(1);
      await modPage.keyboard.press('Escape');
      await expect(tooltip).toHaveCount(0);
      await expect(trigger).toBeFocused();
    }

    // Also when it was opened by the pointer
    await moveMouseAway(modPage);
    await modPage.locator(e.mediaAreaButton).hover();
    await expect(tooltip).toHaveCount(1);
    await modPage.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);
  });

  test('a tooltip stays while the pointer is over it', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const modPage = session.modPage.page;
    const tooltip = modPage.locator(e.visibleTooltip);

    await moveMouseAway(modPage);
    await modPage.locator(e.raiseHandBtn).hover();
    await expect(tooltip).toHaveCount(1);
    const tooltipBox = await box(tooltip.locator('.tippy-box'));
    await modPage.mouse.move(tooltipBox.x + tooltipBox.width / 2, tooltipBox.y + tooltipBox.height / 2, {
      steps: 10,
    });
    await modPage.waitForTimeout(500);
    await expect(tooltip).toHaveCount(1);

    await moveMouseAway(modPage);
    await expect(tooltip).toHaveCount(0);
  });
});

test.describe.parallel('Accessible muted alert', { tag: ['@ci', '@media'] }, () => {
  // Joined muted: the fake microphone's speech raises the muted alert
  async function joinWithMutedAlert(session: MultiUsers, page: PlaywrightPage, testInfo: TestInfo) {
    await session.initModPage(page, { testInfo, shouldCloseAudioModal: false });
    await session.modPage.joinMicrophone({ shouldUnmute: false });
    await expect(session.modPage.page.locator(e.closeMutedAlert)).toBeVisible({
      timeout: ELEMENT_WAIT_EXTRA_LONG_TIME,
    });
  }

  test('the close button gives the focus back to the microphone', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await joinWithMutedAlert(session, page, testInfo);
    const modPage = session.modPage.page;

    await modPage.locator(e.closeMutedAlert).focus();
    await modPage.keyboard.press('Enter');
    await expect(modPage.locator(e.closeMutedAlert)).toBeHidden();
    await expect(modPage.locator(e.unmuteMicButton)).toBeFocused();
  });

  test('Esc on the alert gives the focus back to the microphone', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await joinWithMutedAlert(session, page, testInfo);
    const modPage = session.modPage.page;

    await modPage.locator(e.closeMutedAlert).focus();
    await modPage.keyboard.press('Escape');
    await expect(modPage.locator(e.closeMutedAlert)).toBeHidden();
    await expect(modPage.locator(e.unmuteMicButton)).toBeFocused();
  });

  test('Esc from elsewhere closes the alert and keeps the focus', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await joinWithMutedAlert(session, page, testInfo);
    const modPage = session.modPage.page;

    await modPage.locator(e.chatBox).focus();
    await modPage.keyboard.press('Escape');
    await expect(modPage.locator(e.closeMutedAlert)).toBeHidden();
    await expect(modPage.locator(e.chatBox)).toBeFocused();
  });
});
