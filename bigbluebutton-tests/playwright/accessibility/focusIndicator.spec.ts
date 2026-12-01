import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { contrastRatioForCssColors, MIN_NON_TEXT_CONTRAST_RATIO } from './nonTextContrast';

const FOCUSABLE_CONTROLS = [e.prevSlide, e.messagesSidebarButton];

// TODO(#26830): promote to @ci after the proxied dev environment can complete session teardown.
// accessibility/menuTriggers.spec.ts times out in the same teardown after its assertions pass.
test.describe.parallel('Accessibility', { tag: '@need-update' }, () => {
  test('keyboard focus indicators meet non-text contrast requirements', async ({ browser, page }, testInfo) => {
    const meetingPage = new Page(browser, page, testInfo);
    await meetingPage.init(true, { shouldCheckAllInitialSteps: false, testInfo });
    await meetingPage.page.keyboard.press('Escape');
    await meetingPage.page.locator(e.messagesSidebarButton).waitFor();

    const assertFocusIndicator = async (selector: string, indicatorIsParent = false) => {
      const control = meetingPage.page.locator(selector).first();
      await meetingPage.page.keyboard.press('Shift');
      await control.focus();

      const indicator = indicatorIsParent ? control.locator('..') : control;
      const styles = await indicator.evaluate((element, focusSelector) => {
        const child = element.querySelector(':scope > span');
        const childStyle = child ? getComputedStyle(child) : null;
        const indicator = child && childStyle?.outlineStyle !== 'none' ? child : element;
        const controlStyle = getComputedStyle(indicator);
        let adjacentElement = element.parentElement;
        while (adjacentElement && getComputedStyle(adjacentElement).backgroundColor === 'rgba(0, 0, 0, 0)') {
          adjacentElement = adjacentElement.parentElement;
        }
        return {
          outlineColor: controlStyle.outlineColor,
          outlineStyle: controlStyle.outlineStyle,
          outlineWidth: parseFloat(controlStyle.outlineWidth),
          adjacentColor: adjacentElement ? getComputedStyle(adjacentElement).backgroundColor : 'rgb(255, 255, 255)',
          focusVisible: document.querySelector(focusSelector)?.matches(':focus-visible') ?? false,
        };
      }, selector);

      expect(styles.focusVisible, `${selector} should match :focus-visible`).toBe(true);
      expect(styles.outlineStyle, `${selector} should have a visible outline`).not.toBe('none');
      expect(styles.outlineWidth, `${selector} should have a visible outline`).toBeGreaterThan(0);
      expect(
        contrastRatioForCssColors(styles.outlineColor, styles.adjacentColor),
        `${selector} focus outline should have at least 3:1 contrast`,
      ).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST_RATIO);
    };

    for (const selector of FOCUSABLE_CONTROLS) {
      await assertFocusIndicator(selector);
    }

    if (await meetingPage.page.locator(e.audioSettingsModal).isVisible()) {
      await meetingPage.page.locator(e.closeModal).click();
    }
    await meetingPage.page.locator(e.timerStopwatchFeature).click();
    await assertFocusIndicator(e.timerPreset10min);

    await meetingPage.page.locator(e.appsGallerySidebarButton).click();
    await assertFocusIndicator(e.appsGallerySearch, true);
  });
});
