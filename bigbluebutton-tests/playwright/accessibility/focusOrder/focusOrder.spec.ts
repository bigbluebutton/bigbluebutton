import { expect, Locator } from '@playwright/test';

import { joinMutedMicrophone } from '../../audio/util';
import { elements as e } from '../../core/elements';
import { linkIssue } from '../../core/helpers';
import { test } from '../../core/setup/fixtures';
import { openSettings } from '../../options/util';
import { EXTERNAL_VIDEO_URL, routeExternalVideo } from '../../presentation/util';
import { MultiUsers } from '../../user/multiusers';
import { openUserListIfClosed } from '../../user/util';

const activateWithKeyboard = async (locator: Locator) => {
  await locator.focus();
  await locator.page().keyboard.press('Enter');
};

test.describe.parallel('Keyboard focus order', { tag: '@ci' }, () => {
  test.beforeEach(() => linkIssue(26772));

  test('keeps slide shortcuts working while the next slide button has focus', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const next = page.locator(e.nextSlide);
    const slide = page.locator(e.skipSlide);

    await expect(slide).toHaveValue('1');
    await next.click();
    await expect(slide).toHaveValue('2');
    await expect(next).toBeFocused();

    await page.keyboard.press('ArrowRight');
    await expect(slide).toHaveValue('3');
    await expect(next).toBeFocused();

    await page.keyboard.press('ArrowLeft');
    await expect(slide).toHaveValue('2');
    await expect(next).toBeFocused();
  });

  test('does not leave a keyboard focus ring after a mouse click', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const button = session.modPage.page.locator(e.raiseHandBtn);

    await button.click();
    const focusedButton = session.modPage.page.locator(e.lowerHandBtn);
    const ring = focusedButton.locator(':scope > span').first();

    await expect(focusedButton).toBeFocused();
    await expect(ring).toHaveCSS('box-shadow', 'none');
    expect(await focusedButton.evaluate((element) => element.matches(':focus-visible'))).toBeFalsy();

    await session.modPage.page.keyboard.press('Tab');
    await focusedButton.focus();
    await expect(ring).not.toHaveCSS('box-shadow', 'none');
    expect(await focusedButton.evaluate((element) => element.matches(':focus-visible'))).toBeTruthy();

    await focusedButton.evaluate((element) => element.blur());
    await focusedButton.click();
    const loweredButton = session.modPage.page.locator(e.raiseHandBtn);
    await expect(loweredButton).toBeFocused();
    await expect(loweredButton.locator(':scope > span').first()).toHaveCSS('box-shadow', 'none');
    expect(await loweredButton.evaluate((element) => element.matches(':focus-visible'))).toBeFalsy();

    const assertPointerAndKeyboardFocus = async (
      beforeSelector: string,
      afterSelector: string,
      ringSelector?: string,
      checkKeyboard = true,
    ) => {
      const before = session.modPage.page.locator(beforeSelector);
      await before.evaluate((element) => element.blur());
      await session.modPage.page.mouse.move(5, 400);
      const restingRing = ringSelector ? before.locator(ringSelector).first() : before;
      const restingBoxShadow = await restingRing.evaluate((element) => getComputedStyle(element).boxShadow);
      const restingBackground = await restingRing.evaluate((element) => getComputedStyle(element).backgroundColor);

      await before.click();
      await session.modPage.page.mouse.move(5, 400);
      const after = session.modPage.page.locator(afterSelector);
      const clickedRing = ringSelector ? after.locator(ringSelector).first() : after;
      await expect(after).toBeFocused();
      await expect(clickedRing).toHaveCSS('box-shadow', restingBoxShadow);
      await expect(clickedRing).toHaveCSS('background-color', restingBackground);
      expect(await after.evaluate((element) => element.matches(':focus-visible'))).toBeFalsy();

      if (checkKeyboard) {
        await session.modPage.page.keyboard.press('Tab');
        await after.focus();
        await expect(clickedRing).not.toHaveCSS('box-shadow', 'none');
      }
    };

    await assertPointerAndKeyboardFocus(e.nextSlide, e.nextSlide, ':scope > span');
    await assertPointerAndKeyboardFocus(e.prevSlide, e.prevSlide, ':scope > span', false);
    await session.modPage.page.locator(e.nextSlide).click();
    await session.modPage.page.keyboard.press('Shift');
    await session.modPage.page.locator(e.prevSlide).focus();
    await expect(session.modPage.page.locator(e.prevSlide).locator(':scope > span').first()).not.toHaveCSS(
      'box-shadow',
      'none',
    );
    await assertPointerAndKeyboardFocus(e.minimizePresentation, e.restorePresentation, ':scope > span');
    await assertPointerAndKeyboardFocus(e.restorePresentation, e.minimizePresentation, ':scope > span');

    await openSettings(session.modPage);
    await assertPointerAndKeyboardFocus(e.increaseFontSize, e.increaseFontSize);
    await assertPointerAndKeyboardFocus(e.decreaseFontSize, e.decreaseFontSize);
  });

  test('keeps focus through view switches and button state changes', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await activateWithKeyboard(modPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(modPage.page.locator(`${e.managePresentations} button`));
    await expect(modPage.page.locator('[data-test="mediaSharingSubviewTitle"]')).toBeFocused();

    await modPage.page.keyboard.press('Escape');
    await activateWithKeyboard(modPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(modPage.page.locator('[data-test="shareExternalVideo"] button'));
    await expect(modPage.page.locator('[data-test="mediaSharingSubviewTitle"]')).toBeFocused();

    await modPage.page.keyboard.press('Escape');
    for (const [before, after] of [
      [e.raiseHandBtn, e.lowerHandBtn],
      [e.lowerHandBtn, e.raiseHandBtn],
      [e.nextSlide, e.nextSlide],
      [e.prevSlide, e.prevSlide],
      [e.minimizePresentation, e.restorePresentation],
      [e.restorePresentation, e.minimizePresentation],
    ]) {
      await activateWithKeyboard(modPage.page.locator(before));
      await expect(modPage.page.locator(after)).toBeFocused();
    }

    await openSettings(modPage);
    await activateWithKeyboard(modPage.page.locator(e.increaseFontSize));
    await expect(modPage.page.locator(e.increaseFontSize)).toBeFocused();
  });

  test('restores focus after entering application fullscreen', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const options = page.locator(e.optionsButton);

    await activateWithKeyboard(options);
    await activateWithKeyboard(page.getByRole('menuitem', { name: 'Fullscreen Application' }));
    await expect.poll(() => page.evaluate(() => Boolean(document.fullscreenElement))).toBe(true);
    await expect(options).toBeFocused();
  });

  test('keeps focus on Media Area when reopening after Escape', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const media = page.locator(e.mediaAreaButton);
    const slides = page.locator(`${e.managePresentations} button`);

    await activateWithKeyboard(media);
    await activateWithKeyboard(slides);
    await expect(page.locator('[data-test="mediaSharingSubviewTitle"]')).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(slides).toBeHidden();
    await expect(media).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(slides).toBeVisible();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) => {
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
        }),
    );
    await expect(media).toBeFocused();
  });

  test('moves focus to the request-to-present waiting status', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;

    await activateWithKeyboard(userPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(userPage.page.locator(e.requestPresenterButton));
    await expect(userPage.page.locator('[data-test="waitingPresenterStatus"]')).toBeFocused();
    await modPage.page.locator(e.approvePresenter).click();
    await expect(userPage.page.locator('[data-test="startScreenShare"] button')).toBeFocused();
  });

  test('returns focus to request presenter after a denied request', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;

    await activateWithKeyboard(userPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(userPage.page.locator(e.requestPresenterButton));
    await expect(userPage.page.locator('[data-test="waitingPresenterStatus"]')).toBeFocused();
    await modPage.page.locator(e.denyPresenter).click();
    await expect(userPage.page.locator(e.requestPresenterButton)).toBeFocused();
    await expect(userPage.page.locator('#mediaAreaDropUp')).toBeVisible();
  });

  test('does not move focus after promotion while the media area is closed', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;

    await activateWithKeyboard(userPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(userPage.page.locator(e.requestPresenterButton));
    await expect(userPage.page.locator('[data-test="waitingPresenterStatus"]')).toBeFocused();
    await userPage.page.keyboard.press('Escape');
    await expect(userPage.page.locator('#mediaAreaDropUp')).toBeHidden();
    const attendeeControl = userPage.page.locator(e.raiseHandBtn);
    await attendeeControl.focus();
    await modPage.page.locator(e.approvePresenter).click();
    await expect(userPage.page.locator(e.nextSlide)).toBeVisible();
    await expect(attendeeControl).toBeFocused();
    await activateWithKeyboard(userPage.page.locator(e.mediaAreaButton));
    await expect(userPage.page.locator(e.mediaAreaButton)).toBeFocused();
  });

  test('focuses a retained media subview after presenter approval', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;

    await session.makePresenter();
    await activateWithKeyboard(userPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(userPage.page.locator('[data-test="shareExternalVideo"] button'));
    await expect(userPage.page.locator('[data-test="mediaSharingSubviewTitle"]')).toBeFocused();
    await modPage.page.locator(e.currentUser).locator(e.moreOptionsUserItemButton).click();
    await modPage.page.locator(e.takePresenter).click();
    await expect(userPage.page.locator(e.requestPresenterButton)).toBeVisible();
    await activateWithKeyboard(userPage.page.locator(e.requestPresenterButton));
    await modPage.page.locator(e.approvePresenter).click();
    await expect(userPage.page.locator('[data-test="mediaSharingSubviewTitle"]')).toBeFocused();
  });

  test('returns focus to the screen share option after stopping screen sharing', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await activateWithKeyboard(modPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(modPage.page.locator('[data-test="startScreenShare"] button'));
    await expect(modPage.page.locator(e.screenShareVideo)).toBeVisible();
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
    await activateWithKeyboard(modPage.page.locator('button[data-test="StopSharing"]'));
    await expect(modPage.page.locator('[data-test="startScreenShare"] button')).toBeFocused();
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
  });

  test('returns focus to the camera option after stopping camera as content', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await modPage.waitAndClick(e.mediaAreaButton);
    await modPage.waitAndClick(e.shareCameraAsContent);
    await modPage.hasElement(e.videoPreview, 'should display the camera preview when sharing camera as content');
    await modPage.waitAndClick(e.startCameraAsContent);
    await modPage.hasElement(e.screenShareVideo, 'should display camera as content');
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
    await activateWithKeyboard(modPage.page.locator('button[data-test="StopSharing"]'));
    await expect(modPage.page.locator('[data-test="cameraAsContent"] button')).toBeFocused();
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
  });

  test('returns focus to the video link option after stopping an external video', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    await routeExternalVideo(context);
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    const { modPage } = session;

    await activateWithKeyboard(modPage.page.locator(e.mediaAreaButton));
    await activateWithKeyboard(modPage.page.locator('[data-test="shareExternalVideo"] button'));
    await modPage.page.locator('input[data-test="externalVideoUrlInput"]').fill(EXTERNAL_VIDEO_URL);
    await activateWithKeyboard(modPage.page.locator('button[data-test="ShareExternalVideo"]'));
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
    await activateWithKeyboard(modPage.page.locator('button[data-test="StopSharing"]'));
    await expect(modPage.page.locator('[data-test="shareExternalVideo"] button')).toBeFocused();
    await expect(modPage.page.locator('#mediaAreaDropUp')).toBeVisible();
  });

  test('moves focus to replacement content and restores confirmation triggers', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { createParameter: 'record=true', testInfo });
    await session.initModPage2(context, { testInfo });
    await session.initUserPage(context, { testInfo });
    const { modPage, modPage2, userPage } = session;

    await activateWithKeyboard(modPage.page.locator(e.recordingIndicator).locator('button').first());
    await expect(modPage.page.locator(e.cancelRecordingButton)).toBeFocused();
    await modPage.page.keyboard.press('Escape');
    await expect(modPage.page.locator(e.recordingIndicator).locator('button').first()).toBeFocused();

    await modPage.page.keyboard.press('Enter');
    const reopenedCancel = modPage.page.locator(e.cancelRecordingButton).last();
    await expect(reopenedCancel).toBeFocused();
    const unexpectedFocus = await reopenedCancel.evaluate((button) => {
      const toast = button.closest('[id]');
      if (!toast) throw new Error('The confirmation toast has no ID');
      const changes: string[] = [];
      const log = (target: EventTarget | null, event: string) => {
        if (!(target instanceof Element) || !toast.contains(target) || target.closest('[class*="exit"]')) {
          changes.push(`${event}: ${target instanceof Element ? target.outerHTML.slice(0, 200) : String(target)}`);
        }
      };
      return new Promise<string[]>((resolve) => {
        const onFocusIn = (event: FocusEvent) => log(event.target, event.type);
        const onFocusOut = (event: FocusEvent) => log(event.relatedTarget, event.type);
        document.addEventListener('focusin', onFocusIn, true);
        document.addEventListener('focusout', onFocusOut, true);
        setTimeout(() => {
          document.removeEventListener('focusin', onFocusIn, true);
          document.removeEventListener('focusout', onFocusOut, true);
          log(document.activeElement, 'end of observation');
          resolve(changes);
        }, 1500);
      });
    });
    expect(unexpectedFocus).toEqual([]);

    await modPage.page.locator(e.leaveMeetingDropdown).focus();
    await activateWithKeyboard(modPage2.page.locator(e.recordingIndicator).locator('button').first());
    await activateWithKeyboard(modPage2.page.locator(e.confirmRecordingButton));
    await expect(modPage.page.locator(e.recordingIndicator).locator('button').first()).toHaveAttribute(
      'aria-label',
      'Pause recording',
    );
    await expect(modPage.page.locator(e.leaveMeetingDropdown)).toBeFocused();

    await activateWithKeyboard(reopenedCancel);
    await expect(modPage.page.locator(e.recordingIndicator).locator('button').first()).toBeFocused();

    await activateWithKeyboard(modPage.page.locator(e.leaveMeetingDropdown));
    await activateWithKeyboard(modPage.page.locator(e.endMeetingButton));
    await expect(modPage.page.locator(e.confirmationModalCancel)).toBeFocused();
    await modPage.page.keyboard.press('Escape');
    await expect(modPage.page.locator(e.leaveMeetingDropdown)).toBeFocused();

    await modPage.waitAndClick(e.pollSidebarButton);
    await modPage.waitAndClick(e.pollLetterAlternatives);
    await activateWithKeyboard(modPage.page.locator(e.startPoll));
    await expect(modPage.page.locator(e.cancelPollBtn)).toBeFocused();
    await modPage.page.locator(e.leaveMeetingDropdown).focus();
    await userPage.waitAndClick(e.pollAnswerOptionBtn);
    await expect(
      modPage.page.locator(e.pollLiveResultRow).filter({ hasText: userPage.username }).locator(e.userVoteLiveResult),
    ).toHaveText('A');
    await expect(modPage.page.locator(e.leaveMeetingDropdown)).toBeFocused();
    await modPage.waitAndClick(e.cancelPollBtn);

    await modPage.waitAndClick(e.breakoutRoomSidebarButton);
    await modPage.page
      .locator(e.unassignedUser, { hasText: userPage.username })
      .dragTo(modPage.page.locator(e.breakoutBox1));
    await activateWithKeyboard(modPage.page.locator(e.createBreakoutRoomsButton));
    await expect(modPage.page.locator('[data-test="breakoutRoomManagerHeader"]')).toBeFocused();
  });

  test('returns focus after canceling Remove user', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, { testInfo });
    await session.initUserPage(context, { testInfo });
    await openUserListIfClosed(session.modPage);

    const trigger = page
      .getByRole('listitem', { name: session.userPage.username, exact: true })
      .locator(e.moreOptionsUserItemButton);
    await activateWithKeyboard(trigger);
    await activateWithKeyboard(page.locator('li[data-test="removeUser"]:visible'));
    await expect(page.locator(e.confirmationModalCancel)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
  });

  test('returns focus after an unmute request', async ({ browser, context, page }, testInfo) => {
    const session = new MultiUsers(browser, context);
    await session.initModPage(page, {
      testInfo,
      createParameter: 'allowModsToUnmuteUsers=true&requireUserConsentBeforeUnmuting=true',
    });
    await session.initUserPage(context, { testInfo });
    const { modPage, userPage } = session;

    await joinMutedMicrophone(userPage);
    await activateWithKeyboard(userPage.page.locator(e.raiseHandBtn));
    await activateWithKeyboard(userPage.page.locator(e.lowerHandBtn));
    await openUserListIfClosed(modPage);
    await modPage.page.locator(e.userListItem, { hasText: userPage.username }).locator(e.unmuteUser).click();
    await expect(userPage.page.locator(e.confirmUnmuteButton)).toBeVisible();
    await activateWithKeyboard(userPage.page.locator(e.confirmUnmuteButton));
    await expect(userPage.page.locator(e.raiseHandBtn)).toBeFocused();
  });
});
