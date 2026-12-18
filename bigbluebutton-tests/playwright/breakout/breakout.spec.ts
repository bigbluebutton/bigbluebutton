import { RECORDING_PROCESSING_WAIT_TIME } from '../core/constants';
import { linkIssue } from '../core/helpers';
import { applyClientSettingsOverridesToContext } from '../core/page';
import { test } from '../core/setup/fixtures';
import { REACH_BBB_WEB_SIZE_CHECK_OVERRIDE } from '../presentation/util';
import { ClientSettingsOverride } from './clientSettingsOverride';
import { Create } from './create';
import { ENDED_ROOM_WITHOUT_LOGOUT_URL_OVERRIDE, Join } from './join';

test.describe.parallel('Breakout', { tag: '@ci' }, () => {
  test.describe.parallel('Creating', () => {
    test('Create Breakout room', { tag: '@cluster' }, async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.create();
    });

    test('Change number of rooms', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.changeNumberOfRooms();
    });

    test('Change duration time in the creation form', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.changeDurationTime();
    });

    test('Change rooms name', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.changeRoomsName();
    });

    test('Remove and reset assignments', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.removeAndResetAssignments();
    });

    test('Drag and drop user in a room', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.dragDropUserInRoom();
    });

    test(
      'Rejected presentation does not enable the slide selection',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        linkIssue(25704);
        const create = new Create(browser, context);
        await create.initModPage(page, { testInfo, clientSettingsOverrides: REACH_BBB_WEB_SIZE_CHECK_OVERRIDE });
        await create.rejectedPresentationDoesNotEnableSlideSelection();
      },
    );

    // Assumes default.pdf exists and maxFileSizeUpload is the 30 MB default; overriding either fails this confusingly.
    test('Rejected presentation is not offered as a breakout room slide', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(25704);
      const create = new Create(browser, context);
      await create.initModPage(page, { testInfo, clientSettingsOverrides: REACH_BBB_WEB_SIZE_CHECK_OVERRIDE });
      await create.rejectedPresentationIsNotOfferedAsBreakoutSlide();
    });

    test('Inherit lock settings checkbox is visible and unchecked by default', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.inheritLockSettingsCheckboxIsVisible();
    });

    test('Inherit lock settings checkbox is pre-checked when inheritLockSettingsByDefault is true', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(25804);
      const create = new Create(browser, context);
      await create.initModPage(page, {
        testInfo,
        clientSettingsOverrides: {
          public: { app: { breakouts: { inheritLockSettingsByDefault: true } } },
        },
      });
      await create.inheritLockSettingsCheckboxIsChecked();
    });

    test('Inherit lock settings checkbox is not offered when lockSettings is disabled', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const create = new Create(browser, context);
      await create.initModPage(page, {
        testInfo,
        createParameter: 'disabledFeatures=lockSettings',
        clientSettingsOverrides: {
          public: { app: { breakouts: { inheritLockSettingsByDefault: true } } },
        },
      });
      await create.inheritLockSettingsCheckboxIsNotOffered();
    });

    test('Collapsed more options are hidden from the keyboard', async ({ browser, context, page }, testInfo) => {
      linkIssue(26817);
      const create = new Create(browser, context);
      await create.initModPage(page, { testInfo });
      await create.collapsedMoreOptionsAreHiddenFromKeyboard();
    });

    test('Locked recording setting forces the record option on', async ({ browser, context, page }, testInfo) => {
      const create = new Create(browser, context);
      await create.initModPage(page, {
        testInfo,
        // the record option is only offered when the meeting allows breakout recording
        createParameter: 'breakoutRoomsRecord=true',
        clientSettingsOverrides: {
          public: {
            app: {
              breakouts: {
                offerRecordingForBreakouts: true,
                recordRoomByDefault: false,
                lockBreakoutRecordingSetting: true,
              },
            },
          },
        },
      });
      await create.lockedRecordingSettingForcesRecordOn();
    });

    test('breakoutRoomsCaptureSlides and breakoutRoomsCaptureNotes pre-tick the capture options', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26228);
      const create = new Create(browser, context);
      await create.initModPage(page, {
        testInfo,
        createParameter: 'breakoutRoomsCaptureSlides=true&breakoutRoomsCaptureNotes=true',
      });
      await create.captureOptionsFollowCreateParameters();
    });

    test('Lock Viewers option is visible in gear menu inside breakout room', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.lockViewersVisibleInBreakoutGearMenu();
    });

    test(
      'Moderator can disable inherited lock settings in breakout room',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const create = new Create(browser, context);
        await create.initPages(page, testInfo);
        await create.modCanDisableInheritedLockInBreakout();
      },
    );

    test(
      'Moderator can apply lock settings in breakout room without inheritance',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const create = new Create(browser, context);
        await create.initPages(page, testInfo);
        await create.modCanApplyLockSettingsInBreakout();
      },
    );

    test(
      'Locks the moderator applies in a room without inheritance bind the attendee',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        linkIssue(26275);
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.locksAppliedInRoomWithoutInheritanceBindAttendee();
      },
    );

    test(
      'Moderator can apply lock settings in breakout room with inheritance',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const create = new Create(browser, context);
        await create.initPages(page, testInfo);
        await create.modCanApplyLockSettingsInBreakoutWithInheritance();
      },
    );

    test('Lock settings are NOT propagated to breakout when checkbox is unchecked', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.lockSettingsNotPropagatedByDefault();
    });

    test('Lock settings ARE propagated to breakout when checkbox is checked', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const create = new Create(browser, context);
      await create.initPages(page, testInfo);
      await create.lockSettingsPropagatedWhenChecked();
    });

    test(
      'See other viewers webcams (webcamsOnlyForModerator) IS propagated to breakout when checkbox is checked',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const create = new Create(browser, context);
        await create.initPages(page, testInfo);
        await create.webcamsOnlyForModeratorPropagatedWhenChecked();
      },
    );

    test(
      'See other viewers webcams (webcamsOnlyForModerator) is NOT propagated to breakout when checkbox is unchecked',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const create = new Create(browser, context);
        await create.initPages(page, testInfo);
        await create.webcamsOnlyForModeratorNotPropagatedByDefault();
      },
    );
  });

  test.describe.parallel('After creating', () => {
    // https://docs.bigbluebutton.org/3.0/testing/release-testing/#moderators-creating-breakout-rooms-and-assiging-users-automated
    test('Join Breakout room', { tag: '@cluster' }, async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.joinRoom();
    });

    test(
      'Join Breakout room and share webcam',
      { tag: ['@media', '@cluster'] },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create();
        await join.joinAndShareWebcam();
      },
    );

    test(
      'Join Breakout room and share screen',
      { tag: '@media' },
      async ({ browser, context, page, browserName }, testInfo) => {
        test.skip(browserName === 'firefox', 'Firefox is too heavy for this test, needs improvement.');
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create();
        await join.joinAndShareScreen();
      },
    );

    test('Join Breakout room and share Audio', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.joinAndShareAudio();
    });

    test('Join Breakout room with Audio', { tag: '@media' }, async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.joinWithAudio();
    });

    test(
      'Join Breakout room with Audio and Video',
      { tag: ['@media', '@nightly'] },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create();
        await join.joinWithAudioAndVideo();
      },
    );

    test('Message to all rooms', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.messageToAllRooms();
    });

    test('Change duration time of running rooms', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.changeDurationTime();
    });

    test('User name shows below rooms name', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.usernameShowsBelowRoomsName();
    });

    test('Show breakout room time remaining', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.showBreakoutRoomTimeRemaining();
    });

    test('End all breakout rooms', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.endAllBreakoutRooms();
    });

    test('Ended room tab stays open on Stay and closes on OK', async ({ browser, context, page }, testInfo) => {
      await applyClientSettingsOverridesToContext(context, ENDED_ROOM_WITHOUT_LOGOUT_URL_OVERRIDE);
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.stayInEndedRoom();
    });

    test(
      'Ending the rooms returns the attendee to main room audio',
      { tag: '@media' },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create();
        await join.endingRoomsReturnsAudioToMain();
      },
    );

    // Back in the main room the attendee is unmuted: the rejoin uses the mute state stored before the breakout.
    test(
      'Ending the rooms keeps an attendee who muted in the breakout muted',
      { tag: '@known-issue' },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create();
        await join.endingRoomsKeepsTheBreakoutMuteState();
      },
    );

    test('Invite user after creating rooms', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.inviteUserAfterCreatingRooms();
    });

    test('Move user to another room', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.moveUserToOtherRoom();
    });

    test('Unassign user from breakout room with the remove button', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.unassignUserFromRoom('removeButton');
    });

    test('Unassign user from breakout room by dragging them to the unassigned list', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.unassignUserFromRoom('dragToUnassigned');
    });

    test('Export breakout room shared notes', { tag: '@cluster' }, async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initModPage(page, { testInfo });
      await join.initUserPage(context, { testInfo });
      await join.create(true);
      await join.exportBreakoutNotes();
    });

    test(
      'Export breakout room whiteboard annotations',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.create(false, true);
        await join.exportBreakoutWhiteboard();
      },
    );

    test('User can choose a room', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.createToAllowChooseOwnRoom();
      await join.userCanChooseRoom();
    });

    test(
      'Breakout rooms can use different presentations',
      { tag: '@nightly' },
      async ({ browser, context, page }, testInfo) => {
        const join = new Join(browser, context);
        await join.initPages(page, testInfo);
        await join.breakoutWithDifferentPresentations();
      },
    );

    test('Call moderator from breakout room', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.callModerator();
    });

    test('Call moderator cooldown', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.callModeratorCooldown();
    });

    test('Return to main session from sidebar', async ({ browser, context, page }, testInfo) => {
      const join = new Join(browser, context);
      await join.initPages(page, testInfo);
      await join.create();
      await join.returnToMainSessionFromSidebar();
    });

    test('breakoutRoomsPrivateChatEnabled=false removes the private chat between attendees in the rooms', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const join = new Join(browser, context);
      await join.initModPage(page, { createParameter: 'breakoutRoomsPrivateChatEnabled=false', testInfo });
      await join.initUserPage(context, { testInfo });
      await join.initUserPage2(context, { testInfo });
      await join.privateChatDisabledInRooms();
    });

    // https://github.com/bigbluebutton/bigbluebutton/issues/25138
    test('Breakout room inherits client settings override from parent meeting', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      const override = new ClientSettingsOverride(browser, context);
      await override.testClientSettingsOverrideInheritedByBreakout(page, testInfo);
    });

    test('Captured whiteboard and shared notes are named after the create parameters', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26228);
      const slidesFilename = 'captured-slides';
      const notesFilename = 'captured-notes';
      const join = new Join(browser, context);
      await join.initModPage(page, {
        testInfo,
        createParameter: [
          'breakoutRoomsCaptureSlides=true',
          'breakoutRoomsCaptureNotes=true',
          `breakoutRoomsCaptureSlidesFilename=${slidesFilename}`,
          `breakoutRoomsCaptureNotesFilename=${notesFilename}`,
        ].join('&'),
      });
      await join.initUserPage(context, { testInfo });
      await join.capturedFilesFollowCreateParameters(slidesFilename, notesFilename);
    });

    test('A capture option unticked by the moderator is not applied to the rooms', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26228);
      const join = new Join(browser, context);
      await join.initModPage(page, {
        testInfo,
        createParameter: 'breakoutRoomsCaptureSlides=true&breakoutRoomsCaptureNotes=true',
      });
      await join.initUserPage(context, { testInfo });
      await join.untickedCaptureOptionIsNotApplied();
    });

    test('Capture file names are numbered per room, also when one name is a prefix of the other', async ({
      browser,
      context,
      page,
    }, testInfo) => {
      linkIssue(26228);
      const notesFilename = 'cap';
      const slidesFilename = 'cap-slide';
      const join = new Join(browser, context);
      await join.initModPage(page, {
        testInfo,
        createParameter: [
          'breakoutRoomsCaptureSlides=true',
          'breakoutRoomsCaptureNotes=true',
          `breakoutRoomsCaptureNotesFilename=${notesFilename}`,
          `breakoutRoomsCaptureSlidesFilename=${slidesFilename}`,
        ].join('&'),
      });
      await join.initUserPage(context, { testInfo });
      await join.initUserPage2(context, { testInfo });
      await join.captureFilenamesAreNumberedPerRoom(notesFilename, slidesFilename);
    });
  });
});

