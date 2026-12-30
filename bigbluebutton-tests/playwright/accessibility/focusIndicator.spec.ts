import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { test } from '../core/setup/fixtures';
import { blendCssColorWithBackground, contrastRatioForCssColors, MIN_NON_TEXT_CONTRAST_RATIO } from './nonTextContrast';

const FOCUSABLE_CONTROLS = [e.prevSlide, e.multiUsersWhiteboardOn, e.fitToWidthButton, e.messagesSidebarButton];

// TODO(#26830): promote to @ci after the proxied dev environment can complete session teardown.
// accessibility/menuTriggers.spec.ts times out in the same teardown after its assertions pass.
test.describe.parallel('Accessibility', { tag: '@need-update' }, () => {
  test('focus indicator blending preserves color alpha', () => {
    expect(blendCssColorWithBackground('rgba(15, 112, 215, 0.2)', 'rgb(255, 255, 255)', 0.5)).toBe(
      'rgb(231, 241, 251)',
    );
  });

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
        const outlineIsTransparent = /^rgba\([^)]*,\s*0\)$/.test(controlStyle.outlineColor);
        const usesBoxShadow = controlStyle.outlineStyle === 'none' || outlineIsTransparent;
        let adjacentElement = element.parentElement;
        while (adjacentElement && getComputedStyle(adjacentElement).backgroundColor === 'rgba(0, 0, 0, 0)') {
          adjacentElement = adjacentElement.parentElement;
        }
        const adjacentColor = adjacentElement
          ? getComputedStyle(adjacentElement).backgroundColor
          : 'rgb(255, 255, 255)';
        const fillColor =
          controlStyle.backgroundColor === 'rgba(0, 0, 0, 0)' ? adjacentColor : controlStyle.backgroundColor;
        const indicators = usesBoxShadow
          ? controlStyle.boxShadow.split(/,(?![^()]*\))/).flatMap((layer) => {
              const color = layer.match(/rgba?\([^)]*\)/)?.[0];
              return color ? [{ color, background: /\binset\b/.test(layer) ? fillColor : adjacentColor }] : [];
            })
          : [{ color: controlStyle.outlineColor, background: adjacentColor }];
        return {
          indicators,
          outlineStyle: controlStyle.outlineStyle,
          outlineWidth: parseFloat(controlStyle.outlineWidth),
          boxShadow: controlStyle.boxShadow,
          effectiveOpacity: element.matches('[aria-disabled="true"]') ? parseFloat(controlStyle.opacity) : 1,
          focusVisible: document.querySelector(focusSelector)?.matches(':focus-visible') ?? false,
          usesBoxShadow,
        };
      }, selector);

      expect(styles.focusVisible, `${selector} should match :focus-visible`).toBe(true);
      if (styles.usesBoxShadow) {
        expect(styles.boxShadow, `${selector} should have a visible box shadow`).not.toBe('none');
      } else {
        expect(styles.outlineStyle, `${selector} should have a visible outline`).not.toBe('none');
        expect(styles.outlineWidth, `${selector} should have a visible outline`).toBeGreaterThan(0);
      }
      expect(styles.indicators, `${selector} should have a parseable focus indicator color`).not.toHaveLength(0);
      const indicatorContrast = Math.max(
        ...styles.indicators.map(({ color, background }) =>
          contrastRatioForCssColors(
            blendCssColorWithBackground(color, background, styles.effectiveOpacity),
            background,
          ),
        ),
      );
      expect(
        indicatorContrast,
        `${selector} focus indicator should have at least 3:1 contrast (${JSON.stringify(styles.indicators)})`,
      ).toBeGreaterThanOrEqual(MIN_NON_TEXT_CONTRAST_RATIO);
    };

    for (const selector of FOCUSABLE_CONTROLS) {
      await assertFocusIndicator(selector);
    }

    if (await meetingPage.page.locator(e.audioSettingsModal).isVisible()) {
      await meetingPage.page.locator(e.closeModal).click();
    }
    await meetingPage.page.locator(e.settingsSidebarButton).click();
    const regularDisabledButton = 'button[data-test="decreaseFontSize"]';
    await meetingPage.page.locator(regularDisabledButton).evaluate((element) => {
      element.removeAttribute('disabled');
      element.setAttribute('aria-disabled', 'true');
    });
    await assertFocusIndicator(regularDisabledButton);
    await meetingPage.page.keyboard.press('Escape');

    await meetingPage.page.locator(e.timerStopwatchFeature).click();
    await assertFocusIndicator(e.timerPreset10min);

    await meetingPage.page.locator(e.appsGallerySidebarButton).click();
    await assertFocusIndicator(e.appsGallerySearch, true);
  });
});
