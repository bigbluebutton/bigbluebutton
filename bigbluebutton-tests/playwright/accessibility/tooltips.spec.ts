import { devices, expect, Locator, Page as PlaywrightPage, TestInfo } from '@playwright/test';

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

    await modPage.locator(e.usersListSidebarButton).click();
    const muteAllUsers = modPage.locator(e.muteAllUsers);
    await muteAllUsers.focus();
    await expect(tooltip).toContainText(e.muteAllUsersDescription);
    await expect(muteAllUsers).toHaveAttribute('aria-describedby', /^(?!.*\btippy-).+$/);
    await expect(muteAllUsers).toHaveAccessibleDescription(e.muteAllUsersDescription);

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

  for (const layout of ['desktop', 'phone', 'phone landscape'] as const) {
    test(`closing the alert focuses the audio menu when mute is disabled (${layout})`, async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const meetingContext =
        layout === 'desktop'
          ? context
          : await browser.newContext(layout === 'phone' ? devices['Pixel 7'] : devices['Pixel 7 landscape']);
      const meetingPage = layout === 'desktop' ? page : await meetingContext.newPage();
      const session = new MultiUsers(browser, meetingContext);
      await joinWithMutedAlert(session, meetingPage, testInfo);
      const modPage = session.modPage.page;

      await modPage.locator(e.closeMutedAlert).focus();
      await modPage.locator('.bbb-mute-toggle').evaluate((button) => {
        button.setAttribute('disabled', '');
      });
      await modPage.keyboard.press('Enter');
      await expect(modPage.locator(e.closeMutedAlert)).toBeHidden();
      await expect(modPage.locator('[data-test="audioDropdownMenu"]')).toBeFocused();
    });
  }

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

async function clickControlPoint(page: PlaywrightPage, control: Locator, verticalFraction: number) {
  const { x, y, width, height } = await box(control);
  const point = { x: x + width / 2, y: y + 2 + (height - 4) * verticalFraction };
  expect(
    await control.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point),
    `click target for ${control}`,
  ).toBe(true);
  await page.mouse.click(point.x, point.y);
}

test(
  'an audio device tooltip leaves the microphone usable',
  { tag: ['@ci', '@media'] },
  async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await page.setViewportSize({ width: 1366, height: 768 });
    await session.initModPage(page, { testInfo, shouldCloseAudioModal: false });
    await session.modPage.joinMicrophone({ shouldUnmute: false });

    const arrow = page.locator(e.audioDropdownMenu);
    const microphone = page.locator(e.unmuteMicButton);
    await arrow.click();
    await page.keyboard.press('Escape');
    await expect(arrow).toBeFocused();
    await expect(page.locator(e.visibleTooltip)).toBeVisible();

    await expect(page.locator(e.visibleTooltip)).toHaveCSS('visibility', 'visible');
    await page.waitForTimeout(350);
    for (const selector of [e.unmuteMicButton, e.prevSlide, e.skipSlide, e.nextSlide]) {
      const control = page.locator(selector);
      if (await control.isVisible()) {
        const { x, y, width, height } = await box(control);
        for (const offset of [2, height / 2, height - 2]) {
          const point = { x: x + width / 2, y: y + offset };
          expect(
            await control.evaluate((element, { x, y }) => element.contains(document.elementFromPoint(x, y)), point),
            `tooltip intercepts ${selector} at offset ${offset}`,
          ).toBe(true);
        }
      }
    }
    await clickControlPoint(page, microphone, 0.5);
    await expect(page.locator(e.muteMicButton)).toBeVisible();
  },
);

