import { devices } from '@playwright/test';

import { linkIssue } from '../core/helpers';
import { isLiveKit } from '../core/livekit';
import { test } from '../core/setup/fixtures';
import { constants as c, CUSTOM_STYLE_CSS, CUSTOM_STYLE_URL } from './constants';
import { CreateParameters } from './createParameters';
import { CustomParameters } from './customparameters';
import {
  AUDIO_CAPTIONS_SETTINGS,
  AUDIO_CAPTIONS_SIDEBAR_SETTINGS,
  DisabledFeatures,
  INFINITE_WHITEBOARD_SETTINGS,
  VIEWERS_IN_WEBCAM_LIMIT_SETTINGS,
} from './disabledFeatures';
import { JOIN_PARAMETERS } from './userdataParameters';
import { encodeCustomParams, getAllShortcutParams, hexToRgb, preUploadedPresentationModule } from './util';

const iPhone11 = devices['iPhone 11'];
const iPad = devices['iPad (gen 7)'];

test.describe.parallel('Create Parameters', { tag: '@ci' }, () => {
  test('Record Meeting', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.recordMeeting, testInfo });
    await createParam.recordMeeting();
  });

  test.describe.parallel('Recording notification consent', () => {
    test('Appends escaped custom text to the consent modal', async ({ browser, context, page }, testInfo) => {
      linkIssue(25579);
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, {
        createParameter: `${c.recordMeeting}&${c.notifyRecordingIsOn}&${encodeCustomParams(c.notifyRecordingAppend)}`,
        testInfo,
      });
      await createParam.initUserPage(context, { testInfo });
      await createParam.recordingNotificationAppend(c.notifyRecordingAppendMessage);
    });

    test('Keeps the existing modal unchanged for an empty append', async ({ browser, context, page }, testInfo) => {
      linkIssue(25579);
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, {
        createParameter: `${c.recordMeeting}&${c.notifyRecordingIsOn}&notifyRecordingAppend=`,
        testInfo,
      });
      await createParam.initUserPage(context, { testInfo });
      await createParam.recordingNotificationAppend();
    });

    test('Does not enable consent notifications by itself', async ({ browser, context, page }, testInfo) => {
      linkIssue(25579);
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, {
        createParameter: `${c.recordMeeting}&${encodeCustomParams(c.notifyRecordingAppend)}`,
        testInfo,
      });
      await createParam.initUserPage(context, { testInfo });
      await createParam.recordingNotificationAppend(undefined, false);
    });
  });

  test.describe.parallel('Banner', () => {
    test('Banner Text', async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, { createParameter: c.bannerText, testInfo });
      await createParam.bannerText();
    });

    test('Banner Color', async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      const colorToRGB = hexToRgb(c.color.substring(1));
      await createParam.initModPage(page, {
        createParameter: `${encodeCustomParams(c.bannerColor)}&${c.bannerText}`,
        testInfo,
      });
      await createParam.bannerColor(colorToRGB);
    });
  });

  test('Max Participants', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.maxParticipants, testInfo });
    await createParam.initModPage2(context, { testInfo });
    await createParam.maxParticipants();
  });

  test('Meeting Duration', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.duration, testInfo });
    await createParam.duration();
  });

  test('Meeting Duration Above Remaining Time Threshold', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, {
      createParameter: c.durationAboveRemainingTimeThreshold,
      testInfo,
    });
    await createParam.durationAboveRemainingTimeThreshold();
  });

  test('Message Only To Moderators', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, {
      createParameter: encodeCustomParams(c.moderatorOnlyMessage),
      testInfo,
    });
    await createParam.moderatorOnlyMessage();
  });

  test('Webcams Shows Only For Moderators', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.webcamsOnlyForModerator, testInfo });
    await createParam.initUserPage2(context, { testInfo });
    await createParam.webcamsOnlyForModerator();
  });

  test('Mute On Start', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.muteOnStart, testInfo });
    await createParam.muteOnStart();
  });

  // muteOnStart defaults to true, so the test above covers the default and this one the opt-out
  test('Mute On Start disabled', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.muteOnStartDisabled, testInfo });
    await createParam.muteOnStartDisabled();
  });

  test('Allow Mods To Unmute Users', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.allowModsToUnmuteUsers, testInfo });
    await createParam.allowModsToUnmuteUsers();
  });

  test('Lock Settings Disable Webcam', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.lockSettingsDisableCam, testInfo });
    await createParam.initUserPage(context, { testInfo });
    await createParam.lockSettingsDisableCam();
  });

  test('Lock Settings Disable Microphone', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.lockSettingsDisableMic, testInfo });
    await createParam.initUserPage(context, { shouldCloseAudioModal: false, testInfo });
    await createParam.lockSettingsDisableMic();
  });

  test('Lock Settings Disable Public Chat', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.lockSettingsDisablePublicChat, testInfo });
    await createParam.initUserPage(context, { testInfo });
    await createParam.lockSettingsDisablePublicChat();
  });

  test('Lock Settings Hide User List', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.lockSettingsHideUserList, testInfo });
    await createParam.initUserPage(context, { testInfo });
    await createParam.initUserPage2(context, { testInfo });
    await createParam.lockSettingsHideUserList();
  });

  test('Allow Moderator To Eject Cameras', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.allowModsToEjectCameras, testInfo });
    await createParam.initUserPage(context, { testInfo });
    await createParam.allowModsToEjectCameras();
  });

  test('Moderator cannot eject cameras by default', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { testInfo });
    await createParam.initUserPage(context, { testInfo });
    await createParam.modsCannotEjectCamerasByDefault();
  });

  test('Override default presentation on CREATE meeting API call', async ({ browser, context, page }, testInfo) => {
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, {
      createParameter:
        `${c.preUploadedPresentation}&${c.preUploadedPresentationOverrideDefault}&` +
        `${c.preUploadedPresentationName}`,
      testInfo,
    });
    await createParam.initUserPage(context, { testInfo });
    await createParam.overrideDefaultPresentation();
  });

  test.describe.parallel('Meeting Layout(default)', () => {
    test('meetingLayout=CAMERAS_ONLY', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, { createParameter: c.camerasOnly, testInfo });
      await createParam.initUserPage(context, { testInfo });
      await createParam.camerasOnly();
    });

    test('meetingLayout=PRESENTATION_ONLY', async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, {
        createParameter: c.presentationOnly,
        shouldCloseAudioModal: false,
        testInfo,
      });
      await createParam.initUserPage(context, { shouldCloseAudioModal: false, testInfo });
      await createParam.presentationOnly();
    });

    test('meetingLayout=PARTICIPANTS_AND_CHAT_ONLY', async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, { createParameter: c.participantsAndChatOnly, testInfo });
      await createParam.initUserPage(context, { testInfo });
      await createParam.participantsAndChatOnly();
    });

    test('meetingLayout=MEDIA_ONLY', async ({ browser, context, page }, testInfo) => {
      const createParam = new CreateParameters(browser, context);
      await createParam.initModPage(page, { createParameter: c.mediaOnly, testInfo });
      await createParam.initUserPage(context, { testInfo });
      await createParam.mediaOnly();
    });
  });

  test.describe.parallel('Enforce Layout', () => {
    test('enforceLayout=CAMERAS_ONLY', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.enforceCamerasOnly, testInfo });
      await customParam.initUserPage(context, { testInfo });
      await customParam.enforceCamerasOnly();
    });

    test('enforceLayout=PARTICIPANTS_AND_CHAT_ONLY', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.enforceParticipantsAndChatOnly, testInfo });
      await customParam.initUserPage(context, { testInfo });
      await customParam.enforceParticipantsAndChatOnly();
    });

    test('enforceLayout=PRESENTATION_ONLY', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, {
        joinParameter: c.enforcePresentationOnly,
        shouldCloseAudioModal: false,
        testInfo,
      });
      await customParam.initUserPage(context, { shouldCloseAudioModal: false, testInfo });
      await customParam.enforcePresentationOnly();
    });

    test('enforceLayout=MEDIA_ONLY', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.enforceMediaOnly, testInfo });
      await customParam.initUserPage(context, { testInfo });
      await customParam.enforceMediaOnly();
    });
  });

  test.describe.parallel('Disabled Features', () => {
    test.describe(() => {
      test('Breakout rooms', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.breakoutRoomsDisabled, testInfo });
        await disabledFeatures.breakoutRooms();
      });
      test('Breakout rooms (exclude)', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.breakoutRoomsExclude, testInfo });
        await disabledFeatures.breakoutRoomsExclude();
      });
    });

    test.describe(() => {
      test('Private chat', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.privateChatDisabled, testInfo });
        await disabledFeatures.initUserPage(context, { testInfo });
        await disabledFeatures.initUserPage2(context, { testInfo });
        await disabledFeatures.privateChat();
      });
      test('Private chat (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.privateChatExclude, testInfo });
        await disabledFeatures.initUserPage(context, { testInfo });
        await disabledFeatures.initUserPage2(context, { testInfo });
        await disabledFeatures.privateChatExclude();
      });
    });

    test.describe(() => {
      test('Speech Recognition', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          shouldCloseAudioModal: false,
          createParameter: c.speechRecognitionDisabled,
          clientSettingsOverrides: AUDIO_CAPTIONS_SETTINGS,
          testInfo,
        });
        await disabledFeatures.speechRecognition();
      });
      test('Speech Recognition (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          shouldCloseAudioModal: false,
          createParameter: c.speechRecognitionExclude,
          clientSettingsOverrides: AUDIO_CAPTIONS_SETTINGS,
          testInfo,
        });
        await disabledFeatures.speechRecognitionExclude();
      });
    });

    test.describe(() => {
      // the typed captions and their "captions" value are gone in 4.0: liveTranscription turns the live captions off
      test('Captions', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.captionsDisabled,
          clientSettingsOverrides: AUDIO_CAPTIONS_SIDEBAR_SETTINGS,
          testInfo,
        });
        await disabledFeatures.captions();
      });
      test('Captions (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.captionsExclude,
          clientSettingsOverrides: AUDIO_CAPTIONS_SIDEBAR_SETTINGS,
          testInfo,
        });
        await disabledFeatures.captionsExclude();
      });
    });

    test.describe(() => {
      test('Chat', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.chatDisabled, testInfo });
        await disabledFeatures.chat();
      });
      test('Chat (exclude)', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.chatExclude, testInfo });
        await disabledFeatures.chatExclude();
      });
      test('Chat (exclude, space after comma)', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.chatExcludeWithSpace, testInfo });
        await disabledFeatures.chatExclude();
      });
    });

    test.describe(() => {
      test('External Videos', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.externalVideosDisabled, testInfo });
        await disabledFeatures.externalVideos();
      });
      test('External Videos (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.externalVideosExclude, testInfo });
        await disabledFeatures.externalVideosExclude();
      });
    });

    test.describe(() => {
      test('Learning Dashboard', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.learningDashboardDisabled, testInfo });
        await disabledFeatures.learningDashboard();
      });
      test('Learning Dashboard (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.learningDashboardExclude, testInfo });
        await disabledFeatures.learningDashboardExclude();
      });
    });

    test.describe(() => {
      test('Polls', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.pollsDisabled, testInfo });
        await disabledFeatures.polls();
      });
      test('Polls (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.pollsExclude, testInfo });
        await disabledFeatures.pollsExclude();
      });
    });

    test.describe(() => {
      test('Lock Settings', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.lockSettingsDisabled, testInfo });
        await disabledFeatures.lockSettings();
      });
      test('Lock Settings (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.lockSettingsExclude, testInfo });
        await disabledFeatures.lockSettingsExclude();
      });
      test('Lock Settings (server-side enforcement)', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.lockSettingsDisabledWithChatLock, testInfo });
        await disabledFeatures.initUserPage(context, { testInfo });
        await disabledFeatures.lockSettingsServerEnforcement();
      });
      test(
        'Lock Settings (no webcam lock suggestion)',
        { tag: '@media' },
        async ({ browser, context, page }, testInfo) => {
          const disabledFeatures = new DisabledFeatures(browser, context);
          await disabledFeatures.initModPage(page, {
            createParameter: c.lockSettingsDisabled,
            clientSettingsOverrides: VIEWERS_IN_WEBCAM_LIMIT_SETTINGS,
            testInfo,
          });
          await disabledFeatures.initUserPage(context, { testInfo });
          await disabledFeatures.webcamLockSuggestion(false);
        },
      );
      test(
        'Webcam lock suggestion (lock settings not disabled)',
        { tag: ['@media', '@nightly'] },
        async ({ browser, context, page }, testInfo) => {
          const disabledFeatures = new DisabledFeatures(browser, context);
          await disabledFeatures.initModPage(page, {
            clientSettingsOverrides: VIEWERS_IN_WEBCAM_LIMIT_SETTINGS,
            testInfo,
          });
          await disabledFeatures.initUserPage(context, { testInfo });
          await disabledFeatures.webcamLockSuggestion(true);
        },
      );
    });

    test.describe(() => {
      test('Screenshare', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.screenshareDisabled, testInfo });
        await disabledFeatures.screenshare();
      });
      test('Screenshare (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.screenshareExclude, testInfo });
        await disabledFeatures.screenshareExclude();
      });
    });

    test.describe(() => {
      test('Shared Notes', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.sharedNotesDisabled, testInfo });
        await disabledFeatures.sharedNotes();
      });
      test('Shared Notes (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.sharedNotesExclude, testInfo });
        await disabledFeatures.sharedNotesExclude();
      });
    });

    test.describe(() => {
      test('Virtual Background', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.virtualBackgroundsDisabled, testInfo });
        await disabledFeatures.virtualBackgrounds();
      });
      test('Virtual Background (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.virtualBackgroundsExclude, testInfo });
        await disabledFeatures.virtualBackgroundsExclude();
      });
    });

    test.describe(() => {
      test('Download Presentation With Annotations', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.downloadPresentationWithAnnotationsDisabled,
          testInfo,
        });
        await disabledFeatures.downloadPresentationWithAnnotations();
      });
      test(
        'Download Presentation With Annotations (exclude)',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const disabledFeatures = new DisabledFeatures(browser, context);
          await disabledFeatures.initModPage(page, {
            createParameter: c.downloadPresentationWithAnnotationsExclude,
            testInfo,
          });
          await disabledFeatures.downloadPresentationWithAnnotationsExclude();
        },
      );
    });

    test.describe(() => {
      test('Import Presentation With Annotations From Breakout Rooms', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.importPresentationWithAnnotationsFromBreakoutRoomsDisabled,
          testInfo,
        });
        await disabledFeatures.importPresentationWithAnnotationsFromBreakoutRooms();
      });
      test(
        'Import Presentation With Annotations From Breakout Rooms (exclude)',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const disabledFeatures = new DisabledFeatures(browser, context);
          await disabledFeatures.initModPage(page, {
            createParameter: c.importPresentationWithAnnotationsFromBreakoutRoomsExclude,
            testInfo,
          });
          await disabledFeatures.importPresentationWithAnnotationsFromBreakoutRoomsExclude();
        },
      );
    });

    test.describe(() => {
      test('Import Shared Notes From Breakout Rooms', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.importSharedNotesFromBreakoutRoomsDisabled,
          testInfo,
        });
        await disabledFeatures.importSharedNotesFromBreakoutRooms();
      });
      test(
        'Import Shared Notes From Breakout Rooms (exclude)',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const disabledFeatures = new DisabledFeatures(browser, context);
          await disabledFeatures.initModPage(page, {
            createParameter: c.importSharedNotesFromBreakoutRoomsExclude,
            testInfo,
          });
          await disabledFeatures.importSharedNotesFromBreakoutRoomsExclude();
        },
      );
    });

    test.describe(() => {
      test('Presentation', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.presentationDisabled, testInfo });
        await disabledFeatures.presentation();
      });
      test('Presentation (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.presentationExclude, testInfo });
        await disabledFeatures.presentationExclude();
      });
    });

    test.describe(() => {
      test('Custom Virtual Background', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.customVirtualBackgroundDisabled,
          testInfo,
        });
        await disabledFeatures.customVirtualBackground();
      });
      test('Custom Virtual Background (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.customVirtualBackgroundExclude, testInfo });
        await disabledFeatures.customVirtualBackgroundExclude();
      });
    });

    test.describe(() => {
      test('Slide Snapshot', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.slideSnapshotDisabled, testInfo });
        await disabledFeatures.slideSnapshot();
      });
      test('Slide Snapshot (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.slideSnapshotExclude, testInfo });
        await disabledFeatures.slideSnapshotExclude();
      });
    });

    test.describe(() => {
      test('Camera As Content', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.cameraAsContent, testInfo });
        await disabledFeatures.cameraAsContent();
      });
      test('Camera As Content (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, { createParameter: c.cameraAsContentExclude, testInfo });
        await disabledFeatures.cameraAsContentExclude();
      });
    });

    test.describe(() => {
      test('Infinite Whiteboard', async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.infiniteWhiteboard,
          clientSettingsOverrides: INFINITE_WHITEBOARD_SETTINGS,
          testInfo,
        });
        await disabledFeatures.infiniteWhiteboard();
      });
      test('Infinite Whiteboard (exclude)', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
        const disabledFeatures = new DisabledFeatures(browser, context);
        await disabledFeatures.initModPage(page, {
          createParameter: c.infiniteWhiteboardExclude,
          clientSettingsOverrides: INFINITE_WHITEBOARD_SETTINGS,
          testInfo,
        });
        await disabledFeatures.infiniteWhiteboardExclude();
      });
    });
  });
});

