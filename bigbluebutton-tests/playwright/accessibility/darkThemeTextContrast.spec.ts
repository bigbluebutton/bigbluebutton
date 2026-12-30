import { expect, Locator } from '@playwright/test';

import { elements as e } from '../core/elements';
import { test } from '../core/setup/fixtures';
import { openSettings } from '../options/util';
import { JOIN_PARAMETERS } from '../parameters/userdataParameters';
import { MultiUsers } from '../user/multiusers';

const MIN_TEXT_CONTRAST_RATIO = 4.5;
const MIN_FOCUS_CONTRAST_RATIO = 3;
const BBB_FOCUS_CONTROLS = ['Start recording', 'Leave', 'Options'];

type FocusMeasurement = {
  name: string;
  ratio: number;
  indicator: string;
  adjacent: string;
};

const focusIndicatorStyles = (element: Element) =>
  [null, '::before', '::after'].map((pseudo) => {
    const style = getComputedStyle(element, pseudo);
    if (pseudo && ['none', 'normal'].includes(style.content)) return null;
    return {
      outline: style.outline,
      outlineColor: style.outlineColor,
      outlineOffset: style.outlineOffset,
      outlineStyle: style.outlineStyle,
      outlineWidth: style.outlineWidth,
      border: style.borderTop,
      borderColor: style.borderTopColor,
      borderStyle: style.borderTopStyle,
      borderWidth: style.borderTopWidth,
      boxShadow: style.boxShadow,
    };
  });

