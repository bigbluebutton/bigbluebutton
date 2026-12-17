import { expect } from '@playwright/test';

import { ELEMENT_WAIT_EXTRA_LONG_TIME, ELEMENT_WAIT_LONGER_TIME, VIDEO_LOADING_WAIT_TIME } from '../core/constants';
import { elements as e } from '../core/elements';
import { getOwnUserId, readRows, sendMutation } from '../core/graphql';
import { Page } from '../core/page';
import { LockViewers } from './lockViewers';
import { drawArrow, openUserListIfClosed, userListRowOf } from './util';

const CAMERA_START = `mutation ($stream: String!, $contentType: String!) {
  cameraBroadcastStart(stream: $stream, contentType: $contentType)
}`;
const SET_REACTION = 'mutation ($reactionEmoji: String!) { userSetReactionEmoji(reactionEmoji: $reactionEmoji) }';

// What every client of a meeting subscribes to and a lock filters by the role of the owner of the row
const LOCKED_TABLES: { table: string; query: string; lock: string }[] = [
  {
    table: 'user_camera',
    query: 'subscription { user_camera { userId } }',
    lock: e.lockSeeOtherViewersWebcam,
  },
  {
    table: 'user_whiteboardWriteAccess',
    query: 'subscription { user_whiteboardWriteAccess { userId } }',
    lock: e.hideViewersAnnotation,
  },
  {
    table: 'user_whiteboardCursorAccess',
    query: 'subscription { user_whiteboardCursorAccess { userId } }',
    lock: e.hideViewersCursor,
  },
  {
    table: 'pres_annotation_history_curr',
    query: 'subscription { pres_annotation_history_curr { userId } }',
    lock: e.hideViewersAnnotation,
  },
  {
    table: 'user_reaction',
    query: 'subscription { user_reaction { userId } }',
    lock: e.lockUserList,
  },
];
const ALL_LOCKS = [...new Set(LOCKED_TABLES.map(({ lock }) => lock))];

const hasCountWithin = (testPage: Page, selector: string, count: number, description: string, timeout: number) =>
  expect(testPage.page.locator(`${selector}:visible`), description).toHaveCount(count, { timeout });

const drawRectangle = async (testPage: Page) => {
  await testPage.waitAndClick(e.wbRectangleShape);
  await testPage.waitAndClick(e.whiteboard);
};

// A lock hides the other viewers from a viewer, never their own camera, annotations, whiteboard access
// or reaction
export class LockedViewerOwnData extends LockViewers {
  private async toggleLockOf(testPage: Page) {
    await this.modPage.waitAndClick(`${userListRowOf(testPage.username)} ${e.moreOptionsUserItemButton}`);
    await this.modPage.page.locator(`${e.unlockUserButton}:visible`).first().click();
  }

  // Reads what the server sends, so a leak the client happens not to render fails too
  async serverSendsOnlyTheRowsTheLocksAllow() {
    await this.initUserPage2();
    await this.initModPage2();
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);

    const moderatorId = await getOwnUserId(this.modPage);
    const viewerId = await getOwnUserId(this.userPage);
    const otherViewerId = await getOwnUserId(this.userPage2);
    const owners = [
      { testPage: this.modPage, userId: moderatorId, emoji: '😃' },
      { testPage: this.userPage, userId: viewerId, emoji: '👍' },
      { testPage: this.userPage2, userId: otherViewerId, emoji: '👏' },
    ];
    for (const { testPage, userId } of owners) {
      await testPage.waitForSelector(e.wbArrowShape, ELEMENT_WAIT_LONGER_TIME);
      await drawArrow(testPage);
      await sendMutation(testPage, CAMERA_START, 'cameraBroadcastStart', {
        stream: `${userId}_myUidtest_device`,
        contentType: 'camera',
      });
    }

    await this.modPage2.hasElementCount(e.wbDrawnArrow, owners.length, 'should display the arrow of everyone');

    const ownersSeenBy = async (testPage: Page, { table, query }: { table: string; query: string }) => {
      // reactions expire while the test runs
      if (table === 'user_reaction') {
        for (const owner of owners) {
          await sendMutation(owner.testPage, SET_REACTION, 'userSetReactionEmoji', { reactionEmoji: 'none' });
          await sendMutation(owner.testPage, SET_REACTION, 'userSetReactionEmoji', { reactionEmoji: owner.emoji });
        }
      }
      const rows = await readRows<{ userId: string }>(testPage, query, table);
      const userIds = new Set(rows.map(({ userId }) => userId));
      return owners.map(({ userId }) => userId).filter((userId) => userIds.has(userId));
    };
    const expectOwners = async (testPage: Page, expected: string[], who: string, ignoredUserId?: string) => {
      for (const lockedTable of LOCKED_TABLES) {
        await expect
          .poll(async () => (await ownersSeenBy(testPage, lockedTable)).filter((userId) => userId !== ignoredUserId), {
            message: `${who}: owners of the ${lockedTable.table} rows`,
            timeout: ELEMENT_WAIT_LONGER_TIME,
          })
          .toEqual(expected);
      }
    };
    const everyone = owners.map(({ userId }) => userId);

