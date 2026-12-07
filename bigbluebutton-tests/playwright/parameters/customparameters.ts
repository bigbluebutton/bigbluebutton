import { expect } from '@playwright/test';

import {
  ELEMENT_WAIT_EXTRA_LONG_TIME,
  ELEMENT_WAIT_LONGER_TIME,
  ELEMENT_WAIT_TIME,
  UPLOAD_PDF_WAIT_TIME,
  VIDEO_LOADING_WAIT_TIME,
} from '../core/constants';
import { elements as e } from '../core/elements';
import { Page } from '../core/page';
import { PAGE_COUNT, PAGE_NUMBER_STRIPES_PDF, pageStripes } from '../core/pageNumberStripes';
import { checkScreenshots } from '../layouts/util';
import {
  expectPageCount,
  expectSlideFitsCanvas,
  expectSlideNumber,
  expectSlideShows,
  EXTERNAL_VIDEO_URL,
  routeExternalVideo,
  uploadSinglePresentation,
  waitForSlideToSettle,
} from '../presentation/util';
import * as utilScreenShare from '../screenshare/util';
import { MultiUsers } from '../user/multiusers';
import { constants as c, LOGOUT_URL, LONG_GROUP_NAMES } from './constants';
import * as util from './util';

// The tool buttons of the whiteboard toolbar, in order. The toolbar also always has the styles button
// (and, when allowed, the delete and actions buttons), which are not tools.
async function expectToolbarTools(testPage: Page, tools: string[], description: string) {
  const toolButtons = testPage.page.locator(`${e.wbToolbar} ${e.wbToolButton}`);
  await expect(toolButtons, description).toHaveCount(tools.length, { timeout: ELEMENT_WAIT_TIME });
  await expect
    .poll(() => toolButtons.evaluateAll((buttons) => buttons.map((b) => b.getAttribute('data-test'))), {
      message: description,
    })
    .toEqual(tools.map((tool) => `wbTool-${tool}`));
}

