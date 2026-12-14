import { isLiveKit } from '../core/livekit';
import { test } from '../core/setup/fixtures';
import { constants } from '../parameters/constants';
import { ChatNotifications } from './chatNotifications';
import { Notifications } from './notifications';
import { PresenterNotifications } from './presenterNotifications';
import { RecordingNotifications } from './recordingNotifications';

const { recordMeeting } = constants;

test.describe.parallel('Notifications', { tag: '@ci' }, () => {
  test('Save settings notification', async ({ browser, context, page }, testInfo) => {
    const notifications = new Notifications(browser, context);
    await notifications.initModPage(page, { testInfo });
    await notifications.saveSettingsNotification();
  });

  test('Audio notifications', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const notifications = new Notifications(browser, context);
    await notifications.initModPage(page, { testInfo });
    await notifications.audioNotification();
  });

  test('User join notification', async ({ browser, context, page }, testInfo) => {
    const notifications = new Notifications(browser, context);
    await notifications.initModPage(page, { testInfo });
    await notifications.getUserJoinPopupResponse();
  });

  test('Raise and lower hand notification', async ({ browser, context, page }, testInfo) => {
    const notifications = new Notifications(browser, context);
    await notifications.initModPage(page, { testInfo });
    await notifications.raiseAndLowerHandNotification();
  });

  test('Leave notification', async ({ browser, context, page }, testInfo) => {
    const notifications = new Notifications(browser, context);
    await notifications.initModPage(page, { testInfo });
    await notifications.userLeaveNotifications();
  });

  test.describe.parallel('Chat', () => {
    test('Public Chat notification', async ({ browser, context, page }, testInfo) => {
      const chatNotifications = new ChatNotifications(browser, context);
      await chatNotifications.initPages(page, testInfo);
      await chatNotifications.modPage.closeAllToastNotifications();
      await chatNotifications.userPage.closeAllToastNotifications();
      await chatNotifications.publicChatNotification();
    });

    for (const key of ['Enter', 'Space'] as const) {
      test(`Public chat toast opens the chat with ${key}`, async ({ browser, context, page }, testInfo) => {
        const chatNotifications = new ChatNotifications(browser, context);
        await chatNotifications.initPages(page, testInfo);
        await chatNotifications.publicChatToastKeyboard(key);
      });
    }

    test('Private Chat notification', async ({ browser, context, page }, testInfo) => {
      const chatNotifications = new ChatNotifications(browser, context);
      await chatNotifications.initPages(page, testInfo);
      await chatNotifications.modPage.closeAllToastNotifications();
      await chatNotifications.userPage.closeAllToastNotifications();
      await chatNotifications.privateChatNotification();
    });
  });

  test.describe.parallel('Recording', () => {
    test('Notification appearing when user is not in audio', { tag: '@media' }, async ({ browser, page }, testInfo) => {
      // Under LiveKit the server voice record is joined=true for every participant, in audio or not
      // (the client shows "Join audio" while user_voice.joined is true), and the recording indicator
      // treats any voice record as an active microphone, so the "no active microphone" warning never fires.
      test.skip(
        isLiveKit,
        'LiveKit never shows this warning: user_voice.joined is true for a participant not in audio',
      );
      const recordingNotifications = new RecordingNotifications(browser, page);
      await recordingNotifications.init(true, { createParameter: recordMeeting, testInfo });
      await recordingNotifications.notificationNoAudio();
    });

    test(
      'Notification appearing when user is in listen only',
      { tag: '@media' },
      async ({ browser, page }, testInfo) => {
        test.skip(isLiveKit, 'LiveKit does not have a dedicated listen-only mode');
        const recordingNotifications = new RecordingNotifications(browser, page);
        await recordingNotifications.init(true, { createParameter: recordMeeting, testInfo });
        await recordingNotifications.notificationListenOnly();
      },
    );

    test('No notification appearing when user is in audio', { tag: '@media' }, async ({ browser, page }, testInfo) => {
      const recordingNotifications = new RecordingNotifications(browser, page);
      await recordingNotifications.init(true, { createParameter: recordMeeting, testInfo });
      await recordingNotifications.noNotificationInAudio();
    });

    test('Modal appearing when user wants to start recording', async ({ browser, page }, testInfo) => {
      const recordingNotifications = new RecordingNotifications(browser, page);
      await recordingNotifications.init(true, { createParameter: recordMeeting, testInfo });
      await recordingNotifications.modalStartRecording();
    });
  });

  test.describe.parallel('Presenter', () => {
    test('Poll results notification', async ({ browser, context, page }, testInfo) => {
      const presenterNotifications = new PresenterNotifications(browser, context);
      await presenterNotifications.initPages(page, testInfo);
      await presenterNotifications.modPage.closeAllToastNotifications();
      await presenterNotifications.userPage.closeAllToastNotifications();
      await presenterNotifications.publishPollResults();
    });

    test('Presentation upload notification', async ({ browser, context, page }, testInfo) => {
      const presenterNotifications = new PresenterNotifications(browser, context);
      await presenterNotifications.initPages(page, testInfo);
      await presenterNotifications.modPage.closeAllToastNotifications();
      await presenterNotifications.userPage.closeAllToastNotifications();
      await presenterNotifications.fileUploaderNotification();
    });

    test('Screenshare notification', { tag: '@media' }, async ({ browser, browserName, context, page }, testInfo) => {
      test.skip(browserName === 'firefox', 'Screenshare tests not able in Firefox browser without desktop');
      const presenterNotifications = new PresenterNotifications(browser, context);
      await presenterNotifications.initModPage(page, { testInfo });
      await presenterNotifications.screenshareToast();
    });
  });
});