    await expectOwners(this.userPage, everyone, 'a viewer before the locks');

    await this.setParticipantLocks(ALL_LOCKS, true);
    // The own row is served by user_current, so it may or may not be in these tables
    await expectOwners(this.userPage, [moderatorId], 'a locked viewer', viewerId);
    await expectOwners(this.userPage2, [moderatorId], 'the other locked viewer', otherViewerId);
    await expectOwners(this.modPage2, everyone, 'a moderator');

    await this.toggleLockOf(this.userPage2);
    await expectOwners(this.userPage2, everyone, 'a viewer unlocked by the moderator');
    await expectOwners(this.userPage, [moderatorId], 'the viewer who is still locked', viewerId);

    await this.setParticipantLocks(ALL_LOCKS, false);
    await expectOwners(this.userPage, everyone, 'a viewer after the locks are lifted');
  }

  async ownWebcamStaysWhileOtherViewersAreHidden() {
    await this.setParticipantLocks([e.lockSeeOtherViewersWebcam, e.lockUserList], true);
    await this.initUserPage2();
    await this.userPage.shareWebcam();
    await this.userPage2.shareWebcam();

    await hasCountWithin(
      this.modPage,
      e.webcamContainer,
      2,
      'should display both attendees to the moderator',
      VIDEO_LOADING_WAIT_TIME,
    );
    for (const testPage of [this.userPage, this.userPage2]) {
      await testPage.hasElementCount(
        e.webcamMirroredVideoContainer,
        1,
        'should display their own webcam to the viewer',
      );
      await testPage.hasElementCount(e.webcamContainer, 0, 'should not display the webcam of the other viewer');
      await testPage.hasElementCount(e.webcamVideoItem, 1, 'should display no tile for the other viewer');
    }

    // lifting the locks shows the other webcam and keeps a single tile for the own one
    await this.setParticipantLocks([e.lockSeeOtherViewersWebcam, e.lockUserList], false);
    await hasCountWithin(
      this.userPage,
      e.webcamContainer,
      1,
      'should display the other webcam once the lock is lifted',
      VIDEO_LOADING_WAIT_TIME,
    );
    await this.userPage.hasElementCount(e.webcamMirroredVideoContainer, 1, 'should keep one tile for the own webcam');

    // locking again hides the other one without dropping the own one, which can still be stopped
    await this.setParticipantLocks([e.lockSeeOtherViewersWebcam, e.lockUserList], true);
    await hasCountWithin(
      this.userPage,
      e.webcamContainer,
      0,
      'should hide the other webcam once the lock is back',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.userPage.hasElementCount(e.webcamMirroredVideoContainer, 1, 'should keep the own webcam when locked');
    await this.userPage.waitAndClick(e.leaveVideo);
    await this.userPage.wasRemoved(
      e.webcamMirroredVideoContainer,
      'should remove the own webcam of the locked viewer once they stop sharing it',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await hasCountWithin(
      this.modPage,
      e.webcamContainer,
      1,
      'should display only the other attendee to the moderator',
      ELEMENT_WAIT_LONGER_TIME,
    );
  }

  async ownAnnotationsStayWhileOtherViewersAreHidden() {
    await this.initUserPage2();
    const viewers = [this.userPage, this.userPage2];
    await this.modPage.waitForSelector(e.whiteboard, ELEMENT_WAIT_LONGER_TIME);
    await this.setParticipantLocks([e.hideViewersAnnotation], true);
    await this.modPage.waitAndClick(e.multiUsersWhiteboardOn);
    for (const viewer of viewers) {
      await viewer.hasElement(
        e.wbArrowShape,
        'should give the drawing tools to the locked viewer',
        ELEMENT_WAIT_LONGER_TIME,
      );
    }

    await drawArrow(this.userPage);
    await drawRectangle(this.userPage2);
    await this.modPage.hasElementCount(
      e.wbDrawnArrow,
      1,
      'should display the arrow of the first viewer to the moderator',
    );
    await this.modPage.hasElementCount(
      e.wbDrawnShape,
      1,
      'should display the rectangle of the second to the moderator',
    );
    await this.userPage.hasElementCount(e.wbDrawnArrow, 1, 'should display their own arrow to the first viewer');
    await this.userPage2.hasElementCount(e.wbDrawnShape, 1, 'should display their own rectangle to the second viewer');

    // the arrow of the moderator arriving proves the stream is alive, so what is missing is the lock at work
    await drawArrow(this.modPage);
    await this.userPage.hasElementCount(e.wbDrawnArrow, 2, 'should display the moderator arrow to the first viewer');
    await this.userPage2.hasElementCount(
      e.wbDrawnArrow,
      1,
      'should display only the moderator arrow to the second one',
    );
    await this.userPage.hasElementCount(e.wbDrawnShape, 0, 'should not display the rectangle of the other viewer');

    // the own shape comes back from the server after a reload, not from the local whiteboard
    await this.userPage.page.reload();
    await this.userPage.closeAudioModal();
    await hasCountWithin(
      this.userPage,
      e.wbDrawnArrow,
      2,
      'should display the own and the moderator arrows after a reload',
      ELEMENT_WAIT_EXTRA_LONG_TIME,
    );
    await this.userPage.hasElementCount(e.wbDrawnShape, 0, 'should not display the other rectangle after a reload');

    // what the moderator deletes leaves the whiteboard of its owner
    await this.modPage.waitAndClick(e.wbSelectTool);
    await this.modPage.press('ControlOrMeta+a');
    await this.modPage.press('Delete');
    await this.modPage.hasElementCount(e.wbDrawnArrow, 0, 'should delete every arrow for the moderator');
    await this.userPage.hasElementCount(e.wbDrawnArrow, 0, 'should delete the arrow of the first viewer for them too');
    await this.userPage2.hasElementCount(e.wbDrawnShape, 0, 'should delete the rectangle of the second for them too');

    // changing the lock while drawing loses nothing and replays nothing
    await drawRectangle(this.userPage2);
    await this.modPage.hasElementCount(e.wbDrawnShape, 1, 'should receive the new rectangle before lifting the lock');
    await this.setParticipantLocks([e.hideViewersAnnotation], false);
    await hasCountWithin(
      this.userPage,
      e.wbDrawnShape,
      1,
      'should display the rectangle drawn under the lock once it is lifted',
      ELEMENT_WAIT_LONGER_TIME,
    );
    await drawArrow(this.userPage);
    for (const testPage of [this.modPage, ...viewers]) {
      await testPage.hasElementCount(e.wbDrawnArrow, 1, 'should display the arrow drawn without the lock to everyone');
      await testPage.hasElementCount(e.wbDrawnShape, 1, 'should display one rectangle to everyone');
    }
  }

  async ownReactionRainsWhileUserListIsHidden() {
    const rainOf = (testPage: Page) => testPage.page.locator(e.emojiRain);
    const react = async (testPage: Page) => {
      await testPage.waitAndClick(e.reactionsButton);
      await testPage.waitAndClick(`${e.singleReactionButton}:nth-child(1)`);
    };
    await this.setParticipantLocks([e.lockUserList], true);
    // a reaction sent before the lock reaches the client is not taken as a hidden one
    for (const testPage of [this.userPage, this.userPage2]) {
      await openUserListIfClosed(testPage);
      await expect(
        testPage.page.locator(e.userListPanel).getByText(/^Moderators \(\d+\)$/),
        'should list only the moderators to the locked viewer',
      ).toBeVisible({ timeout: ELEMENT_WAIT_LONGER_TIME });
    }
    // the rain is short: watched from before the reaction
    const otherViewerRain = rainOf(this.userPage2)
      .first()
      .waitFor({ state: 'attached', timeout: ELEMENT_WAIT_LONGER_TIME })
      .then(
        () => true,
        () => false,
      );
    await Promise.all([
      expect(rainOf(this.userPage).first(), 'should rain the own reaction of the locked viewer').toBeAttached({
        timeout: ELEMENT_WAIT_LONGER_TIME,
      }),
      expect(rainOf(this.modPage).first(), 'should rain the reaction to the moderator').toBeAttached({
        timeout: ELEMENT_WAIT_LONGER_TIME,
      }),
      react(this.userPage),
    ]);
    expect(await otherViewerRain, 'should not rain the reaction to the other locked viewer').toBe(false);

    await expect(rainOf(this.userPage), 'should end the rain of the first reaction').toHaveCount(0);
    await Promise.all([
      expect(
        rainOf(this.userPage).first(),
        'should rain again when the locked viewer repeats the same emoji',
      ).toBeAttached({ timeout: ELEMENT_WAIT_LONGER_TIME }),
      react(this.userPage),
    ]);

    await Promise.all([
      expect(rainOf(this.userPage2).first(), 'should rain the moderator reaction to the locked viewer').toBeAttached({
        timeout: ELEMENT_WAIT_LONGER_TIME,
      }),
      react(this.modPage),
    ]);
  }
}
