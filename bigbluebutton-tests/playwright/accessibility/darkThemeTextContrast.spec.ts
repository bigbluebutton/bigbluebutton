import { expect, Locator } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { openSettings } from '../options/util';
import { JOIN_PARAMETERS } from '../parameters/userdataParameters';
import { MultiUsers } from '../user/multiusers';

const MIN_TEXT_CONTRAST_RATIO = 4.5;

async function textContrastRatio(locator: Locator) {
  return locator.evaluate((element) => {
    type Rgb = { r: number; g: number; b: number };

    const parseRgb = (color: string): Rgb => {
      const channels = color.match(/[\d.]+/g)?.map(Number);
      if (!channels || channels.length < 3) throw new Error(`Unsupported color: ${color}`);
      return { r: channels[0], g: channels[1], b: channels[2] };
    };
    const luminance = ({ r, g, b }: Rgb) => {
      const normalize = (channel: number) => {
        const value = channel / 255;
        return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * normalize(r) + 0.7152 * normalize(g) + 0.0722 * normalize(b);
    };
    const effectiveBackground = (node: Element): string => {
      let current: Element | null = node;
      while (current) {
        const background = getComputedStyle(current).backgroundColor;
        if (background !== 'rgba(0, 0, 0, 0)' && background !== 'transparent') return background;
        current = current.parentElement;
      }
      return 'rgb(255, 255, 255)';
    };

    const foregroundLuminance = luminance(parseRgb(getComputedStyle(element).color));
    const backgroundLuminance = luminance(parseRgb(effectiveBackground(element)));
    return (
      (Math.max(foregroundLuminance, backgroundLuminance) + 0.05) /
      (Math.min(foregroundLuminance, backgroundLuminance) + 0.05)
    );
  });
}

async function expectTextContrast(locator: Locator) {
  await expect(locator).toBeVisible();
  expect(await textContrastRatio(locator)).toBeGreaterThanOrEqual(MIN_TEXT_CONTRAST_RATIO);
}

test.describe.parallel('Dark theme text contrast', { tag: '@ci' }, () => {
  test('keeps primary text and highlighted menu items readable', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { joinParameter: JOIN_PARAMETERS.preferDarkTheme, testInfo });
    const { modPage } = session;

    await openSettings(modPage);
    await expectTextContrast(modPage.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }));
    await modPage.page.keyboard.press('Escape');

    await modPage.fill(e.chatBox, e.markdownMessage);
    await modPage.waitAndClick(e.sendButton);
    await expectTextContrast(modPage.page.locator(`${e.chatUserMessageText} ${e.chatMessageLink}`).last());

    await modPage.waitAndClick(e.optionsButton);
    const highlightedMenuItem = modPage.page.locator('#app-settings-dropdown-menu [role="menuitem"]').first();
    await highlightedMenuItem.focus();
    await expectTextContrast(highlightedMenuItem);
  });
});
