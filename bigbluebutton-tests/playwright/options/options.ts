import { expect } from '@playwright/test';

import { CI, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import * as utilScreenShare from '../screenshare/util';
import { MultiUsers } from '../user/multiusers';
import { getCenterX, getHtmlFontSize, getLocaleValues, openAboutModal, openSettings, selectLocale } from './util';

export class Options extends MultiUsers {
  // The moderator page was initialised with public.app.shortcuts overrides for openOptions and
  // toggleUserList; the buttons and the Keyboard shortcuts tab must both show the new letters.
  async remappedAccessKeys(openOptionsKey: string, toggleUserListKey: string) {
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard');
    // BBBMenu puts the access key on the wrapper of its trigger, not on the button itself
    await expect(
      this.modPage.page.locator(e.optionsButton).locator('xpath=..'),
      'should the options button carry the remapped access key',
    ).toHaveAttribute('accesskey', openOptionsKey);
    await expect(
      this.modPage.page.locator(e.usersListSidebarButton),
      'should the user list button carry the remapped access key',
    ).toHaveAttribute('accesskey', toggleUserListKey);

    await openSettings(this.modPage);
    await this.modPage.waitAndClick(e.shortcutsTab);
    const rows = this.modPage.page.locator(`${e.simpleModal} table tr`);
    await expect(
      rows.filter({ hasText: 'Open Options' }),
      'should list the remapped Open Options shortcut',
    ).toContainText(`+ ${openOptionsKey}`);
    await expect(
      rows.filter({ hasText: 'Toggle UserList' }),
      'should list the remapped Toggle UserList shortcut',
    ).toContainText(`+ ${toggleUserListKey}`);
    await expect(
      rows.filter({ hasText: 'Mute / Unmute' }),
      'should keep the shipped access key of the other shortcuts',
    ).toContainText('+ M');
  }

  // An override file written for an older release may still carry the descId field that used to sit
  // next to accesskey; it must not change the shortcut or break the Keyboard shortcuts tab.
  async shortcutsUnaffectedByStaleDescId() {
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard');
    await expect(
      this.modPage.page.locator(e.optionsButton).locator('xpath=..'),
      'should keep the shipped access key of the options button',
    ).toHaveAttribute('accesskey', 'O');

    await openSettings(this.modPage);
    await this.modPage.waitAndClick(e.shortcutsTab);
    await expect(
      this.modPage.page.locator(`${e.simpleModal} table tr`).filter({ hasText: 'Open Options' }),
      'should list the Open Options shortcut with its shipped access key',
    ).toContainText('+ O');
    await this.modPage.wasRemoved(e.errorMessageLabel, 'should not show the error screen');
  }

  async openedAboutModal() {
    await openAboutModal(this.modPage);
    await this.modPage.hasText(e.simpleModal, 'Copyright: ', 'should display the copyright text');
    await this.modPage.hasText(e.simpleModal, 'Client build: ', 'should display the client build text');
    await this.modPage.hasText(e.simpleModal, 'BigBlueButton version: ', 'should display the BBB version text');
    await this.modPage.hasText(e.simpleModal, 'Keyboard shortcuts', 'should display the shortcuts text');
    await this.modPage.hasElement(e.helpLinkButton, 'should display the help link button');
    await this.modPage.hasElement(e.closeModal, 'should display the close modal button for the about modal');
    await this.modPage.waitAndClick(e.closeModal);
  }

  async openHelp() {
    if (!this.modPage.context) throw new Error('Moderator page context is not initialized');

    await openAboutModal(this.modPage);
    const newPage = await this.modPage.handleNewTab(e.helpLinkButton, this.modPage.context);
    await expect(newPage, 'should the help page to display the title Tutorials').toHaveTitle(/Tutorials/);
    await newPage.close();
    await this.modPage.hasElement(e.whiteboard, 'should the whiteboard be open on the main meeting');
  }

  async localesTest() {
    const selectedKeysBySelector = {
      [e.chatTitle]: 'app.userList.messagesTitle',
      [e.mediaAreaButton]: 'app.actionsBar.actionsDropdown.actionsLabel',
      [e.joinAudio]: 'app.audio.joinAudio',
      [e.joinVideo]: 'app.video.joinVideo',
      [e.startScreenSharing]: 'app.actionsBar.actionsDropdown.desktopShareLabel',
      [e.minimizePresentation]: 'app.actionsBar.actionsDropdown.minimizePresentationLabel',
      [e.reactionsButton]: 'app.actionsBar.reactions.reactionsButtonLabel',
      [e.connectionStatusBtn]: 'app.connection-status.label',
      [e.optionsFullscreen]: 'app.navBar.optionsDropdown.fullscreenLabel',
    };

    for (const locale of e.locales) {
      console.log(`Testing ${locale} locale`);
      const currentValuesBySelector = await getLocaleValues(selectedKeysBySelector, locale);

      await selectLocale(this.modPage, locale);

      for (const selector of Object.keys(currentValuesBySelector)) {
        await this.modPage.hasText(
          selector,
          currentValuesBySelector[selector],
          'should the elements be translated into the specific language',
        );
      }
    }
  }

  async darkMode() {
    await this.modPage.hasElement(e.whiteboard, 'should the whiteboard be display');
    // send chat message
    await this.modPage.fill(e.chatBox, e.message);
    await this.modPage.waitAndClick(e.sendButton);
    await this.modPage.hasElement(e.chatUserMessageText, 'should the chat message be displayed');
    // set all locators
    const [
      navigationSidebarContainerLocator,
      whiteboardOptionsButtonLocator,
      chatTitleLocator,
      chatUserMessageTextLocator,
      chatNotificationMessageItemLocator,
      settingsSidebarButtonLocator,
      joinAudioLocator,
      leaveMeetingDropdownLocator,
    ] = [
      e.navigationSidebarContainer,
      e.whiteboardOptionsButton,
      e.chatTitle,
      e.chatUserMessageText,
      e.chatNotificationMessageText,
      e.settingsSidebarButton,
      `${e.joinAudio} span[color]`,
      e.leaveMeetingDropdown,
    ].map((element) => this.modPage.page.locator(element));

    const getBackgroundColorComputed = (node: HTMLElement) => getComputedStyle(node).backgroundColor;
    const getTextColorComputed = (node: HTMLElement) => getComputedStyle(node).color;
    // background color elements that should be changed (light mode)
    const navigationSidebarContainerBackgroundColor =
      await navigationSidebarContainerLocator.evaluate(getBackgroundColorComputed);
    const whiteboardOptionsButtonBackground = await whiteboardOptionsButtonLocator.evaluate(getBackgroundColorComputed);
    const joinAudioBackgroundColor = await joinAudioLocator.evaluate(getBackgroundColorComputed);
    // brand-group tokens (danger, success, warning, primary) are deliberately not
    // re-emitted in the dark theme, so a branded client keeps reaching every role
    const leaveMeetingDropdownBrandColor = await leaveMeetingDropdownLocator.evaluate(getBackgroundColorComputed);
    // text colors that should be changed (light mode)
    const settingsSidebarButtonColor = await settingsSidebarButtonLocator.evaluate(getBackgroundColorComputed);
    const chatMessagesBackgroundColor = await chatNotificationMessageItemLocator.evaluate(getTextColorComputed);
    const chatTitleColor = await chatTitleLocator.evaluate(getTextColorComputed);
    const chatUserMessageTextColor = await chatUserMessageTextLocator.evaluate(getTextColorComputed);

    await this.modPage.waitAndClick(e.settingsSidebarButton);
    await this.modPage.waitAndClick(e.darkModeToggleBtn);
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.modPage.page.waitForTimeout(500); // wait for the changes to be applied
    expect
      .soft(navigationSidebarContainerBackgroundColor, 'should the user list container background color be changed')
      .not.toEqual(await navigationSidebarContainerLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(whiteboardOptionsButtonBackground, 'should the whiteboard options button background color be changed')
      .not.toEqual(await whiteboardOptionsButtonLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(joinAudioBackgroundColor, 'should the join audio button background color be changed')
      .not.toEqual(await joinAudioLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(leaveMeetingDropdownBrandColor, 'should the leave meeting button keep its brand background color')
      .toEqual(await leaveMeetingDropdownLocator.evaluate(getBackgroundColorComputed));
    expect
      .soft(chatMessagesBackgroundColor, 'should the chat notification message color be changed')
      .not.toEqual(await chatNotificationMessageItemLocator.evaluate(getTextColorComputed));
    expect
      .soft(settingsSidebarButtonColor, 'should the message title text color be changed')
      .not.toEqual(await settingsSidebarButtonLocator.evaluate(getTextColorComputed));
    expect
      .soft(chatTitleColor, 'should the presentation title text color be changed')
      .not.toEqual(await chatTitleLocator.evaluate(getTextColorComputed));
    expect
      .soft(chatUserMessageTextColor, 'should the chat user message text color be changed')
      .not.toEqual(await chatUserMessageTextLocator.evaluate(getTextColorComputed));

    if (!CI) {
      const modPageLocator = this.modPage.page.locator('body');
      const screenshotOptions = {
        maxDiffPixels: 1000,
      };
      await this.modPage.closeAllToastNotifications();
      await expect(modPageLocator, 'should the meeting be in dark mode').toHaveScreenshot(
        'moderator-page-dark-mode.png',
        screenshotOptions,
      );
    }
  }

  async fontSizeTest() {
    await this.modPage.hasElement(e.whiteboard, 'should the whiteboard be display');
    const getFontSizeNumber = (node: HTMLElement) => Number(getComputedStyle(node).fontSize.slice(0, -2));
    const [presentationTitleLocator, messagesSidebarButtonLocator, chatTitleLocator] = [
      e.presentationTitle,
      e.messagesSidebarButton,
      e.chatTitle,
    ].map((element) => this.modPage.page.locator(element));
    const presentationTitleFontSize = await presentationTitleLocator.evaluate(getFontSizeNumber);
    const messagesSidebarButtonFontSize = await messagesSidebarButtonLocator.evaluate(getFontSizeNumber);
    const chatTitleFontSize = await chatTitleLocator.evaluate(getFontSizeNumber);

    // Increasing font size
    await this.modPage.waitAndClick(e.settingsSidebarButton);
    await this.modPage.waitAndClick(e.increaseFontSize);
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.modPage.page.waitForTimeout(500); // wait for the changes to be applied
    expect
      .soft(
        await presentationTitleLocator.evaluate(getFontSizeNumber),
        'should the presentation title font size be increased',
      )
      .toBeGreaterThan(presentationTitleFontSize);
    expect
      .soft(
        await messagesSidebarButtonLocator.evaluate(getFontSizeNumber),
        'should the chat button font size be increased',
      )
      .toBeGreaterThan(messagesSidebarButtonFontSize);
    expect
      .soft(await chatTitleLocator.evaluate(getFontSizeNumber), 'should the message title font size be increased')
      .toBeGreaterThan(chatTitleFontSize);
    if (!CI) {
      const modPageLocator = this.modPage.page.locator('body');
      const screenshotOptions = {
        maxDiffPixels: 1000,
      };
      await this.modPage.closeAllToastNotifications();
      await expect(modPageLocator, 'should the meeting display the font size increased').toHaveScreenshot(
        'moderator-page-font-size.png',
        screenshotOptions,
      );
    }
  }

  async unsavedSettingsChanges() {
    const htmlLocator = this.modPage.page.locator('html');
    const navigationSidebarLocator = this.modPage.page.locator(e.navigationSidebarContainer);
    const initialFontSize = await getHtmlFontSize(this.modPage);
    const initialBackgroundColor = await navigationSidebarLocator.evaluate(
      (node) => getComputedStyle(node).backgroundColor,
    );

    await openSettings(this.modPage);
    await this.modPage.hasElement(e.saveSettingsButton, 'should open the settings');
    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.wasRemoved(e.saveSettingsButton, 'should close the settings right away when nothing changed');
    await this.modPage.wasRemoved(e.unsavedChangesIgnore, 'should not warn about unsaved changes when nothing changed');

    await openSettings(this.modPage);
    await this.modPage.waitAndClickElement(e.darkModeToggleBtn);
    await this.modPage.hasElementChecked(e.darkModeToggleBtn, 'should turn the dark mode toggle on');
    await this.modPage.waitAndClick(e.increaseFontSize);
    await expect(htmlLocator, 'should preview the larger font size before saving').not.toHaveCSS(
      'font-size',
      initialFontSize,
    );

    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.hasElement(
      e.unsavedChangesIgnore,
      'should warn about unsaved changes when closing the settings',
    );
    await this.modPage.waitAndClick(e.unsavedChangesCancel);
    await this.modPage.hasElement(e.saveSettingsButton, 'should return to the settings when cancelling the warning');
    await this.modPage.hasElementChecked(
      e.darkModeToggleBtn,
      'should keep the unsaved dark mode choice after cancelling the warning',
    );
    await expect(htmlLocator, 'should keep previewing the larger font size').not.toHaveCSS(
      'font-size',
      initialFontSize,
    );

    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.waitAndClick(e.unsavedChangesIgnore);
    await this.modPage.wasRemoved(e.saveSettingsButton, 'should close the settings when ignoring the changes');
    await this.modPage.wasRemoved(e.unsavedChangesIgnore, 'should close the warning when ignoring the changes');
    await expect(htmlLocator, 'should drop the previewed font size').toHaveCSS('font-size', initialFontSize);
    await expect(navigationSidebarLocator, 'should not apply the dark mode').toHaveCSS(
      'background-color',
      initialBackgroundColor,
    );
    await openSettings(this.modPage);
    await this.modPage.hasElementNotChecked(e.darkModeToggleBtn, 'should not have saved the dark mode choice');
  }

  async darkModeKeptAfterReload() {
    const navigationSidebarLocator = this.modPage.page.locator(e.navigationSidebarContainer);
    const getBackgroundColor = (node: HTMLElement) => getComputedStyle(node).backgroundColor;
    const lightBackgroundColor = await navigationSidebarLocator.evaluate(getBackgroundColor);

    await openSettings(this.modPage);
    await this.modPage.waitAndClickElement(e.darkModeToggleBtn);
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.modPage.wasRemoved(e.saveSettingsButton, 'should close the settings after saving');
    await expect(navigationSidebarLocator, 'should apply the dark mode').not.toHaveCSS(
      'background-color',
      lightBackgroundColor,
    );
    const darkBackgroundColor = await navigationSidebarLocator.evaluate(getBackgroundColor);

    await this.modPage.reloadPage();
    await this.modPage.closeAudioModal();
    await expect(navigationSidebarLocator, 'should keep the dark mode after a reload').toHaveCSS(
      'background-color',
      darkBackgroundColor,
    );
    await openSettings(this.modPage);
    await this.modPage.hasElementChecked(e.darkModeToggleBtn, 'should show the dark mode on after a reload');
    await expect(
      this.modPage.page.locator('#simpleModal'),
      'should paint the settings modal with a dark surface',
    ).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
    await expect(
      this.modPage.page.locator('#simpleModal > div:last-child'),
      'should paint the settings modal footer with a dark surface',
    ).not.toHaveCSS('background-color', 'rgb(255, 255, 255)');
  }

  async fontSizeKeptAfterReload() {
    const htmlLocator = this.modPage.page.locator('html');
    const initialFontSize = await getHtmlFontSize(this.modPage);

    await openSettings(this.modPage);
    await this.modPage.waitAndClick(e.increaseFontSize);
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.modPage.wasRemoved(e.saveSettingsButton, 'should close the settings after saving');
    await expect(htmlLocator, 'should apply the larger font size').not.toHaveCSS('font-size', initialFontSize);
    const savedFontSize = await getHtmlFontSize(this.modPage);

    await this.modPage.reloadPage();
    await this.modPage.closeAudioModal();
    await expect(htmlLocator, 'should keep the saved font size after a reload').toHaveCSS('font-size', savedFontSize);
  }

  async rightToLeftLayout() {
    const htmlLocator = this.modPage.page.locator('html');
    const halfViewportWidth = this.modPage.page.viewportSize()!.width / 2;

    await expect(htmlLocator, 'should start with a left-to-right document').toHaveAttribute('dir', 'ltr');
    expect(
      await getCenterX(this.modPage, e.navigationSidebarContainer),
      'should start with the navigation sidebar on the left',
    ).toBeLessThan(halfViewportWidth);

    await selectLocale(this.modPage, 'ar');
    await expect(htmlLocator, 'should switch the document language to Arabic').toHaveAttribute('lang', 'ar');
    await expect(htmlLocator, 'should make the document right-to-left').toHaveAttribute('dir', 'rtl');
    await expect
      .poll(() => getCenterX(this.modPage, e.navigationSidebarContainer), {
        message: 'should move the navigation sidebar to the right',
      })
      .toBeGreaterThan(halfViewportWidth);
    await expect
      .poll(() => getCenterX(this.modPage, e.sidebarContentMain), {
        message: 'should move the chat panel to the right',
      })
      .toBeGreaterThan(halfViewportWidth);
    expect(
      await getCenterX(this.modPage, e.navigationSidebarContainer),
      'should keep the navigation sidebar at the outer edge, right of the chat panel',
    ).toBeGreaterThan(await getCenterX(this.modPage, e.sidebarContentMain));

    await selectLocale(this.modPage, 'en');
    await expect(htmlLocator, 'should make the document left-to-right again').toHaveAttribute('dir', 'ltr');
    await expect
      .poll(() => getCenterX(this.modPage, e.navigationSidebarContainer), {
        message: 'should move the navigation sidebar back to the left',
      })
      .toBeLessThan(halfViewportWidth);
  }

  async localeKeptAfterReload() {
    const htmlLocator = this.modPage.page.locator('html');
    const { [e.chatTitle]: arabicChatTitle } = await getLocaleValues(
      { [e.chatTitle]: 'app.userList.messagesTitle' },
      'ar',
    );

    await selectLocale(this.modPage, 'ar');
    await this.modPage.hasText(e.chatTitle, arabicChatTitle, 'should translate the chat title into Arabic');

    await this.modPage.reloadPage();
    await this.modPage.closeAudioModal();
    await expect(htmlLocator, 'should keep the Arabic locale after a reload').toHaveAttribute('lang', 'ar');
    await expect(htmlLocator, 'should keep the document right-to-left after a reload').toHaveAttribute('dir', 'rtl');
    await this.modPage.hasText(
      e.chatTitle,
      arabicChatTitle,
      'should still show the chat title in Arabic after a reload',
    );
    await openSettings(this.modPage);
    await expect(
      this.modPage.page.locator(e.languageSelectorInput),
      'should show Arabic as the selected language after a reload',
    ).toHaveValue('ar');
  }

  async sessionDetails(joinUrl: string) {
    await this.modPage.waitAndClick(e.sessionDetailsButton);
    await this.modPage.hasElement(e.sessionDetailsModal, 'should open the session details from the meeting title');
    await this.modPage.hasText(e.sessionDetailsModal, e.joinByUrlLabel, 'should offer the moderator to join by URL');
    await this.modPage.hasText(e.sessionDetailsModal, joinUrl, 'should show the moderator the join URL');

    const copyJoinUrlLocator = this.modPage.page.locator(e.copyJoinUrlButton);
    await expect(copyJoinUrlLocator, 'should offer to copy the join URL').toHaveAccessibleName(e.copyJoinUrlLabel);
    await this.modPage.grantClipboardPermissions();
    await copyJoinUrlLocator.click();
    await expect(copyJoinUrlLocator, 'should confirm that the join URL was copied').toHaveAccessibleName(
      e.joinUrlCopiedLabel,
    );
    expect(await this.modPage.getCopiedText(), 'should copy the join URL to the clipboard').toBe(joinUrl);
    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.wasRemoved(e.sessionDetailsModal, 'should close the session details');

    await this.initUserPage(this.modPage.context);
    await this.userPage.waitAndClick(e.sessionDetailsButton);
    await this.userPage.hasElement(e.sessionDetailsModal, 'should open the session details for the attendee');
    await expect(
      this.userPage.page.locator(e.sessionDetailsModal),
      'should not show the join URL to an attendee',
    ).not.toContainText(joinUrl);
    await this.userPage.wasRemoved(e.copyJoinUrlButton, 'should not offer an attendee to copy the join URL');
  }

  async autoHideWhiteboardToolbar() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar when meeting starts');
    await this.modPage.closeAllToastNotifications();

    const whiteboardLocator = this.modPage.page.locator(e.whiteboard);
    await this.modPage.page.waitForTimeout(1000); // wait for the whiteboard zoom to stabilize
    await expect(whiteboardLocator).toHaveScreenshot('whiteboard-with-toolbar-visible.png');

    await openSettings(this.modPage);
    await this.modPage.waitAndClickElement(e.wbAutoHideToggleBtn);
    await this.modPage.hasElementEnabled(
      e.wbAutoHideToggleBtn,
      'should display the auto hide whiteboard toolbar toggle enabled after clicking it',
    );

    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.modPage.waitForSelector(e.whiteboard);

    const wbToolbarLocator = this.modPage.page.locator(e.wbToolbar);
    await this.modPage.hoverElement(e.whiteboard);
    await expect(wbToolbarLocator).toHaveClass(/fade-in/);
    await this.modPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar when hover the whiteboard');

    await this.modPage.hoverElement(e.messagesSidebarButton);
    await expect(wbToolbarLocator).toHaveClass(/fade-out/);

    await this.modPage.page.waitForTimeout(1000); // wait for the whiteboard zoom to stabilize
    await expect(whiteboardLocator).toHaveScreenshot('whiteboard-with-toolbar-hidden.png', {
      maxDiffPixels: 1000,
    });
  }

  async enableOtherParticipantsWebcams() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.modPage.shareWebcam();
    await this.userPage.shareWebcam();
    await this.modPage.hasElementCount(
      'video',
      2,
      'should display 2 video elements for the moderator as both users shared webcam',
    );
    await this.userPage.hasElementCount(
      'video',
      2,
      'should display 2 video elements for the attendee as both users shared webcam',
    );

    await openSettings(this.modPage);
    await openSettings(this.userPage);
    await this.modPage.waitAndClick(e.dataSavingsTab);
    await this.userPage.waitAndClick(e.dataSavingsTab);
    await this.modPage.hasElementChecked(
      e.enableWebcamsToggleBtn,
      'should display the toggle button as ON after opening the data savings tab as default behavior',
    );
    await this.userPage.waitAndClickElement(e.enableWebcamsToggleBtn);
    await this.userPage.hasElementNotChecked(
      e.enableWebcamsToggleBtn,
      'should display the toggle button as OFF after clicking it',
    );
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.userPage.waitAndClick(e.saveSettingsButton);

    await this.userPage.hasElementCount(
      'video',
      1,
      'should display 1 video elements for the attendee as the attendee disabled other participants webcams option',
    );
    await this.userPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display the current user webcam for the attendee, as the attendee disabled other participants webcams option',
    );
    await this.userPage.hasElement(
      e.videoDropdownMenu,
      'should display the video dropdown menu as default behavior for the shared webcam',
    );
    await this.modPage.hasElementCount(
      'video',
      2,
      'should display 2 video elements for the moderator as the moderator has enable other participants webcams option ON',
    );

    await this.modPage.waitAndClick(e.leaveVideo);
    await this.modPage.hasElementCount(
      'video',
      1,
      'should display 1 video element for the moderator, as the moderator stopped sharing webcam',
    );

    await this.modPage.shareWebcam();
    await this.modPage.hasElementCount(
      'video',
      2,
      'should display 2 video elements for the moderator, as the moderator started sharing webcam again',
    );
    await this.userPage.hasElementCount(
      'video',
      1,
      'should display 1 video elements for the attendee, as the attendee disabled other participants webcams option',
    );
    await this.userPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display the current user webcam for the attendee, as the attendee disabled other participants webcams option',
    );
  }

  async keyboardNavigationOptionsDropdown() {
    await this.modPage.page.focus(e.optionsButton);
    await this.modPage.press('Enter');
    const fullscreenButton = '#app-settings-dropdown-menu li[role="menuitem"]:has(.icon-bbb-fullscreen)';
    await this.modPage.waitForSelector(fullscreenButton);

    // Opening the settings menu via keyboard auto-focuses the first menu item
    // (BBBMenu enables MUI autoFocus for keyboard input sources - the WAI-ARIA
    // menu-button behavior), so the fullscreen option is focused before any arrow key.
    await expect(
      this.modPage.page.locator(fullscreenButton),
      'should auto-focus the fullscreen option (first item) when opening the menu via keyboard',
    ).toBeFocused({ timeout: ELEMENT_WAIT_TIME });

    // With the direct leave button disabled the dropdown also holds the logout entry
    // (and end meeting, for moderators), so it has more than one option and stays a menu.
    // BBBMenu's arrow handler wraps around at both ends.
    const menuItems = this.modPage.page.locator(e.appSettingsDropdownMenuItem);
    await this.modPage.press('ArrowDown');
    await expect(menuItems.nth(1), 'ArrowDown should move focus to the second item').toBeFocused({
      timeout: ELEMENT_WAIT_TIME,
    });

    await this.modPage.press('ArrowUp');
    await expect(
      this.modPage.page.locator(fullscreenButton),
      'ArrowUp should move focus back to the fullscreen option (first item)',
    ).toBeFocused({ timeout: ELEMENT_WAIT_TIME });

    await this.modPage.press('ArrowUp');
    await expect(menuItems.last(), 'ArrowUp from the first item should wrap around to the last item').toBeFocused({
      timeout: ELEMENT_WAIT_TIME,
    });
  }

  async singleOptionBecomesDirectButton() {
    await this.modPage.hasElement(
      e.optionsFullscreen,
      'should display the fullscreen option directly, as it is the only options entry',
    );
    await this.modPage.hasElementCount(
      e.optionsButton,
      0,
      'should not display the options dropdown button when there is a single option',
    );

    await openSettings(this.modPage);
    await this.modPage.waitAndClick(e.shortcutsTab);
    const rows = this.modPage.page.locator(`${e.simpleModal} table tr`);
    await expect(
      rows.filter({ hasText: 'Toggle UserList' }),
      'should list the other access key shortcuts',
    ).toBeVisible();
    await expect(
      rows.filter({ hasText: 'Open Options' }),
      'should not list the Open Options shortcut, as no options menu carries it',
    ).toHaveCount(0);
  }

  async enableOtherParticipantsDesktopSharing() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await utilScreenShare.startScreenshare(this.modPage);
    await this.modPage.hasElement(
      e.screenShareVideo,
      'should display the screenshare for the moderator after starting it',
    );
    await this.userPage.hasElement(
      e.screenShareVideo,
      'should display the screenshare for the attendee after the moderator started it',
    );

    await openSettings(this.modPage);
    await openSettings(this.userPage);
    await this.modPage.waitAndClick(e.dataSavingsTab);
    await this.userPage.waitAndClick(e.dataSavingsTab);
    await this.modPage.hasElementChecked(
      e.enableDesktopSharingToggleBtn,
      'should display the toggle button as ON, as default behavior',
    );
    await this.userPage.waitAndClickElement(e.enableDesktopSharingToggleBtn);
    await this.userPage.hasElementNotChecked(
      e.enableDesktopSharingToggleBtn,
      'should display the toggle button as OFF, after clicking it',
    );
    await this.modPage.waitAndClick(e.saveSettingsButton);
    await this.userPage.waitAndClick(e.saveSettingsButton);

    await this.userPage.wasRemoved(
      e.screenShareVideo,
      'should not display the screenshare for the attendee, as the attendee disabled other participants desktop sharing option',
    );
    await this.modPage.hasElement(
      e.screenShareVideo,
      'should display the screenshare for the moderator, as the moderator has enable other participants desktop sharing option ON',
    );

    await this.modPage.waitAndClick(e.stopScreenSharing);
    await this.modPage.wasRemoved(
      e.screenShareVideo,
      'should not display the screenshare for the moderator after stopping it',
    );
    await this.userPage.wasRemoved(
      e.screenShareVideo,
      'should not display the screenshare for the attendee, as the attendee disabled other participants desktop sharing option and the moderator stopped screenshare',
    );

    await utilScreenShare.startScreenshare(this.modPage);
    await this.modPage.hasElement(
      e.screenShareVideo,
      'should display the screenshare for the moderator after starting it again',
    );
    await this.userPage.wasRemoved(
      e.screenShareVideo,
      'should not display the screenshare for the attendee, as the attendee disabled other participants desktop sharing option',
    );
  }
}
