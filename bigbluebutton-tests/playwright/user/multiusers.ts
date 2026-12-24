import { Browser, BrowserContext, expect, Page as PlaywrightPage, test, TestInfo } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME, ELEMENT_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { linkIssue } from '../core/helpers';
import { InitOptionsProps, Page } from '../core/page';
import { checkTextContent, getDefaultLocaleValue } from '../core/util';
import { remoteWebcamContentCheck } from '../webcam/util';
import {
  AUDIO_ONLY_TILE_SETTINGS_OVERRIDE,
  audioOnlyTilesLocator,
  checkAvatarIcon,
  checkMutedUser,
  REACTION_EXPIRY_CHECK_INTERVAL,
  setAway,
} from './util';

export interface InitExtraPageOptionsProps extends InitOptionsProps {
  useModMeetingId?: boolean;
}

// How long the disabled emoji rain is watched for after a reaction; when enabled it starts well within this.
const EMOJI_RAIN_WATCH_TIME = 2000;
// A rain burst's elements are removed 2 s after the reaction (emoji-rain/component.jsx).
const EMOJI_RAIN_BURST_DURATION = 2000;

export class MultiUsers {
  public browser: Browser;

  public context: BrowserContext;

  public modPage!: Page;

  public modPage2!: Page;

  public userPage!: Page;

  public userPage2!: Page;

  constructor(browser: Browser, context: BrowserContext) {
    this.browser = browser;
    this.context = context;
  }

  async initPages(page: PlaywrightPage, testInfo: TestInfo) {
    await this.initModPage(page, { testInfo });
    await this.initUserPage(this.context, { testInfo });
  }

  async initModPage(page: PlaywrightPage, { fullName = 'Moderator', ...options }: InitExtraPageOptionsProps = {}) {
    this.modPage = new Page(this.browser, page);
    await this.modPage.init(true, { fullName, ...options });
  }

  async initModPage2(
    context?: BrowserContext,
    { fullName = 'Moderator2', useModMeetingId = true, ...options }: InitExtraPageOptionsProps = {},
  ) {
    const userContext = context || this.modPage.context;
    if (!userContext) throw Error('No browser context provided for modPage2 init (via param or modPage)');

    const page = await userContext.newPage();
    this.modPage2 = new Page(this.browser, page, this?.modPage?.testInfo ?? undefined);
    await this.modPage2.init(true, {
      fullName,
      meetingId: useModMeetingId ? this.modPage.meetingId : undefined,
      ...options,
    });
  }

  async initUserPage(
    context?: BrowserContext,
    { fullName = 'Attendee', useModMeetingId = true, ...options }: InitExtraPageOptionsProps = {},
  ) {
    const userContext = context || this.modPage.context;
    if (!userContext) throw Error('No browser context provided for userPage init (via param or modPage)');

    const page = await userContext.newPage();
    this.userPage = new Page(this.browser, page, this?.modPage?.testInfo ?? undefined);
    await this.userPage.init(false, {
      fullName,
      meetingId: useModMeetingId ? this.modPage.meetingId : undefined,
      ...options,
    });
  }

  async initUserPage2(
    context?: BrowserContext,
    { fullName = 'Attendee2', useModMeetingId = true, ...options }: InitExtraPageOptionsProps = {},
  ) {
    const userContext = context || this.modPage.context;
    if (!userContext) throw Error('No browser context provided for userPage2 init (via param or modPage)');

    const page = await userContext.newPage();
    this.userPage2 = new Page(this.browser, page, this?.modPage?.testInfo ?? undefined);
    await this.userPage2.init(false, {
      fullName,
      meetingId: useModMeetingId ? this.modPage.meetingId : undefined,
      ...options,
    });
  }

  async userPresence() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.hasElementCount(e.currentUser, 1, 'should contain one current user for the moderator');
    await this.modPage.hasElementCount(e.userListItem, 1, 'should contain one user on user list for the moderator');
    await this.userPage.hasElementCount(e.currentUser, 1, 'should contain one current user for the attendee');
    await this.userPage.hasElementCount(e.userListItem, 1, 'should contain one user on user list for the attendee');
    const participantList = this.modPage.page.locator(`${e.userListPanel} ul`).first();
    await expect(participantList, 'should expose one participant list').toHaveRole('list');
    await expect(participantList, 'should name the participant list').toHaveAccessibleName(
      getDefaultLocaleValue('app.userList.participantsTitle'),
    );
    await expect(participantList.getByRole('listitem'), 'should expose each participant as one list item').toHaveCount(
      2,
    );
    const secondPageRow = participantList.locator(':scope > div #user-index-1');
    await expect(secondPageRow, 'should render the second participant through the intersection watcher').toBeVisible();
    await participantList.focus();
    await this.modPage.page.keyboard.press('ArrowDown');
    await expect(participantList.locator('#user-index-0'), 'should focus the first participant').toBeFocused();
    await this.modPage.page.keyboard.press('ArrowDown');
    await expect(secondPageRow, 'should reach the participant on the second page').toBeFocused();