for (const [width, height] of [
  [1366, 768],
  [800, 600],
]) {
  for (const direction of ['ltr', 'rtl']) {
    for (const fontSize of [16, 12]) {
      test(
        `media tooltip hit targets at ${width}x${height}, ${direction}, ${fontSize}px`,
        { tag: ['@ci', '@media'] },
        async ({ browser, context, page }, testInfo) => {
          const session = new MultiUsers(browser, context);
          await page.setViewportSize({ width, height });
          await session.initModPage(page, {
            testInfo,
            joinParameter: direction === 'rtl' ? 'userdata-bbb_override_default_locale=ar' : undefined,
          });
          await page.evaluate((size) => {
            document.documentElement.style.fontSize = `${size}px`;
          }, fontSize);
          await expect(page.locator('html')).toHaveAttribute('dir', direction);

          const microphone = page.locator(e.unmuteMicButton);
          const camera = page.locator(e.leaveVideo);
          const audioArrow = page.locator(e.audioDropdownMenu);
          const videoArrow = page.locator(e.videoDropdownMenu);
          const tooltip = page.locator(e.visibleTooltip);
          const targets = [page.locator(e.prevSlide), page.locator(e.skipSlide), page.locator(e.nextSlide)];
          await expect(page.locator(e.skipSlide)).toBeVisible();
          await page.locator(e.nextSlide).click();
          await expect(page.locator(e.prevSlide)).toBeEnabled();
          const tools = page.locator('#whiteboard-element button[data-testid^="tools."]:visible');
          await expect(tools.first()).toBeVisible();
          for (const tool of await tools.all()) {
            const reachable = await tool.evaluate((element) => {
              const { x, y, width, height } = element.getBoundingClientRect();
              return element.contains(document.elementFromPoint(x + width / 2, y + height / 2));
            });
            if (reachable && (await tool.isEnabled())) targets.push(tool);
          }

          const checkTooltip = async (trigger: Locator, hitTargets = targets) => {
            for (const viaKeyboard of [false, true]) {
              await moveMouseAway(page);
              await page.keyboard.press('Escape');
              await page.locator(e.chatBox).focus();
              if (!viaKeyboard) {
                await trigger.hover();
              } else if (trigger === audioArrow || trigger === videoArrow) {
                await trigger.focus();
                await page.keyboard.press('Enter');
                await expect(trigger).toHaveAttribute('aria-expanded', 'true');
                await page.keyboard.press('Escape');
                await expect(trigger).toBeFocused();
              } else {
                await trigger.focus();
              }
              await expect
                .poll(
                  () =>
                    trigger.evaluate((element, selector) => {
                      const { _tippy: tippy } = element as HTMLElement & { _tippy?: { popper: HTMLElement } };
                      const visible = document.querySelectorAll(selector);
                      return visible.length === 1 && visible[0] === tippy?.popper;
                    }, e.visibleTooltip),
                  { message: `tooltip on ${trigger}, keyboard=${viaKeyboard}` },
                )
                .toBe(true);

              for (const settled of [false, true]) {
                if (settled) await expect(tooltip.locator('.tippy-box')).toHaveCSS('opacity', '1');
                const hits = await Promise.all(
                  hitTargets.map(async (target) => {
                    await expect(target).toBeEnabled();
                    return target.evaluate((element) => {
                      const { x, y, width, height } = element.getBoundingClientRect();
                      return [2, height / 2, height - 2].map((offset) =>
                        element.contains(document.elementFromPoint(x + width / 2, y + offset)),
                      );
                    });
                  }),
                );
                hits.forEach((hitResults, index) => {
                  expect
                    .soft(
                      hitResults,
                      `hit targets for ${hitTargets[index]} while ${trigger} is open (keyboard=${viaKeyboard}, settled=${settled})`,
                    )
                    .toEqual([true, true, true]);
                });
              }
            }
          };

          const joinAudio = page.locator(e.joinAudio);
          await checkTooltip(joinAudio);
          await joinAudio.click();
          await session.modPage.joinMicrophone({ shouldUnmute: false });
          await session.modPage.shareWebcam();
          targets.push(microphone, camera);

          const requiredAdditionalTriggers = [e.startScreenSharing, e.reactionsButton, e.raiseHandBtn];
          const optionalAdditionalTriggers = [e.minimizePresentation, e.mediaAreaButton];
          const triggers = [audioArrow, videoArrow, microphone, camera];
          for (const selector of requiredAdditionalTriggers) {
            const control = page.locator(selector);
            await expect(control).toBeVisible();
            triggers.push(control);
          }
          for (const selector of optionalAdditionalTriggers) {
            const control = page.locator(selector);
            if (
              (await control.count()) &&
              (await control.isVisible()) &&
              (await control.evaluate((element) => element.id.startsWith('tooltip-trigger-')))
            ) {
              triggers.push(control);
            }
          }
          const testedIds = new Set(await Promise.all(triggers.map((trigger) => trigger.getAttribute('id'))));
          for (const trigger of await page
            .locator('#ActionsBar button[id^="tooltip-trigger-"]:visible:enabled')
            .all()) {
            const id = await trigger.getAttribute('id');
            if (!testedIds.has(id)) triggers.push(trigger);
          }
          for (const trigger of triggers) await checkTooltip(trigger);

          const toolbarTargets = [...targets];
          const targetIds = new Set(await Promise.all(targets.map((target) => target.getAttribute('id'))));
          for (const button of await page.locator('#ActionsBar button:visible:enabled').all()) {
            const id = await button.getAttribute('id');
            if ((!id || !targetIds.has(id)) && (await button.isEnabled())) toolbarTargets.push(button);
          }
          const toolbarTriggers = page.locator(
            '#presentationToolbarWrapper [id^="tooltip-trigger-"]:is(button,select,a,[role="button"],[tabindex]):visible:enabled',
          );
          await expect(toolbarTriggers.first()).toBeVisible();
          const enabledToolbarTriggers: Locator[] = [];
          for (const trigger of await toolbarTriggers.all()) {
            if (await trigger.isEnabled()) {
              const id = await trigger.getAttribute('id');
              enabledToolbarTriggers.push(trigger);
              if (!targetIds.has(id)) toolbarTargets.push(trigger);
            }
          }
          for (const trigger of enabledToolbarTriggers) await checkTooltip(trigger, toolbarTargets);

          const slideSelector = page.locator(e.skipSlide);
          const initialSlide = await slideSelector.inputValue();
          await audioArrow.focus();
          await expect(tooltip).toBeVisible();
          await clickControlPoint(page, page.locator(e.nextSlide), 0);
          await expect(slideSelector).not.toHaveValue(initialSlide);
          await audioArrow.focus();
          await expect(tooltip).toBeVisible();
          await expect(tooltip.locator('.tippy-box')).toHaveCSS('opacity', '1');
          await clickControlPoint(page, page.locator(e.prevSlide), 1);
          await expect(slideSelector).toHaveValue(initialSlide);
          await audioArrow.focus();
          await expect(tooltip).toBeVisible();
          await clickControlPoint(page, slideSelector, 0.5);
          await expect(slideSelector).toBeFocused();
          await page.keyboard.press('ArrowDown');
          await page.keyboard.press('Enter');
          await expect(slideSelector).not.toHaveValue(initialSlide);

          if (width === 800) {
            await clickControlPoint(page, page.locator(e.minimizePresentation), 0.5);
            await expect(slideSelector).toBeHidden();
            await videoArrow.focus();
            await expect(tooltip).toBeVisible();
            const cameraMenu = page.locator(e.dropdownWebcamButton);
            await clickControlPoint(page, cameraMenu, 0.5);
            await expect(cameraMenu).toHaveAttribute('aria-expanded', 'true');
            const menuId = await cameraMenu.getAttribute('aria-controls');
            expect(menuId, 'the camera trigger should identify its open menu').toBeTruthy();
            const popup = page.locator(`[id="${menuId}"]`);
            await expect(popup).toBeVisible();
            await page.keyboard.press('Escape');
            // The modal backdrop can still cover the camera toggle after aria-expanded changes.
            await expect(popup).toHaveCount(0);
            await expect(cameraMenu).toBeFocused();
          }
          await videoArrow.focus();
          await expect(tooltip).toBeVisible();
          await clickControlPoint(page, camera, 0.5);
          await expect(page.locator(e.joinVideo)).toBeVisible();
        },
      );
    }
  }
}

