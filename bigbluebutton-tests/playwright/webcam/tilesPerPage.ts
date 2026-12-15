import { expect } from '@playwright/test';

import { ELEMENT_WAIT_LONGER_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { ClientSettingsOverrides, Page } from '../core/page';
import { checkNotificationText } from '../notifications/util';
import { MultiUsers } from '../user/multiusers';

// A 4-tile grid, so six users span pages. While unset, an attendee's page plays at most 2
// cameras. Audio-only tiles are off so that a user left in audio can't take a camera slot.
export const TILES_PER_PAGE_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    app: { defaultSettings: { application: { paginationEnabled: true } } },
    kurento: {
      cameraSortingModes: { showAudioOnlyOnFirstPage: false },
      pagination: {
        paginationToggleEnabled: true,
        desktopPageSizes: { moderator: 0, viewer: 2 },
        desktopGridSizes: { moderator: 4, viewer: 4 },
      },
      paginationThresholds: { enabled: false },
    },
  },
};

// A pagination threshold that applies from 2 users, so a moderator and an attendee reach it.
export const THRESHOLD_LIMIT_CLIENT_SETTINGS_OVERRIDE: ClientSettingsOverrides = {
  public: {
    app: { defaultSettings: { application: { paginationEnabled: true } } },
    kurento: {
      pagination: { desktopGridSizes: { moderator: 4, viewer: 4 } },
      paginationThresholds: {
        enabled: true,
        thresholds: [{ users: 2, desktopPageSizes: { moderator: 3, viewer: 2 } }],
      },
    },
  },
};

export const WEBCAM_USERS = 3;
export const WEBCAM_GRID_DISABLED_PARAMETER = 'disabledFeatures=webcamGrid';

const list = (participant: Page) => participant.page.locator(e.webcamVideoList);
const cameras = (participant: Page) => list(participant).locator(e.webcamStreamItem);
const avatars = (participant: Page) => list(participant).locator(e.webcamGridItem);
const tileNames = (participant: Page) =>
  list(participant)
    .locator(e.webcamVideoItem)
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-user-name') ?? ''));

async function expectPage(
  participant: Page,
  cameraCount: number,
  avatarCount: number,
  caption: string,
  who: string,
): Promise<string[]> {
  await expect(cameras(participant), `${who} should see ${cameraCount} cameras`).toHaveCount(cameraCount, {
    timeout: ELEMENT_WAIT_LONGER_TIME,
  });
  await expect(avatars(participant), `${who} should see ${avatarCount} avatars`).toHaveCount(avatarCount, {
    timeout: ELEMENT_WAIT_LONGER_TIME,
  });
  await expect(participant.page.locator(e.videoPageCaption), `${who} should read where the page is`).toHaveText(
    caption,
  );
  await participant.wasRemoved(e.overflowTile, `${who} should not get the overflow tile while paging everyone`);
  return tileNames(participant);
}

export class TilesPerPage extends MultiUsers {
  private async joinAttendee(name: string): Promise<Page> {
    const attendee = new Page(this.browser, await this.context.newPage(), this.modPage.testInfo);
    await attendee.init(false, { fullName: name, meetingId: this.modPage.meetingId });
    return attendee;
  }