// About two minutes: the running rooms cannot be given less than one minute.
test.describe.parallel('Breakout time limit', { tag: '@nightly' }, () => {
  test('Rooms end by themselves when their time runs out', async ({ browser, context, page }, testInfo) => {
    const join = new Join(browser, context);
    await join.initPages(page, testInfo);
    await join.create();
    await join.roomsEndWhenTimeRunsOut();
  });
});

test.describe.parallel('Breakout recording', { tag: '@nightly' }, () => {
  test('Breakout room recording is published as a breakout of its parent', async ({
    browser,
    context,
    page,
  }, testInfo) => {
    test.setTimeout(RECORDING_PROCESSING_WAIT_TIME + 3 * 60000);
    const join = new Join(browser, context);
    await join.initModPage(page, {
      createParameter: 'record=true&breakoutRoomsRecord=true',
      clientSettingsOverrides: { public: { app: { breakouts: { offerRecordingForBreakouts: true } } } },
      testInfo,
    });
    await join.initUserPage(context, { testInfo });
    await join.create(false, false, true);
    await join.recordInBreakoutRoom();
  });
});

test.describe.parallel('Breakout infinite whiteboard', { tag: '@nightly' }, () => {
  test('Disabled feature hides the button in the room', async ({ browser, context, page }, testInfo) => {
    const override = new ClientSettingsOverride(browser, context);
    await override.infiniteWhiteboardDisabledInRoom(page, testInfo);
  });

  test('Excluded feature keeps the button in the room', async ({ browser, context, page }, testInfo) => {
    const override = new ClientSettingsOverride(browser, context);
    await override.infiniteWhiteboardExcludedInRoom(page, testInfo);
  });
});
