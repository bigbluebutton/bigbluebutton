import { devices } from '@playwright/test';

import { test } from '../core/setup/fixtures';
import { LOGOUT_URL_CREATE_PARAMETER, routeLogoutUrl } from '../meetingEnded/meetingEnded';
import { GuestPolicy } from './guestPolicy';
import { LockViewers } from './lockViewers';
import { MobileDevices } from './mobileDevices';
import { MultiUsers } from './multiusers';
import { PresenterRequest } from './presenterRequest';
import { RaisedHands } from './raisedHands';
import { Timer, TIMER_MUSIC_CLIENT_SETTINGS_OVERRIDE } from './timer';
import { RTL_LOCALE_PARAMETER, SECOND_ATTENDEE_JOIN_PARAMETER, UserListKeyboard } from './userListKeyboard';
import { UserListSearch } from './userListSearch';
import {
  AUDIO_ONLY_TILE_SETTINGS_OVERRIDE,
  combineGuestWaitingQueuesOverride,
  emojiRainSettingsOverride,
  LIVEKIT_AUDIO_STATE_OVERRIDE,
  SHORT_REACTION_EXPIRY_MODULE,
} from './util';

const iPhone11 = devices['iPhone 11'];

test.describe.parallel('User', { tag: '@ci' }, () => {
  test.describe.parallel('Waiting users', () => {
    test('Distinguishes authenticated and guest queues', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.distinguishWaitingQueues();
    });

    test('Deny everyone clears both waiting queues', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.denyEveryoneInWaitingQueues();
    });

    test('Allow everyone clears both waiting queues', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.allowEveryoneInWaitingQueues();
    });

    test('Always accept admits the users already waiting', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.alwaysAcceptAdmitsWaitingUsers();
    });

    test('Remember choice on one accept admits the other waiting users', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.rememberChoiceAcceptAdmitsTheRest();
    });

    test('Always deny keeps the users already waiting (guard)', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.alwaysDenyKeepsWaitingUsers();
    });

    test('Keeps queue totals visible while searching', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, { createParameter: 'guestPolicy=ASK_MODERATOR', testInfo });
      await guestPolicy.keepQueuesVisibleWhileSearching();
    });

    test('Combines the queues into one list when configured', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, {
        createParameter: 'guestPolicy=ASK_MODERATOR',
        testInfo,
        clientSettingsOverrides: combineGuestWaitingQueuesOverride(true),
      });
      await guestPolicy.combinedWaitingList();
    });

    test('Combined list offers allow everyone for one waiting user', async ({ browser, context, page }, testInfo) => {
      const guestPolicy = new GuestPolicy(browser, context);
      await guestPolicy.initModPage(page, {
        createParameter: 'guestPolicy=ASK_MODERATOR',
        testInfo,
        clientSettingsOverrides: combineGuestWaitingQueuesOverride(true),
      });
      await guestPolicy.combinedWaitingListAllowsOne();
    });
  });

  test.describe.parallel('Actions', () => {
    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#set-status--raise-hand-automated
    test('Raise and lower Hand', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.raiseAndLowerHand();
    });

    test('Raise Hand Rejected', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.raiseHandRejected();
    });

    test('Raised hands are ranked in the order they were raised', async ({ browser, context, page }, testInfo) => {
      const raisedHands = new RaisedHands(browser, context);
      await raisedHands.initPages(page, testInfo);
      await raisedHands.initUserPage2(context, { testInfo });
      await raisedHands.rankedInOrderOfRaising();
    });

    test('Lowering the first raised hand re-ranks the others', async ({ browser, context, page }, testInfo) => {
      const raisedHands = new RaisedHands(browser, context);
      await raisedHands.initPages(page, testInfo);
      await raisedHands.initUserPage2(context, { testInfo });
      await raisedHands.reRankedWhenFirstHandIsLowered();
    });

    test('User list actions are buttons named after the user', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.actionsAreNamedButtons();
    });

    test('Start a private chat from the user list with the keyboard', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.privateChatByKeyboard();
    });

    test('Use the more options menu of a user with the keyboard', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.moreOptionsByKeyboard();
    });

    test('Muting a user from the keyboard keeps the focus in the user list', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initModPage(page, { createParameter: 'allowModsToUnmuteUsers=false', testInfo });
      await userListKeyboard.initUserPage(context, { testInfo });
      await userListKeyboard.muteMovesFocusBackToRow();
    });

    test('Raised hands actions work with the keyboard', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.raisedHandsByKeyboard();
    });

    test('Lowering a hand with the keyboard moves the focus to the next raised hand', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.initUserPage2(context, { testInfo });
      await userListKeyboard.loweringAHandKeepsTheFocusOnTheNextRow();
    });

    test('Lowering a hand with the keyboard keeps the focus on the right row when earlier rows go away', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.initUserPage2(context, { testInfo });
      await userListKeyboard.loweringAHandKeepsTheFocusAfterEarlierRowsGoAway();
    });

    test('The focus returns to the user row when the focused action is disabled by someone else', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initModPage(page, { createParameter: 'allowModsToUnmuteUsers=false', testInfo });
      await userListKeyboard.initUserPage(context, { testInfo });
      await userListKeyboard.focusReturnsToTheRowWhenTheFocusedActionIsDisabledRemotely();
    });

    test('The focus returns to the user row even if the tab was in the background', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initModPage(page, { createParameter: 'allowModsToUnmuteUsers=false', testInfo });
      await userListKeyboard.initUserPage(context, { testInfo });
      await userListKeyboard.focusReturnsToTheRowWhenTheTabWasInTheBackground();
    });

    test('The focus stays where it is when another action of the user row is disabled', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initModPage(page, { createParameter: 'allowModsToUnmuteUsers=false', testInfo });
      await userListKeyboard.initUserPage(context, { testInfo });
      await userListKeyboard.focusStaysOnAnotherActionWhenTheMuteActionIsDisabledRemotely();
    });

    test('The focus goes to the row of the right user when two users have the same name', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.initUserPage2(context, {
        fullName: 'Attendee',
        joinParameter: SECOND_ATTENDEE_JOIN_PARAMETER,
        testInfo,
      });
      await userListKeyboard.focusGoesToTheRightRowWhenUsersShareTheName();
    });

    test('Focus that left the raised hands list is not pulled back', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.initUserPage2(context, { testInfo });
      await userListKeyboard.focusThatLeftTheRaisedHandsIsNotPulledBack();
    });

    test('Lowering a hand by someone else moves the focus to the next row of the filtered list', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.initUserPage2(context, { testInfo });
      await userListKeyboard.focusGoesToTheNextFilteredRowWhenLoweredBySomeoneElse();
    });

    test('The focus returns to the participant list when the last raised hand leaves', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initPages(page, testInfo);
      await userListKeyboard.focusReturnsToTheParticipantListWhenTheLastRaisedHandLeaves();
    });

    test('User list arrows follow the text direction', async ({ browser, context, page }, testInfo) => {
      const userListKeyboard = new UserListKeyboard(browser, context);
      await userListKeyboard.initModPage(page, { joinParameter: RTL_LOCALE_PARAMETER, testInfo });
      await userListKeyboard.initUserPage(context, { testInfo });
      await userListKeyboard.arrowsFollowTheTextDirection();
    });

    test('Raise hand indicator on audio-only tile', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.raiseHandIndicatorOnAudioOnlyTile();
    });

    test('Audio-only tile visible for attendee', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo, clientSettingsOverrides: AUDIO_ONLY_TILE_SETTINGS_OVERRIDE });
      await multiusers.audioOnlyTileVisibleForAttendee();
    });

    test('Locked viewer can send private messages to moderator', async ({ browser, context, page }, testInfo) => {
      const lockViewers = new LockViewers(browser, context);
      await lockViewers.initPages(page, testInfo);
      await lockViewers.lockedViewerCanSendPrivateMessageToModerator();
    });

    test('Lock public chat for a specific user', async ({ browser, context, page }, testInfo) => {
      const lockViewers = new LockViewers(browser, context);
      await lockViewers.initPages(page, testInfo);
      await lockViewers.lockPublicChatForSpecificUser();
    });

    test('Toggle user list', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.toggleUserList();
    });

    test('Stopwatch', async ({ browser, context, page }, testInfo) => {
      const timer = new Timer(browser, context);
      await timer.initModPage(page, { testInfo });
      await timer.stopwatchTest();
    });

    test('Timer', async ({ browser, context, page }, testInfo) => {
      const timer = new Timer(browser, context);
      await timer.initPages(page, testInfo);
      await timer.timerTest();
    });

    test('Timer countdown for the attendee', async ({ browser, context, page }, testInfo) => {
      const timer = new Timer(browser, context);
      await timer.initPages(page, testInfo);
      await timer.timerCountdownForAttendeeTest();
    });

    test('Timer music can be muted by each participant', async ({ browser, context, page }, testInfo) => {
      const timer = new Timer(browser, context);
      await timer.initModPage(page, { testInfo, createClientSettingsOverride: TIMER_MUSIC_CLIENT_SETTINGS_OVERRIDE });
      await timer.initUserPage(context, { testInfo });
      await timer.timerMusicMuteTest();
    });

    test('Closes timer panel on demotion', async ({ browser, context, page }, testInfo) => {
      const timer = new Timer(browser, context);
      await timer.initPages(page, testInfo);
      await timer.closesPanelOnDemotion();
    });

    test('Leave Meeting', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initUserPage(context, { testInfo });
      await multiusers.initUserPage2(context, { testInfo });
      await multiusers.leaveMeeting();
    });
  });

  test.describe.parallel('Reactions', () => {
    test('Use reactions', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initUserPage(context, { testInfo });
      await multiusers.reactionsTest();
    });

    test('Remove reaction', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initPages(page, testInfo);
      await multiusers.removeReaction();
    });

    test('Reaction expires', { tag: '@nightly' }, async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo, createModules: SHORT_REACTION_EXPIRY_MODULE });
      await multiusers.initUserPage(context, { testInfo });
      await multiusers.reactionExpires();
    });

    test('Emoji rain', async ({ browser, context, page }, testInfo) => {
      const emojiRain = new MultiUsers(browser, context);
      await emojiRain.initModPage(page, { testInfo, clientSettingsOverrides: emojiRainSettingsOverride(true) });
      await emojiRain.emojiRainTest(true);
    });

    test('Emoji rain shows the reaction as text', async ({ browser, context, page }, testInfo) => {
      const emojiRain = new MultiUsers(browser, context);
      const setReactionEmoji = await emojiRain.overrideReactionStream();
      await emojiRain.initModPage(page, { testInfo, clientSettingsOverrides: emojiRainSettingsOverride(true) });
      await emojiRain.emojiRainTextTest(setReactionEmoji);
    });

    test('Emoji rain disabled', async ({ browser, context, page }, testInfo) => {
      const emojiRain = new MultiUsers(browser, context);
      await emojiRain.initModPage(page, { testInfo, clientSettingsOverrides: emojiRainSettingsOverride(false) });
      await emojiRain.emojiRainTest(false);
    });
  });

  test.describe.parallel('List', () => {
    test('User presence check (multiple users)', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, {
        testInfo,
        clientSettingsOverrides: { public: { layout: { usersPerUserListPage: 1 } } },
      });
      await multiusers.initUserPage(context, { testInfo });
      await multiusers.userPresence();
    });

    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#make-viewer-a-presenter-automated
    test('Make presenter', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initPages(page, testInfo);
      await multiusers.makePresenter();
    });

    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#taking-presenter-status-back-automated
    test('Take presenter', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initModPage2(context, { testInfo });
      await multiusers.takePresenter();
    });

    test('Promote to moderator', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initPages(page, testInfo);
      await multiusers.promoteToModerator();
    });

    test('Demote to viewer', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initModPage2(context, { testInfo });
      await multiusers.demoteToViewer();
    });

    test('Give and remove whiteboard access', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initPages(page, testInfo);
      await multiusers.giveAndRemoveWhiteboardAccess();
    });

    test('Remove user', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initModPage2(context, { testInfo });
      await multiusers.removeUser();
    });

    test('Remove user and prevent rejoining', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initModPage2(context, { joinParameter: 'userID=Moderator2', testInfo });
      await multiusers.removeUserAndPreventRejoining();
    });

    test.describe.parallel('Search', () => {
      test('Filters participants by part of their name', async ({ browser, context, page }, testInfo) => {
        const userListSearch = new UserListSearch(browser, context);
        await userListSearch.initPages(page, testInfo);
        await userListSearch.initUserPage2(context, { testInfo });
        await userListSearch.filterParticipantsByName();
      });

      test('Filters the raised hands', async ({ browser, context, page }, testInfo) => {
        const userListSearch = new UserListSearch(browser, context);
        await userListSearch.initPages(page, testInfo);
        await userListSearch.initUserPage2(context, { testInfo });
        await userListSearch.filterRaisedHands();
      });

      test('Shows when nothing matches and clears', async ({ browser, context, page }, testInfo) => {
        const userListSearch = new UserListSearch(browser, context);
        await userListSearch.initPages(page, testInfo);
        await userListSearch.initUserPage2(context, { testInfo });
        await userListSearch.emptyResultAndClear();
      });
    });
  });

  test.describe.parallel('Presentation permissions', () => {
    test('Moderator only', async ({ browser, context, page }, testInfo) => {
      const lockViewers = new LockViewers(browser, context);
      await lockViewers.initPages(page, testInfo);
      await lockViewers.presenterPolicyModeratorOnly();
    });

    test('Require approval', async ({ browser, context, page }, testInfo) => {
      const lockViewers = new LockViewers(browser, context);
      await lockViewers.initPages(page, testInfo);
      await lockViewers.presenterPolicyRequireApproval();
    });

    test('Free for all', async ({ browser, context, page }, testInfo) => {
      const lockViewers = new LockViewers(browser, context);
      await lockViewers.initPages(page, testInfo);
      await lockViewers.presenterPolicyFreeForAll();
    });

    test('Deny a presenter request', async ({ browser, context, page }, testInfo) => {
      const presenterRequest = new PresenterRequest(browser, context);
      await presenterRequest.initPages(page, testInfo);
      await presenterRequest.denyRequest();
    });

    test('Approve one of two presenter requests', async ({ browser, context, page }, testInfo) => {
      const presenterRequest = new PresenterRequest(browser, context);
      await presenterRequest.initPages(page, testInfo);
      await presenterRequest.initUserPage2(context, { testInfo });
      await presenterRequest.approveOneOfTwoRequests();
    });

    test('Switching to moderator only keeps a pending request', async ({ browser, context, page }, testInfo) => {
      const presenterRequest = new PresenterRequest(browser, context);
      await presenterRequest.initPages(page, testInfo);
      await presenterRequest.policySwitchWithPendingRequest();
    });
  });

  test.describe.parallel('Manage', () => {
    test.describe.parallel('Guest policy', () => {
      test.describe.parallel('ASK_MODERATOR', () => {
        // https://docs.bigbluebutton.org/3.0/testing/release-testing/#ask-moderator
        test('Message to guest lobby', async ({ browser, context, page }, testInfo) => {
          const guestPolicy = new GuestPolicy(browser, context);
          await guestPolicy.initModPage(page, { testInfo });
          await guestPolicy.messageToGuestLobby();
        });
        test('Allow all authenticated', async ({ browser, context, page }, testInfo) => {
          const guestPolicy = new GuestPolicy(browser, context);
          await guestPolicy.initModPage(page, { testInfo });
          await guestPolicy.allowAllAuthenticated();
        });
        test('Deny all authenticated', async ({ browser, context, page }, testInfo) => {
          const guestPolicy = new GuestPolicy(browser, context);
          await guestPolicy.initModPage(page, { testInfo });
          await guestPolicy.denyAllAuthenticated();
        });

        test('Remember choice', async ({ browser, context, page }, testInfo) => {
          const guestPolicy = new GuestPolicy(browser, context);
          await guestPolicy.initModPage(page, { testInfo });
          await guestPolicy.rememberChoice();
        });

        test('Waiting list keeps arrival order', async ({ browser, context, page }, testInfo) => {
          const guestPolicy = new GuestPolicy(browser, context);
          await guestPolicy.initModPage(page, { testInfo });
          await guestPolicy.keepsWaitingListOrderedByArrival();
        });

        test.describe.parallel('Actions to specific pending user', () => {
          test('Message', async ({ browser, context, page }, testInfo) => {
            const guestPolicy = new GuestPolicy(browser, context);
            await guestPolicy.initModPage(page, { testInfo });
            await guestPolicy.messageToSpecificUser();
          });

          test('Accept', async ({ browser, context, page }, testInfo) => {
            const guestPolicy = new GuestPolicy(browser, context);
            await guestPolicy.initModPage(page, { testInfo });
            await guestPolicy.acceptSpecificUser();
          });

          test('Deny', async ({ browser, context, page }, testInfo) => {
            const guestPolicy = new GuestPolicy(browser, context);
            await guestPolicy.initModPage(page, { testInfo });
            await guestPolicy.denySpecificUser();
          });

          test('Denied guest can stop the redirect and leave later', async ({ browser, context, page }, testInfo) => {
            await routeLogoutUrl(context);
            const guestPolicy = new GuestPolicy(browser, context);
            await guestPolicy.initModPage(page, {
              createParameter: `guestPolicy=ASK_MODERATOR&${LOGOUT_URL_CREATE_PARAMETER}`,
              testInfo,
            });
            await guestPolicy.deniedGuestCanStay();
          });

          test('Denied guest is redirected after the countdown', async ({ browser, context, page }, testInfo) => {
            await routeLogoutUrl(context);
            const guestPolicy = new GuestPolicy(browser, context);
            await guestPolicy.initModPage(page, {
              createParameter: `guestPolicy=ASK_MODERATOR&${LOGOUT_URL_CREATE_PARAMETER}`,
              testInfo,
            });
            await guestPolicy.deniedGuestIsRedirectedAfterTheCountdown();
          });
        });
      });

      test('ALWAYS_ACCEPT', async ({ browser, context, page }, testInfo) => {
        const guestPolicy = new GuestPolicy(browser, context);
        await guestPolicy.initModPage(page, { testInfo });
        await guestPolicy.alwaysAccept();
      });
      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#always-deny
      test('ALWAYS_DENY', async ({ browser, context, page }, testInfo) => {
        const guestPolicy = new GuestPolicy(browser, context);
        await guestPolicy.initModPage(page, { testInfo });
        await guestPolicy.alwaysDeny();
      });
    });

    test.describe.parallel('Lock viewers', () => {
      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#webcam
      test('Lock Share webcam', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockShareWebcam();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#see-other-viewers-webcams
      test('Lock See other viewers webcams', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSeeOtherViewersWebcams();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#microphone
      test('Lock Share microphone', { tag: '@media' }, async ({ browser, context, page, browserName }, testInfo) => {
        test.skip(browserName === 'firefox', 'It only workss in manual testing');
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockShareMicrophone();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#public-chat
      test('Lock Send public chat messages', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSendPublicChatMessages();
      });

      test('Cancel lock viewers changes', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.cancelLockViewersChanges();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#private-chat
      test('Lock Send private chat messages', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSendPrivateChatMessages();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#shared-notes-1
      test('Lock Edit Shared Notes', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockEditSharedNotes();
      });

      // https://docs.bigbluebutton.org/3.0/testing/release-testing/#see-other-viewers-in-the-users-list
      test('Lock See other viewers in the Users list', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSeeOtherViewersUserList();
      });

      test('Lock see other viewers annotations', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSeeOtherViewersAnnotations();
      });

      test('Lifting locks restores the capabilities without a reload', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.liftingLocksRestoresCapabilities();
      });

      test('Unlocking one user overrides the lock for that user only', async ({ browser, context, page }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.unlockingOneUserOverridesTheGlobalLock();
      });

      test('Lock see other viewers cursor', async ({ browser, context, page, browserName }, testInfo) => {
        test.skip(browserName === 'firefox', 'The test is inconsistent on Firefox, due to the heavy browser.');
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initPages(page, testInfo);
        await lockViewers.lockSeeOtherViewersCursor();
      });

      // Regression tests for issue #24888:
      // usernames must not leak through join/leave notifications when hideUserList is active.
      test('Hide user list suppresses join notification for locked viewer', async ({
        browser,
        context,
        page,
      }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initModPage(page, { testInfo });
        await lockViewers.hideUserListSuppressesJoinNotification();
      });

      // Regression test for the getUserVoiceStateStream hideUserList bypass:
      // a speaker's name must not reach a locked viewer through the talking indicator.
      test(
        'Hide user list suppresses talking indicator name for locked viewer',
        { tag: '@media' },
        async ({ browser, context, page, browserName }, testInfo) => {
          test.skip(browserName === 'firefox', 'Firefox does not support fake audio to simulate the audio.');
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListSuppressesTalkingIndicator();
        },
      );

      // Companion to the test above, with the lock applied AFTER the speaker is already
      // talking: the client has to drop the state it gathered before the lock, because the
      // server stops reporting the speaker rather than retracting them.
      test(
        'Hide user list suppresses talking indicator name applied mid-talk',
        { tag: ['@media', '@nightly'] },
        async ({ browser, context, page, browserName }, testInfo) => {
          test.skip(browserName === 'firefox', 'Firefox does not support fake audio to simulate the audio.');
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListSuppressesTalkingIndicatorAppliedMidTalk();
        },
      );

      // Both cases again against LiveKit's client-side audio state. The two settings are
      // served by different talking-indicator paths, and the shipped default is off, so
      // without pinning it here the LiveKit path is never exercised.
      test(
        'Hide user list suppresses talking indicator name for locked viewer (LiveKit audio state)',
        { tag: ['@media', '@nightly'] },
        async ({ browser, context, page, browserName }, testInfo) => {
          test.skip(browserName === 'firefox', 'Firefox does not support fake audio to simulate the audio.');
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo, clientSettingsOverrides: LIVEKIT_AUDIO_STATE_OVERRIDE });
          await lockViewers.hideUserListSuppressesTalkingIndicator(LIVEKIT_AUDIO_STATE_OVERRIDE);
        },
      );

      test(
        'Hide user list suppresses talking indicator name applied mid-talk (LiveKit audio state)',
        { tag: ['@media', '@nightly'] },
        async ({ browser, context, page, browserName }, testInfo) => {
          test.skip(browserName === 'firefox', 'Firefox does not support fake audio to simulate the audio.');
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo, clientSettingsOverrides: LIVEKIT_AUDIO_STATE_OVERRIDE });
          await lockViewers.hideUserListSuppressesTalkingIndicatorAppliedMidTalk(LIVEKIT_AUDIO_STATE_OVERRIDE);
        },
      );

      test('Hide user list suppresses leave notification for locked viewer', async ({
        browser,
        context,
        page,
      }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initModPage(page, { testInfo });
        await lockViewers.hideUserListSuppressesLeaveNotification();
      });

      test(
        'Hide user list join notification is shown only to moderator and unlocked viewer',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListJoinNotificationVisibleForUnlockedAndModOnly();
        },
      );

      test(
        'Hide user list leave notification is shown only to moderator and unlocked viewer',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListLeaveNotificationVisibleForUnlockedAndModOnly();
        },
      );

      test(
        'Hide user list join notification is visible to locked viewer when a moderator joins',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListModeratorJoinNotificationVisibleToAll();
        },
      );

      test(
        'Hide user list leave notification is visible to locked viewer when a moderator leaves',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListModeratorLeaveNotificationVisibleToAll();
        },
      );

      // Regression tests for PR #25921: with hideUserList active a locked viewer keeps
      // receiving the voice state of moderators, and only of moderators.
      test('Hide user list keeps moderator voice state visible to locked viewer', async ({
        browser,
        context,
        page,
      }, testInfo) => {
        const lockViewers = new LockViewers(browser, context);
        await lockViewers.initModPage(page, { testInfo });
        await lockViewers.hideUserListModeratorVoiceStateVisibleToLockedViewer();
      });

      test(
        'Hide user list voice state follows a role change',
        { tag: '@nightly' },
        async ({ browser, context, page }, testInfo) => {
          const lockViewers = new LockViewers(browser, context);
          await lockViewers.initModPage(page, { testInfo });
          await lockViewers.hideUserListVoiceStateFollowsRoleChange();
        },
      );
    });

    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#saving-usernames
    test('Save user names', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo, fullName: '王小明' });
      await multiusers.initUserPage(context, { testInfo, fullName: 'Zoë  Müller' });
      await multiusers.saveUserNames();
    });

    test('Mute all users except presenter', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { shouldCloseAudioModal: false, testInfo });
      await multiusers.initModPage2(context, { shouldCloseAudioModal: false, testInfo });
      await multiusers.initUserPage(context, { shouldCloseAudioModal: false, testInfo });
      await multiusers.muteAllUsersExceptPresenter();
    });

    test('Clear all status icon', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initModPage2(context, { testInfo });
      await multiusers.clearAllStatusIcon();
    });

    test('End meeting', async ({ browser, context, page }, testInfo) => {
      const multiusers = new MultiUsers(browser, context);
      await multiusers.initModPage(page, { testInfo });
      await multiusers.initUserPage(context, { testInfo });
      await multiusers.endMeeting();
    });
  });

  test.describe.parallel('Mobile devices', () => {
    test.beforeEach(({ browserName }) => {
      test.skip(browserName === 'firefox', 'Mobile tests are not able in Firefox browser');
    });

    test('Mobile Tag Name For Mobile User', async ({ browser }, testInfo) => {
      const context = await browser.newContext({ ...iPhone11 });
      const mobilePage = await context.newPage();
      const mobileDevices = new MobileDevices(browser, context);
      await mobileDevices.initModPage(mobilePage, { testInfo });
      await mobileDevices.mobileTagName();
    });
  });
});

// Timing-sensitive on a loaded runner: the second reaction has to go out while the first burst (2 s) is still
// on screen, so this stays out of the gate.
test.describe.parallel('Emoji rain', { tag: '@nightly' }, () => {
  test('Every reaction rains, consecutive reactions included', async ({ browser, context, page }, testInfo) => {
    const numberOfEmojis = 3;
    const multiusers = new MultiUsers(browser, context);
    await multiusers.initModPage(page, {
      testInfo,
      clientSettingsOverrides: emojiRainSettingsOverride(true, numberOfEmojis),
    });
    await multiusers.emojiRainForEveryReaction(numberOfEmojis);
  });

  test('Raising the hand right after a reaction does not replay its rain', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    const numberOfEmojis = 5;
    const multiusers = new MultiUsers(browser, context);
    await multiusers.initModPage(page, {
      testInfo,
      clientSettingsOverrides: emojiRainSettingsOverride(true, numberOfEmojis),
    });
    await multiusers.emojiRainOnceWhenRaisingHandAfterReaction(numberOfEmojis);
  });
});