  // A page holds the cameras first, up to the camera cap, then users without a camera, so
  // the pages reach everyone. The Layout view slider sets the tiles per page for the whole
  // meeting, and its summary says what that gives.
  async gridPagesThroughEveryone(): Promise<void> {
    await this.userPage.wasRemoved(e.layoutViewButton, 'should not show the layout view button to attendees');
    for (let i = 1; i <= WEBCAM_USERS; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const attendee = await this.joinAttendee(`Webcam${i}`);
      // eslint-disable-next-line no-await-in-loop
      await attendee.shareWebcam();
    }
    const lastAttendee = await this.joinAttendee('Zed');
    await this.modPage.waitAndClick(e.minimizePresentation);
    const everyone = ['Attendee', 'Moderator', 'Webcam1', 'Webcam2', 'Webcam3', 'Zed'];

    // No value yet: 4 tiles per page, at most 2 of them cameras for an attendee.
    const firstPage = await expectPage(this.userPage, 2, 2, 'Page 1 of 2 · 4 of 6 participants', 'the attendee');
    await this.userPage.waitAndClick(e.nextPageVideoPagination);
    const secondPage = await expectPage(this.userPage, 1, 1, 'Page 2 of 2 · 2 of 6 participants', 'the attendee');
    expect([...firstPage, ...secondPage].sort(), 'the pages should show everyone once').toEqual(everyone);
    await expectPage(this.modPage, 3, 1, 'Page 1 of 2 · 4 of 6 participants', 'the moderator, with no camera cap');

    await this.modPage.waitAndClick(e.layoutViewButton);
    const slider = this.modPage.page.locator(e.tilesPerPageSlider);
    const summary = this.modPage.page.locator(e.tilesPerPageSummary);
    await expect(slider, 'the slider should start at the grid size').toHaveValue('4');
    await expect(slider, 'the slider should end at the grid size').toHaveAttribute('max', '4');
    await expect(summary, "the summary should give the moderator's pages").toHaveText(
      'Showing 4 of 6 participants · 2 pages',
    );
    await slider.focus();
    await this.modPage.page.keyboard.press('ArrowLeft');
    await expect(slider, 'should set the value with the keyboard').toHaveValue('3');
    await expect(summary, 'the summary should follow the value').toHaveText('Showing 3 of 6 participants · 2 pages');
    await checkNotificationText(this.modPage, e.layoutUpdateToast);
    await this.modPage.waitAndClick(e.closeLayoutViewPanel);
    await this.modPage.wasRemoved(e.layoutViewPanel, 'should close the layout view panel');

    // 3 tiles per page, and the value also lifts the attendees' camera cap to 3.
    await expectPage(lastAttendee, 3, 0, 'Page 1 of 2 · 3 of 6 participants', 'a user who joined later');
    await this.userPage.waitAndClick(e.previousPageVideoPagination);
    await expectPage(this.userPage, 3, 0, 'Page 1 of 2 · 3 of 6 participants', 'the attendee');
    await this.userPage.waitAndClick(e.nextPageVideoPagination);
    const avatarPage = await expectPage(this.userPage, 0, 3, 'Page 2 of 2 · 3 of 6 participants', 'the attendee');
    expect(avatarPage, 'the second page should hold the users without a camera').toEqual([
      'Attendee',
      'Moderator',
      'Zed',
    ]);

    // Without pagination, the grid stays as it was: the cameras and the overflow tile.
    await this.userPage.waitAndClick(e.settingsSidebarButton);
    await this.userPage.waitAndClick(e.paginationToggleBtn);
    await this.userPage.waitAndClick(e.saveSettingsButton);
    await this.userPage.hasElement(e.overflowTile, 'should count the users who do not fit without pagination');
    await this.userPage.wasRemoved(e.nextPageVideoPagination, 'should not page without pagination');
    await expect(cameras(this.userPage), 'should show every camera without pagination').toHaveCount(WEBCAM_USERS);
  }

  // The value also applies to the cameras beside the presentation, so the Layout view stays
  // without the grid, with the slider only.
  async sliderWithoutWebcamGrid(): Promise<void> {
    await this.modPage.waitAndClick(e.layoutViewButton);
    await this.modPage.hasElement(e.tilesPerPageSlider, 'should offer the tiles per page slider without the grid');
    await this.modPage.wasRemoved(e.hideUsersWithoutCameraToggle, 'should not offer to hide users without the grid');
  }

  // A pagination threshold caps the cameras a page plays, not the slider: it still ends at the
  // grid size, and the text names the cap.
  async sliderNamesThresholdLimit(): Promise<void> {
    await this.modPage.waitAndClick(e.layoutViewButton);
    const slider = this.modPage.page.locator(e.tilesPerPageSlider);
    await expect(slider, 'the slider should end at the grid size').toHaveAttribute('max', '4', {
      timeout: ELEMENT_WAIT_LONGER_TIME,
    });
    await expect(slider, 'the helper text should name the camera cap').toHaveAccessibleDescription(
      new RegExp(`${e.tilesPerPageLimitText} 2 cameras`),
    );
  }
}