test(
  'a device tooltip stays open in the passage and releases hover outside it',
  { tag: ['@ci', '@media'] },
  async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await page.setViewportSize({ width: 1366, height: 768 });
    await session.initModPage(page, { testInfo, shouldCloseAudioModal: false });
    await session.modPage.joinMicrophone({ shouldUnmute: false });
    const arrow = page.locator(e.audioDropdownMenu);
    const microphone = page.locator(e.unmuteMicButton);
    const tooltip = page.locator(e.visibleTooltip);
    const arrowBox = await box(arrow);
    const microphoneBox = await box(microphone);

    await arrow.hover();
    await expect(tooltip).toContainText('Change audio device');
    await expect(tooltip.locator('.tippy-box')).toHaveCSS('opacity', '1');
    const popup = await box(tooltip);
    const fraction = 0.1;
    const y = arrowBox.y - (arrowBox.y - popup.y - popup.height) * fraction;
    const left = arrowBox.x + (popup.x - arrowBox.x) * fraction;
    const right = arrowBox.x + arrowBox.width + (popup.x + popup.width - arrowBox.x - arrowBox.width) * fraction;
    const pause = await microphone.evaluate(
      (element, { left, right, y }) => {
        for (let x = Math.ceil(left); x < right; x += 1) {
          if (element.contains(document.elementFromPoint(x, y))) return { x, y };
        }
        return null;
      },
      { left, right, y },
    );
    expect(pause, 'the passage crosses an edge of the microphone button').not.toBeNull();
    if (!pause) throw new Error('missing point on the microphone edge');
    await page.mouse.move(pause.x, pause.y, { steps: 10 });
    await page.waitForTimeout(300);
    await expect(tooltip).toContainText('Change audio device');
    await page.mouse.move(popup.x + popup.width / 2, popup.y + popup.height / 2, { steps: 15 });
    await expect(tooltip).toContainText('Change audio device');
    await page.keyboard.press('Escape');
    await expect(tooltip).toHaveCount(0);

    await arrow.hover();
    await expect(tooltip).toContainText('Change audio device');
    await page.mouse.move(microphoneBox.x + microphoneBox.width / 2, microphoneBox.y + microphoneBox.height / 2);
    await expect(tooltip).toContainText('Unmute');
  },
);