test.describe.parallel('Custom Parameters', { tag: '@ci' }, () => {
  test('Show Public Chat On Login', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.showPublicChatOnLogin, testInfo });
    await customParam.showPublicChatOnLogin();
  });

  test('Show Participants on Login', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.showParticipantsOnLogin, testInfo });
    await customParam.showParticipantsOnLogin();
  });

  test('Show Participants Instead of Public Chat on Login', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, {
      joinParameter: c.showParticipantsAndPublicChatOnLogin,
      testInfo,
    });
    await customParam.showParticipantsInsteadOfPublicChatOnLogin();
  });

  test('Hide Participants on Login', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.hideParticipantsOnLogin, testInfo });
    await customParam.hideParticipantsOnLogin();
  });

  test('Hide Sidebar Navigation on Login', async ({ browser, context, page }, testInfo) => {
    linkIssue(26358);
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.hideSidebarNavigation, testInfo });
    await customParam.initModPage2(context, { testInfo });
    await customParam.hideSidebarNavigation();
  });

  test('Hide Sidebar Navigation with Public Chat on Login', async ({ browser, context, page }, testInfo) => {
    linkIssue(26358);
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, {
      joinParameter: c.hideSidebarNavigationAndShowPublicChatOnLogin,
      testInfo,
    });
    await customParam.initModPage2(context, { testInfo });
    await customParam.hideSidebarNavigation();
  });

  test('Hide Sidebar Navigation with Participants on Login', async ({ browser, context, page }, testInfo) => {
    linkIssue(26358);
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, {
      joinParameter: c.hideSidebarNavigationAndShowParticipantsOnLogin,
      testInfo,
    });
    await customParam.initModPage2(context, { testInfo });
    await customParam.hideSidebarNavigation();
  });

  // The participants panel follows the phone guard, not the mobile one: tablets open it
  // like a desktop does, phones open no panel at all.
  test.describe.parallel('Show Participants on Login per device', () => {
    test.beforeEach(({ browserName }) => {
      test.skip(browserName === 'firefox', 'Device emulation is not supported in Firefox browser');
    });

    test('Tablet', async ({ browser }, testInfo) => {
      const context = await browser.newContext({ ...iPad });
      const tabletPage = await context.newPage();
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(tabletPage, { joinParameter: c.showParticipantsOnLogin, testInfo });
      await customParam.showParticipantsOnLoginOnTablet();
      await context.close();
    });

    test('Phone', async ({ browser }, testInfo) => {
      const context = await browser.newContext({ ...iPhone11 });
      const phonePage = await context.newPage();
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(phonePage, { joinParameter: c.showParticipantsOnLogin, testInfo });
      await customParam.showParticipantsOnLoginOnPhone();
      await context.close();
    });
  });

  test('Show Session Details on Join', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, {
      shouldCloseAudioModal: false,
      joinParameter: c.showSessionDetailsOnJoin,
      skipSessionDetailsModal: false,
      testInfo,
    });
    await customParam.showSessionDetailsOnJoin();
  });

  test('Client title', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.clientTitle, testInfo });
    await customParam.clientTitle();
  });

  test('Display Branding Area', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, {
      createParameter: `${c.displayBrandingArea}&${encodeCustomParams(c.logo)}`,
      testInfo,
    });
    await customParam.displayBrandingArea();
  });

  test('Shortcuts', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    const shortcutParam = getAllShortcutParams();
    // A single-entry Options menu turns into a direct button without the openOptions shortcut.
    await customParam.initModPage(page, {
      joinParameter: `${encodeCustomParams(shortcutParam)}&${JOIN_PARAMETERS.directLeaveButtonOff}`,
    });
    await customParam.initUserPage(context, { useModMeetingId: true, testInfo });
    await customParam.shortcuts();
  });

  test('Custom Styles: CSS code', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: encodeCustomParams(c.customStyle), testInfo });
    await customParam.customStyle();
  });

  test('Custom Styles: URL', async ({ browser, context, page }, testInfo) => {
    await context.route(CUSTOM_STYLE_URL, (route) =>
      route.fulfill({ contentType: 'text/css', body: CUSTOM_STYLE_CSS }),
    );
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: encodeCustomParams(c.customStyleUrl), testInfo });
    await customParam.customStyle();
  });

  test('Hide Actions Bar', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.hideActionsBar, testInfo });
    await customParam.hideActionsBarTest();
  });

  test('Override Default Locale', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.overrideDefaultLocale, testInfo });
    await customParam.overrideDefaultLocaleTest();
  });

  test('Hide NavBar', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.hideNavBar, testInfo });
    await customParam.hideNavBarTest();
  });

  test('Preferred Camera Profile', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.preferredCameraProfile, testInfo });
    await customParam.preferredCameraProfileTest();
  });

  test('Set webcam background by passing URL', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.webcamBackgroundPassingURL, testInfo });
    await customParam.webcamBackgroundURL();
  });

  test('Logout URL', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { joinParameter: c.logoutURL, testInfo });
    await customParam.logoutURLTest();
  });

  test('Predefined groups for Breakout Rooms', async ({ browser, context, page }, testInfo) => {
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { createParameter: `${encodeCustomParams(c.groups)}`, testInfo });
    await customParam.initUserPage(context, {
      fullName: `Attendee-1235`,
      joinParameter: 'userID=1235',
      testInfo,
    });
    await customParam.initUserPage2(context, {
      fullName: `Attendee-2335`,
      joinParameter: 'userID=2335',
      testInfo,
    });
    await customParam.predefinedGroups();
  });

  test('Predefined groups with names longer than 100 characters', async ({ browser, context, page }, testInfo) => {
    linkIssue(25676);
    const customParam = new CustomParameters(browser, context);
    await customParam.initModPage(page, { createParameter: `${encodeCustomParams(c.groupsWithLongNames)}`, testInfo });
    await customParam.initUserPage(context, {
      fullName: `Attendee-1235`,
      joinParameter: 'userID=1235',
      testInfo,
    });
    await customParam.predefinedGroupsWithLongNames();
  });

  test.describe.parallel('Audio', () => {
    test('Auto join', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { shouldCloseAudioModal: false, joinParameter: c.autoJoin, testInfo });
      await customParam.autoJoin();
    });

    test('Disable Listen Only Mode', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      test.skip(isLiveKit, 'LiveKit does not have a dedicated listen-only mode');
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { shouldCloseAudioModal: false, joinParameter: c.listenOnlyMode, testInfo });
      await customParam.listenOnlyMode();
    });

    test('Force Listen Only', { tag: '@media' }, async ({ browser, context }, testInfo) => {
      test.skip(isLiveKit, 'LiveKit does not have a dedicated listen-only mode');
      const customParam = new CustomParameters(browser, context);
      await customParam.initUserPage(context, {
        shouldCloseAudioModal: false,
        useModMeetingId: false,
        joinParameter: c.forceListenOnly,
        testInfo,
      });
      await customParam.forceListenOnly();
    });

    test('Skip audio check', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { shouldCloseAudioModal: false, joinParameter: c.skipCheck, testInfo });
      await customParam.skipCheck();
    });

    test('Skip audio check on first join', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, {
        shouldCloseAudioModal: false,
        joinParameter: c.skipCheckOnFirstJoin,
        testInfo,
      });
      await customParam.skipCheckOnFirstJoin();
    });

    test('Skip echo test if previous device', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, {
        shouldCloseAudioModal: false,
        joinParameter: c.skipEchoTestIfPreviousDevice,
        testInfo,
      });
      await customParam.skipEchoTestIfPreviousDevice();
    });
  });

  test.describe.parallel('Hide Presentation On Join', () => {
    test('Hide Presentation on join', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoin();
    });

    test('After Sharing Screen', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoinScreenshare();
    });

    test('After Sharing External video', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoinShareExternalVideo();
    });

    test('After Pinning and unpinning shared notes', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoinPinSharedNotes();
    });

    test('After Returning from breakouts', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoinReturnFromBreakouts();
    });

    test('After Uploading large presentation', async ({ browser, context, page }, testInfo) => {
      testInfo.setTimeout(4 * 60 * 1000); // 4 minutes, because of uploading heavy presentation on CI
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.hidePresentationOnJoin, testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.hidePresentationOnJoin,
        testInfo,
      });
      await customParam.hidePresentationOnJoinUploadLargePresentation();
    });
    test(
      'Ensure presentation is not restored after pre-uploading heavy presentation and restore on update is false',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        testInfo.setTimeout(4 * 60 * 1000); // 4 minutes, because of uploading heavy presentation on CI
        const customParam = new CustomParameters(browser, context);
        await customParam.initModPage(page, {
          testInfo,
          createModules: preUploadedPresentationModule('heavyPresentation.pdf'),
          joinParameter: [c.noRestorePresentationOnNewEvents, c.hidePresentationOnJoin].join('&'),
        });
        await customParam.initUserPage(context, {
          useModMeetingId: true,
          joinParameter: [c.noRestorePresentationOnNewEvents, c.hidePresentationOnJoin].join('&'),
          testInfo,
        });
        await customParam.hidePresentationOnJoinWhenHeavyPresentationUploadAndNoRestoreOnUpdate();
      },
    );
  });

  test.describe.parallel('Presentation', () => {
    test('Force restore presentation on new events', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.forceRestorePresentationOnNewEvents,
        testInfo,
      });
      await customParam.forceRestorePresentationOnNewEvents();
    });
    test(
      'Ensure presentation is restored after upload completes when restore on update is false',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        testInfo.setTimeout(4 * 60 * 1000); // 4 minutes, because of uploading heavy presentation on CI
        const customParam = new CustomParameters(browser, context);
        await customParam.initModPage(page, {
          testInfo,
          createModules: preUploadedPresentationModule('heavyPresentation.pdf'),
          joinParameter: c.noRestorePresentationOnNewEvents,
        });
        await customParam.initUserPage(context, {
          useModMeetingId: true,
          joinParameter: c.noRestorePresentationOnNewEvents,
          testInfo,
        });
        await customParam.restorePresentationAfterUpload();
      },
    );
  });

  test.describe.parallel('Webcam', () => {
    test('Disable Webcam Sharing', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.enableVideo, testInfo });
      await customParam.enableVideo();
    });

    test('Skip Video Preview', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.skipVideoPreview, testInfo });
      await customParam.skipVideoPreview();
    });

    test('Skip Video Preview on First Join', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.skipVideoPreviewOnFirstJoin, testInfo });
      await customParam.skipVideoPreviewOnFirstJoin();
    });

    test('Skip Video Preview if Previous Device', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.skipVideoPreviewIfPreviousDevice, testInfo });
      await customParam.skipVideoPreviewIfPreviousDevice();
    });

    test('Mirror Own Webcam', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: c.mirrorOwnWebcam, testInfo });
      await customParam.mirrorOwnWebcam();
    });
  });

  test.describe.parallel('Whiteboard', () => {
    test('Multi Users Pen Only', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: c.multiUserPenOnly,
        testInfo,
      });
      await customParam.multiUserPenOnly();
    });

    test('Presenter Tools', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: encodeCustomParams(c.presenterTools), testInfo });
      await customParam.presenterTools();
    });

    test('Multi Users Tools', async ({ browser, context, page }, testInfo) => {
      const customParam = new CustomParameters(browser, context);
      await customParam.initModPage(page, { joinParameter: encodeCustomParams(c.multiUserTools), testInfo });
      await customParam.initUserPage(context, {
        useModMeetingId: true,
        joinParameter: encodeCustomParams(c.multiUserTools),
        testInfo,
      });
      await customParam.multiUserTools();
    });
  });
});

// More than a minute: one minute is the shortest duration a meeting can be given.
test.describe.parallel('Meeting duration', { tag: '@nightly' }, () => {
  test('Meeting ends when its duration is over', async ({ browser, context, page }, testInfo) => {
    test.setTimeout(3 * 60000);
    const createParam = new CreateParameters(browser, context);
    await createParam.initModPage(page, { createParameter: c.shortestDuration, testInfo });
    await createParam.meetingEndsAfterDuration();
  });
});