export class CustomParameters extends MultiUsers {
  async showPublicChatOnLogin() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.wasRemoved(
      e.hidePublicChat,
      'should not display the hide public chat element when the public chat is closed',
    );
  }

  async recordMeeting() {
    await this.modPage.hasElement(e.recordingIndicator, 'should display the recording indicator');
  }

  async showParticipantsOnLogin() {
    await this.modPage.hasElement(e.usersList, 'should display the users list');
  }

  async showParticipantsInsteadOfPublicChatOnLogin() {
    await this.modPage.hasElement(e.usersList, 'should display the users list');
    await this.modPage.wasRemoved(
      e.hidePublicChat,
      'should not display the hide public chat element when the users list is open',
    );
  }

  async hideParticipantsOnLogin() {
    await this.modPage.wasRemoved(e.usersList, 'should not display the users list');
  }

  async hideSidebarNavigation() {
    // The whiteboard renders after the initial panel settles, avoiding a false positive between closes.
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard');
    await this.modPage.wasRemoved(e.navigationSidebarContainer, 'should not display the navigation sidebar');
    await this.modPage.wasRemoved(e.sidebarContentMain, 'should not display the sidebar content panel');
    await this.modPage2.hasElement(
      e.navigationSidebarContainer,
      'should display the navigation sidebar without the parameter',
    );
    await this.modPage2.hasElement(
      e.sidebarContentMain,
      'should display the sidebar content panel without the parameter',
    );
  }

  async showParticipantsOnLoginOnTablet() {
    await this.modPage.hasElement(e.usersList, 'should display the users list on a tablet');
  }

  async showParticipantsOnLoginOnPhone() {
    await this.modPage.wasRemoved(e.usersList, 'should not display the users list on a phone');
    await this.modPage.wasRemoved(e.hidePublicChat, 'should not display the public chat on a phone');
  }

  async showSessionDetailsOnJoin() {
    await this.modPage.hasElement(e.audioModal, 'should display the audio modal on join');
    // avoid throwing error due to both modals being in the DOM
    const audioModalCloseButton = await this.modPage.getVisibleLocator(e.closeModal);
    await audioModalCloseButton.click();
    await this.modPage.hasElement(
      e.sessionDetailsModal,
      'should display the session details after audio modal is closed',
    );
    await this.modPage.hasText(
      e.sessionDetailsModal,
      this.modPage.meetingId,
      'should contain the meeting id on the session details',
    );
    await this.modPage.waitAndClick(e.closeModal);
    await this.modPage.wasRemoved(
      e.sessionDetailsModal,
      'should not display the session details after closing the modal',
    );
  }

  async clientTitle() {
    const pageTitle = await this.modPage.page.title();
    expect(pageTitle, 'should display the changed name of the client title').toContain(`${c.docTitle} - `);
  }

  async displayBrandingArea() {
    await this.modPage.hasElement(e.usersListSidebarButton, 'should display the user list on the meeting');
    await this.modPage.hasElement(e.brandingAreaLogo, 'should display the logo on the branding area');
  }

  async shortcuts() {
    // Check the initial shortcuts that can be used right after joining the meeting
    await util.checkShortcutsArray(this.modPage, c.initialShortcuts);
    // Join audio
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.joinMicrophone();
    // Open private chat
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.startPrivateChat);
    await this.modPage.hasElement(
      e.privateChatBackButton,
      'should display the private chat back button when the user has a private chat open',
    );
    // Check the later shortcuts that can be used after joining audio and opening private chat
    await util.checkShortcutsArray(this.modPage, c.laterShortcuts);
  }

  async customStyle() {
    await this.modPage.hasElement(e.messagesSidebarButton, 'should display the chat button');
    const resp = await this.modPage.page.evaluate(
      (elem) => (document.querySelectorAll(elem)[0] as HTMLElement)?.offsetHeight === 0,
      e.presentationTitle,
    );
    expect(resp, 'should display the different style on the meeting').toBeTruthy();
  }

  async autoJoin() {
    await this.modPage.hasElement(e.chatMessages, 'should display the chat messages', ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.wasRemoved(e.audioModal, 'should not display the audio modal');
  }

  async listenOnlyMode() {
    await this.modPage.hasElement(
      e.audioSettingsModal,
      'should display the audio settings modal when joining',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.modPage.waitAndClick(e.joinEchoTestButton);
    await this.modPage.hasElement(e.establishingAudioLabel, 'should display the audio being established');
    await this.modPage.hasElement(e.unmuteMicButton, 'should display the unmute button when user joins audio');
    await this.modPage.waitAndClick(e.unmuteMicButton);
    await this.modPage.hasElement(
      e.isTalking,
      'should display the is talking indicator, after the audio being established and mic unmuted',
    );
    await this.modPage.leaveAudio();
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.hasElement(
      e.audioSettingsModal,
      'should display the audio settings modal after clicked on the join audio button',
    );
  }

  async forceListenOnly() {
    await this.userPage.wasRemoved(e.audioModal, 'should not display the audio modal after joining meeting');
    await this.userPage.hasElement(e.audioDropdownMenu, 'should display the audio dropdown menu');
    await this.userPage.hasElement(
      e.unmuteMicButton,
      'should display the unmute button when user joins audio / listen only',
    );
    await this.userPage.waitAndClick(e.unmuteMicButton);
    await this.userPage.hasElement(
      e.joinEchoTestButton,
      'should display the join echo test modal when user tries to unmute the mic in listen only mode',
    );
    await this.userPage.waitAndClick(e.closeModal);
    await this.userPage.waitAndClick(e.audioDropdownMenu);
    await this.userPage.hasElement(e.leaveAudio, 'should display leave button in the audio dropdown menu');
  }

  async skipCheck() {
    await this.modPage.clickMicrophoneButton();
    await this.modPage.hasElement(e.establishingAudioLabel, 'should establish audio');
    await this.modPage.wasRemoved(
      e.establishingAudioLabel,
      'should not display the audio being established label',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.hasElement(e.unmuteMicButton, 'should display the unmute button when user joins audio');
    await this.modPage.waitAndClick(e.unmuteMicButton);
    await this.modPage.hasElement(e.isTalking, 'should display the is talking element when mic is unmuted');
  }

  async skipCheckOnFirstJoin() {
    await this.modPage.clickMicrophoneButton();
    await this.modPage.hasElement(e.establishingAudioLabel, 'should establish audio');
    await this.modPage.hasElement(e.unmuteMicButton, 'should display the unmute button when user joins audio');
    await this.modPage.waitAndClick(e.unmuteMicButton);
    await this.modPage.hasElement(e.isTalking, 'should display the is talking element after unmuting the mic');
    await this.modPage.leaveAudio();
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.clickMicrophoneButton();
    await this.modPage.hasElement(e.audioSettingsModal, 'should display the audio settings modal');
  }

  async skipEchoTestIfPreviousDevice() {
    await this.modPage.joinMicrophone();
    await this.modPage.leaveAudio();
    await this.modPage.waitAndClick(e.joinAudio);
    await this.modPage.clickMicrophoneButton();
    await this.modPage.wasRemoved(
      e.establishingAudioLabel,
      'should not display the establishing audio label',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage.hasElement(e.isTalking, 'should display the is talking element when mic is unmuted');
  }

  async bannerText() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(e.notificationBannerBar, 'should display the notification banner bar with a text');
  }

  async bannerColor(colorToRGB: string) {
    await this.modPage.hasElement(e.notificationBannerBar, 'should display the notifications banner bar');
    const notificationLocator = this.modPage.page.locator(e.notificationBannerBar);
    const notificationBarColor = await notificationLocator.evaluate(
      (elem) => getComputedStyle(elem).backgroundColor,
      e.notificationBannerBar,
    );
    expect(notificationBarColor, 'should display the banner bar with the chosen color').toBe(colorToRGB);
  }

  async hidePresentationOnJoin() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
  }

  async hidePresentationOnJoinScreenshare() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
    await utilScreenShare.startScreenshare(this.modPage);

    await this.userPage.hasElement(e.screenShareVideo, 'should display the screenshare element');
    await this.modPage.waitAndClick(e.stopScreenSharing);
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
  }

  async hidePresentationOnJoinShareExternalVideo() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');

    await routeExternalVideo(this.context);
    await this.modPage.waitAndClick(e.mediaAreaButton);
    await this.modPage.waitAndClick(e.shareExternalVideoBtn);
    await this.modPage.fill(e.videoModalInput, EXTERNAL_VIDEO_URL);
    await this.modPage.waitAndClick(e.startShareVideoBtn);
    await this.modPage.press('Escape'); // close the media sharing menu

    await this.modPage.hasElement(e.externalVideo, 'should display the video frame');
    await this.userPage.hasElement(e.externalVideo, 'should display the video frame');

    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.stopExternalVideoBtn);
    await this.userPage.wasRemoved(e.externalVideo, 'should stop the external video for the attendee');

    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
  }

  async hidePresentationOnJoinPinSharedNotes() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');

    await this.modPage.waitAndClick(e.sharedNotesSidebarButton);
    await this.modPage.waitAndClick(e.notesOptions);
    await this.modPage.waitAndClick(e.pinNotes);
    await this.modPage.hasElement(e.unpinNotes, 'should display the unpin notes button');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button for the attendee',
    );
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.unpinNotes);

    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
  }

  async hidePresentationOnJoinReturnFromBreakouts() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);

    await this.modPage.dragDropSelector(e.attendeeNotAssigned, e.breakoutBox1);

    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);

    await this.userPage.page.bringToFront();
    if (!this.userPage.context) throw new Error('userPage context is not defined');
    const initialContextPagesCount = this.userPage.context?.pages().length || 0;
    await this.userPage.waitAndClick(e.modalConfirmButton);
    await expect
      .poll(
        async () => {
          return this.userPage.context?.pages().length || 0;
        },
        {
          message: 'a new page should be opened for the breakout room',
          timeout: ELEMENT_WAIT_TIME,
        },
      )
      .toBeGreaterThan(initialContextPagesCount);

    const breakoutUserPage = await this.userPage.getLastTargetPage(this.userPage.context);
    await breakoutUserPage.page.bringToFront();
    await breakoutUserPage.closeAudioModal();

    await breakoutUserPage.hasElement(
      e.presentationTitle,
      'should display the presentation title inside the breakout room',
    );
    await breakoutUserPage.wasRemoved(e.whiteboard, 'should not display the whiteboard inside the breakout room');
    await this.modPage.closeAllToastNotifications();
    await this.modPage.waitAndClick(e.finishBreakoutButton);

    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');
  }

  async hidePresentationOnJoinUploadLargePresentation() {
    await this.modPage.hasElement(e.mediaAreaButton, 'should display the media area button');
    await this.modPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.restorePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.wasRemoved(e.whiteboard, 'should not display the whiteboard for the attendee');

    await uploadSinglePresentation(this.modPage, PAGE_NUMBER_STRIPES_PDF, UPLOAD_PDF_WAIT_TIME * 2);

    // The slide first renders at 100% zoom, cropped by the restored area, and is only fitted once the area stops
    // resizing; wait for the fitted state instead of comparing pixels of whichever frame comes first.
    await expectSlideFitsCanvas(
      this.modPage,
      'should fit the uploaded slide to the whiteboard canvas for the moderator',
    );
    await expect(
      this.modPage.page.locator(e.whiteboard).locator(e.wbImageShape),
      'should show the uploaded slide on the whiteboard for the moderator',
    ).toBeVisible();
    // The page counter checks the interface and the stripes check what the whiteboard renders
    await expectPageCount(
      this.modPage,
      PAGE_COUNT,
      `should count the ${PAGE_COUNT} pages of the uploaded presentation for the moderator`,
    );
    await expectSlideNumber(this.modPage, 1, 'should select the first page for the moderator');
    // Pins the encoding apart from the module that drew the fixture and the helper that reads it
    expect(
      pageStripes(1)
        .map(({ name }) => name)
        .join(' '),
      'should encode page 1 as three red digits and a green one between black separators',
    ).toBe('black red black red black red black green black');
    await expectSlideShows(this.modPage, 1, 'should show page 1 of the uploaded presentation for the moderator');

    await this.modPage.hasElement(
      e.minimizePresentation,
      'should display the restore presentation button for the moderator',
    );
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the restore presentation button for the attendee',
    );
    await this.userPage.hasElement(e.whiteboard, 'should display the whiteboard for the attendee');
    await expect(
      this.userPage.page.locator(e.whiteboard).locator(e.wbImageShape),
      'should show the uploaded slide on the whiteboard for the attendee',
    ).toBeVisible();
    await expectSlideShows(this.userPage, 1, 'should show page 1 of the uploaded presentation for the attendee');
  }

  async hidePresentationOnJoinWhenHeavyPresentationUploadAndNoRestoreOnUpdate() {
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should display the presentation upload progress toast',
      ELEMENT_WAIT_TIME,
    );

    await Promise.all([
      this.modPage.wasRemoved(
        e.restorePresentation,
        'should not display the restore presentation button for the moderator while upload is in progress',
      ),
      this.modPage.wasRemoved(
        e.whiteboard,
        'should keep the whiteboard minimized for the moderator while upload is in progress',
      ),
      this.userPage.wasRemoved(
        e.restorePresentation,
        'should not display the restore presentation button for the attendee while upload is in progress',
      ),
      this.userPage.wasRemoved(
        e.whiteboard,
        'should keep the whiteboard minimized for the attendee while upload is in progress',
      ),
    ]);

    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should keep displaying the presentation upload progress toast while upload is in progress',
      ELEMENT_WAIT_TIME,
    );

    await Promise.all([
      // Very high timeout because the presentation is heavy and might take time on slow machines
      // - 7 multiplier is a empirical value that works on my machine
      // The upload is assumed to be finished when the toast vanishes
      this.modPage.wasRemoved(
        e.presentationUploadProgressToast,
        'the upload should complete sometime',
        UPLOAD_PDF_WAIT_TIME * 7,
      ),
      this.userPage.wasRemoved(
        e.presentationUploadProgressToast,
        'the upload should complete sometime',
        UPLOAD_PDF_WAIT_TIME * 7,
      ),
    ]);

    await Promise.all([
      this.modPage.wasRemoved(
        e.whiteboard,
        'should be no presentation opened for the moderator after upload completes since restore on update is false and presentation hide on join is true',
        ELEMENT_WAIT_TIME,
      ),
      this.userPage.wasRemoved(
        e.whiteboard,
        'should be no presentation opened for the attendee after upload completes since restore on update is false and presentation hide on join is true',
        ELEMENT_WAIT_TIME,
      ),
      this.modPage.hasElement(
        e.restorePresentation,
        'should display the restore presentation button because the presentation is minimized',
      ),
      this.userPage.hasElement(
        e.restorePresentation,
        'should display the restore presentation button because the presentation is minimized',
      ),
    ]);
  }

  async forceRestorePresentationOnNewEvents() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    const { presentationHidden, pollEnabled } = this.modPage.settings || {};

    if (!presentationHidden) {
      await this.userPage.waitForSelector(e.whiteboard);
      await this.userPage.page.waitForTimeout(1000); // wait for the whiteboard to be fully loaded and stable (zoom)
      await this.userPage.waitAndClick(e.minimizePresentation);
    }
    await this.userPage.wasRemoved(
      e.whiteboard,
      'should remove the whiteboard element for the attendee when minimized',
    );
    await this.userPage.page.waitForTimeout(2000); // first minimize of presentation takes longer to be fully applied
    // zoom in
    await this.modPage.waitAndClick(e.zoomInButton);
    await expect(
      this.modPage.page.locator(e.resetZoomButton),
      'should enable the reset zoom button after zooming in',
    ).not.toBeDisabled();
    await expect(
      this.modPage.page.locator(e.zoomOutButton),
      'should enable the zoom out button after zooming in',
    ).not.toBeDisabled();
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when zooming in the slide');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // zoom out
    await this.modPage.waitAndClick(e.zoomOutButton);
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when zooming out the slide');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // publish polling
    if (pollEnabled) {
      await util.poll(this.modPage, this.userPage);
      await this.userPage.hasElement(e.whiteboard, 'should restore presentation when a poll is posted');
      await this.userPage.hasElement(
        e.minimizePresentation,
        'should display the minimize presentation button when the presentation is restored',
      );
      await this.userPage.waitAndClick(e.minimizePresentation);
    }
    // next slide
    await util.nextSlide(this.modPage);
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when going to the next slide');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // previous slide
    await util.previousSlide(this.modPage);
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when going to the previous slide');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // select slide
    await this.modPage.selectSlide('Slide 5');
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when selecting a different slide');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // new presentation
    await uploadSinglePresentation(this.modPage, e.uploadPresentationFileName, ELEMENT_WAIT_LONGER_TIME);
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation when uploading a new presentation');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
    await this.userPage.waitAndClick(e.minimizePresentation);
    // add annotation
    await util.annotation(this.modPage);
    await this.userPage.hasElement(e.whiteboard, 'should restore presentation after the annotation event is triggered');
    await this.userPage.hasElement(
      e.minimizePresentation,
      'should display the minimize presentation button when the presentation is restored',
    );
  }

  async restorePresentationAfterUpload() {
    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should display the presentation upload progress toast',
      ELEMENT_WAIT_TIME,
    );

    await Promise.all([
      this.modPage.wasRemoved(
        e.restorePresentation,
        'should not display the restore presentation button for the moderator while upload is in progress',
      ),
      this.modPage.wasRemoved(
        e.whiteboard,
        'should keep the whiteboard minimized for the moderator while upload is in progress',
      ),
      this.userPage.wasRemoved(
        e.restorePresentation,
        'should not display the restore presentation button for the attendee while upload is in progress',
      ),
      this.userPage.wasRemoved(
        e.whiteboard,
        'should keep the whiteboard minimized for the attendee while upload is in progress',
      ),
    ]);

    await this.modPage.hasElement(
      e.presentationUploadProgressToast,
      'should keep displaying the presentation upload progress toast while upload is in progress',
      ELEMENT_WAIT_TIME,
    );

    await Promise.all([
      // Very high timeout because the presentation is heavy and might take time on slow machines
      // - 7 multiplier is a empirical value that works on my machine
      this.modPage.waitForSelector(e.whiteboard, UPLOAD_PDF_WAIT_TIME * 7),
      this.userPage.waitForSelector(e.whiteboard, UPLOAD_PDF_WAIT_TIME * 7),
    ]);

    await Promise.all([
      this.modPage.hasElement(
        e.minimizePresentation,
        'should display the minimize presentation button when the presentation is restored',
      ),
      this.userPage.hasElement(
        e.minimizePresentation,
        'should display the minimize presentation button when the presentation is restored',
      ),
    ]);
  }

  async enableVideo() {
    await this.modPage.wasRemoved(e.joinVideo, 'should not display the join video');
  }

  async skipVideoPreview() {
    await this.modPage.shareWebcam({ shouldConfirmSharing: false });
  }

  async skipVideoPreviewOnFirstJoin() {
    const { videoPreviewTimeout } = this.modPage.settings || {};

    await this.modPage.shareWebcam({ shouldConfirmSharing: false });
    await this.modPage.waitAndClick(e.leaveVideo, VIDEO_LOADING_WAIT_TIME);
    await this.modPage.hasElement(e.joinVideo, 'should display the join video button');
    await this.modPage.shareWebcam({
      shouldConfirmSharing: true,
      videoPreviewTimeout,
    });
  }

  async skipVideoPreviewIfPreviousDevice() {
    const { videoPreviewTimeout } = this.modPage.settings || {};

    await this.modPage.waitForSelector(e.joinVideo);
    await this.modPage.shareWebcam({
      shouldConfirmSharing: true,
      videoPreviewTimeout,
    });
    await this.modPage.waitAndClick(e.leaveVideo, VIDEO_LOADING_WAIT_TIME);
    await this.modPage.shareWebcam({
      shouldConfirmSharing: false,
    });
  }

  async mirrorOwnWebcam() {
    await this.modPage.waitAndClick(e.joinVideo);
    await this.modPage.hasElement(
      e.webcamMirroredVideoPreview,
      'should display the preview of the webcam video being mirrored',
    );
    await this.modPage.waitAndClick(e.startSharingWebcam);
    await this.modPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display the webcam mirrored video container after the camera is shared',
    );
  }

  async multiUserPenOnly() {
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar');
    await expectToolbarTools(this.userPage, ['draw'], 'should display only 1 tool (pen)');
  }

  async presenterTools() {
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar');
    await expectToolbarTools(
      this.modPage,
      ['select', 'draw', 'arrow'],
      'should display only the 3 elements passed in the parameter (select, draw and arrow)',
    );
  }

  async multiUserTools() {
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    await this.userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar');
    await expectToolbarTools(
      this.userPage,
      ['arrow', 'text'],
      'should display only the 2 elements passed in the parameter (arrow and text)',
    );
  }

  async hideActionsBarTest() {
    await this.modPage.wasRemoved(e.mediaAreaButton, 'should not display the media area button');
    await this.modPage.wasRemoved(e.joinAudio, 'should not display the join audio button');
    await this.modPage.wasRemoved(e.joinVideo, 'should not display the join video button');
    await this.modPage.wasRemoved(e.startScreenSharing, 'should not display the start screensharing');
    await this.modPage.wasRemoved(e.minimizePresentation, 'should not display the minimize presentation button');
    await this.modPage.wasRemoved(e.reactionsButton, 'should not display the reactions button');
  }

  async overrideDefaultLocaleTest() {
    await this.modPage.hasText(e.chatTitle, 'Mensagens', 'should display the new overridden default locale');
    await this.modPage.checkTooltip(e.profileSidebarButton, 'Perfil');
    await this.modPage.checkTooltip(e.usersListSidebarButton, 'Participantes');
    await this.modPage.checkTooltip(e.sharedNotesSidebarButton, 'Notas compartilhadas');
    await this.modPage.checkTooltip(e.appsGallerySidebarButton, 'Galeria de Apps');
    await this.modPage.checkTooltip(e.pollSidebarButton, 'Enquete');
    await this.modPage.checkTooltip(e.learningDashboardSidebarButton, 'Painel Analítico de Aprendizagem');
  }

  async hideNavBarTest() {
    await this.modPage.wasRemoved(e.navbarBackground, 'should not display the navbar');
  }

  async preferredCameraProfileTest() {
    await this.modPage.waitAndClick(e.joinVideo);
    expect(
      await this.modPage.page.locator(e.selectCameraQualityId).inputValue(),
      'should display the selector to choose the camera quality',
    ).toBe('low');
    await this.modPage.waitAndClick(e.startSharingWebcam);
  }

  async webcamBackgroundURL() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.joinVideo);
    await this.modPage.hasElement(
      e.webcamSettingsModal,
      'should display the webcam settings modal when clicking to join video',
    );
    await this.modPage.waitAndClick(e.backgroundSettingsTitle);
    const appleBackground = this.modPage.page.locator(e.selectCustomBackground);
    await expect(appleBackground).toHaveCount(1);
    await this.modPage.waitAndClick(e.selectCustomBackground);
    await this.modPage.waitAndClick(e.startSharingWebcam);
    await this.modPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display the webcam (mirrored) container after successfully sharing webcam',
    );
    const webcamBackgroundURL = this.modPage.page.locator(e.webcamMirroredVideoContainer);
    await expect(webcamBackgroundURL).toHaveScreenshot('webcam-background-passing-url.png');
  }

  async logoutURLTest() {
    // allowDefaultLogoutUrl setting true/false should have no effect if a custom logoutURL is provided
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.directLogoutButton);
    await this.modPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal');
    await this.modPage.waitAndClick(e.redirectButton);
    await expect(this.modPage.page, 'should redirect to the logout URL passed on join').toHaveURL((url) =>
      url.href.startsWith(LOGOUT_URL),
    );
  }

  async predefinedGroups() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage2.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);

    await this.modPage.hasElement(e.breakoutBox0, 'should display the breakout box for unassigned users,');

    await this.modPage.hasElement(e.breakoutBox1, 'should display the breakout box for room 1');
    await this.modPage.hasElementCount(
      `${e.breakoutBox1} div[draggable="true"]`,
      1,
      'should display only 1 user in the breakout room 1',
    );
    await this.modPage.waitAndClick(e.roomName1);
    await this.modPage.hasValue(
      e.roomNameInput1,
      'Room 1',
      'should display the correct name of the group for breakout room 1',
    );

    await this.modPage.hasElement(e.breakoutBox2, 'should display the breakout box for room 2');
    await this.modPage.hasElementCount(
      `${e.breakoutBox2} div[draggable="true"]`,
      1,
      'should display only 1 user in the breakout room 2',
    );
    await this.modPage.waitAndClick(e.roomName2);
    await this.modPage.hasValue(
      e.roomNameInput2,
      'Room 2',
      'should display the correct name of the group for breakout room 2',
    );

    await this.modPage.waitAndClick(e.createBreakoutRoomsButton, ELEMENT_WAIT_LONGER_TIME);

    await this.userPage.hasElement(e.modalConfirmButton, 'should appear the modal confirm button to join breakout');
    await this.userPage.hasText(
      e.breakoutJoinConfirmationDialog,
      'Room 1',
      'should display the correct breakout room name in the modal',
    );
    await this.userPage.waitAndClick(e.modalConfirmButton);
    await this.userPage.waitAndClick(e.breakoutRoomSidebarButton);
    await this.userPage.hasElement(
      e.alreadyConnected,
      'should display the element alreadyConnected',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );

    const breakoutUserPage = await this.userPage.getLastTargetPage(this.context);
    await breakoutUserPage.closeAudioModal();
    await breakoutUserPage.waitAndClick(e.usersListSidebarButton);
    await breakoutUserPage.hasElementCount(
      e.currentUser,
      1,
      'should contain the current user after joining the breakout room',
    );
    await breakoutUserPage.hasText(e.presentationTitle, 'Room 1', 'should display the correct breakout room name');

    await this.userPage2.hasElement(e.modalConfirmButton, 'should appear the modal confirm button to join breakout');
    await this.userPage2.hasText(
      e.breakoutJoinConfirmationDialog,
      'Room 2',
      'should display the correct breakout room name in the modal',
    );
    await this.userPage2.waitAndClick(e.modalConfirmButton);
    await this.userPage2.waitAndClick(e.breakoutRoomSidebarButton);
    await this.userPage2.hasElement(
      e.alreadyConnected,
      'should display the element alreadyConnected',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );

    const breakoutUserPage2 = await this.userPage2.getLastTargetPage(this.context);
    await breakoutUserPage2.closeAudioModal();
    await breakoutUserPage2.waitAndClick(e.usersListSidebarButton);
    await breakoutUserPage2.hasElementCount(
      e.currentUser,
      1,
      'should contain the current user after joining the breakout room',
    );
    await breakoutUserPage2.hasText(e.presentationTitle, 'Room 2', 'should display the correct breakout room name');

    await this.modPage.hasText(
      e.userNameBreakoutRoom,
      /Attendee/,
      'should have the attendee name on the breakout room below a room on the main breakout panel',
    );
  }

  async predefinedGroupsWithLongNames() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.breakoutRoomSidebarButton);

    await this.modPage.hasElement(e.breakoutBox0, 'should display the breakout box for unassigned users');

    await this.modPage.hasElement(e.breakoutBox1, 'should display the breakout box for room 1');
    await this.modPage.hasElementCount(
      `${e.breakoutBox1} div[draggable="true"]`,
      1,
      'should display only 1 user in the breakout room 1',
    );
    await this.modPage.hasText(
      e.breakoutBox1,
      LONG_GROUP_NAMES.control,
      'should seed the short control group name into breakout room 1',
    );
    await this.modPage.hasText(
      e.breakoutBox2,
      LONG_GROUP_NAMES.chars150,
      'should seed the 150-character group name into breakout room 2',
    );

    // the panel renders 2 rooms by default; expand it to display the two boundary groups
    await this.modPage.waitAndClick(e.increaseRooms);
    await this.modPage.waitAndClick(e.increaseRooms);
    await this.modPage.hasText(
      'div[id="breakoutBox-3"]',
      LONG_GROUP_NAMES.boundary100,
      'should seed the 100-character group name into breakout room 3',
    );
    await this.modPage.hasText(
      'div[id="breakoutBox-4"]',
      LONG_GROUP_NAMES.boundary101,
      'should seed the 101-character group name into breakout room 4',
    );
  }

  async enforceCamerasOnly() {
    await this.modPage.wasRemoved(e.whiteboard, 'should not display the whiteboard');

    await this.modPage.shareWebcam();
    await this.userPage.shareWebcam();
    await this.modPage.waitForSelector(e.webcamContainer, VIDEO_LOADING_WAIT_TIME);
    await this.userPage.waitForSelector(e.webcamContainer, VIDEO_LOADING_WAIT_TIME);

    await checkScreenshots(
      this,
      'should be the cameras only layout',
      [e.webcamContainer, e.webcamMirroredVideoContainer],
      'enforce-cameras-only',
    );
  }

  async enforceParticipantsAndChatOnly() {
    await this.modPage.wasRemoved(e.whiteboard, 'should not display the whiteboard');
    await this.modPage.wasRemoved(e.joinVideo, 'should not display the join video button');

    await this.modPage.hasElement(e.chatMessages, 'should display the chat messages');
    // the attendee joins without enforceLayout and sees the presentation
    await waitForSlideToSettle(this.userPage);

    await checkScreenshots(
      this,
      'should be the participants and chat only layout',
      [e.webcamContainer, e.webcamMirroredVideoContainer],
      'enforce-participants-and-chat-only',
    );
  }

  async enforcePresentationOnly() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    await this.modPage.wasRemoved(e.joinVideo, 'should not display the join video button');
    await this.modPage.page.waitForTimeout(1000);

    await checkScreenshots(
      this,
      'should be the presentation only layout',
      [e.webcamContainer, e.webcamMirroredVideoContainer],
      'enforce-presentation-only',
    );
  }

  async enforceMediaOnly() {
    await this.modPage.hasElement(e.whiteboard, 'should display the whiteboard');
    await this.modPage.hasElement(e.joinVideo, 'should display the join video button');
    await this.modPage.hasElement(e.startScreenSharing, 'should display the start screen sharing button');

    await this.modPage.wasRemoved(e.chatMessages, 'should not display the chat messages');
    await this.modPage.wasRemoved(e.userListContent, 'should not display the user list content');
    await this.modPage.page.waitForTimeout(1000);

    await checkScreenshots(
      this,
      'should be the media only layout',
      [e.webcamContainer, e.webcamMirroredVideoContainer],
      'enforce-media-only',
    );
  }
}