    await setAway(this.userPage);
    await expect(
      this.modPage.page.locator(e.userListItem).filter({ hasText: this.userPage.username }),
      'should include the away status in the participant accessible name',
    ).toHaveAccessibleName(new RegExp(`${this.userPage.username}.*Away`));
  }

  async makePresenter() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.userListItem);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.makePresenter);
    await this.modPage.wasRemoved(e.wbToolbar, 'should not display the whiteboard toolbar for the moderator');

    await this.userPage.hasElement(
      e.startScreenSharing,
      'should display the start screenshare button for the attendee',
    );
    await this.userPage.hasElement(
      e.presentationToolbarWrapper,
      'should display the presentation toolbar for the attendee',
    );
    await this.userPage.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the attendee');
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasElement(e.userListItem, 'should display the user list item for the attendee');
    await this.userPage.hasText(e.currentUser, 'Presenter', 'should the attendee to be the presenter');
  }

  async takePresenter() {
    await this.modPage2.waitAndClick(e.usersListSidebarButton);
    await this.modPage2.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage2.waitAndClick(e.takePresenter);
    await this.modPage.wasRemoved(e.wbToolbar, 'should not display the whiteboard toolbar for the moderator');

    await this.modPage2.hasElement(
      e.startScreenSharing,
      'should display the start screenshare button for the second moderator',
    );
    await this.modPage2.hasElement(e.wbToolbar, 'should display the whiteboard toolbar for the second moderator');
    await this.modPage2.hasElement(
      e.presentationToolbarWrapper,
      'should presentation toolbar for the second moderator',
    );
    await this.modPage2.hasElement(e.userListItem, 'should display the user list item for the second moderator');
    await this.modPage2.hasText(e.currentUser, 'Presenter', 'should the second moderator to be the presenter');
    await this.modPage2.waitAndClick(e.mediaAreaButton);
    await this.modPage2.hasElement(
      e.managePresentations,
      'should display the manage presentations for the second moderator',
    );
    await this.modPage2.hasElement(e.pollSidebarButton, 'should display the polling option for the second moderator');
    await this.modPage2.hasElement(
      e.shareExternalVideoBtn,
      'should display the share external video button for the second moderator',
    );
  }

  async promoteToModerator() {
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await checkAvatarIcon(this.userPage, false);
    await this.userPage.wasRemoved(
      e.moreOptionsUserItemButton,
      'should not display the more options button for the attendee',
    );
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.promoteToModerator);
    await checkAvatarIcon(this.userPage);
    const userMoreOptionsButtonLocator = await this.userPage.page.locator(e.moreOptionsUserItemButton).first();
    await expect(userMoreOptionsButtonLocator, 'should display the more options button for the attendee').toBeVisible();
  }

  async demoteToViewer() {
    await this.modPage2.waitAndClick(e.usersListSidebarButton);
    await checkAvatarIcon(this.modPage2);
    const modPage2moreOptionsButtonLocator = await this.modPage2.page.locator(e.moreOptionsUserItemButton).first();
    await expect(
      modPage2moreOptionsButtonLocator,
      'should display the more options button for the second moderator',
    ).toBeVisible();
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.demoteToViewer);
    await checkAvatarIcon(this.modPage2, false);
    await expect(
      modPage2moreOptionsButtonLocator,
      'should not display the more options button for the second moderator',
    ).toBeHidden();
  }

  async raiseAndLowerHand() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.initUserPage();
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage.hasElement(e.lowerHandBtn, 'should display the lower hand button after raising the hand');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.page.waitForTimeout(1000);
    await this.userPage.waitAndClick(e.lowerHandBtn);
    await this.userPage.hasElement(e.raiseHandBtn, 'should display the raise hand button after lowering the hand');
  }

  async raiseHandRejected() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.initUserPage();
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage.hasElement(e.lowerHandBtn, 'should display the lower hand button for the attendee');
    await this.userPage.press('Escape');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.lowerHandUserItem);
    await this.userPage.hasElement(e.raiseHandBtn, 'should display the raise hand button after rejection');
  }

  async raiseHandIndicatorOnAudioOnlyTile() {
    // Regression test for issue 25169: the raised hand indicator must also show
    // on audio-only tiles, not only on webcam tiles.
    // Requires `public.kurento.cameraSortingModes.showAudioOnlyOnFirstPage` enabled
    // in settings.yml so audio-only users get a placeholder tile in the video grid.
    // Skip (rather than fail with an opaque "tile never appeared" error) when it is disabled.
    const showAudioOnlyOnFirstPage = this.modPage.settings?.showAudioOnlyOnFirstPage ?? true;
    test.skip(
      !showAudioOnlyOnFirstPage,
      'requires public.kurento.cameraSortingModes.showAudioOnlyOnFirstPage to be enabled',
    );

    await this.modPage.waitForSelector(e.whiteboard);

    // Presenter shares a webcam so the camera dock (and the audio-only tile) is visible.
    // Audio-only tiles are only surfaced in the unified layout, the meeting's default
    // (defaultMeetingLayout=UNIFIED_LAYOUT in bigbluebutton.properties).
    await this.modPage.shareWebcam();

    // An attendee joins with microphone and unmutes. Speaking takes the audio floor,
    // which surfaces the attendee's audio-only tile on the first page of the grid
    // (showAudioOnlyOnFirstPage only lists users with a floor history).
    await this.initUserPage();
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();

    // The presenter's grid must contain the audio-only tile (placeholder with avatar).
    const audioOnlyTiles = audioOnlyTilesLocator(this.modPage);
    await expect(audioOnlyTiles, 'should display the audio-only tile in the presenter grid').not.toHaveCount(0);

    // The audio-only attendee raises hand.
    await this.userPage.waitAndClick(e.raiseHandBtn);
    await this.userPage.hasElement(e.lowerHandBtn, 'should display the lower hand button after raising the hand');

    // The raised hand indicator must appear on exactly one audio-only tile.
    await expect(
      audioOnlyTiles.filter({ has: this.modPage.page.locator(e.webcamItemRaisedHand) }),
      'should display the raised hand indicator on the audio-only tile',
    ).toHaveCount(1);
    // The indicator also shows the user's position in the raised-hand queue.
    await expect(
      audioOnlyTiles.locator(e.webcamItemRaisedHand),
      'should display the raised hand position on the audio-only tile',
    ).toHaveText(/^1(?!\d)/);
  }

  async audioOnlyTileVisibleForAttendee() {
    // Regression test for issue 25242: audio-only tiles (camera-less users that hold the
    // floor) must be shown to attendees, not only moderators. Moderators are unpaginated
    // by default (pagination.desktopPageSizes.moderator = 0) and always add audio-only
    // tiles; attendees are paginated (viewer = 5).
    //
    // The original bug lived in the `partitionPrivilegedStreams = false` pagination branch,
    // which dropped audio-only tiles for paginated viewers. Both that and
    // `showAudioOnlyOnFirstPage` are config-only (no per-meeting/userdata override), so both
    // pages are launched with AUDIO_ONLY_TILE_SETTINGS_OVERRIDE (applied via
    // initModPage in the spec and initUserPage below) to deterministically reproduce the
    // regression rather than relying on the shipped default.
    linkIssue(25242);

    await this.modPage.waitForSelector(e.whiteboard);

    // Moderator shares a webcam so the camera dock is visible over the presentation.
    // Audio-only tiles are only surfaced in the unified layout, which is the default.
    await this.modPage.shareWebcam();

    // An attendee joins with microphone and unmutes. Speaking takes the audio floor,
    // which qualifies the attendee as an audio-only user.
    await this.initUserPage(undefined, { clientSettingsOverrides: AUDIO_ONLY_TILE_SETTINGS_OVERRIDE });
    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage.waitAndClick(e.joinAudio);
    await this.userPage.joinMicrophone();

    // Wait for the moderator webcam to be fully rendered in the attendee grid first, so
    // the only remaining placeholder (avatar) tile to match is the audio-only one.
    await this.userPage.hasElement(e.webcamContainer, 'attendee should receive the moderator webcam');

    // Control: the moderator (unpaginated) already shows the audio-only tile.
    await expect(audioOnlyTilesLocator(this.modPage), 'moderator should display the audio-only tile').not.toHaveCount(
      0,
    );

    // Regression assertion: the attendee (paginated viewer) must also show it (issue 25242).
    await expect(
      audioOnlyTilesLocator(this.userPage),
      'attendee should also display the audio-only tile (issue 25242)',
    ).not.toHaveCount(0);
  }

  async toggleUserList() {
    await this.modPage.hasElement(e.chatBox, 'should display the public chat box for the moderator');
    await this.modPage.hasElement(e.messagesSidebarButton, 'should display the public chat button for the moderator');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.wasRemoved(e.chatBox, 'should not display the public chat box for the moderator');
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.wasRemoved(e.chatBox, 'should not display the public chat box for the moderator');
    await this.modPage.hasElement(e.messagesSidebarButton, 'should display the public chat button for the moderator');
  }

  async saveUserNames() {
    // downloadUserNamesList is a direct header button of the participants
    // panel now (the manageUsers gear dropdown is gone)
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    const downloadUserNamesListLocator = this.modPage.page.locator(e.downloadUserNamesList);
    const { content } = await this.modPage.handleDownload(downloadUserNamesListLocator);

    const dataToCheck = [this.modPage.username, this.userPage.username, this.modPage.meetingId];
    await checkTextContent(content, dataToCheck, 'should the downloaded content match the user names');
    expect(content, 'should not contain whitespace-only lines').not.toMatch(/^[ \t]+$/m);
  }

  async pinningWebcams() {
    // start webcam sharing
    await this.modPage.shareWebcam();
    await this.modPage2.shareWebcam();
    await this.userPage.shareWebcam();
    // check own webcam sharing
    await this.modPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display mirrored webcam video container (own share) for Mod1',
    );
    await this.modPage2.hasElement(
      e.webcamMirroredVideoContainer,
      'should display mirrored webcam video container (own share) for Mod2',
    );
    await this.userPage.hasElement(
      e.webcamMirroredVideoContainer,
      'should display mirrored webcam video container (own share) for Attendee',
    );
    // check other webcams sharing for each user
    await this.modPage.hasNElements(e.webcamContainer, 2, 'should display the other two webcams for Mod1');
    await this.modPage2.hasNElements(e.webcamContainer, 2, 'should display the other two webcams for Mod2');
    await this.userPage.hasNElements(e.webcamContainer, 2, 'should display the other two webcams for Attendee');
    // pin first webcam (Mod2)
    await this.modPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.modPage2.username }).click();
    await this.modPage.getVisibleLocator(e.pinWebcamBtn).click();
    // check pinned webcam
    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.modPage2.username,
      'should display the username of Mod2 on the pinned webcam for Mod1',
    );
    await this.modPage2.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.modPage2.username,
      'should display the username of Mod2 on the pinned webcam for Mod2',
    );
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.modPage2.username,
      'should display the username of Mod2 on the pinned webcam for the Attendee',
    );
    // pin second webcam (user)
    await this.modPage.page.locator(e.dropdownWebcamButton).filter({ hasText: this.userPage.username }).click();
    await this.modPage.getVisibleLocator(e.pinWebcamBtn).click();
    // check pin webcam button number for mods
    await this.modPage.hasNElements(e.pinVideoButton, 2, 'should display two buttons of pinned video for Mod1');
    await this.modPage2.hasNElements(e.pinVideoButton, 2, 'should display two buttons of pinned video for Mod2');
    // check first pinned webcam
    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage.username,
      'should display the username of Attendee on the first pinned webcam for Mod1',
    );
    await this.modPage2.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage.username,
      'should display the username of Attendee on the first pinned webcam for Mod2',
    );
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.modPage2.username,
      'should display the username of Mod2 on the first pinned webcam for Attendee (mods priority for viewers)',
    );
    // check second pinned webcam
    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 2)`,
      this.modPage2.username,
      'should display the username of Mod2 on the second pinned webcam for Mod1',
    );
    await this.modPage2.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 2)`,
      this.modPage2.username,
      'should display the username of Mod2 on the second pinned webcam for Mod2',
    );
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 2)`,
      this.userPage.username,
      'should display the username of Attendee on the second pinned webcam for Attendee',
    );
  }

  async viewerReceivesWebcam() {
    await this.modPage.shareWebcam();
    await remoteWebcamContentCheck(this.userPage);
  }

  async focusUnfocusWebcam() {
    await this.modPage.shareWebcam();
    await this.userPage2.shareWebcam();

    const user2DropdownWebcamButtonForModerator = await this.modPage.page
      .locator(e.dropdownWebcamButton)
      .filter({ hasText: this.userPage2.username });

    await user2DropdownWebcamButtonForModerator.click();

    await this.modPage.wasRemoved(
      e.focusWebcamBtn,
      'should not display the focus webcam button to the moderator when there are less than 3 webcams shared',
    );
    await this.modPage.press('Escape');

    await this.userPage.shareWebcam();

    await user2DropdownWebcamButtonForModerator.click();
    await this.modPage.getVisibleLocator(e.focusWebcamBtn).click();

    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'should display the username of User2 on the focused webcam for Moderator',
    );
    await this.userPage2.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'should display the username of User2 on the first webcam for User2',
    );

    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'should display the username of User2 on the focused webcam for User1',
    );

    await user2DropdownWebcamButtonForModerator.click();
    await this.modPage.getVisibleLocator(e.unfocusWebcamBtn).click();

    await this.modPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.modPage.username,
      'should display the username of Moderator on the first webcam for Moderator',
    );
    await this.userPage2.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage2.username,
      'should display the username of User2 on the first webcam for User2',
    );
    await this.userPage.hasText(
      `:nth-match(${e.dropdownWebcamButton}, 1)`,
      this.userPage.username,
      'should display the username of User1 on the first webcam for User1',
    );
  }

  async giveAndRemoveWhiteboardAccess() {
    await this.modPage.waitForSelector(e.whiteboard);

    await this.userPage.waitForSelector(e.whiteboard);
    await this.userPage.wasRemoved(
      e.wbToolbar,
      'should not display the whiteboard toolbar for the attendee before being given access',
    );

    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.changeWhiteboardAccess);
    await this.modPage.hasElement(
      e.multiUsersWhiteboardOff,
      'should display the "turn multi-user whiteboard off" icon',
    );

    await this.userPage.hasText(
      e.smallToastMsg,
      e.whiteboardAvailableToast,
      `should have toast message "${e.whiteboardAvailableToast}" for the attendee after being given access`,
    );
    await this.userPage.hasElement(
      e.wbToolbar,
      'should display the whiteboard toolbar for the attendee after being given access',
    );

    await this.modPage.waitAndClick(e.changeWhiteboardAccess);
    await this.modPage.hasElement(e.multiUsersWhiteboardOn, 'should display the "turn multi-user whiteboard on" icon');

    await this.userPage.wasRemoved(
      e.wbToolbar,
      'should not display the whiteboard toolbar for the attendee after being removed access',
    );

    const toastLocator = this.userPage.page.locator(e.smallToastMsg).filter({ hasText: e.whiteboardDisabledToast });
    await expect(
      toastLocator,
      `should have toast message "${e.whiteboardDisabledToast}" for the attendee after being removed access`,
    ).toBeVisible();
  }

  async muteAllUsersExceptPresenter() {
    // join audio
    await this.modPage.joinMicrophone();
    await this.modPage2.joinMicrophone();
    await this.userPage.joinMicrophone();
    // mute all users except the presenter: a direct crowd-action button in the
    // participants panel now (the manageUsers gear dropdown is gone)
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    // the crowd-action buttons are named by their visible labels and described by their tooltips
    const muteAllLocator = this.modPage.page.locator(e.muteAllUsers);
    await expect(muteAllLocator, 'should name the mute all button after its visible label').toHaveAccessibleName(
      e.muteAllUsersLabel,
    );
    await expect(muteAllLocator, 'should describe what the mute all button does').toHaveAccessibleDescription(
      e.muteAllUsersDescription,
    );
    const lockViewersLocator = this.modPage.page.locator(e.lockViewersButton);
    await expect(
      lockViewersLocator,
      'should name the lock viewers button after its visible label',
    ).toHaveAccessibleName(e.lockViewersButtonLabel);
    await expect(lockViewersLocator, 'should describe what the lock viewers button does').toHaveAccessibleDescription(
      e.lockViewersButtonDescription,
    );
    await this.modPage.waitAndClick(e.muteAllUsers);
    // check if presenter is not muted
    await this.modPage.checkUserTalkingIndicator();
    // check number of talking indicator's element
    await this.modPage.hasElementCount(
      e.isTalking,
      1,
      'should display only the presenter talking indicator for the moderator',
    );
    await this.modPage2.hasElementCount(
      e.isTalking,
      1,
      'should display only the presenter talking indicator for the second moderator',
    );
    await this.userPage.hasElementCount(
      e.isTalking,
      1,
      'should display only the presenter talking indicator for the attendee',
    );
    // check join audio buttons for the users
    await checkMutedUser(this.modPage2);
    await checkMutedUser(this.userPage);
  }

  async removeUser() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.removeUser);
    await this.modPage.waitAndClick(e.removeUserConfirmationBtn);
    await this.modPage.wasRemoved(e.userListItem, 'should not display a user on the user list for the moderator');
    await this.modPage2.hasText(
      e.meetingEndedModal,
      e.removedFromSessionMessage,
      'should tell the second moderator that they were removed',
    );
  }

  async removeUserAndPreventRejoining() {
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.waitAndClick(e.moreOptionsUserItemButton);
    await this.modPage.waitAndClick(e.removeUser);
    await this.modPage.waitAndClick(e.confirmationCheckbox);
    await this.modPage.waitAndClick(e.removeUserConfirmationBtn);
    await this.modPage.wasRemoved(
      e.moreOptionsUserItemButton,
      'should not display the user on the user list for the moderator',
    );

    await this.modPage2.hasText(
      e.meetingEndedModal,
      e.removedFromSessionMessage,
      'should tell the second moderator that they were removed',
    );

    await this.initModPage2(this.modPage.context, {
      meetingId: this.modPage.meetingId,
      joinParameter: 'userID=Moderator2',
      shouldCheckAllInitialSteps: false,
      shouldCloseAudioModal: false,
    });
    await this.modPage2.hasText(
      e.meetingEndedModal,
      e.bannedFromSessionMessage,
      'should tell the second moderator rejoining that they were removed for the rest of the session',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await this.modPage2.wasRemoved(e.actionsBarBackground, 'should not let the second moderator back into the meeting');
  }

  // Reactions tests
  async reactionsTest() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    // use the smiling reaction
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the moderator',
    );
    await this.modPage.hasText(
      e.reactionsButton,
      '😃',
      'should display the smiling emoji on the reactions button when used',
    );
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the viewer',
    );

    // change the reaction to the thumbs up
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(5)`);
    await this.modPage.hasText(
      e.moderatorAvatar,
      '👍',
      'should display the thumbs up emoji in the moderator avatar for the moderator when changed',
    );
    await this.modPage.hasText(
      e.reactionsButton,
      '👍',
      'should display the smiling emoji on the reactions button when changed',
    );
    await this.userPage.hasText(
      e.moderatorAvatar,
      '👍',
      'should display the smiling emoji in the moderator avatar for the viewer when changed',
    );
  }

  async clearAllStatusIcon() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage2.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.modPage.waitAndClick(e.usersListSidebarButton);
    await this.modPage.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the moderator',
    );
    await this.modPage.hasText(
      e.reactionsButton,
      '😃',
      'should display the smiling emoji on the reactions button when used',
    );

    await this.modPage2.waitAndClick(e.reactionsButton);
    await this.modPage2.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.modPage2.waitAndClick(e.usersListSidebarButton);
    await this.modPage2.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the second moderator',
    );
    await this.modPage2.hasText(
      e.reactionsButton,
      '😃',
      'should display the smiling emoji on the reactions button when used',
    );

    await this.modPage.waitAndClick(e.clearAllReactions);

    await expect(
      this.modPage.page.locator(e.moderatorAvatar).filter({ hasText: '😃' }),
      'should remove the emoji from the moderator avatar after clearing all reactions',
    ).toHaveCount(0);
    await expect(
      this.modPage2.page.locator(e.moderatorAvatar).filter({ hasText: '😃' }),
      'should remove the emoji from the second moderator avatar after clearing all reactions',
    ).toHaveCount(0);
  }

  async removeReaction() {
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.modPage.hasText(e.reactionsButton, '😃', 'should display the smiling emoji on the reactions button');
    await this.userPage.waitAndClick(e.usersListSidebarButton);
    await this.userPage.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the attendee',
    );

    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(e.removeReactionButton);
    await expect(
      this.modPage.page.locator(e.reactionsButton),
      'should remove the emoji from the reactions button',
    ).not.toContainText('😃');
    await expect(
      this.userPage.page.locator(e.moderatorAvatar),
      'should remove the emoji from the moderator avatar for the attendee',
    ).not.toContainText('😃');
  }

  async reactionExpires() {
    const expireSeconds = await this.modPage.page.evaluate(
      () =>
        (window as unknown as { meetingClientSettings: { public: { userReaction: { expire: number } } } })
          .meetingClientSettings.public.userReaction.expire,
    );
    await this.userPage.waitAndClick(e.usersListSidebarButton);

    await this.modPage.waitAndClick(e.reactionsButton);
    const reactionSetAt = Date.now();
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await this.modPage.hasText(e.reactionsButton, '😃', 'should display the smiling emoji on the reactions button');
    await this.userPage.hasText(
      e.moderatorAvatar,
      '😃',
      'should display the smiling emoji in the moderator avatar for the attendee',
    );

    await expect(
      this.userPage.page.locator(e.moderatorAvatar),
      `should remove the emoji from the moderator avatar for the attendee once it is ${expireSeconds}s old`,
    ).not.toContainText('😃', {
      timeout: expireSeconds * 1000 + REACTION_EXPIRY_CHECK_INTERVAL + ELEMENT_WAIT_LONGER_TIME,
    });
    expect(
      Date.now() - reactionSetAt,
      `should keep the reaction for the ${expireSeconds}s set in public.userReaction.expire`,
    ).toBeGreaterThanOrEqual((expireSeconds - 1) * 1000);
    await expect(
      this.modPage.page.locator(e.reactionsButton),
      'should remove the expired emoji from the reactions button',
    ).not.toContainText('😃');
  }

  // Rewrites the reaction value delivered to this context, so the rain can be checked with any value
  async overrideReactionStream(): Promise<(reactionEmoji: string) => void> {
    let reactionEmoji: string | undefined;
    await this.context.routeWebSocket(/graphql/, (ws) => {
      const server = ws.connectToServer();
      ws.onMessage((message) => server.send(message));
      server.onMessage((message) => {
        if (!reactionEmoji || typeof message !== 'string' || !message.includes('user_reaction_stream')) {
          ws.send(message);
          return;
        }
        const parsed = JSON.parse(message);
        const reactions = parsed?.payload?.data?.user_reaction_stream;
        if (Array.isArray(reactions)) {
          const rewrittenMessage = {
            ...parsed,
            payload: {
              ...parsed.payload,
              data: {
                ...parsed.payload.data,
                user_reaction_stream: reactions.map((reaction) => ({
                  ...reaction,
                  reactionEmoji,
                })),
              },
            },
          };
          ws.send(JSON.stringify(rewrittenMessage));
          return;
        }
        ws.send(JSON.stringify(parsed));
      });
    });
    return (value: string) => {
      reactionEmoji = value;
    };
  }

  async emojiRainTextTest(setReactionEmoji: (value: string) => void) {
    const textReaction = '<i data-test="emojiRainTextFixture">x</i>';
    const emojiRainLocator = this.modPage.page.locator(e.emojiRain);

    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    await expect(emojiRainLocator.first(), 'should display the reaction emoji in the emoji rain').toHaveText('😃', {
      timeout: ELEMENT_WAIT_TIME,
    });
    await expect(emojiRainLocator, 'should stop displaying the emoji rain').toHaveCount(0, {
      timeout: ELEMENT_WAIT_TIME,
    });

    setReactionEmoji(textReaction);
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(5)`);
    const renderedReaction = emojiRainLocator.first();
    await expect(renderedReaction, 'should display the reaction value as text').toHaveText(textReaction, {
      timeout: ELEMENT_WAIT_TIME,
    });
    const renderedValue = await renderedReaction.evaluate((element) => {
      const textElement = element.querySelector('text');
      return {
        text: textElement?.textContent,
        childElementCount: textElement?.childElementCount,
      };
    });
    expect(renderedValue, 'should render the reaction value as literal text').toEqual({
      text: textReaction,
      childElementCount: 0,
    });
  }

  async emojiRainTest(isEmojiRainEnabled: boolean) {
    expect(this.modPage.settings?.emojiRain, 'emojiRain.enabled should match emojiRainSettingsOverride').toBe(
      isEmojiRainEnabled,
    );
    const smilingEmojiReaction = `${e.singleReactionButton}:nth-child(1)`;

    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(smilingEmojiReaction);
    const emojiRainLocator = this.modPage.page.locator(e.emojiRain);

    if (!isEmojiRainEnabled) {
      await this.modPage.hasText(
        e.reactionsButton,
        '😃',
        'should display the smiling emoji on the reactions button when used',
      );
      const watchUntil = Date.now() + EMOJI_RAIN_WATCH_TIME;
      while (Date.now() < watchUntil) {
        await expect(emojiRainLocator, 'should not display the emoji rain when disabled').toHaveCount(0);
        await this.modPage.page.waitForTimeout(100);
      }
      return;
    }

    await expect
      .poll(() => emojiRainLocator.count(), {
        message: 'should display the emoji rain when enabled',
        timeout: ELEMENT_WAIT_TIME,
      })
      .toBeGreaterThan(0);
    await expect(emojiRainLocator, 'should stop displaying the emoji rain element after a second').toHaveCount(0, {
      timeout: ELEMENT_WAIT_TIME,
    });
  }

  /**
   * Every reaction rains, and reactions in quick succession are not throttled: a second reaction sent
   * while the first burst is still on screen rains too. A MutationObserver on the rain container counts
   * the rain elements per emoji as they are added, so the check does not depend on polling catching both
   * bursts on screen at the same moment.
   */
  async emojiRainForEveryReaction(numberOfEmojis: number) {
    expect(this.modPage.settings?.emojiRain, 'emojiRain.enabled should be on for this check').toBe(true);
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitForSelector(e.emojiRainContainer);

    // The emoji each picker entry sends, in picker order (the picker renders them in a shadow DOM).
    const reactionEmojis: string[] = await this.modPage.page.evaluate(() => {
      const settings = (
        window as unknown as {
          meetingClientSettings: { public: { userReaction: { reactions: { native: string }[] } } };
        }
      ).meetingClientSettings;
      return settings.public.userReaction.reactions.map((reaction) => reaction.native);
    });
    const [firstReaction, secondReaction] = [0, 4];

    await this.modPage.page.evaluate((containerSelector) => {
      const counts: Record<string, number> = {};
      (window as unknown as { emojiRainCounts: Record<string, number> }).emojiRainCounts = counts;
      const observer = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
          mutation.addedNodes.forEach((node) => {
            const emoji = node.textContent ?? '';
            counts[emoji] = (counts[emoji] ?? 0) + 1;
          });
        });
      });
      observer.observe(document.querySelector(containerSelector) as Element, { childList: true });
    }, e.emojiRainContainer);

    const sendReaction = async (index: number): Promise<number> => {
      await this.modPage.waitAndClick(e.reactionsButton);
      await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(${index + 1})`);
      return Date.now();
    };
    const firstSentAt = await sendReaction(firstReaction);
    const secondSentAt = await sendReaction(secondReaction);
    expect(
      secondSentAt - firstSentAt,
      'the second reaction should be sent while the first burst is still on screen',
    ).toBeLessThan(EMOJI_RAIN_BURST_DURATION);

    const readCounts = async () => {
      const counts = await this.modPage.page.evaluate(
        () => (window as unknown as { emojiRainCounts: Record<string, number> }).emojiRainCounts,
      );
      return Object.fromEntries(
        [firstReaction, secondReaction].map((index) => [reactionEmojis[index], counts[reactionEmojis[index]] ?? 0]),
      );
    };
    const expectedCounts = {
      [reactionEmojis[firstReaction]]: numberOfEmojis,
      [reactionEmojis[secondReaction]]: numberOfEmojis,
    };
    await expect
      .poll(readCounts, {
        message: `each of the two reactions should rain ${numberOfEmojis} emojis; the second one is not throttled`,
        timeout: ELEMENT_WAIT_TIME,
      })
      .toEqual(expectedCounts);
    await expect(
      this.modPage.page.locator(e.emojiRain),
      'should remove the rain elements after the bursts',
    ).toHaveCount(0, { timeout: ELEMENT_WAIT_TIME });
    expect(await readCounts(), 'should not replay a burst after it has rained').toEqual(expectedCounts);
  }

  /**
   * Raising the hand re-renders the app shell, which used to hand the rain a new reactions array and replay
   * every reaction still inside its one-second window. One reaction followed by a raised hand must rain
   * exactly one burst.
   */
  async emojiRainOnceWhenRaisingHandAfterReaction(numberOfEmojis: number) {
    expect(this.modPage.settings?.emojiRain, 'emojiRain.enabled should be on for this check').toBe(true);
    await this.modPage.waitForSelector(e.whiteboard);
    await this.modPage.waitForSelector(e.emojiRainContainer);

    await this.modPage.page.evaluate((containerSelector) => {
      const counter = { added: 0 };
      (window as unknown as { emojiRainCounter: { added: number } }).emojiRainCounter = counter;
      const observer = new MutationObserver((mutations) => {
        mutations.forEach((mutation) => {
          counter.added += mutation.addedNodes.length;
        });
      });
      observer.observe(document.querySelector(containerSelector) as Element, { childList: true });
    }, e.emojiRainContainer);

    await this.modPage.waitAndClick(e.reactionsButton);
    await this.modPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    const reactionSentAt = Date.now();
    await this.modPage.waitAndClick(e.raiseHandBtn);
    expect(
      Date.now() - reactionSentAt,
      'the hand should be raised while the reaction is still inside the one-second rain window',
    ).toBeLessThan(1000);
    await this.modPage.hasElement(e.lowerHandBtn, 'should display the lower hand button after raising the hand');

    // Wait past the one-second window so a replay, if any, has happened before counting.
    await this.modPage.page.waitForTimeout(EMOJI_RAIN_BURST_DURATION);
    const added = await this.modPage.page.evaluate(
      () => (window as unknown as { emojiRainCounter: { added: number } }).emojiRainCounter.added,
    );
    expect(added, `one reaction should rain exactly ${numberOfEmojis} emojis`).toBe(numberOfEmojis);
  }

  async leaveMeeting() {
    await this.modPage.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.usersListSidebarButton);
    const modPageUserList = this.modPage.page.locator(e.userListItem);
    await expect(modPageUserList).toHaveCount(2);
    await this.modPage.hasElementCount(
      e.userListItem,
      2,
      'should display the two users on the user list for the moderator, self not included in the count',
    );

    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.directLogoutButton);

    await this.modPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the moderator');
    await this.modPage.hasElement(e.redirectButton, 'should display the redirect button in the meeting ended modal');

    await this.userPage.waitAndClick(e.usersListSidebarButton);
    const user1PageUserList = this.userPage.page.locator(e.userListItem);
    await expect(user1PageUserList).toHaveCount(1);
    await this.userPage.hasElementCount(
      e.userListItem,
      1,
      'should display the two users on the user list for User1, self not included in the count',
    );

    await this.userPage.waitAndClick(e.leaveMeetingDropdown);
    await this.userPage.waitAndClick(e.directLogoutButton);

    await this.userPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the attendee');
    await this.userPage.hasElement(e.redirectButton, 'should display the redirect button in the meeting ended modal');

    const user2PageUserList = this.userPage2.page.locator(e.userListItem);

    await expect(user2PageUserList).toHaveCount(0);
    await this.userPage2.hasElementCount(
      e.userListItem,
      0,
      'should display one user(self) for the User2, self not included in the count',
    );
  }

  async endMeeting() {
    await this.modPage.waitForSelector(e.whiteboard);
    await this.userPage.waitForSelector(e.whiteboard);

    await this.modPage.waitAndClick(e.leaveMeetingDropdown);
    await this.modPage.waitAndClick(e.endMeetingButton);
    await this.modPage.hasElement(e.simpleModal, 'should display the confirm meeting end modal');

    await this.modPage.waitAndClick(e.confirmEndMeetingButton);
    await this.modPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the moderator');
    await this.userPage.hasElement(e.meetingEndedModal, 'should display the meeting ended modal for the attendee');
  }
}
