import { expect } from '@playwright/test';

import { elements as e } from '../core/elements';
import { Page } from '../core/page';

export async function enableChatPopup(testPage: Page) {
  await testPage.waitAndClick(e.notificationsTab);
  await testPage.waitAndClickElement(e.chatPopupAlertsBtn);
}

export async function enableUserJoinPopup(testPage: Page) {
  await testPage.waitAndClick(e.notificationsTab);
  await testPage.waitAndClickElement(e.userJoinPushAlerts);
  await testPage.hasElementChecked(e.userJoinPushAlerts, 'should enable the user join pop-up alerts');
}

export async function enableUserLeavePopup(testPage: Page) {
  await testPage.waitAndClick(e.notificationsTab);
  await testPage.waitAndClickElement(e.userLeavePushAlerts);
  // waitAndClickElement does not fail when the click has no effect
  await expect(
    testPage.page.locator(e.userLeavePushAlerts),
    'should turn on the user leave popup alerts',
  ).toBeChecked();
}

export async function enableUserJoinAndLeaveAudioAlerts(testPage: Page) {
  await testPage.waitAndClick(e.notificationsTab);
  for (const alert of [e.userJoinAudioAlerts, e.userLeaveAudioAlerts]) {
    await testPage.waitAndClickElement(alert);
    await expect(testPage.page.locator(alert), `should turn on ${alert}`).toBeChecked();
  }
}

export async function saveSettings(testPage: Page) {
  // the settings modal footer uses saveSettingsButton, not the generic
  // modalConfirmButton (which other confirmation dialogs still use)
  await testPage.waitAndClick(e.saveSettingsButton);
}

export async function checkNotificationText(testPage: Page, text: string) {
  await testPage.hasText(e.smallToastMsg, text, 'should appear the text on the toast message notification');
}

export async function checkNotificationIcon(testPage: Page, icon: string) {
  const check = await testPage.checkElement(`${e.toastContainer} ${icon}`);
  expect(check).toBeTruthy();
}

export async function publicChatMessageToast(testPage: Page, testPage2: Page) {
  // Open private Chat with the other User
  await testPage.waitAndClick(e.usersListSidebarButton);
  await testPage.waitAndClick(e.startPrivateChat);
  await testPage.waitForSelector(e.privateChatBackButton);
  // send a public message
  await testPage2.fill(e.chatBox, e.publicMessage1);
  await testPage2.waitAndClick(e.sendButton);
}

export async function privateChatMessageToast(testPage: Page) {
  // Open private Chat with the other User
  await testPage.waitAndClick(e.usersListSidebarButton);
  await testPage.waitAndClick(e.startPrivateChat);
  // wait for the private chat to be ready
  await testPage.hasElement(e.privateChatBackButton, 'should display the private chat back button');
  // send a private message
  await testPage.page.waitForTimeout(1000);
  await testPage.fill(e.chatBox, e.message1);
  await testPage.waitAndClick(e.sendButton);
}
