import { expect, Locator, Page as PlaywrightPage } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { MultiUsers } from '../user/multiusers';

async function box(locator: Locator) {
  const rect = await locator.boundingBox();
  if (!rect) throw new Error('element has no bounding box');
  return rect;
}

function fullyCovers(cover: { x: number; y: number; width: number; height: number }, target: typeof cover) {
  return (
    target.x >= cover.x &&
    target.y >= cover.y &&
    target.x + target.width <= cover.x + cover.width &&
    target.y + target.height <= cover.y + cover.height
  );
}

async function moveMouseAway(page: PlaywrightPage) {
  await page.mouse.move(0, 0);
}

test.describe.parallel('Accessible tooltips and toasts', { tag: '@ci' }, () => {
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

    // The tooltip says more than the name: it describes the control, and only it does
    const connectionStatusButton = modPage.locator(e.connectionStatusBtn);
    await connectionStatusButton.focus();
    await expect(tooltip).toHaveCount(1);
    const tooltipId = await tooltip.getAttribute('id');
    expect(tooltipId, 'the shown tooltip should have an id').toBeTruthy();
    await expect(connectionStatusButton).toHaveAttribute('aria-describedby', tooltipId!);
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

  test('a toast that stays on screen does not cover the whiteboard controls', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo, createParameter: 'record=true' });
    const modPage = session.modPage.page;

    // Alone on screen, the toast sits where it would hide the most
    await session.modPage.closeAllToastNotifications();
    // The recording confirmation stays until it is answered
    await session.modPage.waitAndClick(e.recordingIndicator);
    const toast = modPage.locator(`.Toastify__toast:has(${e.cancelRecordingButton})`);
    await expect(toast).toBeVisible();
    // let the enter animation finish before measuring
    await modPage.waitForTimeout(1000);
    const toastBox = await box(toast);
    for (const selector of [e.wbUndo, e.wbRedo, e.whiteboardOptionsButton]) {
      const controlBox = await box(modPage.locator(selector));
      expect(fullyCovers(toastBox, controlBox), `${selector} should not be hidden by the toast`).toBe(false);
    }
    await session.modPage.waitAndClick(e.cancelRecordingButton);
  });
});