async function focusContrastRatio(
  name: string,
  focusTarget: Locator,
  indicatorTarget = focusTarget,
  requireFocusVisible = false,
) {
  await expect(focusTarget).toBeVisible();
  await focusTarget.blur();
  const resting = await indicatorTarget.evaluate(focusIndicatorStyles);
  await focusTarget.press('Tab');
  await focusTarget.focus();
  await expect(focusTarget).toBeFocused();
  if (requireFocusVisible) {
    expect(await focusTarget.evaluate((element) => element.matches(':focus-visible'))).toBe(true);
  }

  const focused = await indicatorTarget.evaluate(focusIndicatorStyles);
  const snapshots = { name, resting, focused };
  return indicatorTarget.evaluate((element, { name, resting, focused }): FocusMeasurement => {
    type Rgba = { r: number; g: number; b: number; a: number };
    const parse = (color: string): Rgba | null => {
      const values = color.match(/[\d.]+/g)?.map(Number);
      if (!values || values.length < 3) return null;
      return { r: values[0], g: values[1], b: values[2], a: values[3] ?? 1 };
    };
    const composite = (foreground: Rgba, background: Rgba, opacity = 1): Rgba => {
      const alpha = foreground.a * opacity;
      return {
        r: foreground.r * alpha + background.r * (1 - alpha),
        g: foreground.g * alpha + background.g * (1 - alpha),
        b: foreground.b * alpha + background.b * (1 - alpha),
        a: 1,
      };
    };
    const luminance = ({ r, g, b }: Rgba) => {
      const channel = (value: number) => {
        const normalized = value / 255;
        return normalized <= 0.03928 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };
    const contrast = (first: Rgba, second: Rgba) => {
      const lighter = Math.max(luminance(first), luminance(second));
      const darker = Math.min(luminance(first), luminance(second));
      return (lighter + 0.05) / (darker + 0.05);
    };
    const backgroundFor = (node: Element | null): Rgba => {
      let current = node;
      while (current) {
        const color = parse(getComputedStyle(current).backgroundColor);
        if (color && color.a > 0.01) return color;
        current = current.parentElement;
      }
      return { r: 255, g: 255, b: 255, a: 1 };
    };
    const inner = backgroundFor(element);
    const outer = backgroundFor(element.parentElement);
    const candidates: Array<{ color: string; background: Rgba }> = [];
    focused.forEach((style, index) => {
      if (!style) return;
      const before = resting[index];
      const { outline, outlineColor, outlineOffset, outlineStyle, outlineWidth } = style;
      if (
        (outline !== before?.outline || outlineOffset !== before?.outlineOffset) &&
        parseFloat(outlineWidth) >= 1 &&
        outlineStyle !== 'none'
      ) {
        candidates.push({ color: outlineColor, background: parseFloat(outlineOffset) < 0 ? inner : outer });
      }
      if (style.border !== before?.border && parseFloat(style.borderWidth) >= 1 && style.borderStyle !== 'none') {
        candidates.push({ color: style.borderColor, background: outer });
        candidates.push({ color: style.borderColor, background: inner });
      }
      const shadowLayers = style.boxShadow.split(/,(?![^()]*\))/);
      const restingLayers = before?.boxShadow.split(/,(?![^()]*\))/).map((layer) => layer.trim()) ?? [];
      shadowLayers.forEach((layer) => {
        const color = layer.match(/rgba?\([^)]*\)/)?.[0];
        if (color && !restingLayers.includes(layer.trim())) {
          candidates.push({ color, background: /\binset\b/.test(layer) ? inner : outer });
        }
      });
    });
    const opacity = parseFloat(getComputedStyle(element).opacity) || 1;
    const measured = candidates
      .map(({ color, background }) => {
        const parsed = parse(color);
        return parsed
          ? { color, background, ratio: contrast(composite(parsed, background, opacity), background) }
          : null;
      })
      .filter((candidate): candidate is { color: string; background: Rgba; ratio: number } => candidate !== null)
      .sort((first, second) => second.ratio - first.ratio)[0];
    const rgb = (color: Rgba) => `rgb(${Math.round(color.r)}, ${Math.round(color.g)}, ${Math.round(color.b)})`;
    return {
      name,
      ratio: measured?.ratio ?? 1,
      indicator: measured?.color ?? 'none',
      adjacent: measured ? rgb(measured.background) : rgb(outer),
    };
  }, snapshots);
}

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
  test('keeps uncovered focus indicators visible', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, {
      createParameter: 'record=true',
      joinParameter: JOIN_PARAMETERS.preferDarkTheme,
      testInfo,
    });
    const { modPage } = session;
    const measurements: FocusMeasurement[] = [];

    measurements.push(
      await focusContrastRatio('Start recording', modPage.page.locator(`${e.recordingIndicator} button`)),
      await focusContrastRatio('Whiteboard select tool', modPage.page.locator(e.wbSelectTool)),
      await focusContrastRatio('Leave', modPage.page.locator(e.leaveMeetingDropdown)),
      await focusContrastRatio('Options', modPage.page.locator(e.optionsButton)),
    );

    await openSettings(modPage);
    const dialog = modPage.page.getByRole('dialog');
    measurements.push(
      await focusContrastRatio('Modal Cancel', dialog.getByRole('button', { name: 'Cancel' })),
      await focusContrastRatio('Modal Save', dialog.getByRole('button', { name: 'Save' })),
    );
    const languageSelector = modPage.page.locator(e.languageSelector);
    const languageCombobox = languageSelector.locator('div[role="combobox"]');
    measurements.push(
      await focusContrastRatio(
        'Settings language selector',
        languageCombobox,
        languageSelector.locator('fieldset.MuiOutlinedInput-notchedOutline'),
        true,
      ),
    );

    const displayMeasurements = measurements.map(({ ratio, ...measurement }) => ({
      ...measurement,
      ratio: Number(ratio.toFixed(2)),
    }));
    await testInfo.attach('dark-focus-contrast.json', {
      body: JSON.stringify(displayMeasurements, null, 2),
      contentType: 'application/json',
    });
    console.log(`DARK_FOCUS_CONTRAST=${JSON.stringify(displayMeasurements)}`);
    measurements
      .filter(({ name }) => BBB_FOCUS_CONTROLS.includes(name))
      .forEach(({ name, ratio }) => {
        expect(ratio, `${name} focus indicator`).toBeGreaterThanOrEqual(MIN_FOCUS_CONTRAST_RATIO);
      });
  });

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
